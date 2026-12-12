import { useCallback, useEffect, useState } from 'react';
import { fetchInquiryQueue, markInquiry, type QueueStep } from '../../lib/inquiryQueue';
import { inView, localToIso, overdue, queueCounts, stageLine, type QueueRow, type QueueView } from '../../utils/inquiryQueue';
import { Card } from './charts';
import { Select } from '../form/Select';

/**
 * Patient questions and what happened next (migration 0072). The team records
 * when it reached the clinic, what the clinic answered and when, and closes the
 * question. Nothing here messages the patient or the clinic.
 */
export function InquiryQueuePanel({ onChanged }: { onChanged?: () => void }) {
    // The waiting times are measured against when the rows were loaded.
    const [data, setData] = useState<{ rows: QueueRow[]; now: number } | null>(null);
    const [error, setError] = useState('');
    const [view, setView] = useState<QueueView>('waiting');
    const load = useCallback(() => fetchInquiryQueue().then((r) => { setData({ rows: r, now: Date.now() }); setError(''); }, (e: Error) => setError(e.message)), []);
    useEffect(() => { void load(); }, [load]);
    const saved = () => { void load(); onChanged?.(); };
    const rows = data?.rows ?? null;
    const now = data?.now ?? 0;
    const shown = (rows ?? []).filter((r) => inView(r, view, now));
    const c = queueCounts(rows ?? [], now);
    return (
        <div className="adm-stack">
            <div className="adm-tools">
                <label className="adm-sel">Show
                    <Select value={view} onChange={(v) => setView(v as QueueView)}>
                        <option value="waiting">Waiting for the clinic</option>
                        <option value="late">Waiting over 24 hours</option>
                        <option value="open">Not closed</option>
                        <option value="all">All recent questions</option>
                    </Select>
                </label>
                <span className="adm-empty">
                    {rows ? `${c.waiting} waiting for the clinic, ${c.late} of them over 24 h. ${c.replied ? `${c.within24h} of ${c.replied} recorded replies came within 24 h.` : 'No clinic replies recorded yet.'} Counts cover the newest ${rows.length} questions.` : ''}
                </span>
            </div>
            <p className="adm-empty">Record each step when it happens, or give the real time if you record it later. This does not message the patient or the clinic.</p>
            {error && <p className="adm-err" role="alert">Could not load the queue: {error}{/admin_inquiry_queue/.test(error) ? ' (is migration 0072 applied?)' : ''}</p>}
            <Card title="Patient questions" wide>
                {rows === null && !error ? <p className="adm-empty">Loading…</p> : shown.length === 0 ? <p className="adm-empty">Nothing here.</p> : shown.map((r) => (
                    <QueueItem key={r.id} r={r} late={overdue(r, now)} now={now} onSaved={saved} />
                ))}
            </Card>
        </div>
    );
}

function QueueItem({ r, late, now, onSaved }: { r: QueueRow; late: boolean; now: number; onSaved: () => void }) {
    const [when, setWhen] = useState('');
    const [reply, setReply] = useState(r.clinic_reply ?? '');
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState('');
    const run = async (step: QueueStep) => {
        const at = localToIso(when);
        if (when.trim() && !at) { setProblem('That time is not a date.'); return; }
        if (step === 'replied' && !reply.trim()) { setProblem('Write what the clinic said.'); return; }
        setBusy(true);
        setProblem('');
        try {
            await markInquiry(r.id, step, step === 'closed' || step === 'reopen' ? null : at, step === 'replied' ? reply.trim() : null);
            setWhen('');
            onSaved();
        } catch (e) { setProblem((e as Error).message); } finally { setBusy(false); }
    };
    const closed = r.status === 'closed';
    return (
        <div className="adm-line">
            <b>{r.patient_name} → {r.provider_name ?? 'unknown clinic'}{late ? ' · over 24 h' : ''}</b>
            <span>Sent {r.created_at.slice(0, 16).replace('T', ' ')} UTC · {r.language === 'es' ? 'Spanish' : r.language === 'en' ? 'English' : 'language unknown'}{r.preferred_time ? ` · prefers ${r.preferred_time}` : ''}</span>
            <p style={{ whiteSpace: 'pre-wrap', margin: '6px 0' }}>{r.message}</p>
            <span>{stageLine(r, now)}</span>
            {r.clinic_reply && <p style={{ whiteSpace: 'pre-wrap', margin: '6px 0' }}><b>Clinic said:</b> {r.clinic_reply}</p>}
            <span className="adm-tools" style={{ margin: '8px 0 0', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                {!closed && <>
                    <label className="adm-sel">When (empty = now)<input className="adm-input" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></label>
                    <label className="adm-sel" style={{ flex: '1 1 18rem' }}>The clinic’s answer
                        <textarea className="adm-input adm-input-lg" rows={2} maxLength={2000} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="What the clinic said, as close to their words as you can" />
                    </label>
                    <button type="button" className="adm-btn ghost" disabled={busy} onClick={() => void run('contacted')}>{r.contacted_at ? 'Update contact time' : 'Clinic contacted'}</button>
                    <button type="button" className="adm-btn" disabled={busy || !reply.trim()} onClick={() => void run('replied')}>{r.replied_at ? 'Update reply' : 'Clinic replied'}</button>
                </>}
                <button type="button" className="adm-link" disabled={busy} onClick={() => void run(closed ? 'reopen' : 'closed')}>{closed ? 'Reopen' : 'Close'}</button>
            </span>
            {problem && <p className="adm-err" role="alert">{problem}</p>}
        </div>
    );
}
