import { useCallback, useEffect, useState } from 'react';
import { fetchInquiryQueue, markInquiry, markVisit, type QueueStep, type VisitStep } from '../../lib/inquiryQueue';
import { answerEmailLine, clinicToday, inView, offerAnswerEmail, overdue, queueCounts, sendAnswerEmail, stageLine, stepArgs, undoSteps, visitChoices, visitCounts, visitHint, visitLine, type QueueRow, type QueueView } from '../../utils/inquiryQueue';
import { Card } from './charts';
import { Select } from '../form/Select';
import { emailClinicAnswer } from '../../lib/inquiryAnswer';
import { confirmDialog } from '../form/confirm';
import { VISIT_FEEDBACK_ON, feedbackLink } from '../../utils/visitFeedback';
import { canAskFeedback } from '../../utils/visitFeedbackAsk';
import { emailFeedbackLink } from '../../lib/visitFeedbackAsk';

/**
 * Patient questions and what happened next (migration 0072). The team records
 * when it reached the clinic, what the clinic answered and when, and closes the
 * question. Nothing here messages the clinic; the patient gets an e-mail only
 * when an admin confirms one (the answer, offered right after it is saved, or
 * the feedback link).
 */
export function InquiryQueuePanel({ onChanged }: { onChanged?: () => void }) {
    // The waiting times are measured against when the rows were loaded.
    const [data, setData] = useState<{ rows: QueueRow[]; now: number } | null>(null);
    const [error, setError] = useState('');
    const [view, setView] = useState<QueueView>('waiting');
    // Said at panel level: a saved reply can move the question out of the view shown, and remounts its row.
    const [notice, setNotice] = useState('');
    const load = useCallback(() => fetchInquiryQueue().then((r) => { setData({ rows: r, now: Date.now() }); setError(''); }, (e: Error) => setError(e.message)), []);
    useEffect(() => { void load(); }, [load]);
    const saved = (n?: string) => { setNotice(n ?? ''); void load(); onChanged?.(); };
    const rows = data?.rows ?? null;
    const now = data?.now ?? 0;
    const shown = (rows ?? []).filter((r) => inView(r, view, now));
    const c = queueCounts(rows ?? [], now);
    const v = visitCounts(rows ?? [], now);
    return (
        <div className="adm-stack">
            <div className="adm-tools">
                <label className="adm-sel">Show
                    <Select value={view} onChange={(v) => setView(v as QueueView)}>
                        <option value="waiting">Waiting for the clinic</option>
                        <option value="late">Waiting over 24 hours</option>
                        <option value="visit">Appointment passed, visit not marked</option>
                        <option value="open">Not closed</option>
                        <option value="older">Older, marked contacted with no time</option>
                        <option value="all">All recent questions</option>
                    </Select>
                </label>
                <span className="adm-empty">
                    {rows ? `${c.waiting} waiting for the clinic, ${c.late} of them over 24 h. ${c.replied ? `${c.within24h} of ${c.replied} recorded replies came within 24 h.` : 'No clinic replies recorded yet.'} An appointment date from Trip requests counts as the reply.${c.older ? ` ${c.older} older question(s) were marked contacted before this queue, with no time recorded: they are not counted as waiting; close them or press Clinic contacted to track them.` : ''} Visits: ${v.attended} went, ${v.noShow} no-show, ${v.unmarked} appointment(s) passed and not marked. ${v.rescheduled} question(s) had the appointment rescheduled at least once, with or without a new date yet (also counted in went or no-show once the new date is marked). Counts cover the newest ${rows.length} questions.` : ''}
                </span>
            </div>
            <p className="adm-empty">Record each step when it happens, or give the real time if you record it later. This does not message the clinic. After you save the clinic’s answer you are asked whether to e-mail it to the patient.</p>
            {notice && <p className="adm-empty" role="status">{notice}</p>}
            {error && <p className="adm-err" role="alert">Could not load the queue: {error}{/admin_inquiry_queue/.test(error) ? ' (is migration 0072 applied?)' : ''}</p>}
            <Card title="Patient questions" wide>
                {rows === null && !error ? <p className="adm-empty">Loading…</p> : shown.length === 0 ? <p className="adm-empty">Nothing here.</p> : shown.map((r) => (
                    // Keyed on the saved answer too, so the answer box shows another admin's correction after a reload.
                    <QueueItem key={`${r.id}:${r.clinic_reply ?? ''}`} r={r} late={overdue(r, now)} now={now} onSaved={saved} onStart={() => setNotice('')} />
                ))}
            </Card>
        </div>
    );
}

