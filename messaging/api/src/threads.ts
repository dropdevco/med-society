// Conversations and messages: the inbox, one conversation, sending (team notes and
// mentions included), taking a message back, the care team, and status. One conversation
// per patient and listing (ADR 0020); the patients list, one patient's overview and
// activity are in patients.ts. Every query runs as the signed-in person inside withContext,
// so row-level security decides what exists for them: a conversation they may not see is
// simply not found (404), never "forbidden", so nothing leaks about it. One they may see
// but not write in (a doctor taken off the patient) answers 403 to a send.
import type { RequestContext } from './context.js';
import { TIME_AHEAD } from './appointments.js';
import { audit, auditList } from './audit.js';
import { requireConsent } from './consent.js';
import { isRefusal, type Tx } from './db.js';
import { HttpError, forbidden, invalid, notFound } from './errors.js';
import { fold, foldedSql, likeText } from './name-search.js';
import { noteSeen, noteTyping as noteTypingHere, stoppedTyping, typingOthers, type Open } from './presence.js';

// ---------------------------------------------------------------- shapes

/** How the signed-in person stands in a conversation. */
export type ThreadRole = 'patient' | 'doctor' | 'front_desk' | 'observer';

export interface CareTeamMember { doctorId: string; addedAt: string; removedAt: string | null }

export interface ThreadRow {
    id: string;
    provider_id: string;
    patient_user_id: string;
    patient_display_name: string;
    status: 'open' | 'closed';
    close_reason: 'finished' | 'not_a_fit' | 'no_response' | null;
    /** Every reason in the patient summary is marked done: care looks finished. */
    care_done: boolean;
    /** Colleagues asked in a message (a mention) and not marked done: [{listingId, since, byDoctorId, byMe}]. */
    asked_of: { listingId: string; since: string; byDoctorId: string | null; byMe: boolean }[];
    /** A patient message here is flagged urgent (and not cleared). */
    urgent: boolean;
    last_sender_side: 'patient' | 'clinic' | null;
    needs_response: boolean;
    created_at: Date;
    last_message_at: Date;
    last_patient_message_at: Date | null;
    last_clinic_message_at: Date | null;
    /** The first message from the patient that the clinic has not answered yet. */
    waiting_since: Date | null;
    /** Whom the reply is owed by: the listing (its front desk) or doctors the patient asked for. */
    waiting_on: string[];
    care_team: CareTeamMember[];
    can_read: boolean;
    can_reply: boolean;
    unread: number;
    last_seq: number | null;
    last_side: 'patient' | 'clinic' | null;
    last_preview: string | null;
    last_taken_back: boolean | null;
    last_team_only: boolean | null;
    last_at: Date | null;
    last_mine: boolean | null;
    last_sender_name: string | null;
    last_sender_doctor: string | null;
}

interface MessageRow {
    id: string;
    seq: number;
    sender_side: 'patient' | 'clinic';
    mine: boolean;
    body: string | null;
    sender_practitioner_id: string | null;
    team_only: boolean;
    mentions: string[];
    about_practitioner_id: string | null;
    client_id: string | null;
    sender_name: string | null;
    created_at: Date;
    taken_back_at: Date | null;
    flagged_at: Date | null;
}

export const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

/** How long after sending its writer can take a message back (the database holds the same rule). */
export const TAKE_BACK_MS = 10 * 60_000;

/** Waiting on the patient this long: the clinic is offered a follow-up. */
export const FOLLOW_UP_DAYS = 3;
/** Waiting on the patient this long with no answer: "No response". */
export const NO_RESPONSE_DAYS = 7;
const DAY_MS = 86_400_000;

/**
 * How long the patient has been quiet, when the clinic wrote last and the conversation is
 * open: worked out from the messages, never stored (ADR 0021). null when the clinic owes the
 * reply, or the conversation is closed.
 */
export function quietOf(row: Pick<ThreadRow, 'status' | 'last_sender_side' | 'last_clinic_message_at'>, now = Date.now()) {
    if (row.status !== 'open' || row.last_sender_side !== 'clinic' || !row.last_clinic_message_at) return null;
    const days = Math.floor((now - new Date(row.last_clinic_message_at).getTime()) / DAY_MS);
    return { since: iso(row.last_clinic_message_at), days, followUp: days >= FOLLOW_UP_DAYS, noResponse: days >= NO_RESPONSE_DAYS };
}

/**
 * The doctor (their listing) this person writes as here: the listing itself when it is their
 * own doctor's listing; else, of the doctors at this clinic they are, one on the care team
 * now if there is one, or the first (ADR 0022: every doctor at the clinic answers).
 */
export function myDoctor(row: Pick<ThreadRow, 'provider_id' | 'care_team'>, ctx: RequestContext): string | null {
    if (ctx.doctorLinks.includes(`${row.provider_id}:${row.provider_id}`)) return row.provider_id;
    const mine = ctx.doctorLinks.filter((l) => l.startsWith(`${row.provider_id}:`)).map((l) => l.slice(row.provider_id.length + 1));
    return mine.find((d) => row.care_team.some((m) => m.doctorId === d && !m.removedAt)) ?? mine[0] ?? null;
}

/**
 * Who this person is in the conversation, worked out once: their role, the doctor (listing)
 * they write as, and whether that doctor is on the patient's care team now (`onCareTeam`; a
 * doctor's own listing counts as theirs).
 */
export function viewOf(row: Pick<ThreadRow, 'patient_user_id' | 'provider_id' | 'care_team'>, ctx: RequestContext): { role: ThreadRole; doctor: string | null; onCareTeam: boolean } {
    if (row.patient_user_id === ctx.userId) return { role: 'patient', doctor: null, onCareTeam: false };
    const doctor = myDoctor(row, ctx);
    if (doctor) {
        const onCareTeam = doctor === row.provider_id || row.care_team.some((m) => m.doctorId === doctor && !m.removedAt);
        return { role: 'doctor', doctor, onCareTeam };
    }
    return { role: ctx.providerIds.includes(row.provider_id) ? 'front_desk' : 'observer', doctor: null, onCareTeam: false };
}

