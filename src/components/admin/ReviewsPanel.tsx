import { useCallback, useEffect, useState } from 'react';
import {
    REVIEW_REASONS, ReviewCallError, decideReply, decideReview, fetchAdminReviews, resolveReports,
    type AdminReviewRow, type AdminReviews, type AdminView, type ReviewReason,
} from '../../lib/reviews';
import { formatVisitMonth } from '../../utils/reviewRules';
import { Card, Kpi } from './charts';
import { fmt } from './format';
import { Select } from '../form/Select';
import { confirmDialog } from '../form/confirm';
import '../reviews/patientReviews.css';

const VIEWS: [AdminView, string][] = [
    ['waiting', 'Reviews waiting'],
    ['replies', 'Replies waiting'],
    ['reported', 'Reported'],
    ['all', 'Recent decisions'],
];

/** The fixed reasons, in the words the writer is shown. Same list for a review and a reply. */
const REASON_LABEL: Record<ReviewReason, string> = {
    private_info: 'Contains private information',
    insult: 'Insults or threats',
    not_a_visit: 'Not about a visit',
    advert: 'Advertising',
    unreadable: 'Unreadable',
    other_person: 'About another person',
};
const REPORT_LABEL: Record<string, string> = {
    private_info: 'Private information',
    insult: 'Insults or threats',
    not_a_patient: 'Writer was not a patient',
    advert: 'Advertising',
    other: 'Other',
};

const CHANGED = 'The text was edited after you opened this page. The list has been reloaded: read it again before deciding.';
const friendly = (e: unknown) => {
    if (e instanceof ReviewCallError) {
        if (e.code === 'changed') return CHANGED;
        if (e.code === 'not_found') return 'This review no longer exists.';
        if (e.code === 'admins_only') return 'Only admins can do this.';
        if (e.code === 'bad_reason') return 'Choose a reason.';
    }
    return (e as Error).message;
};

/**
 * Patient reviews waiting for a person (migration 0090). A review or a
 * doctor's reply shows only after someone publishes it here. The text is never
 * edited. A low rating is never a reason to refuse: only the fixed reasons are.
 */
export function ReviewsPanel({ onChanged }: { onChanged?: () => void }) {
    const [view, setView] = useState<AdminView>('waiting');
    const [data, setData] = useState<{ view: AdminView; value: AdminReviews } | null>(null);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback((v: AdminView) => {
        fetchAdminReviews(v).then((value) => { setData({ view: v, value }); setError(null); }, (e: unknown) => setError(friendly(e)));
    }, []);
    useEffect(() => { load(view); }, [load, view]);
    const changed = () => { load(view); onChanged?.(); };

    if (error && !data) {
        return <p className="adm-err" role="alert">Could not load reviews: {error}. If this is the first time, apply supabase/migrations/0090_patient_reviews.sql.</p>;
    }
    if (!data) return <p className="adm-empty">Loading reviews…</p>;

    const { counts, rows } = data.value;
    const stale = data.view !== view;

    return (
        <div className="adm-stack">
            <div className="adm-kpis">
                <Kpi label="Reviews waiting" value={fmt(counts.waiting)} tone={counts.waiting ? 'warn' : 'good'} sub="not yet on a profile" />
                <Kpi label="Replies waiting" value={fmt(counts.replies)} tone={counts.replies ? 'warn' : 'good'} sub="a doctor's reply to a review" />
                <Kpi label="Reported" value={fmt(counts.reported)} tone={counts.reported ? 'warn' : 'good'} sub="published reviews with open reports" />
                <Kpi label="E-mails failed" value={fmt(counts.failed_emails)} tone={counts.failed_emails ? 'warn' : 'good'} sub="not sent after retries" />
            </div>

            <p className="adm-rule" role="note">
                A low rating is not a reason to refuse a review. Publish it unless it breaks one of the reasons below. You never edit the text: publish it as written or do not publish it. No e-mail carries the review text.
            </p>

            <Card title="Patient reviews" hint={stale ? 'loading…' : `${rows.length} shown`}>
                <div className="adm-tools" role="group" aria-label="Filter reviews">
                    {VIEWS.map(([k, l]) => (
                        <button key={k} type="button" className={`adm-btn${view === k ? '' : ' ghost'}`} aria-pressed={view === k} onClick={() => setView(k)}>{l}</button>
                    ))}
                </div>
                {error && <p className="adm-err" role="alert">{error}</p>}
                {!stale && rows.length === 0 && <p className="adm-empty">Nothing here.</p>}
                {!stale && rows.map((r) => <ReviewRow key={`${r.id}:${r.updated_at}:${r.reply_at ?? ''}:${r.status}:${r.reply_status ?? ''}`} r={r} onChanged={changed} onError={setError} />)}
            </Card>
        </div>
    );
}

