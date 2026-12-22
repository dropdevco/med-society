import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AuthShell, Field } from '../components/account/AuthShell';
import { authButton } from '../components/account/authStyles';
import { setNewPassword } from '../lib/auth';
import { authProblem, PROBLEM_KEY } from '../lib/authRules';
import { useSession } from '../hooks/useSession';

/**
 * Where the link in the "reset your password" e-mail lands. Supabase signs the
 * person in with a one-time recovery session; this page asks for the new
 * password and saves it. With no session (an expired or used link) it says so
 * and offers a new link.
 */
export function ResetPasswordPage() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const { user, loading } = useSession();
    const [password, setPassword] = useState('');
    const [again, setAgain] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    if (loading) return <AuthShell title={t('account.newPasswordTitle')} />;
    if (!user) {
        return (
            <AuthShell title={t('account.linkExpired')}>
                <p style={{ textAlign: 'center' }}>
                    <Link to="/login?forgot=1" style={{ color: 'var(--accent)', fontWeight: 700, textDecoration: 'underline' }}>{t('account.requestNewLink')}</Link>
                </p>
            </AuthShell>
        );
    }

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (password !== again) { setError(t('account.passwordsDiffer')); return; }
        setBusy(true); setError(null);
        const r = await setNewPassword(password);
        setBusy(false);
        if (r.error) {
            setError(t(/different from the old/i.test(r.error) ? 'account.errSamePassword' : PROBLEM_KEY[authProblem(r.error)]));
            return;
        }
        navigate('/dashboard', { replace: true });
    };

    return (
        <AuthShell title={t('account.newPasswordTitle')} subtitle={t('account.newPasswordBody')}>
            <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <Field label={t('account.newPassword')}>
                    <input type="password" name="password" required minLength={8} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                </Field>
                <Field label={t('account.confirmPassword')}>
                    <input type="password" name="again" required minLength={8} autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
                </Field>
                {error && <p role="alert" style={{ color: 'var(--red)', fontSize: '0.85rem', lineHeight: 1.5 }}>{error}</p>}
                <button type="submit" disabled={busy} className="press" style={authButton}>
                    {busy ? t('account.working') : t('account.passwordSave')}
                </button>
            </form>
        </AuthShell>
    );
}

/** Not signed-in visitors never reach this; kept so a stray import stays valid. */
export const ResetPasswordRedirect = () => <Navigate to="/login?forgot=1" replace />;
