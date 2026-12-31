// The clinic side's view of its patients: where one patient stands, one patient's overview
// with activity (who and when, never what was said), and the patients list. One
// conversation per patient and listing (ADR 0020). Row-level security decides what each
// person sees: the clinic team and every doctor at the clinic see every patient (ADR 0022);
// a doctor's "My patients" are those whose care team they are on.
import type { RequestContext } from './context.js';
import { audit, auditList } from './audit.js';
import type { Tx } from './db.js';
import { forbidden, notFound } from './errors.js';
import { fold } from './name-search.js';
import { iso, loadEvents, quietOf, threadJson, threadQuery, viewOf, type ThreadRow } from './threads.js';

/** Where a patient stands, in words a front desk would use. */
export type Stage =
    | 'closed'
    | 'awaiting_first_reply' | 'waiting_on_clinic' | 'waiting_on_doctor' | 'waiting_on_patient' | 'no_response';

/**
 * Where one patient stands with the clinic, as a single line: what is owed, by whom, since
 * when. `reason`: why it was closed. `followUp`: waiting on the patient long enough to follow up.
 */
export interface Standing { stage: Stage; doctorId: string | null; since: Date | null; reason?: string | null; followUp?: boolean }

type StandingRow = Pick<ThreadRow,
    'provider_id' | 'status' | 'close_reason' | 'needs_response' | 'waiting_on' | 'waiting_since' | 'last_clinic_message_at'
    | 'last_patient_message_at' | 'last_sender_side' | 'created_at'>;

/**
 * Where the patient stands. When the patient asked for a doctor, the reply is owed by that
 * doctor; otherwise by the front desk.
 */
export function standingOf(row: StandingRow, isMine: (listingId: string) => boolean = () => false): Standing {
    if (row.status === 'closed') return { stage: 'closed', doctorId: null, since: null, reason: row.close_reason };
    if (row.needs_response) {
        const since = row.waiting_since ?? row.last_patient_message_at ?? row.created_at;
        // Waited on by several (the front desk and a doctor): the person looking sees their own
        // part first, as the inbox does ("Needs reply" there, the same here).
        const mine = row.waiting_on.find(isMine);
        const doctor = mine !== undefined ? (mine === row.provider_id ? null : mine) : row.waiting_on.find((w) => w !== row.provider_id) ?? null;
        if (doctor) return { stage: 'waiting_on_doctor', doctorId: doctor, since };
        return { stage: row.last_clinic_message_at ? 'waiting_on_clinic' : 'awaiting_first_reply', doctorId: null, since };
    }
    // The clinic wrote last: waiting on the patient, and after 7 days with no answer "No response".
    const quiet = quietOf(row);
    if (quiet?.noResponse) return { stage: 'no_response', doctorId: null, since: row.last_clinic_message_at };
    return { stage: 'waiting_on_patient', doctorId: null, since: row.last_clinic_message_at, followUp: Boolean(quiet?.followUp) };
}

function standingJson(s: Standing) {
    return {
        stage: s.stage, doctorId: s.doctorId, since: iso(s.since),
        ...(s.stage === 'closed' ? { reason: s.reason ?? null } : {}),
        ...(s.stage === 'waiting_on_patient' ? { followUp: Boolean(s.followUp) } : {}),
    };
}

/** This listing id is the person asking: the front desk of a listing they run, or them as a doctor here. */
const isMe = (row: ThreadRow, ctx: RequestContext, w: string) => ctx.providerIds.includes(w) || ctx.doctorLinks.includes(`${row.provider_id}:${w}`);

/** A colleague's ask of this person still open (the earliest): who asked (a doctor, or null for the front desk) and since when. */
function askedMe(row: ThreadRow, ctx: RequestContext) {
    if (row.status !== 'open') return null;
    const mine = row.asked_of.filter((a) => isMe(row, ctx, a.listingId)).sort((a, b) => a.since.localeCompare(b.since))[0];
    return mine ? { since: iso(mine.since), byDoctorId: mine.byDoctorId } : null;
}

