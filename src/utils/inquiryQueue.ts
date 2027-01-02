/**
 * Rules for the admin inquiry queue (migration 0072): which stage a patient's
 * question is at, how long it has waited, and whether the clinic answered
 * inside 24 hours. Pure, so scripts/inquiry-queue-selftest.ts can check it.
 */

export interface QueueRow {
    id: string; created_at: string; provider_id: string | null; provider_name: string | null; patient_name: string;
    language: string | null; preferred_time: string | null; message: string; status: string;
    contacted_at: string | null; replied_at: string | null; clinic_reply: string | null; closed_at: string | null;
    /** The date the clinic gave, recorded in Admin → Trip requests (0065), and when it was recorded. */
    appointment_on: string | null; appointment_set_at: string | null;
    /** From 0080 (absent before it is applied): the appointment's clock time, and whether the patient
     *  went, when that was marked, and which appointment date the mark is about. */
    appointment_time?: string | null; visit_outcome?: string | null; visit_outcome_at?: string | null; visit_outcome_on?: string | null;
    /** From 0080: the most recent earlier date that was marked rescheduled, kept when the new date is marked. */
    visit_rescheduled_from?: string | null;
    /** From 0105 (absent before it is applied): when the clinic's answer was last e-mailed to the
     *  patient, and whether the saved answer is still the one that e-mail carried. */
    answer_emailed_at?: string | null; answer_emailed_current?: boolean | null;
}

export type QueueView = 'waiting' | 'late' | 'visit' | 'open' | 'older' | 'all';

const HOUR = 36e5;
export const REPLY_TARGET_HOURS = 24;

type Answer = Pick<QueueRow, 'replied_at' | 'appointment_on' | 'appointment_set_at'>;
type Stage = Pick<QueueRow, 'status' | 'contacted_at'> & Answer;

/**
 * The clinic answered: a written reply was recorded here, or the team recorded
 * the appointment date the clinic gave in Trip requests (admin_request_confirm,
 * 0065, which sets appointment_on and never replied_at).
 */
export function clinicAnswered(r: Answer): boolean {
    return !!r.replied_at || !!r.appointment_on;
}

/**
 * Which answer came first, and when: the written reply or the appointment date
 * (timed by when the date was first recorded, appointment_set_at, which 0072
 * keeps when the date is moved). The earliest one is the clinic's answer, so
 * typing up the clinic's message after the date was set, or rescheduling, never
 * makes the 24-hour measure later. Null when no answer time is recorded.
 */
export function firstAnswer(r: Answer): { kind: 'reply' | 'date'; at: string } | null {
    const date = r.appointment_on && r.appointment_set_at ? r.appointment_set_at : null;
    if (r.replied_at && (!date || Date.parse(r.replied_at) <= Date.parse(date))) return { kind: 'reply', at: r.replied_at };
    return date ? { kind: 'date', at: date } : null;
}

/** When the clinic first answered: the earlier of the written reply and the appointment date. */
export function answeredAt(r: Answer): string | null {
    return firstAnswer(r)?.at ?? null;
}

/**
 * Marked 'contacted' before this queue existed (or by hand in SQL): no contact
 * time and no answer on record. Nobody knows when, or whether, the clinic
 * answered, so these stay out of the waiting and late counts and are listed
 * under "Older, marked contacted without a time" for the team to close.
 */
export function untracked(r: Stage): boolean {
    return r.status === 'contacted' && !r.contacted_at && !clinicAnswered(r);
}

/** Hours from the question to the clinic's recorded answer, or null when no answer time is recorded. */
export function replyHours(r: Pick<QueueRow, 'created_at'> & Answer): number | null {
    const at = answeredAt(r);
    if (!at) return null;
    return Math.max(0, (Date.parse(at) - Date.parse(r.created_at)) / HOUR);
}

/** Still waiting for the clinic: not closed, no answer recorded, and not an untracked older row. */
export function awaitingReply(r: Stage): boolean {
    return r.status !== 'closed' && !clinicAnswered(r) && !untracked(r);
}

/** Waiting for the clinic for longer than the 24-hour target. */
export function overdue(r: Stage & Pick<QueueRow, 'created_at'>, now = Date.now()): boolean {
    return awaitingReply(r) && now - Date.parse(r.created_at) > REPLY_TARGET_HOURS * HOUR;
}

export function inView(r: QueueRow, view: QueueView, now = Date.now()): boolean {
    if (view === 'all') return true;
    if (view === 'open') return r.status !== 'closed';
    if (view === 'older') return untracked(r);
    if (view === 'late') return overdue(r, now);
    if (view === 'visit') return visitUnmarked(r, clinicToday(now));
    return awaitingReply(r);
}