export const roleIn = (row: Pick<ThreadRow, 'patient_user_id' | 'provider_id' | 'care_team'>, ctx: RequestContext): ThreadRole => viewOf(row, ctx).role;

/** The listings this person answers for in the conversation: its front desk (the listing), their own as a doctor. */
export function actsFor(row: Pick<ThreadRow, 'provider_id' | 'care_team'>, ctx: RequestContext): string[] {
    const out = new Set<string>();
    if (ctx.providerIds.includes(row.provider_id)) out.add(row.provider_id);
    const doctor = myDoctor(row, ctx);
    if (doctor) out.add(doctor);
    return [...out];
}

/**
 * Whether a reply is owed. For the clinic side that is the conversation's own flag (open,
 * the patient wrote last). For the patient it ignores how the clinic filed it: if they
 * wrote last, they are still waiting, closed or not (they aren't told).
 */
function owed(row: ThreadRow, ctx: RequestContext): boolean {
    if (roleIn(row, ctx) !== 'patient') return row.needs_response;
    return row.waiting_since !== null;
}

export function threadJson(row: ThreadRow, ctx: RequestContext) {
    const { role, doctor, onCareTeam } = viewOf(row, ctx);
    const clinicSide = role !== 'patient';
    return {
        id: row.id,
        listingId: row.provider_id,
        patient: { userId: row.patient_user_id, name: row.patient_display_name },
        // The patient isn't told how the clinic files their conversation (closed, and why):
        // to them it is always open, and writing again reopens it for the clinic.
        status: clinicSide ? row.status : 'open',
        closeReason: clinicSide ? row.close_reason : null,
        // Clinic side: the patient has been quiet since the clinic last wrote (followUp after 3
        // days, noResponse after 7). Worked out, not stored.
        quiet: clinicSide ? quietOf(row) : null,
        // Clinic side: colleagues asked by someone (a mention) who haven't written since.
        askedOf: clinicSide && row.status === 'open' ? row.asked_of.map((a) => ({ ...a, since: iso(a.since) })) : [],
        // Clinic side: a patient message here is flagged urgent.
        urgent: clinicSide && row.urgent,
        // Clinic side, while open: every reason in the summary is marked done, so closing as
        // care finished is suggested.
        careDone: clinicSide && row.status === 'open' && row.care_done,
        needsReply: owed(row, ctx),
        // Since when the patient has waited for an answer: their first message the clinic
        // has not replied to (writing again doesn't restart it). null when nothing is owed.
        waitingSince: owed(row, ctx) ? iso(row.waiting_since) : null,
        // Clinic side: whom the patient is waiting on, as listing ids (the listing itself is its front desk).
        waitingOn: clinicSide ? row.waiting_on : [],
        // The doctors on the patient's care team, in the order they were added; removedAt: taken off.
        careTeam: row.care_team.map((m) => ({ doctorId: m.doctorId, addedAt: iso(m.addedAt), removedAt: iso(m.removedAt) })),
        createdAt: iso(row.created_at),
        lastMessageAt: iso(row.last_message_at),
        lastPatientMessageAt: iso(row.last_patient_message_at),
        lastClinicMessageAt: iso(row.last_clinic_message_at),
        me: {
            role,
            canRead: row.can_read,
            canReply: row.can_reply,
            // The doctor this person writes as (their listing), or null for the front desk and the patient.
            doctorId: role === 'doctor' ? doctor : null,
            // A doctor: whether they are on the patient's care team now (their "My patients").
            onCareTeam,
        },
        unread: row.can_read ? row.unread : null,
        lastMessage: row.can_read && row.last_seq !== null
            ? {
                seq: row.last_seq, side: row.last_side, mine: row.last_mine, at: iso(row.last_at),
                preview: row.last_taken_back ? null : row.last_preview,
                takenBack: Boolean(row.last_taken_back),
                teamOnly: Boolean(row.last_team_only),
                senderDoctorId: row.last_side === 'clinic' ? row.last_sender_doctor : null,
                // Which colleague wrote it, for the clinic side only.
                senderName: clinicSide && row.last_side === 'clinic' ? row.last_sender_name : null,
            }
            : null,
    };
}

/** `clinicSide`: the person asking is on the clinic's side, so may see which colleague wrote. */
function messageJson(m: MessageRow, clinicSide: boolean) {
    // The patient sees who wrote a clinic message, never whom it asked: that is the team's business.
    const mentions = clinicSide || m.sender_side === 'patient' ? m.mentions : [];
    const takenBack = m.taken_back_at !== null;
    return {
        id: m.id,
        seq: m.seq,
        side: m.sender_side,
        mine: m.mine,
        // null once taken back: everyone sees "Message removed" in its place.
        body: takenBack ? null : m.body,
        takenBack,
        takenBackAt: iso(m.taken_back_at),
        // A note for the clinic team: never sent to the patient.
        teamOnly: m.team_only,
        // Clinic side: the doctor who wrote it (their listing), or null for the front desk. The patient sees this too.
        senderDoctorId: m.sender_side === 'clinic' ? m.sender_practitioner_id : null,
        // Who was asked: the listing itself (its front desk) or doctors on the care team.
        mentions,
        aboutDoctorId: m.about_practitioner_id,
        // The colleague's own name, for the clinic side only.
        senderName: clinicSide && m.sender_side === 'clinic' ? m.sender_name : null,
        // Only your own: lets your app match a sent message to the one it showed while sending.
        clientId: m.mine ? m.client_id : null,
        createdAt: iso(m.created_at),
        // Your own, not yet taken back: until when you can take it back.
        takeBackUntil: m.mine && !takenBack ? iso(new Date(new Date(m.created_at).getTime() + TAKE_BACK_MS)) : null,
        // Clinic side: when this patient message was flagged urgent (the patient isn't told).
        flaggedAt: clinicSide ? iso(m.flagged_at) : null,
    };
}

// The care team, in the order doctors were added, and what this person may do here.
const CARE_TEAM = `coalesce((select json_agg(json_build_object('doctorId', t.practitioner_id, 'addedAt', t.added_at, 'removedAt', t.removed_at)
                                     order by t.added_at)
                       from messaging.care_team t where t.conversation_id = c.id), '[]'::json)`;
