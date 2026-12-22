import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { requestPasswordReset, safeNext, signIn, signInWithPasskey, signUp, supportsPasskeys } from '../lib/auth';
import { GoogleButton } from '../components/account/GoogleButton';
import { useSession } from '../hooks/useSession';
import { FORUM_PATH } from '../lib/forumRoutes';
import { authProblem, type AuthProblem } from '../lib/authRules';
import { ResendLink } from '../components/account/ResendLink';
import { COPY, VISIT_FEEDBACK_ON, isFeedbackPath, langOf } from '../utils/visitFeedback';
import { IconArrowRight, IconCheck } from '../components/icons/Icons';
import { AuthShell, Field } from '../components/account/AuthShell';
import { authButton } from '../components/account/authStyles';

/** "Forgot your password?" shows only once reset e-mails are switched on (api/password-reset.ts). */
const RESET_ON = import.meta.env.VITE_PASSWORD_RESET === 'on';

/** The words for each way signing in or up can fail. */
const PROBLEM_KEY: Record<AuthProblem, string> = {
    invalid_credentials: 'account.errCredentials',
    email_not_confirmed: 'account.errNotConfirmed',
    rate_limited: 'account.errRateLimited',
    user_exists: 'account.errUserExists',
    weak_password: 'account.errWeakPassword',
    bad_email: 'account.emailInvalid',
    network: 'account.errNetwork',
    not_configured: 'account.errUnknown',
    unknown: 'account.errUnknown',
};

/**
 * One page for both signing in and signing up.
 *
 * Two pages with near-identical forms is two places to keep the copy, the
 * validation and the redirect in step, and the person arriving from "claim
 * this clinic" does not know yet which one they need. `?mode=signup` picks the
 * starting tab; `?next=` remembers where they were going.
 */