/* ─── The visit (migration 0080, admin_visit_mark) ──────────────────────── */

export type VisitOutcome = 'attended' | 'no_show' | 'rescheduled';
export type VisitStep = VisitOutcome | 'clear';
type Visit = Pick<QueueRow, 'appointment_on' | 'appointment_time' | 'visit_outcome' | 'visit_outcome_at' | 'visit_outcome_on' | 'visit_rescheduled_from'>;

const OUTCOMES: VisitOutcome[] = ['attended', 'no_show', 'rescheduled'];
const isOutcome = (v: unknown): v is VisitOutcome => OUTCOMES.includes(v as VisitOutcome);
export const VISIT_WORDS: Record<VisitOutcome, string> = { attended: 'went', no_show: 'did not go (no-show)', rescheduled: 'rescheduled' };

/**
 * Today's date in the clinics' clocks, as the database decides it: Mountain
 * time (Ciudad Juárez/El Paso), which is an hour ahead of Pacific
 * (Tijuana/San Diego). So for Tijuana the day starts at 11 pm Pacific the
 * night before, never a full day early. Attended and no-show are refused
 * before the appointment day.
 */
export function clinicToday(now = Date.now()): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
}

/** The mark about the appointment on record now, or null (none, or it is about an earlier date). */
export function currentVisit(r: Visit): VisitOutcome | null {
    if (!isOutcome(r.visit_outcome) || !r.appointment_on) return null;
    return r.visit_outcome_on === r.appointment_on ? r.visit_outcome : null;
}

/** The appointment day has come and nobody has said whether the patient went. */
export function visitUnmarked(r: Visit, today: string): boolean {
    return !!r.appointment_on && r.appointment_on <= today && !currentVisit(r);
}

/** One line on the visit, or '' when there is no appointment and no mark. Never invents an outcome. */
export function visitLine(r: Visit, today: string): string {
    const parts: string[] = [];
    // The date itself is already in stageLine; only the clock time is new here.
    if (r.appointment_on && r.appointment_time) parts.push(`appointment time ${r.appointment_time.slice(0, 5)}`);
    const now = currentVisit(r);
    const stale = !now && isOutcome(r.visit_outcome) && r.visit_outcome_on ? r.visit_outcome_on : null;
    if (now) parts.push(`patient ${VISIT_WORDS[now]} (marked ${r.visit_outcome_at?.slice(0, 16).replace('T', ' ')} UTC)`);
    else if (stale && isOutcome(r.visit_outcome)) {
        parts.push(`the earlier date ${stale} was marked ${VISIT_WORDS[r.visit_outcome]}`);
        if (r.appointment_on) parts.push(r.appointment_on <= today ? 'this date is not marked yet' : 'mark this date after it');
    } else if (r.appointment_on) parts.push(r.appointment_on <= today ? 'visit not marked yet' : 'mark the visit on or after the day');
    // Kept by admin_visit_mark when the new date was marked; not repeated if the stale mark above already names it.
    if (r.visit_rescheduled_from && r.visit_rescheduled_from !== stale) parts.push(`moved from ${r.visit_rescheduled_from} (marked rescheduled)`);
    return parts.join(' · ');
}

/**
 * A 'rescheduled' mark about an earlier date, and a new date has been saved
 * since: the move happened. It is the only record of that move, so it is not
 * offered for clearing (admin_visit_mark keeps it as visit_rescheduled_from if
 * cleared anyway). Marking the new date keeps it too.
 */
function movedAway(r: Visit): boolean {
    return r.visit_outcome === 'rescheduled' && !!r.appointment_on && r.visit_outcome_on !== r.appointment_on;
}

/**
 * The visit buttons for a row. None without an appointment date (the database
 * refuses it too). Went and No-show wait for the day; Rescheduled can be
 * pressed any time. Clear only when a mark exists, and it asks first; never on
 * a rescheduled mark about an earlier date (see movedAway).
 */
