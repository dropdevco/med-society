import { useEffect, useMemo, useState } from 'react';
import { answerLine, byClinic, createVisitLoader, VISIT_LOAD_START, type VisitAnswer, type VisitLoadState } from '../../utils/visitFeedbackAdmin';
import { Card } from './charts';

const LATEST = 30;
/** admin_visit_feedback() returns at most 500. */
const LIMIT = 500;

/** The answers per clinic and the newest ones. No effects, so the self-test can render it. */
export function VisitFeedbackTable({ rows, limit }: { rows: VisitAnswer[]; limit: number }) {
    if (rows.length === 0) {
        return <p className="adm-empty">No answers yet. A patient answers from the “How did your visit go?” link for their question.</p>;
    }
    const clinics = byClinic(rows);
    return <>
        <div className="adm-tablewrap">
            <table className="adm-table">
                <thead><tr><th>Clinic</th><th>Answers</th><th>Went</th><th>Did not go</th><th>Moved</th><th>Rating</th><th>Would recommend</th><th>Comments</th></tr></thead>
                <tbody>
                    {clinics.map((c) => (
                        <tr key={c.key}>
                            <td>{c.providerId ? <a href={`/providers/${c.providerId}`} target="_blank" rel="noreferrer">{c.name}</a> : c.name}</td>
                            <td>{c.answers}</td>
                            <td>{c.went}</td>
                            <td>{c.notWent}</td>
                            <td>{c.rescheduled}</td>
                            <td>{c.rating === null ? '—' : `${c.rating.toFixed(1)} (${c.rated} rated)`}</td>
                            <td>{c.recommendYes + c.recommendNo ? `${c.recommendYes} yes, ${c.recommendNo} no` : '—'}</td>
                            <td>{c.comments}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
        <p className="adm-empty">Rating is the mean of the 1–5 answers from patients who went; “—” means nobody rated. Answers are private to the team and never shown on a profile. A clinic whose listing was removed keeps its own row, but its link no longer opens a page.{rows.length >= limit ? ` Only the newest ${limit} answers are counted.` : ''}</p>
        <h4 style={{ margin: '12px 0 4px' }}>Newest answers</h4>
        {rows.slice(0, LATEST).map((r) => (
            <div key={r.inquiry_id} className="adm-line">
                <b>{r.patient_name} → {r.provider_name ?? 'unknown clinic'}</b>
                <span>{answerLine(r)} · {r.updated_at.slice(0, 16).replace('T', ' ')} UTC{r.appointment_on ? ` · appointment ${r.appointment_on}` : ''}{r.language === 'es' ? ' · Spanish' : r.language === 'en' ? ' · English' : ''}</span>
                {r.comment && <p style={{ whiteSpace: 'pre-wrap', margin: '6px 0' }}>{r.comment}</p>}
            </div>
        ))}
    </>;
}

/** The card's body for one load state. No effects, so the self-test can render each state. */
export function VisitFeedbackBody({ state, onRetry }: { state: VisitLoadState; onRetry: () => void }) {
    if (state.error) {
        return <p className="adm-err" role="alert">Could not load the answers: {state.error} <button type="button" className="adm-link" onClick={onRetry}>Try again</button></p>;
    }
    if (state.rows === null) return <p className="adm-empty" role="status">Loading…</p>;
    return <>
        {state.loading && <p className="adm-empty" role="status">Reloading…</p>}
        <VisitFeedbackTable rows={state.rows} limit={LIMIT} />
    </>;
}

/**
 * Admin → Feedback: what patients said about their visits (migration 0074). Read-only.
 * `fetchAnswers` is fetchVisitAnswers (src/lib/visitFeedbackAdmin.ts), passed in so this
 * file needs no Supabase client and the self-test can render it. `reloadKey` is the website
 * feedback object: Admin's Refresh replaces it, and then the answers load again.
 */
export function VisitFeedbackCard({ fetchAnswers, reloadKey }: { fetchAnswers: (limit: number) => Promise<VisitAnswer[]>; reloadKey?: unknown }) {
    const [state, setState] = useState<VisitLoadState>(VISIT_LOAD_START);
    const loader = useMemo(() => createVisitLoader(fetchAnswers, LIMIT, setState), [fetchAnswers]);
    useEffect(() => { void loader.sync(reloadKey); }, [loader, reloadKey]);
    return (
        <Card title="How visits went" hint="patients’ answers to “How did your visit go?”, per clinic" wide>
            <VisitFeedbackBody state={state} onRetry={() => void loader.load()} />
        </Card>
    );
}
