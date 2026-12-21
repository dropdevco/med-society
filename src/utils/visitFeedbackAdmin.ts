/**
 * Admin: "How did your visit go?" answers, counted per clinic (admin_visit_feedback,
 * migration 0074). Pure, so scripts/visit-feedback-admin-selftest.ts checks it offline.
 */

/** One row of admin_visit_feedback(). */
export interface VisitAnswer {
    inquiry_id: string; provider_id: string | null; provider_name: string | null; patient_name: string;
    appointment_on: string | null; went: 'yes' | 'no' | 'rescheduled'; rating: number | null;
    would_recommend: boolean | null; comment: string | null; language: string | null;
    created_at: string; updated_at: string;
}

export interface ClinicFeedback {
    /** provider_id, or the name when the listing id is missing. */
    key: string;
    providerId: string | null;
    name: string;
    answers: number;
    went: number; notWent: number; rescheduled: number;
    /** Mean of the ratings given, or null when nobody rated. Never a guess. */
    rating: number | null; rated: number;
    recommendYes: number; recommendNo: number;
    comments: number;
    /** The newest answer for this clinic (ISO time). */
    latest: string;
}

const UNKNOWN = 'Unknown clinic';

/** Answers grouped per clinic, the clinic with the most answers first, then the newest. */
export function byClinic(rows: VisitAnswer[]): ClinicFeedback[] {
    const out = new Map<string, ClinicFeedback & { sum: number }>();
    for (const r of rows) {
        // Two listings can share a name, so the id groups; the name is only a fallback.
        const key = r.provider_id ?? `name:${((r.provider_name ?? '').trim() || UNKNOWN).toLowerCase()}`;
        const c = out.get(key) ?? {
            key, providerId: r.provider_id, name: r.provider_name?.trim() || UNKNOWN, answers: 0, went: 0, notWent: 0, rescheduled: 0,
            rating: null, rated: 0, sum: 0, recommendYes: 0, recommendNo: 0, comments: 0, latest: r.updated_at,
        };
        c.answers++;
        if (r.went === 'yes') c.went++; else if (r.went === 'no') c.notWent++; else c.rescheduled++;
        if (r.went === 'yes' && r.rating !== null && r.rating >= 1 && r.rating <= 5) { c.rated++; c.sum += r.rating; }
        if (r.would_recommend === true) c.recommendYes++;
        if (r.would_recommend === false) c.recommendNo++;
        if (r.comment?.trim()) c.comments++;
        if (r.updated_at > c.latest) c.latest = r.updated_at;
        out.set(key, c);
    }
    return [...out.values()]
        .map(({ sum, ...c }) => ({ ...c, rating: c.rated ? Math.round((sum / c.rated) * 10) / 10 : null }))
        .sort((a, b) => b.answers - a.answers || b.latest.localeCompare(a.latest) || a.name.localeCompare(b.name));
}

export const WENT_LABEL: Record<VisitAnswer['went'], string> = { yes: 'Went', no: 'Did not go', rescheduled: 'Moved to another day' };

/** "Went · 4/5 · would recommend", for one answer. */
export function answerLine(r: VisitAnswer): string {
    const parts = [WENT_LABEL[r.went]];
    if (r.rating !== null) parts.push(`${r.rating}/5`);
    if (r.would_recommend !== null) parts.push(r.would_recommend ? 'would recommend' : 'would not recommend');
    return parts.join(' · ');
}

/** What the card shows: the rows (null until the first load), an error, and whether a load is running. */
export interface VisitLoadState { rows: VisitAnswer[] | null; error: string; loading: boolean }

export const VISIT_LOAD_START: VisitLoadState = { rows: null, error: '', loading: true };

/**
 * Loads the answers for VisitFeedbackCard. Pure (no React), so the self-test runs it.
 * - `load()` clears the error and sets `loading` at once, so Try again shows it started.
 * - `sync(key)` loads when `key` differs from the last one seen (always on the first call):
 *   the card passes the website feedback object, a new one after each Admin Refresh.
 * - A reply that a newer load has overtaken is dropped.
 */
export function createVisitLoader(
    fetchAnswers: (limit: number) => Promise<VisitAnswer[]>,
    limit: number,
    onChange: (s: VisitLoadState) => void,
) {
    let state: VisitLoadState = VISIT_LOAD_START;
    let seq = 0;
    let seen: { key: unknown } | null = null;
    const set = (s: VisitLoadState) => { state = s; onChange(s); };
    const load = (): Promise<void> => {
        const mine = ++seq;
        set({ ...state, error: '', loading: true });
        return fetchAnswers(limit).then(
            (rows) => { if (mine === seq) set({ rows, error: '', loading: false }); },
            (e: Error) => { if (mine === seq) set({ ...state, error: loadProblem(e?.message ?? String(e)), loading: false }); },
        );
    };
    const sync = (key: unknown): Promise<void> | null => {
        if (seen && Object.is(seen.key, key)) return null;
        seen = { key };
        return load();
    };
    return { load, sync };
}

/** What to say when the answers cannot be read. */
export function loadProblem(message: string): string {
    return /admin_visit_feedback|could not find the function|PGRST202/i.test(message)
        ? `${message} (is migration 0074 applied?)`
        : message;
}