export function visitChoices(r: Visit, today: string): { step: VisitStep; label: string; disabled: string | null; confirm?: string }[] {
    const out: { step: VisitStep; label: string; disabled: string | null; confirm?: string }[] = [];
    if (r.appointment_on) {
        const early = r.appointment_on > today ? `The appointment is on ${r.appointment_on}.` : null;
        const on = currentVisit(r);
        out.push({ step: 'attended', label: 'Patient went', disabled: on === 'attended' ? 'Already marked.' : early });
        out.push({ step: 'no_show', label: 'No-show', disabled: on === 'no_show' ? 'Already marked.' : early });
        out.push({ step: 'rescheduled', label: 'Rescheduled', disabled: on === 'rescheduled' ? 'Already marked.' : null });
    }
    if (isOutcome(r.visit_outcome) && !movedAway(r)) out.push({
        step: 'clear', label: 'Clear visit mark', disabled: null,
        confirm: 'Clear the visit mark on this question? It goes back to not marked and leaves the visit count.',
    });
    return out;
}

/**
 * Why Went and No-show are off, as visible text (a disabled button's tooltip
 * does not reach keyboard or screen-reader users). Null when they can be pressed.
 */
export function visitHint(r: Visit, today: string): string | null {
    return r.appointment_on && r.appointment_on > today
        ? `Patient went and No-show can be marked from ${r.appointment_on} (Mountain time).`
        : null;
}

/**
 * The appointment was rescheduled at least once: a rescheduled mark, whether it
 * is about the current date (waiting for the new one) or an earlier date (the
 * new date is saved), or an earlier rescheduled date kept after the new date
 * was marked.
 */
export function wasRescheduled(r: Visit): boolean {
    return r.visit_outcome === 'rescheduled' || !!r.visit_rescheduled_from;
}

/**
 * Visits over the rows loaded. attended / noShow: the mark on the current
 * appointment date. rescheduled: questions whose appointment was rescheduled
 * at least once (each counted once), so a question can count as rescheduled and
 * as went. unmarked: appointments passed with no mark.
 */
export function visitCounts(rows: QueueRow[], now = Date.now()) {
    const today = clinicToday(now);
    let attended = 0, noShow = 0, rescheduled = 0, unmarked = 0;
    for (const r of rows) {
        const v = currentVisit(r);
        if (v === 'attended') attended++;
        else if (v === 'no_show') noShow++;
        if (wasRescheduled(r)) rescheduled++;
        if (visitUnmarked(r, today)) unmarked++;
    }
    return { attended, noShow, rescheduled, unmarked };
}

/** "5 h", "2 d 3 h": short and exact enough for a queue. */
export function hoursLabel(h: number): string {
    const whole = Math.floor(h);
    if (whole < 1) return 'under 1 h';
    if (whole < 48) return `${whole} h`;
    const d = Math.floor(whole / 24);
    const rest = whole % 24;
    return rest ? `${d} d ${rest} h` : `${d} d`;
}

const within = (h: number) => (h <= REPLY_TARGET_HOURS ? ' (within 24 h)' : ' (over 24 h)');

/** One line on where the question stands. Never invents a time the team did not record. */
export function stageLine(r: QueueRow, now = Date.now()): string {
    const parts: string[] = [];
    if (r.contacted_at) parts.push(`clinic contacted ${r.contacted_at.slice(0, 16).replace('T', ' ')} UTC`);
    else if (untracked(r)) parts.push('marked contacted before this queue (time not recorded) · no reply recorded');
    else if (r.status !== 'new' && r.status !== 'closed' && !clinicAnswered(r)) parts.push('clinic contacted (time not recorded)');
    const h = replyHours(r);
    const first = firstAnswer(r);
    if (first && h !== null) parts.push(`clinic ${first.kind === 'reply' ? 'replied' : 'gave a date'} after ${hoursLabel(h)}${within(h)}`);
    else if (r.appointment_on) parts.push('clinic gave a date (time not recorded)');
    else if (awaitingReply(r)) parts.push(`waiting ${hoursLabel((now - Date.parse(r.created_at)) / HOUR)} for the clinic`);
    if (r.appointment_on) parts.push(`appointment ${r.appointment_on}`);
    if (r.status === 'closed') parts.push('closed');
    return parts.join(' · ');
}

export interface QueueCounts { waiting: number; late: number; replied: number; within24h: number; older: number }

/** Counts over the rows loaded (the newest few hundred), for the tab and the Overview. */
export function queueCounts(rows: QueueRow[], now = Date.now()): QueueCounts {
    let waiting = 0, late = 0, replied = 0, within24h = 0, older = 0;
    for (const r of rows) {
        if (awaitingReply(r)) waiting++;
        if (overdue(r, now)) late++;
        if (untracked(r)) older++;
        const h = replyHours(r);
        if (h !== null) { replied++; if (h <= REPLY_TARGET_HOURS) within24h++; }
    }
    return { waiting, late, replied, within24h, older };
}

