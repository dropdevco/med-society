import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card, Kpi } from './charts';
import { Select } from '../form/Select';
import { fetchInquiryQueue, recordInquiryStep, type QueueStep } from '../../lib/inquiryQueue';
import { age, overdue, replyHours, stage, summarize, toLocalInput, type QueueRow, type Stage } from '../../utils/inquiryQueue';

const STAGE_LABEL: Record<Stage, string> = { new: 'New', contacted: 'Clinic contacted', replied: 'Clinic replied', closed: 'Closed' };
type Filter = 'open' | 'waiting' | 'all';

/**
 * Patient questions (migration 0072). Doctors cannot see these, so the team
 * passes each one to the clinic and records here when it did, what the clinic
 * answered and when. The reply time is what "replied within 24 hours" counts.
 * The database refuses all of this to non-admins.
 */
export function InquiryQueuePanel() {
    const [list, setList] = useState<QueueRow[] | null>(null);
    const [error, setError] = useState('');
    const [filter, setFilter] = useState<Filter>('open');
    const load = useCallback(() => fetchInquiryQueue().then((l) => { setList(l); setError(''); }, (e: Error) => setError(e.message)), []);
    useEffect(() => { void load(); }, [load]);

    const rows = list ?? [];
    const sum = summarize(rows);
    const shown = rows.filter((r) => filter === 'all' || (filter === 'open' ? stage(r) !== 'closed' : stage(r) === 'new' || stage(r) === 'contacted'));
    return (
        <div className="adm-stack">
            {error && <p className="adm-err" role="alert">Could not load questions: {error}. If this says the function does not exist, migration 0072 is not applied yet.</p>}
            {list && (
                <div className="adm-kpis">
                    <Kpi label="Waiting for the clinic" value={sum.waiting} sub={sum.overdue ? `${sum.overdue} over 24 h` : 'none over 24 h'} tone={sum.overdue ? 'warn' : undefined} />
                    <Kpi label="Replied within 24 h" value={sum.replied ? `${sum.within24} of ${sum.replied}` : '–'} sub="of the replies recorded" tone={sum.replied && sum.within24 === sum.replied ? 'good' : undefined} />
                    <Kpi label="Questions shown" value={sum.total} sub="the latest 200" />
                </div>
            )}
            <div className="adm-tools">
                <label className="adm-sel">Show
                    <Select value={filter} onChange={(v) => setFilter(v as Filter)}>
                        <option value="open">Not closed</option>
                        <option value="waiting">Waiting for the clinic</option>
                        <option value="all">All recent questions</option>
                    </Select>
                </label>
                <span className="adm-empty">
                    Record each step when it happens. The patient and the clinic are not told by this; write to them as usual.
                </span>
            </div>
            <Card title="Patient questions" wide>
                {list === null ? <p className="adm-empty">{error ? 'Nothing loaded.' : 'Loading…'}</p>
                    : shown.length === 0 ? <p className="adm-empty">Nothing here.</p>
                    : shown.map((r) => <QuestionRow key={r.id} r={r} onSaved={() => void load()} />)}
            </Card>
        </div>
    );
}

