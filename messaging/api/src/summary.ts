// The patient summary (step 4): one per patient per clinic, a starting point the front desk
// and the patient's doctors keep together, not a medical record. An entry can rest on a
// message in the conversation (ADR 0020): it shows the message and links to it. Entries are
// never edited or deleted: a correction or retraction is a new entry pointing at the one
// it replaces. Something that was true and has ended (a medication stopped, a symptom
// resolved) is an "ended" entry: it leaves "now", and the history keeps when it started
// and ended. Doctors check entries (summary_entry_checks); nobody else can.
// Row-level security decides who sees what; the front desk never sees assessments.
// Every read and write is audited, IDs only.
import type { RequestContext } from './context.js';
import { audit } from './audit.js';
import type { Tx } from './db.js';
import { HttpError, forbidden, invalid, notFound } from './errors.js';
import { isUuid } from './context.js';
import { hasControlChars } from './http.js';

export const SECTIONS = ['reason', 'symptom', 'history', 'medication', 'allergy', 'assessment', 'logistics'] as const;
export type Section = (typeof SECTIONS)[number];
export const KINDS = ['entry', 'none_reported', 'retraction', 'ended'] as const;
type Kind = (typeof KINDS)[number];
const NONE_REPORTED_SECTIONS: readonly Section[] = ['history', 'medication', 'allergy'];
/** What can end. Allergies, history and assessments don't: they are corrected instead. */
export const ENDABLE_SECTIONS: readonly Section[] = ['reason', 'symptom', 'medication', 'logistics'];
const MAX_ENTRIES_PER_CALL = 10;

type SummaryRole = 'patient' | 'doctor' | 'front_desk';
/** Who writes the summary: the clinic. The patient reads it and tells the clinic what to change. */
type AuthorRole = Exclude<SummaryRole, 'patient'>;

interface Access {
    role: SummaryRole;
    summaryId: string | null;
    patientName: string | null;
}

interface EntryRow {
    id: string;
    section: Section;
    kind: Kind;
    body: string | null;
    onset: string | null;
    ended_on: string | null;
    author_role: AuthorRole;
    mine: boolean;
    replaces_id: string | null;
    created_at: Date;
    replaced: boolean;
    check_count: number;
    checked_by_me: boolean;
    last_checked_at: Date | null;
    message_id: string | null;
    message_seq: number | null;
    message_side: 'patient' | 'clinic' | null;
    message_body: string | null;
    message_at: Date | null;
    message_taken_back: boolean | null;
    message_doctor: string | null;
}

/**
 * How this person may use this patient's summary at this listing. 404 when they see no
 * thread of the patient there (so a summary can't be opened for someone who never wrote);
 * 403 when they see a thread but not the summary.
 */