function ReviewRow({ r, onChanged, onError }: { r: AdminReviewRow; onChanged: () => void; onError: (m: string | null) => void }) {
    const [reason, setReason] = useState<ReviewReason | ''>('');
    const [replyReason, setReplyReason] = useState<ReviewReason | ''>('');
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<string | null>(null);
    const visit = formatVisitMonth(r.visit_month, 'en');

    /** Runs one decision; a `changed` answer reloads the list so the new text is read again. */
    const run = async (fn: () => Promise<void>) => {
        if (busy) return;
        setBusy(true);
        setMessage(null);
        onError(null);
        try {
            await fn();
            onChanged();
        } catch (e) {
            const text = friendly(e);
            setMessage(text);
            if (e instanceof ReviewCallError && e.code === 'changed') onChanged();
        } finally {
            setBusy(false);
        }
    };

    const reviewPublished = r.status === 'published';
    const replyWaiting = r.reply_body != null && r.reply_status === 'pending';
    const replyPublished = r.reply_body != null && r.reply_status === 'published';

    const takeDown = async () => {
        if (!reason) return;
        const ok = await confirmDialog(`Take this review of ${r.provider_name} off the profile? The writer is told why.`, { confirm: 'Take down', danger: true });
        if (ok) void run(() => decideReview(r.id, 'reject', reason, r.updated_at));
    };
    const takeDownReply = async () => {
        if (!replyReason) return;
        const ok = await confirmDialog(`Take this reply off the profile? The doctor is told why.`, { confirm: 'Take down', danger: true });
        if (ok) void run(() => decideReply(r.id, 'reject', replyReason, r.reply_at));
    };

    return (
        <article className="adm-fb">
            <div className="adm-fb-top">
                <span className={`adm-badge ${r.status === 'pending' ? 'warn' : r.status === 'published' ? 'ok' : 'bad'}`}>
                    {r.status === 'pending' ? 'Waiting' : r.status === 'published' ? 'Published' : 'Not published'}
                </span>
                <b style={{ color: 'var(--white)', fontSize: 14 }}>{r.provider_name}</b>
                <span>{r.provider_city ?? ''}</span>
                <span className="rv-admin-rating" aria-label={`${r.rating} out of 5`}>{'★'.repeat(r.rating)}{'☆'.repeat(5 - r.rating)} {r.rating}/5</span>
            </div>
            <div className="adm-fb-top">
                <span>{r.author_name}{r.show_name ? '' : ' (name hidden)'} · {r.language === 'es' ? 'Spanish' : 'English'}{visit ? ` · visit ${visit}` : ''}{r.visit_confirmed ? ' · visit confirmed' : ''}</span>
                <span>sent {r.created_at.slice(0, 16).replace('T', ' ')} UTC{r.updated_at !== r.created_at ? `, edited ${r.updated_at.slice(0, 16).replace('T', ' ')}` : ''}</span>
                <span>{r.writer_reviews} review(s) by this account{r.writer_account_created_at ? `, account from ${r.writer_account_created_at.slice(0, 10)}` : ''}</span>
            </div>
            <p className="adm-fb-msg" style={{ whiteSpace: 'pre-wrap' }}>{r.body}</p>
            {r.status === 'rejected' && r.reject_reason && <p className="adm-fb-why">Not published: {REASON_LABEL[r.reject_reason]}</p>}

            {r.reports.length > 0 && (
                <div className="rv-admin-reports">
                    <b>Reports ({r.reports.length})</b>
                    <ul>
                        {r.reports.map((x, i) => (
                            <li key={i}>{REPORT_LABEL[x.reason] ?? x.reason}{x.note ? `: ${x.note}` : ''} <span>({x.created_at.slice(0, 10)})</span></li>
                        ))}
                    </ul>
                    <button type="button" className="adm-btn ghost" disabled={busy} onClick={() => void run(() => resolveReports(r.id))}>Resolve reports, keep the review</button>
                </div>
            )}

            <div className="rv-admin-decide">
                {!reviewPublished && (
                    <button type="button" className="adm-btn" disabled={busy} onClick={() => void run(() => decideReview(r.id, 'publish', null, r.updated_at))}>Publish</button>
                )}
                {(reviewPublished || r.status === 'pending') && (
                    <label className="adm-sel">Reason
                        <Select value={reason} onChange={(v) => setReason(v as ReviewReason | '')} aria-label="Reason for not publishing the review">
                            <option value="">Choose a reason</option>
                            {REVIEW_REASONS.map((x) => <option key={x} value={x}>{REASON_LABEL[x]}</option>)}
                        </Select>
                    </label>
                )}
                {reviewPublished ? (
                    <button type="button" className="adm-btn ghost" disabled={busy || !reason} onClick={() => void takeDown()}>Take down</button>
                ) : r.status === 'pending' ? (
                    <button type="button" className="adm-btn ghost" disabled={busy || !reason} onClick={() => void run(() => decideReview(r.id, 'reject', reason || null, r.updated_at))}>Do not publish</button>
                ) : null}
            </div>

            {r.reply_body != null && (
                <div className="rv-admin-reply">
                    <b>Doctor’s reply</b>{' '}
                    <span className={`adm-badge ${r.reply_status === 'pending' ? 'warn' : r.reply_status === 'published' ? 'ok' : 'bad'}`}>
                        {r.reply_status === 'pending' ? 'Waiting' : r.reply_status === 'published' ? 'Published' : 'Not published'}
                    </span>
                    <p className="adm-fb-msg" style={{ whiteSpace: 'pre-wrap' }}>{r.reply_body}</p>
                    {r.reply_status === 'rejected' && r.reply_reject_reason && <p className="adm-fb-why">Not published: {REASON_LABEL[r.reply_reject_reason]}</p>}
                    <p className="adm-fb-why">A reply can reveal that someone was a patient, or why. Do not publish one that does.</p>
                    {(replyWaiting || replyPublished) && (
                        <div className="rv-admin-decide">
                            {replyWaiting && (
                                <button type="button" className="adm-btn" disabled={busy} onClick={() => void run(() => decideReply(r.id, 'publish', null, r.reply_at))}>Publish reply</button>
                            )}
                            <label className="adm-sel">Reason
                                <Select value={replyReason} onChange={(v) => setReplyReason(v as ReviewReason | '')} aria-label="Reason for not publishing the reply">
                                    <option value="">Choose a reason</option>
                                    {REVIEW_REASONS.map((x) => <option key={x} value={x}>{REASON_LABEL[x]}</option>)}
                                </Select>
                            </label>
                            {replyWaiting ? (
                                <button type="button" className="adm-btn ghost" disabled={busy || !replyReason} onClick={() => void run(() => decideReply(r.id, 'reject', replyReason || null, r.reply_at))}>Do not publish reply</button>
                            ) : (
                                <button type="button" className="adm-btn ghost" disabled={busy || !replyReason} onClick={() => void takeDownReply()}>Take down reply</button>
                            )}
                        </div>
                    )}
                </div>
            )}
            {message && <p className="adm-err" role="alert">{message}</p>}
        </article>
    );
}