/**
 * Whether something here waits on this person: the patient (on the front desk if they are its
 * team, or on them as a doctor), or a colleague who asked them and hasn't heard back.
 */
function waitingOnMe(row: ThreadRow, ctx: RequestContext): boolean {
    if (row.status !== 'open') return false;
    return (row.needs_response && row.waiting_on.some((w) => isMe(row, ctx, w))) || askedMe(row, ctx) !== null;
}

/**
 * One patient at one listing: the conversation as this person sees it (its last message
 * included, which they can read in the conversation anyway), the care team and
 * whom the patient waits on, where things stand, and the activity (who did what and when,
 * never what was said). 404 if this person doesn't see the patient there.
 */
export async function patientOverview(tx: Tx, ctx: RequestContext, requestId: string, listingId: string, patientUserId: string) {
    // The clinic side's view of a patient (stages, activity, closing): never for the patient
    // themselves, even one who works at the clinic (they are only the patient there).
    if (patientUserId === ctx.userId) throw notFound();
    const row = (await tx.query<ThreadRow>(
        threadQuery('where c.provider_id = $1 and c.patient_user_id = $2'), [listingId, patientUserId],
    )).rows[0];
    if (!row) throw notFound();
    const events = await loadEvents(tx, ctx, row);
    // The first message, and the doctor's page it came from.
    const first = (await tx.query<{ created_at: Date; about_practitioner_id: string | null }>(
        'select created_at, about_practitioner_id from messaging.messages where conversation_id = $1 order by seq limit 1', [row.id],
    )).rows[0];
    const saved = (await tx.query<{ at: Date; sections: string[]; by_me: boolean; author_role: string }>(
        `select date_trunc('minute', e.created_at) as at, array_agg(distinct e.section order by e.section) as sections,
                e.author_user_id = messaging.app_user() as by_me, e.author_role
           from messaging.summary_entries e
           join messaging.patient_summaries s on s.id = e.summary_id
          where s.provider_id = $1 and s.patient_user_id = $2
          group by 1, 3, 4`,
        [listingId, patientUserId],
    )).rows;
    const thread = threadJson(row, ctx);
    await audit(tx, ctx, requestId, 'conversation.overview', { providerId: listingId, patientUserId });
    return {
        listingId,
        patient: { userId: patientUserId, name: row.patient_display_name },
        standing: standingJson(standingOf(row, (w) => isMe(row, ctx, w))),
        firstContact: { at: iso(first?.created_at ?? row.created_at), aboutDoctorId: first?.about_practitioner_id ?? null },
        thread,
        activity: activityOf(row, events, saved),
    };
}

// ---------------------------------------------------------------- activity

/**
 * Who did what and when, newest first: the latest message from each side, the care-team
 * and status events, and what was saved to the summary (sections, never the words).
 */
function activityOf(
    row: ThreadRow,
    events: Awaited<ReturnType<typeof loadEvents>>,
    saved: { at: Date; sections: string[]; by_me: boolean; author_role: string }[],
) {
    const items: { at: string; kind: string; threadId: string | null; doctorId: string | null; byMe: boolean; byDoctor?: boolean; reason?: string | null; messageId?: string; sections?: string[]; authorRole?: string }[] = [];
    if (row.last_patient_message_at) items.push({ at: iso(row.last_patient_message_at)!, kind: 'patient_wrote', threadId: row.id, doctorId: null, byMe: false });
    if (row.last_clinic_message_at) items.push({ at: iso(row.last_clinic_message_at)!, kind: 'clinic_wrote', threadId: row.id, doctorId: null, byMe: false });
    // The conversation's history, shaped as the conversation shows it (loadEvents).
    for (const e of events) items.push({ ...e, at: e.at!, threadId: row.id });
    for (const s of saved) {
        items.push({ at: iso(s.at)!, kind: 'summary_added', threadId: null, doctorId: null, byMe: s.by_me, sections: s.sections, authorRole: s.author_role });
    }
    return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50);
}

// ---------------------------------------------------------------- patients (clinic team)