export function LoginPage() {
    const { t, i18n } = useTranslation();
    const navigate = useNavigate();
    const [params] = useSearchParams();
    const { user, loading: sessionLoading } = useSession();

    const [mode, setMode] = useState<'in' | 'up'>(params.get('mode') === 'signup' ? 'up' : 'in');
    // An invitation passes the invited address in router state (never the
    // URL), so the invitee signs up with the email the invite is bound to.
    const location = useLocation();
    const [email, setEmail] = useState((location.state as { email?: string } | null)?.email ?? '');
    const [password, setPassword] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(() =>
        new URLSearchParams(window.location.hash.replace(/^#/, '')).get('error')
            || new URLSearchParams(window.location.search).get('error')
            ? t('account.googleDenied')
            : null);
    const [checkInbox, setCheckInbox] = useState(false);
    // Signing in to an account nobody confirmed yet: offer the link again.
    const [unconfirmed, setUnconfirmed] = useState(false);
    // Arrived on a used-up or expired e-mail link (see lib/authLanding.ts).
    const linkExpired = params.get('link') === 'expired';
    // "Forgot your password?": ask for an e-mail link instead of signing in.
    const [forgot, setForgot] = useState(RESET_ON && params.get('forgot') === '1');
    const [resetSent, setResetSent] = useState(false);

    // Same-site path only: this is spliced into redirect URLs below.
    const next = safeNext(params.get('next'));

    // Google sends a failed or cancelled sign-in back here with the reason in
    // the hash (implicit flow) or the query. Read once, then clear the URL so
    // a refresh does not show it again.
    const [returnedError] = useState(() => {
        const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
        return hash.get('error') ?? params.get('error');
    });
    useEffect(() => {
        if (returnedError && window.location.hash) {
            window.history.replaceState(null, '', window.location.pathname + window.location.search);
        }
    }, [returnedError]);

    // Already signed in: nothing to do here. Declared rather than called —
    // navigate() during render mutates the router mid-paint, which React warns
    // about and which double-invokes under StrictMode. Replace rather than
    // push, so Back does not bounce straight back to this page.
    if (!sessionLoading && user) {
        return <Navigate to={next} replace />;
    }

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        setUnconfirmed(false);

        if (forgot) {
            const r = await requestPasswordReset(email, i18n.language?.startsWith('en') ? 'en' : 'es');
            setBusy(false);
            if (r.error === 'bad_email') setError(t('account.emailInvalid', { defaultValue: 'Check the e-mail address.' }));
            else if (r.error) setError(t('account.resetFailed', { defaultValue: 'We could not send the link. Try again in a minute.' }));
            else setResetSent(true);
            return;
        }

        const result = mode === 'in'
            ? await signIn(email, password)
            // The confirmation link returns them to where they were going (a
            // patient asking a question, not the clinic dashboard).
            : await signUp(email, password, `${window.location.origin}${next}`);

        setBusy(false);

        if (result.error) {
            const problem = authProblem(result.error);
            setError(t(PROBLEM_KEY[problem]));
            setUnconfirmed(problem === 'email_not_confirmed');
            return;
        }

        if (mode === 'up') {
            // A project with email confirmation on returns a user with no
            // session, so there is nowhere to navigate to yet. Say so rather
            // than dropping them on a dashboard that will bounce them back.
            setCheckInbox(true);
            return;
        }

        navigate(next, { replace: true });
    };

    const resendLabels = {
        again: t('account.resend'),
        waiting: (seconds: number) => t('account.resendWait', { seconds }),
        sent: t('account.resendSent'),
        rateLimited: t('account.errRateLimited'),
        failed: t('account.errUnknown'),
    };
    const confirmTo = `${window.location.origin}${next}`;

    if (resetSent) {
        return (
            <AuthShell title={t('account.resetSentTitle')} subtitle={t('account.resetSentBody', { email })}>
                <div style={{ display: 'flex', justifyContent: 'center', color: 'var(--accent)' }}>
                    <IconCheck size={40} weight={2} />
                </div>
            </AuthShell>
        );
    }

    if (checkInbox) {
        return (
            <AuthShell title={t('account.checkInboxTitle')} subtitle={t('account.checkInboxBody', { email })}>
                <div style={{ display: 'grid', gap: '1rem', justifyItems: 'center' }}>
                    <span style={{ display: 'flex', color: 'var(--accent)' }}><IconCheck size={40} weight={2} /></span>
                    <p style={{ fontSize: '0.85rem', lineHeight: 1.6, color: 'var(--gray-500)', textAlign: 'center' }}>{t('account.inboxHint')}</p>
                    <ResendLink email={email} redirectTo={confirmTo} labels={resendLabels} justSent />
                    <button type="button" onClick={() => { setCheckInbox(false); setMode('in'); setPassword(''); setError(null); }}
                        style={{ background: 'none', color: 'var(--accent)', fontWeight: 700, textDecoration: 'underline' }}>
                        {t('account.backToSignIn')}
                    </button>
                </div>
            </AuthShell>
        );
    }

    return (
        <AuthShell
            title={forgot ? t('account.resetTitle') : mode === 'in' ? t('account.signInTitle') : t('account.signUpTitle')}
            subtitle={forgot ? t('account.resetBody') : next.startsWith(FORUM_PATH.patients)
                ? t('account.communityBody')
                // Sent here by a "How did your visit go?" link: not about writing a message.
                : VISIT_FEEDBACK_ON && isFeedbackPath(next)
                    ? COPY[langOf(i18n.resolvedLanguage ?? i18n.language)].signInBody
                // Sent here from a clinic page to message it: say why, and that the draft is safe.
                : next.startsWith('/providers/')
                    ? t('account.messageBody')
                    : mode === 'in' ? t('account.signInBody') : t('account.signUpBody')}
        >
            {linkExpired && !forgot && (
                <div role="status" style={{ marginBottom: '1.2rem', padding: '0.9rem 1rem', border: '1px solid var(--border-strong)', borderRadius: 'var(--radius)', fontSize: '0.85rem', lineHeight: 1.6 }}>
                    <strong>{t('account.confirmExpiredTitle')}</strong>
                    <p style={{ margin: '0.3rem 0 0.6rem', color: 'var(--gray-500)' }}>{t('account.confirmExpiredBody')}</p>
                    <ResendLink email={email} redirectTo={confirmTo} labels={resendLabels} />
                </div>
            )}

            {/* Back to /login (not straight to `next`) so a failed Google sign-in has
                somewhere to report to; a successful one is forwarded by the
                signed-in redirect above. */}
            {!forgot && <GoogleButton
                redirectTo={`${window.location.origin}/login?next=${encodeURIComponent(next)}`}
                label={t('account.googleContinue')}
                embeddedHint={t('account.googleEmbedded')}
                onError={(message) => setError(t(PROBLEM_KEY[authProblem(message)]))}
            />}
            {!forgot && mode === 'in' && supportsPasskeys() && (
                <button
                    type="button"
                    disabled={busy}
                    className="press"
                    onClick={async () => {
                        setBusy(true); setError(null);
                        const r = await signInWithPasskey();
                        setBusy(false);
                        // Success: the session listener forwards to `next`.
                        if (r.error) setError(t('account.passkeyFailed'));
                    }}
                    style={{ ...authButton, width: '100%', marginTop: '0.6rem', background: 'transparent', color: 'var(--text, inherit)', border: '1px solid var(--border-strong)', fontWeight: 600 }}
                >
                    {t('account.passkeySignIn')}
                </button>
            )}
            {!forgot && <p style={{ margin: '1.1rem 0', textAlign: 'center', fontSize: '0.8rem', color: 'var(--gray-500)' }}>
                {t('account.googleOr')}
            </p>}

            <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <Field label={t('account.email')}>
                    <input
                        type="email"
                        name="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                    />
                </Field>

                {!forgot && <Field label={t('account.password')}>
                    <input
                        type="password"
                        name="password"
                        required
                        minLength={8}
                        autoComplete={mode === 'in' ? 'current-password' : 'new-password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                    />
                    {mode === 'in' && RESET_ON && (
                        <button type="button" onClick={() => { setForgot(true); setError(null); }}
                            style={{ background: 'none', color: 'var(--accent)', fontSize: '0.82rem', fontWeight: 600, textDecoration: 'underline', alignSelf: 'flex-start', marginTop: '0.35rem' }}>
                            {t('account.forgotPassword')}
                        </button>
                    )}
                </Field>}

                {error && (
                    <p role="alert" style={{ color: 'var(--red)', fontSize: '0.85rem', lineHeight: 1.5 }}>
                        {error}
                    </p>
                )}
                {unconfirmed && <ResendLink email={email} redirectTo={confirmTo} labels={resendLabels} />}

                <button type="submit" disabled={busy} className="press" style={authButton}>
                    {busy ? t('account.working') : forgot ? t('account.resetSend') : mode === 'in' ? t('account.signIn') : t('account.signUp')}
                    <span className="cta-arrow" style={{ display: 'flex' }}><IconArrowRight size={16} weight={2} /></span>
                </button>
            </form>

            {forgot && (
                <p style={{ marginTop: '1.2rem', textAlign: 'center' }}>
                    <button type="button" onClick={() => { setForgot(false); setError(null); }}
                        style={{ background: 'none', color: 'var(--accent)', fontWeight: 700, textDecoration: 'underline' }}>
                        {t('account.backToSignIn')}
                    </button>
                </p>
            )}
            {!forgot && <p style={{ marginTop: '1.4rem', fontSize: '0.86rem', color: 'var(--gray-400)', textAlign: 'center' }}>
                {mode === 'in' ? t('account.noAccount') : t('account.haveAccount')}{' '}
                <button
                    onClick={() => { setMode(mode === 'in' ? 'up' : 'in'); setError(null); setUnconfirmed(false); }}
                    style={{ background: 'none', color: 'var(--accent)', fontWeight: 700, textDecoration: 'underline' }}
                >
                    {mode === 'in' ? t('account.signUp') : t('account.signIn')}
                </button>
            </p>}

            <p style={{ marginTop: '0.8rem', fontSize: '0.82rem', color: 'var(--gray-500)', textAlign: 'center' }}>
                <Link to="/pricing" style={{ textDecoration: 'underline' }}>{t('account.whatIsThis')}</Link>
            </p>
        </AuthShell>
    );
}
