import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { User } from '@supabase/supabase-js';
import type { Provider } from '../types/provider';
import { supabase } from '../lib/supabase';
import {
    ReviewCallError, fetchMyReview, reviewErrorKey, submitReview,
    type MyReviewForListing, type ReviewError,
} from '../lib/reviews';
import {
    BODY_MAX, BODY_MIN, NAME_MAX, hasProblems, monthName, splitVisitMonth, trimmedLength,
    validateReview, visitMonthValue, visitYears, type ReviewProblems,
} from '../utils/reviewRules';
import { useProvider } from '../hooks/useProvider';
import { useSession } from '../hooks/useSession';
import { useNoIndex } from '../hooks/useNoIndex';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { AuthShell, Field } from '../components/account/AuthShell';
import { authButton } from '../components/account/authStyles';
import { Select } from '../components/form/Select';
import { IconStar } from '../components/icons/Icons';
import '../components/reviews/patientReviews.css';

/** What was typed and not yet sent, kept for this tab only, per account and listing. */
interface Draft { rating: number | null; body: string; name: string; hideName: boolean; month: string; year: string }
const draftKey = (userId: string, providerId: string) => `ms-review-draft:${userId}:${providerId}`;
function readDraft(key: string): Draft | null {
    try {
        const raw = window.sessionStorage.getItem(key);
        return raw ? (JSON.parse(raw) as Draft) : null;
    } catch { return null; }
}
function writeDraft(key: string, draft: Draft | null) {
    try {
        if (draft) window.sessionStorage.setItem(key, JSON.stringify(draft));
        else window.sessionStorage.removeItem(key);
    } catch { /* storage is full or blocked: the text stays on screen */ }
}

/** What we know about this account and listing before the form can open. */
interface Gate { key: string; owns: boolean; existing: MyReviewForListing | null; failed: ReviewError | null }

/**
 * Write (or edit) a review of one listing, at /providers/:providerId/review.
 * Opened from the profile, the modal and the e-mail we send; so it works with
 * no page behind it. Every state a visitor can arrive in has a screen: signed
 * out, session loading, e-mail not confirmed, their own listing, a listing
 * that is not live, and a review they already wrote.
 */
export function WriteReviewPage() {
    useNoIndex();
    const { t } = useTranslation();
    const { providerId } = useParams<{ providerId: string }>();
    const { user, loading: sessionLoading } = useSession();
    const { provider, loading: providerLoading } = useProvider(providerId);
    useDocumentTitle(provider
        ? t('patientReviews.write.pageTitle', { name: provider.name })
        : t('patientReviews.write.pageTitleBare'));

    const userId = user?.id ?? null;
    const confirmed = Boolean(user?.email_confirmed_at);
    const key = userId && providerId ? `${userId}:${providerId}` : null;
    const [gate, setGate] = useState<Gate | null>(null);

    useEffect(() => {
        if (!key || !userId || !providerId || !supabase || !confirmed || !provider) return;
        let live = true;
        Promise.all([
            supabase.from('provider_owners').select('provider_id').eq('provider_id', providerId).limit(1),
            fetchMyReview(providerId).then((r) => ({ r, failed: null as ReviewError | null }), (e: unknown) => ({ r: null, failed: e instanceof ReviewCallError ? e.code : 'unknown' as ReviewError })),
        ]).then(([owners, mine]) => {
            if (live) setGate({ key, owns: (owners.data?.length ?? 0) > 0, existing: mine.r, failed: mine.failed });
        });
        return () => { live = false; };
    }, [key, userId, providerId, confirmed, provider]);

    if (!providerId) return <Navigate to="/" replace />;
    if (sessionLoading) return <AuthShell title={t('patientReviews.write.loading')} />;
    if (!user) {
        return <Navigate to={`/login?next=${encodeURIComponent(`/providers/${providerId}/review`)}`} replace />;
    }
    if (providerLoading) return <AuthShell title={t('patientReviews.write.loading')} />;
    if (!provider) {
        return (
            <AuthShell title={t('patientReviews.write.notFoundTitle')} subtitle={t('patientReviews.write.notFoundBody')}>
                <Link to="/" className="press" style={{ ...authButton, textDecoration: 'none' }}>{t('patientReviews.write.toDirectory')}</Link>
            </AuthShell>
        );
    }
    if (!confirmed) {
        return (
            <AuthShell title={t('patientReviews.write.confirmTitle')} subtitle={t('patientReviews.write.confirmBody', { email: user.email ?? '' })}>
                <Link to={`/providers/${provider.id}`} className="acct-link rv-center">{t('patientReviews.write.backToProfile')}</Link>
            </AuthShell>
        );
    }
    if (gate?.key !== key) return <AuthShell title={t('patientReviews.write.loading')} />;
    if (gate.owns) {
        return (
            <AuthShell title={t('patientReviews.write.ownTitle')} subtitle={t('patientReviews.write.ownBody')}>
                <Link to={`/providers/${provider.id}`} className="press" style={{ ...authButton, textDecoration: 'none' }}>{t('patientReviews.write.backToProfile')}</Link>
            </AuthShell>
        );
    }
    if (gate.failed) {
        return (
            <AuthShell title={t('patientReviews.write.failedTitle')} subtitle={t(reviewErrorKey(gate.failed))}>
                <Link to={`/providers/${provider.id}`} className="press" style={{ ...authButton, textDecoration: 'none' }}>{t('patientReviews.write.backToProfile')}</Link>
            </AuthShell>
        );
    }
    return <ReviewForm key={key} provider={provider} user={user} existing={gate.existing} />;
}