const CAN_READ = 'messaging.reads_thread(c.id)';
const CAN_REPLY = '(c.patient_user_id = messaging.app_user() or messaging.answers_thread(c.id))';

/**
 * Everything a conversation answer needs, as this person sees it, for the conversations `pick`
 * chooses (a where clause on `messaging.conversations c`, with any order and limit; `$n`
 * parameters as the caller passes them). The rows come out as `c`, so `then` can order them.
 *
 * In one pass: the chosen conversations' messages are read once (row-level security checks
 * each message once: no team notes for the patient),
 * and waits, asks, urgent and unread are worked out from that one read, grouped by
 * conversation. (Asking those per conversation read every message several times over, which
 * made the patients list slow on a large clinic.)
 */
export function threadQuery(pick: string, then = ''): string {
    return `
    with cv as materialized (select c.* from messaging.conversations c ${pick}),
    -- The messages of those conversations this person may read, read once.
    msg as materialized (
        select m.id, m.conversation_id, m.sender_side, m.sender_user_id, m.sender_practitioner_id,
               m.created_at, m.taken_back_at, m.flagged_at, m.mentions
          from messaging.messages m where m.conversation_id in (select id from cv)),
    -- Who is on each care team now: only they can be waited on or asked (a doctor taken off isn't).
    team_now as (
        select t.conversation_id, t.practitioner_id from messaging.care_team t
         where t.conversation_id in (select id from cv) and t.removed_at is null),
    per_conv as (
        select m.conversation_id,
               -- A patient message flagged urgent and not taken back.
               bool_or(m.flagged_at is not null and m.taken_back_at is null) as flagged,
               -- The first message from the patient the clinic has not answered yet.
               min(m.created_at) filter (where m.sender_side = 'patient' and m.taken_back_at is null
                                           and m.created_at > coalesce(c.last_clinic_message_at, '-infinity'::timestamptz)) as waiting_since,
               -- Others' messages since this person's read marker.
               count(*) filter (where m.sender_user_id <> messaging.app_user()
                                  and m.created_at > coalesce(r.last_read_at, '-infinity'::timestamptz))::int as unread
          from msg m join cv c on c.id = m.conversation_id
          left join messaging.read_markers r on r.conversation_id = m.conversation_id and r.user_id = messaging.app_user()
         group by m.conversation_id),
    -- Whom the clinic owes the reply: the listings and doctors the patient named in what they
    -- wrote since the clinic last answered (a message taken back doesn't count). Named nobody:
    -- the listing (its front desk), below.
    named as (
        select m.conversation_id, array_agg(distinct x)::text[] as who
          from msg m join cv c on c.id = m.conversation_id cross join unnest(m.mentions) x
         where m.sender_side = 'patient' and m.taken_back_at is null
           and m.created_at > coalesce(c.last_clinic_message_at, '-infinity'::timestamptz)
           and (x = c.provider_id or exists (select 1 from team_now t where t.conversation_id = c.id and t.practitioner_id = x))
         group by m.conversation_id),
    -- Colleagues asked in a clinic message (a mention, in a team note or a reply) whose ask
    -- nobody has marked done (asks_done): writing in the conversation doesn't end it, as the
    -- front desk answering the patient about something else hasn't done what it was asked.
    -- Nobody asks themself (the front desk naming the front desk, a doctor naming themself).
    asks as (
        select a.conversation_id,
               json_agg(json_build_object('listingId', a.l, 'since', a.since, 'byDoctorId', a.by_doctor, 'byMe', a.by_me)) as asked_of
          from (select m.conversation_id, x as l, min(m.created_at) as since,
                       (array_agg(m.sender_practitioner_id order by m.created_at))[1] as by_doctor,
                       bool_or(m.sender_user_id = messaging.app_user()) as by_me
                  from msg m join cv c on c.id = m.conversation_id cross join unnest(m.mentions) x
                 where m.sender_side = 'clinic' and m.taken_back_at is null
                   and not (x = c.provider_id and m.sender_practitioner_id is null) and x is distinct from m.sender_practitioner_id
                   and (x = c.provider_id or exists (select 1 from team_now t where t.conversation_id = c.id and t.practitioner_id = x))
                   and not exists (select 1 from messaging.asks_done d where d.message_id = m.id and d.listing_id = x)
                 group by m.conversation_id, x) a
         group by a.conversation_id)
    select c.id, c.provider_id, c.patient_user_id, c.patient_display_name,
           c.status, c.close_reason, c.needs_response, c.created_at, c.last_message_at,
           c.last_patient_message_at, c.last_clinic_message_at, c.last_sender_side,
           coalesce(asks.asked_of, '[]'::json) as asked_of,
           -- Care looks finished: a reason in the summary was marked done (ended) and none is current.
           (exists (select 1 from messaging.patient_summaries s join messaging.summary_entries e on e.summary_id = s.id
                     where s.provider_id = c.provider_id and s.patient_user_id = c.patient_user_id
                       and e.section = 'reason' and e.kind = 'ended'
                       and not exists (select 1 from messaging.summary_entries r where r.replaces_id = e.id))
            and not exists (select 1 from messaging.patient_summaries s join messaging.summary_entries e on e.summary_id = s.id
                             where s.provider_id = c.provider_id and s.patient_user_id = c.patient_user_id
                               and e.section = 'reason' and e.kind = 'entry'
                               and not exists (select 1 from messaging.summary_entries r where r.replaces_id = e.id))) as care_done,
           -- Urgent while open: closing the conversation settles it.
           (c.status = 'open' and coalesce(pc.flagged, false)) as urgent,
           pc.waiting_since,
           (case when c.needs_response then coalesce(named.who, array[c.provider_id::text]) else '{}'::text[] end) as waiting_on,
           ${CARE_TEAM} as care_team,
           ${CAN_READ} as can_read,
           ${CAN_REPLY} as can_reply,
           coalesce(pc.unread, 0) as unread,
           lm.seq as last_seq, lm.sender_side as last_side, left(lm.body, 140) as last_preview,
           lm.taken_back_at is not null as last_taken_back, lm.team_only as last_team_only,
           lm.created_at as last_at, lm.sender_user_id = messaging.app_user() as last_mine,
           lm.sender_name as last_sender_name, lm.sender_practitioner_id as last_sender_doctor
      from cv c
      left join per_conv pc on pc.conversation_id = c.id
      left join named on named.conversation_id = c.id
      left join asks on asks.conversation_id = c.id
      left join lateral (
          select m.seq, m.sender_side, m.body, m.created_at, m.sender_user_id, m.sender_name,
                 m.sender_practitioner_id, m.team_only, m.taken_back_at
            from messaging.messages m
           where m.conversation_id = c.id
           order by m.seq desc limit 1
      ) lm on true
    ${then}`;
}