export const PATIENT_FILTERS = ['all', 'needs_reply', 'urgent', 'to_check', 'with_doctor', 'no_doctor', 'no_response', 'closed'] as const;
export type PatientFilter = (typeof PATIENT_FILTERS)[number];
export const PATIENT_SORTS = ['recent', 'waiting', 'name'] as const;
export type PatientSort = (typeof PATIENT_SORTS)[number];

/** Stages where the clinic (front desk or a doctor) owes the patient a reply. */
const OWED = new Set<Stage>(['awaiting_first_reply', 'waiting_on_clinic', 'waiting_on_doctor']);

/**
 * Whether a patient belongs under a filter. "Needs reply" means waiting on the person
 * asking: on the front desk for its team, on them for a doctor, or a colleague's ask.
 * "All" is everyone not closed. "With a doctor" and "no doctor yet" are the clinic's questions.
 */
export function matches(filter: PatientFilter, standing: Standing, activeDoctors: number, mine: boolean, toCheck = 0, urgent = false): boolean {
    const shelved = standing.stage === 'closed';
    switch (filter) {
        case 'all': return standing.stage !== 'closed';
        case 'needs_reply': return mine;
        case 'urgent': return urgent && standing.stage !== 'closed';
        // A doctor's own list: patients whose summary holds something they have not checked.
        case 'to_check': return toCheck > 0 && !shelved;
        case 'with_doctor': return activeDoctors > 0 && !shelved;
        case 'no_doctor': return activeDoctors === 0 && !shelved;
        case 'no_response': return standing.stage === 'no_response';
        case 'closed': return standing.stage === 'closed';
    }
}

/**
 * The clinic's patients: one row per person who has written to this listing, with the
 * reason they gave, where things stand, and their care team. The clinic team and every
 * doctor at the clinic see everyone (ADR 0022); `mine` keeps a doctor's own, the patients
 * whose care team they are on. Anyone else: 403. Never message text.
 * `counts` are per filter over the scope, so the filter chips can show them; a search
 * (part of the name) looks through every patient in the scope, closed included, and
 * ignores the filter.
 */