function ReviewForm({ provider, user, existing }: { provider: Provider; user: User; existing: MyReviewForListing | null }) {
    const { t, i18n } = useTranslation();
    const lang = i18n.language?.slice(0, 2) === 'es' ? 'es' : 'en';
    const storeKey = draftKey(user.id, provider.id);

    // The unsent draft wins over the saved review: it is what they were last typing.
    const [initial] = useState<Draft>(() => {
        const draft = readDraft(storeKey);
        if (draft) return draft;
        if (existing) {
            return { rating: existing.rating, body: existing.body, name: existing.author_name, hideName: !existing.show_name, ...splitVisitMonth(existing.visit_month) };
        }
        const meta = user.user_metadata as { full_name?: string; name?: string } | undefined;
        return { rating: null, body: '', name: meta?.full_name ?? meta?.name ?? '', hideName: false, month: '', year: '' };
    });
    const [rating, setRating] = useState<number | null>(initial.rating);
    const [body, setBody] = useState(initial.body);
    const [name, setName] = useState(initial.name);
    const [hideName, setHideName] = useState(initial.hideName);
    const [month, setMonth] = useState(initial.month);
    const [year, setYear] = useState(initial.year);
    const [consent, setConsent] = useState(false);
    const [attempted, setAttempted] = useState(false);
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<ReviewError | null>(null);
    const [sent, setSent] = useState(false);
    // A second press before the first answer comes back must not send twice.
    const sending = useRef(false);

    useEffect(() => {
        if (sent) return;
        const empty = rating === null && !body.trim();
        writeDraft(storeKey, empty ? null : { rating, body, name, hideName, month, year });
    }, [storeKey, sent, rating, body, name, hideName, month, year]);

    const problems: ReviewProblems = validateReview({ rating, body, name, month, year });
    const shown: ReviewProblems = attempted ? problems : {};
    const length = trimmedLength(body);

    const onSubmit = async (e: FormEvent) => {
        e.preventDefault();
        if (sending.current) return;
        setAttempted(true);
        if (hasProblems(problems)) {
            const first = problems.rating ? 'rv-star-1' : problems.body ? 'rv-body' : problems.name ? 'rv-name' : 'rv-month';
            document.getElementById(first)?.focus();
            return;
        }
        sending.current = true;
        setBusy(true);
        setFailure(null);
        try {
            await submitReview({
                providerId: provider.id,
                rating: rating as number,
                body,
                name,
                showName: !hideName,
                visitMonth: visitMonthValue(month, year),
                language: lang,
            });
            writeDraft(storeKey, null);
            setSent(true);
            window.scrollTo({ top: 0 });
        } catch (err) {
            // The typed text stays where it is.
            setFailure(err instanceof ReviewCallError ? err.code : 'unknown');
        } finally {
            sending.current = false;
            setBusy(false);
        }
    };

    if (sent) {
        return (
            <AuthShell wide title={t('patientReviews.write.sentTitle')} subtitle={t(existing ? 'patientReviews.write.sentBodyEdit' : 'patientReviews.write.sentBody', { name: provider.name })}>
                <div className="rv-actions rv-actions--center">
                    <Link to="/my-reviews" className="press" style={{ ...authButton, textDecoration: 'none' }}>{t('patientReviews.write.toMyReviews')}</Link>
                    <Link to={`/providers/${provider.id}`} className="acct-btn acct-btn--ghost press">{t('patientReviews.write.backToProfile')}</Link>
                </div>
            </AuthShell>
        );
    }

    const years = visitYears();
    const errId = (k: string) => `rv-err-${k}`;
    const message = (k: keyof ReviewProblems) => (shown[k] ? t(`patientReviews.problem.${shown[k]}`, { min: BODY_MIN, max: BODY_MAX, name: NAME_MAX }) : null);

    return (
        <AuthShell wide title={t('patientReviews.write.title', { name: provider.name })} subtitle={t('patientReviews.write.subtitle')}>
            <form className="acct-form rv-form" onSubmit={(e) => void onSubmit(e)}>
                {existing && <StatusNote existing={existing} />}

                <fieldset className="rv-fieldset" aria-describedby={shown.rating ? errId('rating') : undefined}>
                    <legend>{t('patientReviews.write.ratingLabel')}</legend>
                    <div className="rv-stars">
                        {[1, 2, 3, 4, 5].map((n) => {
                            const on = rating !== null && n <= rating;
                            return (
                                <label key={n} className={`rv-star${on ? ' is-on' : ''}${rating === n ? ' is-picked' : ''}`}>
                                    <input
                                        id={`rv-star-${n}`}
                                        type="radio"
                                        name="rv-rating"
                                        value={n}
                                        checked={rating === n}
                                        onChange={() => setRating(n)}
                                        required
                                    />
                                    <IconStar size={30} filled={on} aria-hidden="true" />
                                    <span className="rv-sr">{t('patientReviews.write.starOf', { count: n })}{t(`patientReviews.write.star${n}`)}</span>
                                </label>
                            );
                        })}
                    </div>
                    {/* One line for the word: five words side by side do not fit a phone. The radios carry it for screen readers. */}
                    <p className="rv-star-word" aria-hidden="true">
                        {rating !== null
                            ? <strong>{t(`patientReviews.write.star${rating}`)}</strong>
                            : `1 = ${t('patientReviews.write.star1')} · 5 = ${t('patientReviews.write.star5')}`}
                    </p>
                    {message('rating') && <p id={errId('rating')} className="acct-msg acct-msg--error" role="alert">{message('rating')}</p>}
                </fieldset>

                <div className="acct-field">
                    <label htmlFor="rv-body">{t('patientReviews.write.bodyLabel')}</label>
                    <textarea
                        id="rv-body"
                        rows={8}
                        value={body}
                        onChange={(e) => setBody(e.target.value)}
                        aria-invalid={shown.body ? true : undefined}
                        aria-describedby={`rv-body-hint${shown.body ? ` ${errId('body')}` : ''}`}
                        placeholder={t('patientReviews.write.bodyPlaceholder')}
                    />
                    <p id="rv-body-hint" className="acct-hint acct-hint--split">
                        <span>{t('patientReviews.write.bodyHint', { min: BODY_MIN })}</span>
                        <span className={`acct-counter${length > BODY_MAX ? ' rv-over' : ''}`}>{length} / {BODY_MAX}</span>
                    </p>
                    {message('body') && <p id={errId('body')} className="acct-msg acct-msg--error" role="alert">{message('body')}</p>}
                </div>

                <p className="acct-banner rv-care">{t('patientReviews.write.careNote')}</p>

                <div className="acct-field">
                    <span className="rv-label" id="rv-visit-label">{t('patientReviews.write.visitLabel')}</span>
                    <div className="rv-pair" role="group" aria-labelledby="rv-visit-label">
                        <Select id="rv-month" value={month} onChange={setMonth} aria-label={t('patientReviews.write.monthLabel')}>
                            <option value="">{t('patientReviews.write.monthPh')}</option>
                            {Array.from({ length: 12 }, (_, i) => (
                                <option key={i + 1} value={String(i + 1)}>{monthName(i + 1, lang)}</option>
                            ))}
                        </Select>
                        <Select id="rv-year" value={year} onChange={setYear} aria-label={t('patientReviews.write.yearLabel')}>
                            <option value="">{t('patientReviews.write.yearPh')}</option>
                            {years.map((y) => <option key={y} value={y}>{y}</option>)}
                        </Select>
                    </div>
                    <p className="acct-hint">{t('patientReviews.write.visitHint')}</p>
                    {message('month') && <p id={errId('month')} className="acct-msg acct-msg--error" role="alert">{message('month')}</p>}
                </div>

                <Field label={t('patientReviews.write.nameLabel')} hint={t('patientReviews.write.nameHint')}>
                    <input
                        id="rv-name"
                        type="text"
                        value={name}
                        maxLength={NAME_MAX}
                        autoComplete="name"
                        onChange={(e) => setName(e.target.value)}
                        aria-invalid={shown.name ? true : undefined}
                        aria-describedby={shown.name ? errId('name') : undefined}
                    />
                </Field>
                {message('name') && <p id={errId('name')} className="acct-msg acct-msg--error" role="alert">{message('name')}</p>}

                <label className="rv-check">
                    <input type="checkbox" checked={hideName} onChange={(e) => setHideName(e.target.checked)} />
                    <span>{t('patientReviews.write.hideName')}</span>
                </label>

                <label className="rv-check">
                    <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} required />
                    <span>{t('patientReviews.write.consent')}</span>
                </label>

                {failure && (
                    <p className="acct-msg acct-msg--error acct-msg--block" role="alert">
                        {t(reviewErrorKey(failure))} {t('patientReviews.write.textKept')}
                    </p>
                )}

                <div className="rv-actions">
                    <button type="submit" className="acct-btn press" disabled={busy}>
                        {busy ? t('patientReviews.write.sending') : t(existing ? 'patientReviews.write.submitEdit' : 'patientReviews.write.submit')}
                    </button>
                    <Link to={`/providers/${provider.id}`} className="acct-link">{t('patientReviews.write.cancel')}</Link>
                </div>
                <p className="acct-fine">{t('patientReviews.write.checkNote')}</p>
            </form>
        </AuthShell>
    );
}

/** What happened to the review they already wrote, and what editing does. */
function StatusNote({ existing }: { existing: MyReviewForListing }) {
    const { t } = useTranslation();
    return (
        <div className={`acct-banner rv-status rv-status--${existing.status}`} role="status">
            <strong>{t(`patientReviews.status.${existing.status}`)}</strong>
            <span>{t(`patientReviews.write.existing.${existing.status}`)}</span>
            {existing.status === 'rejected' && existing.reject_reason && (
                <span>{t('patientReviews.status.reason', { reason: t(`patientReviews.reason.${existing.reject_reason}`) })}</span>
            )}
        </div>
    );
}