const MESSAGE_SELECT = `
    select m.id, m.seq, m.sender_side, m.sender_user_id = messaging.app_user() as mine, m.body,
           m.sender_practitioner_id, m.team_only, m.mentions::text[] as mentions,
           m.about_practitioner_id, m.client_id, m.sender_name, m.created_at, m.taken_back_at, m.flagged_at
      from messaging.messages m`;

/** What a change needs to know before it is made: whose conversation, the care team, what this person may do. */
export type ThreadPlace = Pick<ThreadRow, 'id' | 'provider_id' | 'patient_user_id' | 'care_team' | 'can_read' | 'can_reply'>;

/**
 * The light read a change starts with (404 if this person can't see the conversation). The
 * full one (loadThread: waits, asks, unread, the last message) is run once, after the change,
 * for the answer.
 */
export async function loadPlace(tx: Tx, id: string): Promise<ThreadPlace> {
    const row = (await tx.query<ThreadPlace>(
        `select c.id, c.provider_id, c.patient_user_id, ${CARE_TEAM} as care_team, ${CAN_READ} as can_read, ${CAN_REPLY} as can_reply
           from messaging.conversations c where c.id = $1`, [id],
    )).rows[0];
    if (!row) throw notFound();
    return row;
}

export async function loadThread(tx: Tx, id: string) {
    const row = (await tx.query<ThreadRow>(threadQuery('where c.id = $1'), [id])).rows[0];
    if (!row) throw notFound();
    return row;
}

// ---------------------------------------------------------------- list

export const THREAD_VIEWS = ['all', 'needs_reply', 'closed'] as const;
export type ThreadView = (typeof THREAD_VIEWS)[number];

/** The listing id `w` (text) is this person: the front desk of a listing they run, or them as a doctor here. */
const IS_ME = (w: string) => `(messaging.is_team(${w}::uuid) or messaging.is_linked_doctor(c.provider_id, ${w}::uuid))`;

/**
 * "My patients" (ADR 0022): every doctor at a clinic reads every patient there, so a doctor's
 * own list is the patients whose care team they are on now. The front desk's own clinic, a
 * doctor's own listing and a patient's own conversations are always theirs.
 */
export const MINE = `(c.patient_user_id = messaging.app_user() or messaging.is_team(c.provider_id)
            or messaging.is_linked_doctor(c.provider_id, c.provider_id)
            or exists (select 1 from messaging.care_team t
                        where t.conversation_id = c.id and t.removed_at is null
                          and messaging.is_linked_doctor(c.provider_id, t.practitioner_id)))`;

// Which conversations each view looks at, chosen before anything is worked out.
const VIEW_PICK: Record<ThreadView, string> = {
    // Open conversations; a patient sees all of theirs (to them a conversation is always open).
    all: `(c.status = 'open' or c.patient_user_id = messaging.app_user())`,
    // Needs reply looks only at open conversations this person answers for the clinic...
    needs_reply: `c.status = 'open' and messaging.answers_thread(c.id)`,
    // What the clinic closed; a patient's own conversations are never in it.
    closed: `c.status = 'closed' and c.patient_user_id <> messaging.app_user()`,
};

// ...and keeps those waiting on this person: the patient wrote last and asked for them (or for
// nobody: the front desk), or a colleague asked them and nobody marked it done.
const NEEDS_ME = `((c.needs_response and exists (select 1 from unnest(c.waiting_on) w where ${IS_ME('w')}))
                   or exists (select 1 from json_array_elements(c.asked_of) a where ${IS_ME("(a->>'listingId')")}))`;

export async function listThreads(
    tx: Tx, ctx: RequestContext, requestId: string,
    q: { view: ThreadView; listingId: string | null; before: string | null; limit: number; search: string | null; mine: boolean },
) {
    const pick = `where ${q.search ? 'true' : VIEW_PICK[q.view]}
            and messaging.reads_thread(c.id)
            ${q.mine ? `and ${MINE}` : ''}
            -- A search looks through every status, closed included, by the patient's name,
            -- whatever the accents or case.
            and ($4::text is null or ${foldedSql('c.patient_display_name')} like '%' || $4 || '%')
            and ($1::uuid is null or c.provider_id = $1)
            and ($2::timestamptz is null or c.last_message_at < $2)`;
    const order = 'order by c.last_message_at desc, c.id desc';
    // Needs reply depends on what is worked out (waits, asks), so it filters after; the other
    // views take their page first and work out only that.
    const sql = q.view === 'needs_reply' && !q.search
        ? `select * from (${threadQuery(pick)}) c where ${NEEDS_ME} ${order} limit $3`
        : threadQuery(`${pick} ${order} limit $3`, order);
    const rows = (await tx.query<ThreadRow>(sql,
        [q.listingId, q.before, q.limit + 1, q.search ? likeText(fold(q.search)) : null],
    )).rows;
    const page = rows.slice(0, q.limit);
    await audit(tx, ctx, requestId, 'conversation.list', { providerId: q.listingId });
    // Each one shown, under its patient (not your own, as the patient: that is yours).
    await auditList(tx, requestId, page.filter((r) => r.patient_user_id !== ctx.userId).map((r) => r.id));
    // Patients here with an appointment request the clinic hasn't answered (ADR 0025). Row-level security
    // gives only those of clinics this person answers for; their own, as a patient, isn't for them to answer.
    const asks = new Set(page.length ? (await tx.query<{ pair: string }>(
        `select distinct v.provider_id || ':' || v.patient_user_id as pair
           from messaging.appointments v
          where v.status = 'requested' and v.provider_id = any ($1::uuid[]) and v.patient_user_id = any ($2::uuid[]) and v.patient_user_id <> messaging.app_user()
            and ${TIME_AHEAD}`,
        [[...new Set(page.map((r) => r.provider_id))], [...new Set(page.map((r) => r.patient_user_id))]],
    )).rows.map((r) => r.pair) : []);
    return {
        threads: page.map((r) => ({ ...threadJson(r, ctx), appointmentToAnswer: asks.has(`${r.provider_id}:${r.patient_user_id}`) })),
        nextBefore: rows.length > q.limit ? iso(page[page.length - 1]!.last_message_at) : null,
    };
}