export async function listPatients(
    tx: Tx, ctx: RequestContext, requestId: string,
    q: { listingId: string; filter: PatientFilter; sort: PatientSort; search: string | null; limit: number; offset: number; mine: boolean },
) {
    const asDoctor = !ctx.providerIds.includes(q.listingId);
    // A doctor here: linked to this clinic, or running this listing as their own. They check
    // summary entries either way, so both get the "to check" count.
    const linked = ctx.doctorLinks.some((l) => l.startsWith(`${q.listingId}:`));
    if (asDoctor && !linked) throw forbidden('not_clinic_team');
    // Only someone the database lets check gets the count (not the owner of a listing that has
    // become a clinic: linked as its own doctor, but no longer a doctor there).
    const checks = linked && Boolean((await tx.query<{ ok: boolean }>('select messaging.is_clinic_doctor($1) as ok', [q.listingId])).rows[0]?.ok);
    const rows = (await tx.query<ThreadRow>(threadQuery('where c.provider_id = $1 and c.patient_user_id <> messaging.app_user()', 'order by c.created_at'), [q.listingId])).rows;
    // For a doctor: how many entries of each patient's summary, as it stands now, wait for
    // their check. Only what the front desk wrote needs one: a doctor's entry (theirs or a
    // colleague's) is already a doctor's word. Checking is a doctor's job, so the clinic team
    // gets no count.
    const toCheck = new Map(checks ? (await tx.query<{ patient_user_id: string; n: number }>(
        `select s.patient_user_id, count(*)::int as n
           from messaging.summary_entries e
           join messaging.patient_summaries s on s.id = e.summary_id
          where s.provider_id = $1 and e.kind in ('entry', 'none_reported')
            and e.author_role = 'front_desk'
            and not exists (select 1 from messaging.summary_entries r where r.replaces_id = e.id)
            and not exists (select 1 from messaging.summary_entry_checks k
                             where k.entry_id = e.id and k.doctor_user_id = messaging.app_user())
          group by 1`,
        [q.listingId],
    )).rows.map((r) => [r.patient_user_id, r.n]) : []);

    // "My patients": for a doctor, those whose care team they are on (the clinic team's are all of them).
    const scoped = q.mine && asDoctor ? rows.filter((r) => viewOf(r, ctx).onCareTeam) : rows;
    const patients = scoped.map((row) => {
        const standing = standingOf(row, (w) => isMe(row, ctx, w));
        const active = row.care_team.filter((m) => !m.removedAt).length;
        const mine = waitingOnMe(row, ctx);
        return {
            conversationId: row.id,
            standing,
            active,
            mine,
            urgent: row.urgent,
            lastContact: row.last_message_at,
            toCheck: toCheck.get(row.patient_user_id) ?? 0,
            json: {
                patient: { userId: row.patient_user_id, name: row.patient_display_name },
                standing: standingJson(standing),
                // Something waits on the person asking: the patient, or a colleague's ask (askedMe).
                waitingOnMe: mine,
                askedMe: askedMe(row, ctx),
                // A patient message here is flagged urgent.
                urgent: row.urgent,
                doctors: row.care_team.map((m) => ({ doctorId: m.doctorId, removed: m.removedAt !== null })),
                // Summary entries waiting for this doctor's check; null for the clinic team, who don't check.
                toCheck: checks ? toCheck.get(row.patient_user_id) ?? 0 : null,
                lastContactAt: iso(row.last_message_at),
            },
        };
    });

    const counts = Object.fromEntries(PATIENT_FILTERS.map((f) => [f, patients.filter((p) => matches(f, p.standing, p.active, p.mine, p.toCheck, p.urgent)).length])) as Record<PatientFilter, number>;
    // Accents and case don't matter: "maria" finds "María".
    const needle = q.search ? fold(q.search) : null;
    const shown = patients
        .filter((p) => (needle ? fold(p.json.patient.name).includes(needle) : matches(q.filter, p.standing, p.active, p.mine, p.toCheck, p.urgent)))
        .sort((a, b) => {
            // Urgent first, whatever the order asked for.
            if (a.urgent !== b.urgent) return a.urgent ? -1 : 1;
            if (q.sort === 'name') return a.json.patient.name.localeCompare(b.json.patient.name, 'es');
            if (q.sort === 'waiting') {
                // Owed a reply first, the longest waiting at the top; everyone else by last contact.
                const wa = OWED.has(a.standing.stage);
                const wb = OWED.has(b.standing.stage);
                if (wa !== wb) return wa ? -1 : 1;
                if (wa && wb) return a.standing.since!.getTime() - b.standing.since!.getTime();
            }
            return b.lastContact.getTime() - a.lastContact.getTime();
        });
    // Past the end (the last patient on a page was closed since), answer the last page
    // that has patients instead of an empty one; `offset` says which page that is.
    const offset = shown.length > 0 && q.offset >= shown.length ? Math.floor((shown.length - 1) / q.limit) * q.limit : q.offset;
    const page = shown.slice(offset, offset + q.limit);
    // The reason the patient (or the front desk) first wrote down, if it is still current:
    // read only for the patients on this page.
    const reasons = new Map((await tx.query<{ patient_user_id: string; body: string | null }>(
        `select distinct on (s.patient_user_id) s.patient_user_id, e.body
           from messaging.summary_entries e
           join messaging.patient_summaries s on s.id = e.summary_id
          where s.provider_id = $1 and s.patient_user_id = any($2::uuid[]) and e.section = 'reason' and e.kind = 'entry' and e.body is not null
            and not exists (select 1 from messaging.summary_entries r where r.replaces_id = e.id)
          order by s.patient_user_id, e.created_at`,
        [q.listingId, page.map((p) => p.json.patient.userId)],
    )).rows.map((r) => [r.patient_user_id, r.body]));
    await audit(tx, ctx, requestId, 'conversation.list', { providerId: q.listingId });
    // Each patient shown (their name and reason), under that patient.
    await auditList(tx, requestId, page.map((p) => p.conversationId));
    return {
        listingId: q.listingId, counts, total: shown.length, offset,
        patients: page.map((p) => ({ ...p.json, reason: reasons.get(p.json.patient.userId) ?? null })),
    };
}