/**
 * The patient's "How did your visit go?" link for this question, to paste into
 * a message to the patient. It opens only for the account that sent the question.
 */
function FeedbackLink({ providerId, inquiryId }: { providerId: string; inquiryId: string }) {
    const [note, setNote] = useState('');
    const link = feedbackLink(window.location.origin, providerId, inquiryId);
    const copy = () => Promise.resolve().then(() => navigator.clipboard.writeText(link)).then(
        () => setNote('Copied. It opens only for the patient’s own account.'),
        () => setNote(link), // No clipboard (http, or permission refused): show it to copy by hand.
    );
    return <>
        <button type="button" className="adm-link" title={link} onClick={() => void copy()}>Copy feedback link</button>
        {note && <span role="status" style={{ overflowWrap: 'anywhere' }}>{note}</span>}
    </>;
}

function QueueItem({ r, late, now, onSaved, onStart }: { r: QueueRow; late: boolean; now: number; onSaved: (notice?: string) => void; onStart: () => void }) {
    const [when, setWhen] = useState('');
    const [reply, setReply] = useState(r.clinic_reply ?? '');
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState('');
    const run = async (step: QueueStep) => {
        const args = stepArgs(step, when, reply);
        if ('problem' in args) { setProblem(args.problem); return; }
        onStart(); // An earlier row's notice must not stay above this row's error.
        setBusy(true);
        setProblem('');
        try {
            await markInquiry(r.id, step, args.at, args.reply);
            setWhen('');
            const notice = step === 'replied' ? await offerAnswerEmail({
                patient: r.patient_name, before: r.clinic_reply, saved: args.reply,
                ask: (q) => confirmDialog(q, { confirm: 'Send e-mail', cancel: 'Not now' }),
                send: () => emailClinicAnswer(r.id),
            }) : undefined;
            onSaved(notice);
        } catch (e) { setProblem((e as Error).message); } finally { setBusy(false); }
    };
    const [sentTo, setSentTo] = useState('');
    const sendAnswer = async () => {
        // The server refuses an answer it already sent (a colleague may have sent it after this page loaded);
        // sendAnswerEmail then asks again with the server's time. Reloaded after a send, so the line shows at once.
        try {
            const to = await sendAnswerEmail({
                row: r,
                ask: (q) => confirmDialog(q, { confirm: 'Send' }),
                send: (again) => { onStart(); setBusy(true); setProblem(''); return emailClinicAnswer(r.id, again); },
            });
            if (to) { setSentTo(to); onSaved(); }
        } catch (e) { setProblem((e as Error).message); } finally { setBusy(false); }
    };
    const [askedTo, setAskedTo] = useState('');
    const askFeedback = async () => {
        if (!await confirmDialog(`E-mail ${r.patient_name} the “How did your visit go?” link, in the language they wrote in? An e-mail cannot be taken back.`, { confirm: 'Send' })) return;
        onStart(); setBusy(true); setProblem('');
        try { setAskedTo(await emailFeedbackLink(r.id)); } catch (e) { setProblem((e as Error).message); } finally { setBusy(false); }
    };
    const visit = async (step: VisitStep, confirm?: string) => {
        if (confirm && !await confirmDialog(confirm, { confirm: 'Clear', danger: true })) return;
        onStart();
        setBusy(true);
        setProblem('');
        try {
            await markVisit(r.id, step);
            onSaved();
        } catch (e) {
            const m = (e as Error).message;
            setProblem(/admin_visit_mark/.test(m) ? `${m} (is migration 0080 applied?)` : m);
        } finally { setBusy(false); }
    };
    const today = clinicToday(now);
    const vLine = visitLine(r, today);
    const choices = visitChoices(r, today);
    const hint = visitHint(r, today);
    const hintId = `visit-hint-${r.id}`;
    const closed = r.status === 'closed';
    return (
        <div className="adm-line">
            <b>{r.patient_name} → {r.provider_name ?? 'unknown clinic'}{late ? ' · over 24 h' : ''}</b>
            <span>Sent {r.created_at.slice(0, 16).replace('T', ' ')} UTC · {r.language === 'es' ? 'Spanish' : r.language === 'en' ? 'English' : 'language unknown'}{r.preferred_time ? ` · prefers ${r.preferred_time}` : ''}</span>
            <p style={{ whiteSpace: 'pre-wrap', margin: '6px 0' }}>{r.message}</p>
            <span>{stageLine(r, now)}</span>
            {r.clinic_reply && <p style={{ whiteSpace: 'pre-wrap', margin: '6px 0' }}><b>Clinic said:</b> {r.clinic_reply}</p>}
            {answerEmailLine(r) && <span>{answerEmailLine(r)}</span>}
            {(vLine || choices.length > 0) && (
                // Did the patient go? Recorded on closed questions too: a question is often closed before the visit.
                <span className="adm-tools" style={{ margin: '8px 0 0', flexWrap: 'wrap', alignItems: 'center' }}>
                    {vLine && <span>Visit: {vLine}</span>}
                    {choices.map((ch) => (
                        <button key={ch.step} type="button" className={ch.step === 'clear' ? 'adm-link' : 'adm-btn ghost'}
                            disabled={busy || ch.disabled !== null} title={ch.disabled ?? undefined}
                            aria-describedby={hint && (ch.step === 'attended' || ch.step === 'no_show') ? hintId : undefined}
                            onClick={() => void visit(ch.step, ch.confirm)}>{ch.label}</button>
                    ))}
                    {hint && <span id={hintId}>{hint}</span>}
                </span>
            )}
            <span className="adm-tools" style={{ margin: '8px 0 0', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                {!closed && <>
                    <label className="adm-sel">{r.replied_at ? 'When (empty = now; Update reply keeps the saved reply time)' : 'When (empty = now)'}<input className="adm-input" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></label>
                    <label className="adm-sel" style={{ flex: '1 1 18rem' }}>The clinic’s answer
                        <textarea className="adm-input adm-input-lg" rows={2} maxLength={2000} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="What the clinic said, as close to their words as you can" />
                    </label>
                    <button type="button" className="adm-btn ghost" disabled={busy} onClick={() => void run('contacted')}>{r.contacted_at ? 'Update contact time' : 'Clinic contacted'}</button>
                    <button type="button" className="adm-btn" disabled={busy || !reply.trim()} onClick={() => void run('replied')}>{r.replied_at ? 'Update reply' : 'Clinic replied'}</button>
                    {r.replied_at && r.clinic_reply && <button type="button" className="adm-btn ghost" disabled={busy} onClick={() => void sendAnswer()}>E-mail the patient the answer</button>}
                    {sentTo && <span>Sent to {sentTo}.</span>}
                    {undoSteps(r).map((u) => (
                        <button key={u.step} type="button" className="adm-link" disabled={busy}
                            onClick={() => void confirmDialog(u.confirm, { confirm: u.label, danger: true }).then((ok) => { if (ok) void run(u.step); })}>{u.label}</button>
                    ))}
                </>}
                <button type="button" className="adm-link" disabled={busy} onClick={() => void run(closed ? 'reopen' : 'closed')}>{closed ? 'Reopen' : 'Close'}</button>
                {VISIT_FEEDBACK_ON && r.provider_id && <FeedbackLink providerId={r.provider_id} inquiryId={r.id} />}
                {VISIT_FEEDBACK_ON && canAskFeedback(r, now) && <button type="button" className="adm-link" disabled={busy} onClick={() => void askFeedback()}>E-mail the feedback link</button>}
                {askedTo && <span role="status">Feedback link sent to {askedTo}.</span>}
            </span>
            {problem && <p className="adm-err" role="alert">{problem}</p>}
        </div>
    );
}