// ---------------------------------------------------------------- unread

/**
 * How much is waiting for this person, for the badge on the site menu: the conversations
 * of theirs (MINE: for a doctor, the patients they are on, not every patient at the clinic)
 * that hold something unread from someone else. Counts only; asked every little while, so it
 * is not audited.
 */
export async function unreadCount(tx: Tx) {
    // Whether each conversation holds anything unread, not how much: the first one found is enough.
    const row = (await tx.query<{ threads: number }>(
        `select count(*)::int as threads
           from messaging.conversations c
           left join messaging.read_markers r on r.conversation_id = c.id and r.user_id = messaging.app_user()
          where messaging.reads_thread(c.id) and ${MINE}
            and exists (select 1 from messaging.messages m
                         where m.conversation_id = c.id and m.sender_user_id <> messaging.app_user()
                           and m.created_at > coalesce(r.last_read_at, '-infinity'::timestamptz))`,
    )).rows[0];
    return { threads: row?.threads ?? 0 };
}

// ---------------------------------------------------------------- open one

/**
 * The conversation's history, oldest first, as this person may see it (the patient never sees
 * closing, flags or asks). `afterId`: only the events newer than that one, for a screen that has
 * the rest, plus the last few seconds again: two colleagues acting at once can save out of order,
 * and the screen would otherwise skip the one that saved late. Each event carries its `id`, so
 * the screen drops what it already has.
 */
/** How far back "after" also looks, so a message or event that committed late is not missed. */
const POLL_OVERLAP = '10 seconds';

export async function loadEvents(tx: Tx, ctx: RequestContext, row: Pick<ThreadRow, 'id' | 'patient_user_id' | 'provider_id' | 'care_team'>, afterId: number | null = null) {
    const hidden = roleIn(row, ctx) === 'patient' ? ['closed', 'reopened', 'flagged', 'unflagged', 'ask_done'] : [];
    const events = (await tx.query<{ id: number; kind: string; at: Date; by_me: boolean; practitioner_id: string | null; by_doctor: boolean; reason: string | null; message_id: string | null }>(
        `select id, kind, at, actor_user_id = messaging.app_user() as by_me, practitioner_id, by_doctor, reason, message_id
           from messaging.conversation_events
          where conversation_id = $1 and kind <> all($2::text[])
            and ($3::bigint is null or id > $3 or at > now() - interval '${POLL_OVERLAP}')
          order by id`,
        [row.id, hidden, afterId],
    )).rows;
    return events.map((e) => ({
        id: e.id, kind: e.kind, at: iso(e.at), byMe: e.by_me, doctorId: e.practitioner_id,
        // "disconnected": the doctor stepped off themself, rather than being taken off.
        ...(e.kind === 'disconnected' ? { byDoctor: e.by_doctor } : {}),
        // "closed": why. "flagged", "unflagged": which message.
        ...(e.kind === 'closed' ? { reason: e.reason } : {}),
        ...(e.message_id ? { messageId: e.message_id } : {}),
    }));
}

export async function openThread(
    tx: Tx, ctx: RequestContext, requestId: string, id: string,
    q: { beforeSeq: number | null; limit: number },
) {
    const row = await loadThread(tx, id);
    const events = await loadEvents(tx, ctx, row);
    const rows = (await tx.query<MessageRow>(
        `${MESSAGE_SELECT}
          where m.conversation_id = $1 and ($2::bigint is null or m.seq < $2)
          order by m.seq desc limit $3`,
        [id, q.beforeSeq, q.limit + 1],
    )).rows;
    const hasMore = rows.length > q.limit;
    const messages = rows.slice(0, q.limit).reverse();
    await audit(tx, ctx, requestId, 'conversation.open', { conversationId: id, providerId: row.provider_id });
    const clinicSide = roleIn(row, ctx) !== 'patient';
    return {
        thread: threadJson(row, ctx),
        events,
        messages: messages.map((m) => messageJson(m, clinicSide)),
        hasMore,
    };
}

/** The conversation open in a tab, for its live connection (live.ts); null when it isn't there for this person. */
export async function openFor(tx: Tx, ctx: RequestContext, id: string): Promise<Open | null> {
    const row = await loadThread(tx, id).catch((err: unknown) => { if (err instanceof HttpError && err.status === 404) return null; throw err; });
    if (!row?.can_read) return null;
    const patient = roleIn(row, ctx) === 'patient';
    return { thread: id, user: ctx.userId, side: patient ? 'patient' : 'clinic', actsFor: patient ? [] : actsFor(row, ctx) };
}

// ---------------------------------------------------------------- poll

