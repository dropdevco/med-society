import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '../../types/provider';
import {
    REPORT_REASONS, ReviewCallError, fetchOwnerReviews, reportReview, reviewErrorKey, saveReply,
    type OwnerReview, type ReportReason, type ReviewError,
} from '../../lib/reviews';
import { NOTE_MAX, REPLY_MAX, REPLY_MIN, formatVisitMonth, trimmedLength, validateReply } from '../../utils/reviewRules';
import { timeAgo } from '../../utils/timeAgo';
import { Select } from '../form/Select';
import { confirmDialog } from '../form/confirm';
import { Stars } from '../reviews/Stars';
import { useToast } from './toastContext';
import '../reviews/patientReviews.css';

/**
 * Dashboard, Reviews tab: the published reviews of this listing, one reply
 * each, a way to report one that breaks the rules, and the link to send to
 * patients. A reply is checked by a person before it shows, like a review.
 * Staff can read and report; only an owner speaks as the listing, so only an
 * owner sees the reply box (`canReply`). The database enforces the same.
 */
export function OwnerReviewsPanel({ clinic, canReply }: { clinic: Provider; canReply: boolean }) {
    const { t } = useTranslation();
    const [state, setState] = useState<{ id: string; rows: OwnerReview[] } | null>(null);
    const [failure, setFailure] = useState<{ id: string; code: ReviewError } | null>(null);

    const load = useCallback(() => {
        fetchOwnerReviews(clinic.id).then(
            (rows) => { setState({ id: clinic.id, rows }); setFailure(null); },
            (e: unknown) => setFailure({ id: clinic.id, code: e instanceof ReviewCallError ? e.code : 'unknown' }),
        );
    }, [clinic.id]);
    useEffect(() => { load(); }, [load]);

    const rows = state?.id === clinic.id ? state.rows : null;
    const error = failure?.id === clinic.id ? failure.code : null;

    return (
        <div className="acct-form">
            <AskBox providerId={clinic.id} />
            <section className="acct-card">
                <h2 className="acct-card-title">{t('patientReviews.owner.title')}</h2>
                <p className="acct-muted">{t('patientReviews.owner.intro')}</p>
                {canReply
                    ? <p className="acct-banner rv-care" style={{ marginBottom: 0 }}>{t('patientReviews.owner.replyRule')}</p>
                    : <p className="acct-muted">{t('patientReviews.owner.staffNote')}</p>}
            </section>
            {error && <p className="acct-msg acct-msg--error acct-msg--block" role="alert">{t(reviewErrorKey(error))}</p>}
            {!error && rows === null && <p className="acct-muted">{t('patientReviews.write.loading')}</p>}
            {rows && rows.length === 0 && (
                <div className="acct-card rv-empty">
                    <h3 className="acct-card-title">{t('patientReviews.owner.emptyTitle')}</h3>
                    <p className="acct-muted">{t('patientReviews.owner.emptyBody')}</p>
                </div>
            )}
            {rows && rows.length > 0 && (
                <ul className="rv-list">
                    {rows.map((r) => <OwnerItem key={`${r.id}:${r.reply_body ?? ''}:${r.reply_status ?? ''}`} review={r} canReply={canReply} onChanged={load} />)}
                </ul>
            )}
        </div>
    );
}

/** The page patients write on, ready to copy. */
function AskBox({ providerId }: { providerId: string }) {
    const { t } = useTranslation();
    const toast = useToast();
    const url = `${window.location.origin}/providers/${providerId}/review`;
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(url);
            toast(t('patientReviews.owner.copied'));
        } catch {
            toast(t('patientReviews.owner.copyFailed'), 'error');
        }
    };
    return (
        <section className="acct-card">
            <h2 className="acct-card-title">{t('patientReviews.owner.askTitle')}</h2>
            <p className="acct-muted">{t('patientReviews.owner.askBody')}</p>
            <div className="rv-copy">
                <input type="text" readOnly value={url} aria-label={t('patientReviews.owner.linkLabel')} onFocus={(e) => e.currentTarget.select()} />
                <button type="button" className="acct-btn acct-btn--sm press" onClick={() => void copy()}>{t('patientReviews.owner.copy')}</button>
            </div>
            <p className="acct-hint">{t('patientReviews.owner.askAll')}</p>
        </section>
    );
}