async function access(tx: Tx, listingId: string, patientUserId: string): Promise<Access> {
    const row = (await tx.query<{
        is_patient: boolean; is_doctor: boolean; is_team: boolean; sees_thread: boolean;
        name: string | null; summary_id: string | null;
    }>(
        `select $2::uuid = messaging.app_user() as is_patient,
                messaging.is_clinic_doctor($1) as is_doctor,
                messaging.is_team($1) as is_team,
                exists (select 1 from messaging.conversations c
                         where c.provider_id = $1 and c.patient_user_id = $2) as sees_thread,
                (select c.patient_display_name from messaging.conversations c
                  where c.provider_id = $1 and c.patient_user_id = $2) as name,
                (select s.id from messaging.patient_summaries s
                  where s.provider_id = $1 and s.patient_user_id = $2) as summary_id`,
        [listingId, patientUserId],
    )).rows[0]!;
    if (!row.sees_thread) throw notFound();
    // A doctor who runs their own listing is both its team and its doctor: they act as the doctor.
    const role: SummaryRole | null = row.is_patient ? 'patient' : row.is_doctor ? 'doctor' : row.is_team ? 'front_desk' : null;
    if (!role) throw forbidden('cannot_read_summary');
    return { role, summaryId: row.summary_id, patientName: row.name };
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function entryJson(e: EntryRow) {
    // Last checked: when it was written, or a doctor's latest check, whichever is newer.
    const checked = [e.created_at, e.last_checked_at].filter((d): d is Date => d !== null);
    return {
        id: e.id,
        section: e.section,
        kind: e.kind,
        body: e.body,
        // When it started, if someone said: YYYY-MM-DD, or YYYY-MM when only the month is known.
        onset: e.onset,
        // "ended" entries: the month it ended, as YYYY-MM.
        endedOn: e.ended_on,
        lastCheckedAt: iso(new Date(Math.max(...checked.map((d) => d.getTime())))),
        author: { role: e.author_role, mine: e.mine },
        replacesId: e.replaces_id,
        // The message this entry rests on, as this person may read it: body null once taken
        // back (takenBack), or when it can't be read (the entry still shows it is linked).
        message: e.message_id ? {
            id: e.message_id, seq: e.message_seq, side: e.message_side, at: iso(e.message_at),
            body: e.message_taken_back ? null : e.message_body, takenBack: Boolean(e.message_taken_back),
            senderDoctorId: e.message_side === 'clinic' ? e.message_doctor : null,
        } : null,
        createdAt: iso(e.created_at),
        // Doctors' checks: how many doctors have checked it, and whether you have (when last: lastCheckedAt).
        checks: { count: e.check_count, byMe: e.checked_by_me },
    };
}

const ENTRY_SELECT = `
    select e.id, e.section, e.kind, e.body,
           to_char(e.onset, case when e.onset_month_only then 'YYYY-MM' else 'YYYY-MM-DD' end) as onset,
           to_char(e.ended_on, 'YYYY-MM') as ended_on, e.author_role,
           e.author_user_id = messaging.app_user() as mine, e.replaces_id, e.created_at,
           exists (select 1 from messaging.summary_entries r where r.replaces_id = e.id) as replaced,
           k.check_count, k.checked_by_me, k.last_checked_at,
           e.message_id, m.seq as message_seq, m.sender_side as message_side, m.body as message_body, m.created_at as message_at,
           m.taken_back_at is not null as message_taken_back, m.sender_practitioner_id as message_doctor
      from messaging.summary_entries e
      left join messaging.messages m on m.id = e.message_id
      -- Doctors' checks of the entry, in one pass: how many doctors, whether this person, the latest.
      cross join lateral (
          select count(distinct c.doctor_user_id)::int as check_count,
                 coalesce(bool_or(c.doctor_user_id = messaging.app_user()), false) as checked_by_me,
                 max(c.checked_at) as last_checked_at
            from messaging.summary_entry_checks c where c.entry_id = e.id
      ) k`;

/** Only what stands now: the last link of each chain, not a retraction (it hides what it replaces), not ended. */
const NOW_ONLY = `and e.kind not in ('retraction', 'ended')
            and not exists (select 1 from messaging.summary_entries r where r.replaces_id = e.id)`;

function accessJson(a: Access) {
    return {
        role: a.role,
        // The summary is the clinic's to write; the patient only reads it.
        canAdd: a.role !== 'patient',
        canSeeAssessments: a.role !== 'front_desk',
        canCheck: a.role === 'doctor',
    };
}

// ---------------------------------------------------------------- read

export async function readSummary(
    tx: Tx, ctx: RequestContext, requestId: string, listingId: string, patientUserId: string, withHistory: boolean,
) {
    const a = await access(tx, listingId, patientUserId);
    // Every version only for the history; the Now view needs only what stands.
    const rows = a.summaryId
        ? (await tx.query<EntryRow>(`${ENTRY_SELECT} where e.summary_id = $1 ${withHistory ? '' : NOW_ONLY} order by e.created_at, e.id`, [a.summaryId])).rows
        : [];
    // Now = the last link of each chain that is still true: not replaced, not a retraction
    // (which hides what it replaces), not ended. What ended is in the history.
    const current = rows.filter((e) => !e.replaced && e.kind !== 'retraction' && e.kind !== 'ended');
    const sections: Partial<Record<Section, ReturnType<typeof entryJson>[]>> = {};
    for (const s of SECTIONS) {
        if (s === 'assessment' && a.role === 'front_desk') continue;
        sections[s] = current.filter((e) => e.section === s).map(entryJson);
    }
    await audit(tx, ctx, requestId, withHistory ? 'summary.history' : 'summary.open', { summaryId: a.summaryId, providerId: listingId, patientUserId });
    const replacedBy = new Map(rows.filter((e) => e.replaces_id).map((e) => [e.replaces_id!, e.id]));
    return {
        patient: { userId: patientUserId, name: a.patientName },
        me: accessJson(a),
        sections,
        ...(withHistory ? { history: rows.map((e) => ({ ...entryJson(e), replacedBy: replacedBy.get(e.id) ?? null })) } : {}),
    };
}

// ---------------------------------------------------------------- add

interface NewEntry {
    section: Section;
    kind: Kind;
    body: string | null;
    onset: string | null;
    /** The start is known to the month only (onset is then the first of it). */
    onsetMonthOnly: boolean;
    endedOn: string | null;
    replacesId: string | null;
    /** The message in the conversation this entry rests on (an entry only). */
    messageId: string | null;
}

function field(i: number | null, name: string) {
    return i === null ? name : `entries[${i}].${name}`;
}

/** Check one entry's shape before anything is written. `i` is its place in a batch, for error messages. */
export function parseEntry(raw: unknown, i: number | null): NewEntry {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid(i === null ? 'body' : `entries[${i}]`);
    const r = raw as Record<string, unknown>;
    const section = r.section;
    if (typeof section !== 'string' || !(SECTIONS as readonly string[]).includes(section)) throw invalid(field(i, 'section'));
    const kind = r.kind ?? 'entry';
    if (typeof kind !== 'string' || !(KINDS as readonly string[]).includes(kind)) throw invalid(field(i, 'kind'));

    let body: string | null = null;
    if (r.body !== undefined && r.body !== null) {
        if (typeof r.body !== 'string' || hasControlChars(r.body)) throw invalid(field(i, 'body'));
        body = r.body.trim();
        if ([...body].length < 1 || [...body].length > 2000) throw invalid(field(i, 'body'));
    }
    const messageId = r.messageId === undefined || r.messageId === null ? null
        : isUuid(r.messageId) ? r.messageId.toLowerCase() : (() => { throw invalid(field(i, 'messageId')); })();
    if (messageId && kind !== 'entry') throw invalid(field(i, 'messageId'));
    // An entry says something: in words, or by pointing at what the patient wrote, or both.
    if (kind === 'entry' && body === null && messageId === null) throw invalid(field(i, 'body'));
    if (kind === 'none_reported' && body !== null) throw invalid(field(i, 'body'));
    if (kind === 'none_reported' && !NONE_REPORTED_SECTIONS.includes(section as Section)) throw invalid(field(i, 'kind'));

    // When it started: a day (YYYY-MM-DD) or, as people more often know it, a month (YYYY-MM).
    // A real date, from 1900, not in the future.
    let onset: string | null = null;
    let onsetMonthOnly = false;
    if (r.onset !== undefined && r.onset !== null) {
        if (typeof r.onset !== 'string' || !/^\d{4}-\d{2}(-\d{2})?$/.test(r.onset)) throw invalid(field(i, 'onset'));
        onsetMonthOnly = r.onset.length === 7;
        const date = onsetMonthOnly ? `${r.onset}-01` : r.onset;
        const t = Date.parse(`${date}T00:00:00Z`);
        if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== date || date < '1900-01-01' || t > Date.now() + 86_400_000) {
            throw invalid(field(i, 'onset'));
        }
        onset = date;
    }
    const uuidOrNull = (key: string) => {
        const v = r[key];
        if (v === undefined || v === null) return null;
        if (!isUuid(v)) throw invalid(field(i, key));
        return v.toLowerCase();
    };
    const replacesId = uuidOrNull('replacesId');
    if (kind === 'retraction' && !replacesId) throw invalid(field(i, 'replacesId'));

    // "ended": what it ends, in a section that can end, and the month (YYYY-MM, not in the future).
    let endedOn: string | null = null;
    if (kind === 'ended') {
        if (!replacesId) throw invalid(field(i, 'replacesId'));
        if (!ENDABLE_SECTIONS.includes(section as Section)) throw invalid(field(i, 'kind'));
        const raw = typeof r.endedOn === 'string' ? r.endedOn : '';
        const m = /^(\d{4})-(\d{2})$/.exec(raw);
        const month = m ? Number(m[2]) : 0;
        const now = new Date();
        const thisMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
        if (!m || month < 1 || month > 12 || Number(m[1]) < 1900 || raw > thisMonth) throw invalid(field(i, 'endedOn'));
        endedOn = `${raw}-01`;
    } else if (r.endedOn !== undefined && r.endedOn !== null) {
        throw invalid(field(i, 'endedOn'));
    }
    return { section: section as Section, kind: kind as Kind, body, onset, onsetMonthOnly, endedOn, replacesId, messageId };
}