export async function messagesSince(tx: Tx, ctx: RequestContext, requestId: string, id: string, after: number, eventsAfter: number | null = null) {
    const row = await loadThread(tx, id);
    if (!row.can_read) throw forbidden('cannot_read');
    // Asking for new messages is what an open conversation does: this person is looking at it.
    const clinicSide = roleIn(row, ctx) !== 'patient';
    await noteSeen(tx, id, clinicSide ? actsFor(row, ctx) : []);
    const rows = (await tx.query<MessageRow>(
        `${MESSAGE_SELECT}
          where m.conversation_id = $1
            and (m.seq > $2 or m.created_at > now() - interval '${POLL_OVERLAP}'
                 -- Taken back lately: an open screen replaces it with "Message removed".
                 or m.taken_back_at > now() - interval '${TAKE_BACK_MS / 60_000} minutes'
                 -- Flagged or cleared lately: an open screen shows the change.
                 or m.id in (select e.message_id from messaging.conversation_events e
                              where e.conversation_id = $1 and e.kind in ('flagged', 'unflagged')
                                and e.at > now() - interval '${TAKE_BACK_MS / 60_000} minutes'))
          order by m.seq limit 200`,
        [id, after],
    )).rows;
    // New messages are always recorded. An answer that only repeats what an open screen has
    // (the last seconds, a recent take-back or flag) is still a read, whatever `after` said, so
    // it is recorded too, at most once in 10 minutes; polls that bring nothing write nothing.
    if (rows.some((m) => m.seq > after)) {
        await audit(tx, ctx, requestId, 'conversation.open', { conversationId: id, providerId: row.provider_id });
    } else if (rows.length > 0) {
        await auditList(tx, requestId, [id], 'conversation.open');
    }
    return {
        thread: threadJson(row, ctx),
        messages: rows.map((m) => messageJson(m, clinicSide)),
        // What happened since the screen's last event (?eventsAfter=), so a doctor added or taken
        // off by someone else shows on an open screen; the whole history without it.
        events: await loadEvents(tx, ctx, row, eventsAfter),
        // Colleagues typing a reply right now, by name (null: no name on their account). For
        // the clinic side only: the patient is never told who is typing, or that anyone is.
        typing: clinicSide ? (await typingOthers(tx, id)).map((name) => ({ name })) : [],
    };
}

/** Someone who answers this conversation for the clinic is typing in it. 403 for anyone else (the patient included). */
export async function noteTyping(tx: Tx, ctx: RequestContext, id: string) {
    const row = await loadThread(tx, id);
    if (roleIn(row, ctx) === 'patient' || !row.can_reply) throw forbidden('clinic_only');
    await noteTypingHere(tx, id, ctx.name);
    return { ok: true };
}

// ---------------------------------------------------------------- send

export interface SendInput {
    body: string;
    clientId: string;
    aboutDoctorId: string | null;
    /** Clinic side only: a note for the team, never shown to the patient. */
    teamOnly: boolean;
    /** Listing ids asked for: the listing itself (its front desk) or doctors on the care team. */
    mentions: string[];
}

/** What the server needs to alert the right people after a message is stored. */
export interface Sent {
    duplicate: boolean;
    side: 'patient' | 'clinic';
    teamOnly: boolean;
    mentions: string[];
    listingId: string;
    /** The listings the writer answers for (not alerted about their own message). */
    writerActsFor: string[];
}

/** Insert one message as this person, on the side they are on. A repeat of the same clientId returns the first. */
async function insertMessage(tx: Tx, ctx: RequestContext, thread: ThreadPlace, input: SendInput) {
    const side = thread.patient_user_id === ctx.userId ? 'patient' : 'clinic';
    if (input.aboutDoctorId && side !== 'patient') throw invalid('aboutDoctorId');
    if (input.teamOnly && side !== 'clinic') throw invalid('teamOnly');
    // A patient writes only while their agreement to the privacy notice stands (the database
    // refuses it too). The clinic side needs none to answer.
    if (side === 'patient') await requireConsent(tx);
    if (side === 'clinic' && !thread.can_reply) throw forbidden('cannot_write');
    if (input.mentions.length > 0) {
        const ok = (await tx.query<{ ok: boolean }>('select messaging.valid_mentions($1, $2::uuid[]) as ok', [thread.id, input.mentions])).rows[0]?.ok;
        if (!ok) throw invalid('mentions');
    }
    // A doctor writes under their own name; the clinic's team (owner, front desk) as the front desk.
    const doctor = side === 'clinic' ? myDoctor(thread, ctx) : null;
    let inserted: MessageRow | undefined;
    try {
        inserted = (await tx.query<MessageRow>(
            `insert into messaging.messages
                 (conversation_id, sender_user_id, sender_side, body, about_practitioner_id, client_id, sender_name,
                  sender_practitioner_id, team_only, mentions)
             values ($1, messaging.app_user(), $2, $3, $4, $5, $6, $7, $8, $9::uuid[])
             on conflict (sender_user_id, client_id) do nothing
             returning id, seq, sender_side, true as mine, body, sender_practitioner_id, team_only, mentions::text[] as mentions,
                       about_practitioner_id, client_id, sender_name, created_at, taken_back_at`,
            // Only the clinic side's name is kept: colleagues see who wrote; a patient's needs no copy.
            [thread.id, side, input.body, input.aboutDoctorId, input.clientId, side === 'clinic' ? ctx.name : null,
                doctor, input.teamOnly, input.mentions],
        )).rows[0];
    } catch (err) {
        if (isRefusal(err)) throw forbidden('cannot_write');
        throw err;
    }
    if (inserted) {
        // Where to tell the patient that the clinic answered: their account's e-mail, kept current.
        if (side === 'patient' && ctx.email) await tx.query('select messaging.remember_patient_email($1)', [ctx.email]);
        // Whoever writes in a conversation has it open: everything up to their own message is
        // read, and any alert that was asking them to open it is cleared (the marker's trigger).
        await tx.query(
            `insert into messaging.read_markers (conversation_id, user_id, last_read_at) values ($1, messaging.app_user(), $2)
             on conflict (conversation_id, user_id) do update set last_read_at = greatest(messaging.read_markers.last_read_at, excluded.last_read_at)`,
            [thread.id, inserted.created_at],
        );
        return { message: inserted, duplicate: false };
    }

    // Already stored: this is a retry. It must be the same conversation, or the app reused an id.
    const earlier = (await tx.query<MessageRow & { conversation_id: string }>(
        `${MESSAGE_SELECT.replace('select m.id', 'select m.conversation_id, m.id')}
          where m.sender_user_id = messaging.app_user() and m.client_id = $1`,
        [input.clientId],
    )).rows[0];
    if (!earlier || earlier.conversation_id !== thread.id) throw new HttpError(409, 'client_id_reused');
    return { message: earlier, duplicate: true };
}

