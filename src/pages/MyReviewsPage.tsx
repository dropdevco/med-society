import { useCallback, useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ReviewCallError, deleteMyReview, fetchMyReviews, reviewErrorKey, type MyReviewRow, type ReviewError } from '../lib/reviews';
import { formatVisitMonth } from '../utils/reviewRules';
import { timeAgo } from '../utils/timeAgo';
import { useSession } from '../hooks/useSession';
import { useNoIndex } from '../hooks/useNoIndex';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { AuthShell } from '../components/account/AuthShell';
import { authButton } from '../components/account/authStyles';
import { confirmDialog } from '../components/form/confirm';
import { Stars } from '../components/reviews/Stars';
import '../components/reviews/patientReviews.css';

/**
 * The reviews this account wrote, at /my-reviews: each with where it stands
 * (waiting, published, not published and why), the doctor's reply once it is
 * published, and what the writer can do: edit, or delete at any time.
 */
export function MyReviewsPage() {
    useNoIndex();
    const { t } = useTranslation();
    useDocumentTitle(t('patientReviews.my.pageTitle'));
    const { user, loading: sessionLoading } = useSession();
    const userId = user?.id ?? null;
    const [rows, setRows] = useState<MyReviewRow[] | null>(null);
    const [failure, setFailure] = useState<ReviewError | null>(null);

    const load = useCallback(() => {
        fetchMyReviews().then(
            (r) => { setRows(r); setFailure(null); },
            (e: unknown) => setFailure(e instanceof ReviewCallError ? e.code : 'unknown'),
        );
    }, []);
    useEffect(() => { if (userId) load(); }, [userId, load]);

    if (sessionLoading) return <AuthShell title={t('patientReviews.write.loading')} />;
    if (!user) return <Navigate to={`/login?next=${encodeURIComponent('/my-reviews')}`} replace />;

    return (
        <AuthShell wide title={t('patientReviews.my.title')} subtitle={t('patientReviews.my.subtitle')}>
            {failure && <p className="acct-msg acct-msg--error acct-msg--block" role="alert">{t(reviewErrorKey(failure))}</p>}
            {!failure && rows === null && <p className="acct-muted rv-center">{t('patientReviews.write.loading')}</p>}
            {rows && rows.length === 0 && (
                <div className="acct-card rv-empty">
                    <h2 className="acct-card-title">{t('patientReviews.my.emptyTitle')}</h2>
                    <p className="acct-muted">{t('patientReviews.my.emptyBody')}</p>
                    <Link to="/" className="press" style={{ ...authButton, textDecoration: 'none' }}>{t('patientReviews.write.toDirectory')}</Link>
                </div>
            )}
            {rows && rows.length > 0 && (
                <ul className="rv-list">
                    {rows.map((r) => <MyReviewCard key={r.id} row={r} onDeleted={load} />)}
                </ul>
            )}
        </AuthShell>
    );
}

function MyReviewCard({ row, onDeleted }: { row: MyReviewRow; onDeleted: () => void }) {
    const { t, i18n } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<ReviewError | null>(null);
    const visit = formatVisitMonth(row.visit_month, i18n.language);

    const remove = async () => {
        if (busy) return;
        const ok = await confirmDialog(t('patientReviews.my.deleteConfirm', { name: row.provider_name }), {
            confirm: t('form.delete'), danger: true,
        });
        if (!ok) return;
        setBusy(true);
        setFailure(null);
        try {
            await deleteMyReview(row.id);
            onDeleted();
        } catch (e) {
            setFailure(e instanceof ReviewCallError ? e.code : 'unknown');
            setBusy(false);
        }
    };

    return (
        <li className="acct-card rv-card">
            <div className="rv-card-top">
                <Link to={`/providers/${row.provider_id}`} className="rv-provider">{row.provider_name}</Link>
                <span className={`rv-pill rv-pill--${row.status}`}>{t(`patientReviews.status.${row.status}`)}</span>
            </div>
            <div className="rv-card-meta">
                <Stars rating={row.rating} />
                <span>{timeAgo(row.updated_at, i18n.language)}</span>
                {visit && <span>{t('patientReviews.profile.visitedIn', { month: visit })}</span>}
            </div>
            <p className="rv-body">{row.body}</p>
            <p className="acct-fine">{t(`patientReviews.my.explain.${row.status}`)}</p>
            {row.status === 'rejected' && row.reject_reason && (
                <p className="acct-msg acct-msg--error acct-msg--block">
                    {t('patientReviews.status.reason', { reason: t(`patientReviews.reason.${row.reject_reason}`) })}
                </p>
            )}
            {row.reply_body && (
                <div className="rv-reply">
                    <span className="rv-reply-h">{t('patientReviews.profile.reply')}{row.reply_at ? ` · ${timeAgo(row.reply_at, i18n.language)}` : ''}</span>
                    <p>{row.reply_body}</p>
                </div>
            )}
            {failure && <p className="acct-msg acct-msg--error" role="alert">{t(reviewErrorKey(failure))}</p>}
            <div className="rv-actions">
                <Link to={`/providers/${row.provider_id}/review`} className="acct-btn acct-btn--sm acct-btn--ghost press">{t('patientReviews.my.edit')}</Link>
                <button type="button" className="acct-link acct-link--danger rv-tap" disabled={busy} onClick={() => void remove()}>
                    {t('patientReviews.my.delete')}
                </button>
            </div>
        </li>
    );
}