function OwnerItem({ review, canReply, onChanged }: { review: OwnerReview; canReply: boolean; onChanged: () => void }) {
    const { t, i18n } = useTranslation();
    const toast = useToast();
    const [reply, setReply] = useState(review.reply_body ?? '');
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<ReviewError | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const [reporting, setReporting] = useState(false);
    const visit = formatVisitMonth(review.visit_month, i18n.language);
    const changed = reply.trim() !== (review.reply_body ?? '').trim();

    const save = async () => {
        if (busy) return;
        const p = validateReply(reply);
        if (p) { setProblem(t(`patientReviews.problem.${p}`, { min: REPLY_MIN, max: REPLY_MAX })); return; }
        setProblem(null);
        setBusy(true);
        setFailure(null);
        try {
            await saveReply(review.id, reply);
            toast(t(reply.trim() ? 'patientReviews.owner.replySaved' : 'patientReviews.owner.replyRemoved'));
            onChanged();
        } catch (e) {
            setFailure(e instanceof ReviewCallError ? e.code : 'unknown');
        } finally {
            setBusy(false);
        }
    };

    const remove = async () => {
        if (busy) return;
        if (!await confirmDialog(t('patientReviews.owner.removeConfirm'), { confirm: t('form.delete'), danger: true })) return;
        setReply('');
        setBusy(true);
        setFailure(null);
        try {
            await saveReply(review.id, '');
            toast(t('patientReviews.owner.replyRemoved'));
            onChanged();
        } catch (e) {
            setFailure(e instanceof ReviewCallError ? e.code : 'unknown');
            setReply(review.reply_body ?? '');
        } finally {
            setBusy(false);
        }
    };

    return (
        <li className="acct-card rv-card">
            <div className="rv-card-top">
                <strong>{review.author_label ?? t('patientReviews.profile.anonymous')}</strong>
                {review.visit_confirmed && <span className="rv-chip">{t('patientReviews.profile.visitConfirmed')}</span>}
            </div>
            <div className="rv-card-meta">
                <Stars rating={review.rating} />
                {review.published_at && <span>{timeAgo(review.published_at, i18n.language)}</span>}
                {visit && <span>{t('patientReviews.profile.visitedIn', { month: visit })}</span>}
            </div>
            <p className="rv-body">{review.body}</p>

            {!canReply && review.reply_body && <p className="rv-body"><b>{t('patientReviews.profile.reply')}:</b> {review.reply_body}</p>}
            {canReply && <div className="rv-replybox">
                <label htmlFor={`rv-reply-${review.id}`} className="rv-label">{t('patientReviews.owner.replyLabel')}</label>
                {review.reply_status && review.reply_body && (
                    <p className="rv-replystate">
                        <span className={`rv-pill rv-pill--${review.reply_status}`}>{t(`patientReviews.owner.replyStatus.${review.reply_status}`)}</span>
                        {review.reply_status === 'rejected' && review.reply_reject_reason && (
                            <span>{t('patientReviews.status.reason', { reason: t(`patientReviews.reason.${review.reply_reject_reason}`) })}</span>
                        )}
                    </p>
                )}
                {review.reply_outdated && <p className="acct-hint">{t('patientReviews.owner.replyOutdated')}</p>}
                <textarea
                    id={`rv-reply-${review.id}`}
                    rows={4}
                    value={reply}
                    onChange={(e) => setReply(e.target.value)}
                    aria-invalid={problem ? true : undefined}
                    placeholder={t('patientReviews.owner.replyPlaceholder')}
                />
                <p className="acct-hint acct-hint--split">
                    <span>{t('patientReviews.owner.replyHint')}</span>
                    <span className="acct-counter">{trimmedLength(reply)} / {REPLY_MAX}</span>
                </p>
                {problem && <p className="acct-msg acct-msg--error" role="alert">{problem}</p>}
                {failure && <p className="acct-msg acct-msg--error" role="alert">{t(reviewErrorKey(failure))}</p>}
                <div className="rv-actions">
                    <button type="button" className="acct-btn acct-btn--sm press" disabled={busy || !changed || !reply.trim()} onClick={() => void save()}>
                        {t(review.reply_body ? 'patientReviews.owner.replyUpdate' : 'patientReviews.owner.replySend')}
                    </button>
                    {review.reply_body && (
                        <button type="button" className="acct-link acct-link--danger rv-tap" disabled={busy} onClick={() => void remove()}>
                            {t('patientReviews.owner.replyRemove')}
                        </button>
                    )}
                </div>
            </div>}

            <div className="rv-report">
                {review.reported && !reporting ? (
                    <p className="acct-fine">{t('patientReviews.owner.reported')}</p>
                ) : reporting ? (
                    <ReportForm id={review.id} onDone={() => { setReporting(false); toast(t('patientReviews.owner.reportSent')); onChanged(); }} onCancel={() => setReporting(false)} />
                ) : (
                    <button type="button" className="acct-link rv-tap" onClick={() => setReporting(true)}>{t('patientReviews.owner.report')}</button>
                )}
            </div>
        </li>
    );
}

function ReportForm({ id, onDone, onCancel }: { id: string; onDone: () => void; onCancel: () => void }) {
    const { t } = useTranslation();
    const [reason, setReason] = useState<ReportReason | ''>('');
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<ReviewError | null>(null);

    const send = async () => {
        if (busy || !reason) return;
        setBusy(true);
        setFailure(null);
        try {
            await reportReview(id, reason, note);
            onDone();
        } catch (e) {
            setFailure(e instanceof ReviewCallError ? e.code : 'unknown');
            setBusy(false);
        }
    };

    return (
        <div className="rv-reportform">
            <p className="acct-muted">{t('patientReviews.owner.reportIntro')}</p>
            <div className="acct-field">
                <label htmlFor={`rv-rr-${id}`}>{t('patientReviews.owner.reportReason')}</label>
                <Select id={`rv-rr-${id}`} value={reason} onChange={(v) => setReason(v as ReportReason | '')}>
                    <option value="">{t('patientReviews.owner.reportPick')}</option>
                    {REPORT_REASONS.map((r) => <option key={r} value={r}>{t(`patientReviews.reportReason.${r}`)}</option>)}
                </Select>
            </div>
            <div className="acct-field">
                <label htmlFor={`rv-rn-${id}`}>{t('patientReviews.owner.reportNote')}</label>
                <textarea id={`rv-rn-${id}`} rows={3} maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} />
                <p className="acct-hint acct-hint--split"><span>{t('patientReviews.owner.reportNoteHint')}</span><span className="acct-counter">{trimmedLength(note)} / {NOTE_MAX}</span></p>
            </div>
            {failure && <p className="acct-msg acct-msg--error" role="alert">{t(reviewErrorKey(failure))}</p>}
            <div className="rv-actions">
                <button type="button" className="acct-btn acct-btn--sm press" disabled={busy || !reason} onClick={() => void send()}>{t('patientReviews.owner.reportSend')}</button>
                <button type="button" className="acct-link rv-tap" onClick={onCancel}>{t('patientReviews.write.cancel')}</button>
            </div>
        </div>
    );
}
