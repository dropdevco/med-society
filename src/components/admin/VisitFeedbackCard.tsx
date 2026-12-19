import { useCallback, useEffect, useState } from 'react';
import { answerLine, byClinic, loadProblem, type VisitAnswer } from '../../utils/visitFeedbackAdmin';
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
        <p className="adm-empty">Rating is the mean of the 1–5 answers from patients who went; “—” means nobody rated. Answers are private to the team and never shown on a profile.{rows.length >= limit ? ` Only the newest ${limit} answers are counted.` : ''}</p>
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

/**
 * Admin → Feedback: what patients said about their visits (migration 0074). Read-only.
 * `fetchAnswers` is fetchVisitAnswers (src/lib/visitFeedbackAdmin.ts), passed in so this
 * file needs no Supabase client and the self-test can render it.
 */
export function VisitFeedbackCard({ fetchAnswers }: { fetchAnswers: (limit: number) => Promise<VisitAnswer[]> }) {
    const [rows, setRows] = useState<VisitAnswer[] | null>(null);
    const [error, setError] = useState('');
    const load = useCallback(() => fetchAnswers(LIMIT).then((r) => { setRows(r); setError(''); }, (e: Error) => setError(loadProblem(e.message))), [fetchAnswers]);
    useEffect(() => { void load(); }, [load]);
    return (
        <Card title="How visits went" hint="patients’ answers to “How did your visit go?”, per clinic" wide>
            {error ? <p className="adm-err" role="alert">Could not load the answers: {error} <button type="button" className="adm-link" onClick={() => void load()}>Try again</button></p>
                : rows === null ? <p className="adm-empty">Loading…</p>
                : <VisitFeedbackTable rows={rows} limit={LIMIT} />}
        </Card>
    );
}