function sent(thread: ThreadPlace, ctx: RequestContext, message: MessageRow, duplicate: boolean): Sent {
    return {
        duplicate,
        side: message.sender_side,
        teamOnly: message.team_only,
        mentions: message.mentions,
        listingId: thread.provider_id,
        writerActsFor: message.sender_side === 'clinic' ? actsFor(thread, ctx) : [],
    };
}

export async function sendMessage(tx: Tx, ctx: RequestContext, requestId: string, id: string, input: SendInput) {
    const thread = await loadPlace(tx, id);
    const { message, duplicate } = await insertMessage(tx, ctx, thread, input);
    // With the message, so colleagues told of it no longer see them typing.
    await stoppedTyping(tx, id);
    if (!duplicate) await audit(tx, ctx, requestId, 'message.create', { conversationId: id, messageId: message.id, providerId: thread.provider_id });
    return {
        sent: sent(thread, ctx, message, duplicate),
        body: { message: messageJson(message, roleIn(thread, ctx) !== 'patient'), thread: threadJson(await loadThread(tx, id), ctx) },
    };
}

// ---------------------------------------------------------------- take back

/**
 * The writer takes their own message back, within 10 minutes. Everyone then sees that a
 * message was removed; its text is kept out of reach of the API (ADR 0020). 404 for a
 * message that isn't this person's; 409 once the 10 minutes are over.
 */
export async function takeBack(tx: Tx, ctx: RequestContext, requestId: string, messageId: string) {
    const msg = (await tx.query<{ conversation_id: string }>(
        'select conversation_id from messaging.messages where id = $1 and sender_user_id = messaging.app_user()', [messageId],
    )).rows[0];
    if (!msg) throw notFound();
    try {
        await tx.query('select messaging.take_back_message($1)', [messageId]);
    } catch (err) {
        if ((err as { code?: unknown })?.code === '22023') throw new HttpError(409, 'too_late');
        // The clinic has already written it into the patient's summary.
        if ((err as { code?: unknown })?.code === '55000') throw new HttpError(409, 'in_summary');
        if (isRefusal(err)) throw notFound();
        throw err;
    }
    const thread = await loadThread(tx, msg.conversation_id);
    await audit(tx, ctx, requestId, 'message.take_back', { conversationId: msg.conversation_id, messageId, providerId: thread.provider_id });
    const row = (await tx.query<MessageRow>(`${MESSAGE_SELECT} where m.id = $1`, [messageId])).rows[0]!;
    return { message: messageJson(row, roleIn(thread, ctx) !== 'patient'), thread: threadJson(thread, ctx) };
}

// ---------------------------------------------------------------- start (patient)

export async function startThread(
    tx: Tx, ctx: RequestContext, requestId: string,
    input: SendInput & { listingId: string; displayName: string },
) {
    await requireConsent(tx);
    const created = (await tx.query<{ id: string }>(
        `insert into messaging.conversations (provider_id, patient_user_id, patient_display_name, opened_by)
         values ($1, messaging.app_user(), $2, messaging.app_user())
         on conflict on constraint conversations_one_each do nothing
         returning id`,
        [input.listingId, input.displayName],
    )).rows[0];
    const id = created?.id ?? (await tx.query<{ id: string }>(
        'select id from messaging.conversations where provider_id = $1 and patient_user_id = messaging.app_user()',
        [input.listingId],
    )).rows[0]?.id;
    if (!id) throw new HttpError(500, 'thread_not_created');
    if (created) await audit(tx, ctx, requestId, 'conversation.create', { conversationId: id, providerId: input.listingId });

    const thread = await loadPlace(tx, id);
    const { message, duplicate } = await insertMessage(tx, ctx, thread, input);
    if (!duplicate) await audit(tx, ctx, requestId, 'message.create', { conversationId: id, messageId: message.id, providerId: input.listingId });
    return {
        created: Boolean(created),
        sent: sent(thread, ctx, message, duplicate),
        body: { created: Boolean(created), thread: threadJson(await loadThread(tx, id), ctx), message: messageJson(message, false) },
    };
}

// ---------------------------------------------------------------- read marker

export async function markRead(tx: Tx, ctx: RequestContext, requestId: string, id: string) {
    const row = await loadPlace(tx, id);
    if (!row.can_read) throw forbidden('cannot_read');
    // Everything so far is read; a marker never moves back.
    await tx.query(
        `insert into messaging.read_markers (conversation_id, user_id, last_read_at)
         select $1, messaging.app_user(), coalesce((select max(m.created_at) from messaging.messages m where m.conversation_id = $1), now())
         on conflict (conversation_id, user_id)
         do update set last_read_at = greatest(messaging.read_markers.last_read_at, excluded.last_read_at)`,
        [id],
    );
    await audit(tx, ctx, requestId, 'conversation.mark_read', { conversationId: id, providerId: row.provider_id });
    return { thread: threadJson(await loadThread(tx, id), ctx) };
}

// ---------------------------------------------------------------- care team and status

/** The clinic a visible conversation belongs to; 404 if this person can't see it. */
export async function threadPlace(tx: Tx, id: string) {
    const row = await loadPlace(tx, id);
    return { clinicId: row.provider_id, patientUserId: row.patient_user_id };
}

/**
 * Add a doctor to the patient's care team: the clinic team, or a doctor already on it. The
 * caller has already checked in Supabase that the doctor works at the clinic. Adding a
 * doctor who was taken off brings them back; adding twice is harmless.
 */