/** One entry, or `{"entries": [...]}` for up to 10 at once. */
export function parseEntries(body: Record<string, unknown>): NewEntry[] {
    if (body.entries === undefined) return [parseEntry(body, null)];
    if (!Array.isArray(body.entries) || body.entries.length < 1 || body.entries.length > MAX_ENTRIES_PER_CALL) throw invalid('entries');
    return body.entries.map((e, i) => parseEntry(e, i));
}

const errorCode = (err: unknown) => (err as { code?: unknown })?.code;

export async function addEntries(
    tx: Tx, ctx: RequestContext, requestId: string, listingId: string, patientUserId: string, entries: NewEntry[],
) {
    const a = await access(tx, listingId, patientUserId);
    if (a.role === 'patient') throw forbidden('cannot_add');
    if (entries.some((e) => e.section === 'assessment') && a.role !== 'doctor') throw forbidden('doctors_only');

    let summaryId = a.summaryId;
    if (!summaryId) {
        summaryId = (await tx.query<{ id: string }>(
            `insert into messaging.patient_summaries (provider_id, patient_user_id) values ($1, $2)
             on conflict (provider_id, patient_user_id) do nothing returning id`,
            [listingId, patientUserId],
        )).rows[0]?.id ?? (await tx.query<{ id: string }>(
            'select id from messaging.patient_summaries where provider_id = $1 and patient_user_id = $2',
            [listingId, patientUserId],
        )).rows[0]?.id ?? null;
        if (!summaryId) throw new HttpError(500, 'summary_not_created');
    }

    const created: string[] = [];
    for (const [i, e] of entries.entries()) {
        const at = entries.length > 1 ? `entries[${i}]` : null;
        if (e.replacesId) {
            const ok = (await tx.query<{ ok: boolean }>(
                'select messaging.may_replace($1, $2, $3) as ok', [e.replacesId, summaryId, e.section],
            )).rows[0]?.ok;
            if (!ok) throw new HttpError(403, 'cannot_replace', undefined, at ? { entry: i } : {});
            // Only something still true can end: not "none reported", a retraction, or an end.
            if (e.kind === 'ended' && !(await tx.query<{ ok: boolean }>('select messaging.may_end($1) as ok', [e.replacesId])).rows[0]?.ok) {
                throw new HttpError(400, 'cannot_end', undefined, at ? { entry: i } : {});
            }
        }
        // Only a message of this patient here that the patient reads too (never a team note,
        // nor one taken back) and that the writer can read.
        if (e.messageId && !(await tx.query<{ ok: boolean }>('select messaging.may_cite($1, $2) as ok', [e.messageId, summaryId])).rows[0]?.ok) {
            throw new HttpError(400, 'cannot_cite', undefined, at ? { entry: i } : {});
        }
        try {
            const id = (await tx.query<{ id: string }>(
                `insert into messaging.summary_entries
                     (summary_id, section, kind, body, onset, onset_month_only, ended_on, author_user_id, author_role, replaces_id, message_id)
                 values ($1, $2, $3, $4, $5, $6, $7, messaging.app_user(), $8, $9, $10)
                 returning id`,
                [summaryId, e.section, e.kind, e.body, e.onset, e.onsetMonthOnly, e.endedOn, a.role, e.replacesId, e.messageId],
            )).rows[0]!.id;
            created.push(id);
        } catch (err) {
            const extra = at ? { entry: i } : {};
            // Someone corrected the same entry a moment earlier: correct theirs instead.
            if (errorCode(err) === '23505') throw new HttpError(409, 'already_replaced', undefined, extra);
            if (errorCode(err) === '42501') throw new HttpError(403, 'cannot_add', undefined, extra);
            if (errorCode(err) === '23514') throw new HttpError(400, 'invalid_entry', undefined, extra);
            throw err;
        }
        await audit(tx, ctx, requestId, 'summary.add_entry', { summaryId, providerId: listingId, patientUserId });
    }
    const rows = (await tx.query<EntryRow>(`${ENTRY_SELECT} where e.id = any($1::uuid[]) order by e.created_at, e.id`, [created])).rows;
    const order = new Map(created.map((id, i) => [id, i]));
    rows.sort((x, y) => order.get(x.id)! - order.get(y.id)!);
    return { summaryId, entries: rows.map(entryJson) };
}