/** The steps admin_inquiry_mark (0072) accepts. */
export type UndoStep = 'undo-contacted' | 'undo-replied';
export type QueueStep = 'contacted' | 'replied' | 'closed' | 'reopen' | UndoStep;

/**
 * What the panel sends for a step, from the "When" and answer boxes, or the
 * problem to show. Contacted, replied and closed take the typed time (the
 * database keeps it as contacted_at, replied_at or closed_at). Reopen and the
 * withdraws send no time and no answer.
 */
export function stepArgs(step: QueueStep, when: string, reply: string):
    { at: string | null; reply: string | null } | { problem: string } {
    if (step === 'reopen' || step === 'undo-contacted' || step === 'undo-replied') return { at: null, reply: null };
    const at = localToIso(when);
    if (when.trim() && !at) return { problem: 'That time is not a date.' };
    if (step === 'replied' && !reply.trim()) return { problem: 'Write what the clinic said.' };
    return { at, reply: step === 'replied' ? reply.trim() : null };
}

/**
 * Why api/inquiry-answer did not send, in the panel's words. `retry` is true
 * only when pressing "E-mail the patient the answer" again could work (offline,
 * signed out, the mail service refused it, an unexpected answer); never for a
 * patient with no e-mail, a question that is gone, or a non-admin.
 */
export class AnswerEmailError extends Error {
    readonly code: string;
    readonly retry: boolean;
    /** With `already_sent`: when the server says the saved answer was e-mailed. */
    readonly sentAt?: string;
    constructor(code: string, message: string, retry: boolean, sentAt?: string) {
        super(message);
        this.name = 'AnswerEmailError';
        this.code = code;
        this.retry = retry;
        this.sentAt = sentAt;
    }
}

const ANSWER_EMAIL_ERRORS: Record<string, [message: string, retry: boolean]> = {
    no_reply: ['Save the clinic’s answer first, then send.', false],
    already_sent: ['The patient was already e-mailed this answer, so it was not sent again.', false],
    no_email: ['This patient left only a phone number and their account has no confirmed e-mail. Call or message them instead.', false],
    admins_only: ['Only admins can send this.', false],
    not_signed_in: ['Sign in again, then retry.', true],
    not_found: ['This request no longer exists.', false],
    not_configured: ['E-mail is not set up on the server. Nothing was sent.', false],
    send_failed: ['The e-mail service refused it. Nothing was sent; try again later.', true],
    unreachable: ['Could not reach the server. Nothing was sent; try again.', true],
    no_supabase: ['Supabase is not configured.', false],
};

/** The error for an api/inquiry-answer error code (or `unreachable`, `no_supabase`). Unknown codes name the HTTP status. */
export function answerEmailError(code: string | undefined, httpStatus?: number, sentAt?: string): AnswerEmailError {
    const known = code ? ANSWER_EMAIL_ERRORS[code] : undefined;
    if (code && known) return new AnswerEmailError(code, known[0], known[1], sentAt);
    return new AnswerEmailError(code ?? 'http', `Not sent (HTTP ${httpStatus ?? '?'}). Try again.`, true);
}

/**
 * Right after "Clinic replied" (or "Update reply") is saved: when the saved
 * answer is new or changed, ask whether to e-mail it to the patient, as Trip
 * requests does after a date is saved. `ask` is the confirm dialog and `send`
 * is api/inquiry-answer (it sends what the database now holds and resolves to
 * the masked address). Saving only the time, or the same words again, asks
 * nothing, so a patient is not e-mailed the same answer twice by accident.
 * Resolves to the notice the panel shows, or undefined when there is none.
 * Never throws: the reply is already saved, so a failed send is told, not lost.
 * The retry button is named only when pressing it again could work.
 */
export async function offerAnswerEmail(o: {
    patient: string; before: string | null; saved: string | null;
    ask: (question: string) => Promise<boolean>; send: () => Promise<string>;
}): Promise<string | undefined> {
    const saved = o.saved?.trim() ?? '';
    if (!saved || saved === (o.before?.trim() ?? '')) return undefined;
    const lead = o.before?.trim() ? 'Reply updated.' : 'Reply saved.';
    if (!await o.ask(`${lead} E-mail ${o.patient} the clinic’s answer, in the language they wrote in? An e-mail cannot be taken back.`)) return undefined;
    try {
        return `${lead} The answer was e-mailed to ${o.patient} at ${await o.send()}.`;
    } catch (e) {
        const retry = e instanceof AnswerEmailError ? e.retry : true;
        return `${lead} The answer was not e-mailed to ${o.patient}: ${(e as Error).message}${retry ? ' You can send it later with “E-mail the patient the answer”.' : ''}`;
    }
}