export async function addDoctor(tx: Tx, ctx: RequestContext, requestId: string, id: string, doctorId: string) {
    const place = await loadPlace(tx, id);
    let result: 'added' | 'readded' | 'already' | undefined;
    try {
        result = (await tx.query<{ r: 'added' | 'readded' | 'already' }>('select messaging.add_doctor($1, $2) as r', [id, doctorId])).rows[0]?.r;
    } catch (err) {
        if (isRefusal(err)) throw forbidden('cannot_connect');
        throw err;
    }
    if (!result) throw new HttpError(500, 'connect_failed');
    if (result !== 'already') await audit(tx, ctx, requestId, 'conversation.connect_doctor', { conversationId: id, providerId: place.provider_id });
    return { result, thread: threadJson(await loadThread(tx, id), ctx) };
}

/** Take a doctor off the patient's care team: the clinic team, or the doctor stepping off. */
export async function removeDoctor(tx: Tx, ctx: RequestContext, requestId: string, id: string, doctorId: string) {
    const row = await loadPlace(tx, id);
    try {
        await tx.query('select messaging.remove_doctor($1, $2)', [id, doctorId]);
    } catch (err) {
        if (isRefusal(err)) throw forbidden('cannot_disconnect');
        throw err;
    }
    await audit(tx, ctx, requestId, 'conversation.disconnect_doctor', { conversationId: id, providerId: row.provider_id });
    return { thread: threadJson(await loadThread(tx, id), ctx) };
}

export const STATUSES = ['open', 'closed'] as const;
export const CLOSE_REASONS = ['finished', 'not_a_fit'] as const;

/** Close (with a reason: care finished, not a good fit) or reopen: whoever answers the conversation for the clinic. */
export async function setStatus(
    tx: Tx, ctx: RequestContext, requestId: string, id: string,
    status: (typeof STATUSES)[number], reason: (typeof CLOSE_REASONS)[number] | null,
) {
    const row = await loadPlace(tx, id);
    if ((status === 'closed') !== (reason !== null)) throw invalid('reason');
    try {
        await tx.query('select messaging.set_conversation_status($1, $2, $3)', [id, status, reason]);
    } catch (err) {
        if (isRefusal(err)) throw forbidden('cannot_change_status');
        throw err;
    }
    await audit(tx, ctx, requestId, 'conversation.set_status', { conversationId: id, providerId: row.provider_id });
    return { thread: threadJson(await loadThread(tx, id), ctx) };
}

// ---------------------------------------------------------------- urgent flags

/**
 * Flag a patient's message as urgent, or clear the flag: whoever answers the conversation for
 * the clinic. `changed` is false when it already stood that way (no second alert). 404 for a
 * message this person can't see; 403 for one they may not flag (the patient, a doctor taken
 * off, a clinic message, one taken back).
 */
export async function flagMessage(tx: Tx, ctx: RequestContext, requestId: string, messageId: string, urgent: boolean) {
    const msg = (await tx.query<{ conversation_id: string }>('select conversation_id from messaging.messages where id = $1', [messageId])).rows[0];
    if (!msg) throw notFound();
    let changed = false;
    try {
        changed = Boolean((await tx.query<{ r: boolean }>('select messaging.flag_message($1, $2) as r', [messageId, urgent])).rows[0]?.r);
    } catch (err) {
        if (isRefusal(err)) throw forbidden('cannot_flag');
        throw err;
    }
    const thread = await loadThread(tx, msg.conversation_id);
    if (changed) await audit(tx, ctx, requestId, 'message.flag', { conversationId: msg.conversation_id, messageId, providerId: thread.provider_id });
    const row = (await tx.query<MessageRow>(`${MESSAGE_SELECT} where m.id = $1`, [messageId])).rows[0]!;
    return { changed, conversationId: msg.conversation_id, listingId: thread.provider_id, body: { message: messageJson(row, true), thread: threadJson(thread, ctx) } };
}

/**
 * The urgent matter is handled: clear every urgent flag on the patient's messages in this
 * conversation at once, each as clearing it alone would (its history line, its audit record).
 * Whoever answers the conversation for the clinic. `cleared` lists the messages it cleared,
 * empty when none was flagged. 403 for anyone else who reads it (the patient); 404 for a
 * conversation this person can't see.
 */
export async function resolveUrgent(tx: Tx, ctx: RequestContext, requestId: string, id: string) {
    const place = await loadPlace(tx, id);
    if (!place.can_read) throw notFound();
    if (!(await tx.query<{ r: boolean }>('select messaging.answers_thread($1) as r', [id])).rows[0]?.r) throw forbidden('cannot_flag');
    const flagged = (await tx.query<{ id: string }>(
        `select m.id from messaging.messages m
          where m.conversation_id = $1 and m.sender_side = 'patient' and m.flagged_at is not null and m.taken_back_at is null
          order by m.seq`, [id],
    )).rows.map((m) => m.id);
    const cleared: string[] = [];
    for (const messageId of flagged) {
        try {
            if ((await tx.query<{ r: boolean }>('select messaging.flag_message($1, false) as r', [messageId])).rows[0]?.r) cleared.push(messageId);
        } catch (err) {
            if (isRefusal(err)) throw forbidden('cannot_flag');
            throw err;
        }
        await audit(tx, ctx, requestId, 'message.flag', { conversationId: id, messageId, providerId: place.provider_id });
    }
    return { cleared, thread: threadJson(await loadThread(tx, id), ctx) };
}

// ---------------------------------------------------------------- asks marked done

/**
 * Mark done what was asked of a colleague here (`listingId`: the listing for its front desk, or
 * a doctor's): the person asked, or whoever asked. Ends every open ask of them in this
 * conversation; replies don't. 403 for someone else; 404 for a conversation they can't see.
 */
export async function markAsksDone(tx: Tx, ctx: RequestContext, requestId: string, id: string, listingId: string) {
    const row = await loadPlace(tx, id);
    let n = 0;
    try {
        n = (await tx.query<{ n: number }>('select messaging.mark_asks_done($1, $2) as n', [id, listingId])).rows[0]?.n ?? 0;
    } catch (err) {
        if (isRefusal(err)) throw forbidden('cannot_mark_done');
        throw err;
    }
    if (n > 0) await audit(tx, ctx, requestId, 'conversation.ask_done', { conversationId: id, providerId: row.provider_id });
    return { done: n, thread: threadJson(await loadThread(tx, id), ctx) };
}