// ---------------------------------------------------------------- doctors' checks

/**
 * A doctor connected to the patient checks an entry: "I have read this and it is right",
 * when it is new, and again later when it is still true (a medication still taken). Each
 * check is kept with its time; the newest moves the entry's lastCheckedAt. Checking is a
 * doctor's job: the front desk and the patient get 403.
 */
export async function checkEntry(tx: Tx, ctx: RequestContext, requestId: string, entryId: string) {
    const entry = (await tx.query<{ summary_id: string; provider_id: string }>(
        `select e.summary_id, s.provider_id from messaging.summary_entries e
           join messaging.patient_summaries s on s.id = e.summary_id where e.id = $1`,
        [entryId],
    )).rows[0];
    if (!entry) throw notFound();
    try {
        await tx.query('insert into messaging.summary_entry_checks (entry_id, doctor_user_id) values ($1, messaging.app_user())', [entryId]);
    } catch (err) {
        if (errorCode(err) === '42501') throw forbidden('cannot_check');
        throw err;
    }
    await audit(tx, ctx, requestId, 'summary.check_entry', { summaryId: entry.summary_id, providerId: entry.provider_id });
    const row = (await tx.query<EntryRow>(`${ENTRY_SELECT} where e.id = $1`, [entryId])).rows[0]!;
    return { entry: entryJson(row) };
}
