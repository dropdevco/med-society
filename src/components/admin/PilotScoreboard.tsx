import { useEffect, useState } from 'react';
import { NOT_MEASURED, scoreboard, share, type ScoreRow } from '../../utils/pilotScoreboard';
import type { QueueRow } from '../../utils/inquiryQueue';
import { Card } from './charts';

const LIMIT = 500;

/**
 * Lane 1 pilot scoreboard on the Admin overview: questions sent per Tijuana
 * day and what happened to them. `load` is fetchInquiryQueue
 * (src/lib/inquiryQueue.ts), the same admin-only queue as the Inquiries tab
 * (migration 0072); the database refuses anyone else. It is passed in so the
 * self-test can render this file without a Supabase client.
 */
export function PilotScoreboard({ load }: { load: (limit: number) => Promise<QueueRow[]> }) {
    const [data, setData] = useState<{ rows: QueueRow[]; now: number } | null>(null);
    const [error, setError] = useState('');
    useEffect(() => {
        let live = true;
        load(LIMIT).then((rows) => { if (live) setData({ rows, now: Date.now() }); }, (e: Error) => { if (live) setError(e.message); });
        return () => { live = false; };
    }, [load]);
    return (
        <Card title="Pilot scoreboard" hint="patient questions by the Tijuana day they were sent" wide>
            {error ? <p className="adm-err" role="alert">Could not load the scoreboard: {error}{/admin_inquiry_queue/.test(error) ? ' (is migration 0072 applied?)' : ''}</p>
                : !data ? <p className="adm-empty">Loading…</p>
                : <ScoreboardTable rows={data.rows} now={data.now} loadedAll={data.rows.length < LIMIT} />}
        </Card>
    );
}

/** The table itself, from rows already loaded. Rendered by the self-test too. */
export function ScoreboardTable({ rows, now, loadedAll }: { rows: QueueRow[]; now: number; loadedAll: boolean }) {
    const s = scoreboard(rows, now, 14, loadedAll);
    const line = (r: ScoreRow, total = false) => (
        <tr key={r.day}>
            {total ? <th scope="row">{r.day}</th> : <td>{r.day}</td>}
            <td className="n">{r.sent}</td>
            <td className="n">{r.contacted}</td>
            <td className="n">{r.answered}</td>
            <td className="n">{r.sent ? share(r.within24h, r.due24h) : ''}</td>
            <td className="n">{r.waiting}</td>
            <td className="n">{r.appointment}</td>
        </tr>
    );
    return (
        <>
            <div className="adm-tablewrap">
                <table className="adm-table">
                    <thead>
                        <tr><th>Sent on</th><th className="n">Questions sent</th><th className="n">Clinic contacted</th><th className="n">Clinic answered</th>
                            <th className="n">Answered within 24 h</th><th className="n">Still waiting</th><th className="n">Appointment set</th></tr>
                    </thead>
                    <tbody>
                        {line(s.last7, true)}
                        {line(s.prev7, true)}
                        {s.days.map((d) => line(d))}
                    </tbody>
                </table>
            </div>
            <p className="adm-empty">
                Each row counts the questions sent that day and fills in as the team records steps in the Inquiries tab.
                “Answered” is a written reply or an appointment date, as in the queue; “Within 24 h” counts questions with a recorded answer time plus those still waiting after 24 hours, which count as misses. Questions closed without an answer, older questions marked contacted with no time, and answers with no time recorded are left out, as in the Inquiries tab. Because of the late questions, this rate can be lower than the tab’s “recorded replies came within 24 h”, which leaves them out.
                All regions are counted (the queue does not carry the region).
                {s.partial ? ` Only the newest ${rows.length} questions were loaded, so the oldest days shown may be missing some.` : ''}
            </p>
            <p className="adm-empty"><b>Not measured yet:</b></p>
            <ul className="adm-attn">{NOT_MEASURED.map((m) => <li key={m.label}><b>{m.label}</b>: {m.why}</li>)}</ul>
        </>
    );
}