type Emailed = Pick<QueueRow, 'answer_emailed_at' | 'answer_emailed_current'> & { clinic_reply?: string | null };
const utc = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

/**
 * Whether the patient was e-mailed the clinic's answer (0105), for the row.
 * Null when no send is on record (never sent, or before 0105 is applied).
 */
export function answerEmailLine(r: Emailed): string | null {
    if (!r.answer_emailed_at) return null;
    // "Clinic replied" was undone: there is no saved answer to speak of.
    if (r.answer_emailed_current === false && r.clinic_reply !== undefined && !r.clinic_reply?.trim()) {
        return `Patient e-mailed an answer on ${utc(r.answer_emailed_at)}. The answer was withdrawn after that.`;
    }
    return r.answer_emailed_current === false
        ? `Patient e-mailed an earlier answer on ${utc(r.answer_emailed_at)}. The saved answer was changed after that and has not been sent.`
        : `Patient e-mailed the answer on ${utc(r.answer_emailed_at)}.`;
}

/**
 * The question before "E-mail the patient the answer" sends. It names an
 * earlier send this page knows of. A send made after the page loaded is caught
 * by the server (`already_sent`, see sendAnswerEmail), which asks again.
 */
export function answerEmailConfirm(r: Emailed): string {
    if (!r.answer_emailed_at) return 'E-mail the patient the clinic’s answer?';
    return r.answer_emailed_current === false
        ? `The patient was e-mailed an earlier answer on ${utc(r.answer_emailed_at)}. E-mail them the saved answer now?`
        : `The patient was already e-mailed this answer on ${utc(r.answer_emailed_at)}. Send it again?`;
}

/**
 * "E-mail the patient the answer". Asks with what this page knows, then lets the
 * server check: a page loaded before a colleague's send gets `already_sent` back
 * and is asked again, with the server's time, before anything goes out. `again`
 * is sent only once the person has agreed to a second e-mail of the same answer.
 * Resolves to the masked address, or undefined when the person said no. Send errors are thrown.
 */
export async function sendAnswerEmail(o: {
    row: Emailed; ask: (question: string) => Promise<boolean>; send: (again: boolean) => Promise<string>;
}): Promise<string | undefined> {
    if (!await o.ask(answerEmailConfirm(o.row))) return undefined;
    const knownSame = !!o.row.answer_emailed_at && o.row.answer_emailed_current !== false;
    try {
        return await o.send(knownSame);
    } catch (e) {
        if (knownSame || !(e instanceof AnswerEmailError) || e.code !== 'already_sent' || !e.sentAt) throw e;
        if (!await o.ask(answerEmailConfirm({ answer_emailed_at: e.sentAt, answer_emailed_current: true }))) return undefined;
        return await o.send(true);
    }
}

/**
 * The steps on a row that can be withdrawn when they were recorded by mistake
 * (wrong question, or before it happened). The database puts the status back
 * to the furthest stage still on record. Not on closed rows (reopen first),
 * and not a contact that an appointment date records: that is cleared in Trip
 * requests, which the database also insists on.
 */
export function undoSteps(r: Pick<QueueRow, 'status' | 'contacted_at' | 'replied_at' | 'appointment_on'>):
    { step: UndoStep; label: string; confirm: string }[] {
    if (r.status === 'closed') return [];
    const out: { step: UndoStep; label: string; confirm: string }[] = [];
    if ((r.contacted_at || r.status === 'contacted') && !r.appointment_on) out.push({
        step: 'undo-contacted', label: 'Not contacted',
        confirm: 'Withdraw “clinic contacted” on this question? Its contact time is cleared and, unless a reply is recorded, it goes back to new and the daily chase lists it again.',
    });
    if (r.replied_at) out.push({
        step: 'undo-replied', label: 'Not a reply',
        confirm: 'Withdraw the clinic’s reply on this question? The answer and its time are deleted, it waits for the clinic again and leaves the 24-hour measure.',
    });
    return out;
}

/**
 * A `datetime-local` value (the admin's own clock) as an ISO time, or null when
 * empty or not a date. The database refuses future times and times before the question.
 */
export function localToIso(v: string): string | null {
    if (!v.trim()) return null;
    const t = new Date(v);
    return Number.isNaN(t.getTime()) ? null : t.toISOString();
}