function QuestionRow({ r, onSaved }: { r: QueueRow; onSaved: () => void }) {
    const s = stage(r);
    const [replying, setReplying] = useState(false);
    const [reply, setReply] = useState(r.clinic_reply ?? '');
    const [at, setAt] = useState(() => toLocalInput(r.replied_at));
    const [notes, setNotes] = useState(r.notes ?? '');
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState('');

    const run = async (step: QueueStep, opts: { reply?: string; at?: string; notes?: string } = {}) => {
        setBusy(true);
        setProblem('');
        try { await recordInquiryStep(r.id, step, opts); setReplying(false); onSaved(); }
        catch (e) { setProblem((e as Error).message); }
        finally { setBusy(false); }
    };
    const saveReply = () => {
        if (!reply.trim()) { setProblem('Write what the clinic answered.'); return; }
        const when = new Date(at);
        if (Number.isNaN(when.getTime())) { setProblem('Pick when the clinic replied.'); return; }
        void run('replied', { reply, at: when.toISOString() });
    };
    const hours = replyHours(r);
    const waited = (Date.now() - Date.parse(r.created_at)) / 3_600_000;
    const late = overdue(r);

    return (
        <div className="adm-line">
            <b>
                {r.patient_name} → {r.provider_id ? <Link to={`/providers/${r.provider_id}`}>{r.provider_name ?? 'clinic'}</Link> : (r.provider_name ?? 'unknown clinic')}
                {' '}<span className={`adm-badge${s === 'replied' ? ' ok' : ''}`}>{STAGE_LABEL[s]}</span>
                {late && <span className="adm-badge" style={{ color: 'var(--red)' }}> No reply after {age(waited)}</span>}
            </b>
            <span>
                Sent {r.created_at.slice(0, 16).replace('T', ' ')} UTC ({age(waited)} ago) · {r.language === 'es' ? 'Spanish' : 'English'}
                {r.preferred_time ? ` · prefers ${r.preferred_time}` : ''}
                {r.contacted_at ? ` · clinic contacted ${r.contacted_at.slice(0, 16).replace('T', ' ')} UTC` : s === 'contacted' ? ' · contacted (time not recorded)' : ''}
                {hours !== null ? ` · replied after ${age(hours)}` : ''}
            </span>
            <p style={{ whiteSpace: 'pre-wrap', margin: '6px 0' }}>{r.message}</p>
            {r.clinic_reply && !replying && <p style={{ whiteSpace: 'pre-wrap', margin: '0 0 6px' }}><b>Clinic:</b> {r.clinic_reply}</p>}

            <span className="adm-tools" style={{ margin: '4px 0 0', flexWrap: 'wrap' }}>
                {s !== 'closed' && !r.contacted_at && <button type="button" className="adm-btn ghost" disabled={busy} onClick={() => void run('contacted')}>Clinic contacted now</button>}
                {s !== 'closed' && <button type="button" className="adm-btn ghost" disabled={busy} onClick={() => setReplying((v) => !v)}>{replying ? 'Cancel' : r.clinic_reply ? 'Edit reply' : 'Record the reply'}</button>}
                {s !== 'closed'
                    ? <button type="button" className="adm-link" style={{ marginTop: 0 }} disabled={busy} onClick={() => void run('closed')}>Close</button>
                    : <button type="button" className="adm-link" style={{ marginTop: 0 }} disabled={busy} onClick={() => void run('reopened')}>Reopen</button>}
            </span>

            {replying && (
                <span className="adm-tools" style={{ margin: '8px 0 0', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                    <label className="adm-sel" style={{ flex: '1 1 20rem' }}>What the clinic answered
                        <textarea className="adm-input adm-input-lg" rows={3} maxLength={2000} value={reply} onChange={(e) => setReply(e.target.value)} />
                    </label>
                    <label className="adm-sel">When (your clock)
                        <input className="adm-input" type="datetime-local" value={at} max={toLocalInput()} onChange={(e) => setAt(e.target.value)} />
                    </label>
                    <button type="button" className="adm-btn" disabled={busy} onClick={saveReply}>{busy ? 'Saving…' : 'Save reply'}</button>
                </span>
            )}

            <span className="adm-tools" style={{ margin: '8px 0 0', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <label className="adm-sel" style={{ flex: '1 1 20rem' }}>Team note (never shown to the patient or clinic)
                    <input className="adm-input adm-input-lg" maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
                </label>
                {notes !== (r.notes ?? '') && <button type="button" className="adm-link" style={{ marginTop: 0 }} disabled={busy} onClick={() => void run('note', { notes })}>Save note</button>}
            </span>
            {problem && <p className="adm-err" role="alert">{problem}</p>}
        </div>
    );
}
