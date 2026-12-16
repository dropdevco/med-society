import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LogoMark } from '../brand/Logo';
import { PROFILE_LOAD_FAILED_TEXT, profileLoadLang } from '../../utils/profileLoadText';

/**
 * Shown on a profile (page or pop-up) when reading it failed: offline, a
 * timeout, or the per-visitor throttle. Unlike "not found", the listing may
 * exist, so the patient gets a retry first and the directory link second.
 */
export function ProfileLoadFailed({ onRetry, compact = false }: { onRetry: () => void; compact?: boolean }) {
    const { t, i18n } = useTranslation();
    const text = PROFILE_LOAD_FAILED_TEXT[profileLoadLang(i18n.language)];

    return (
        <div
            role="alert"
            style={{
                maxWidth: compact ? 420 : 480,
                margin: compact ? '2.5rem auto 1rem' : '0 auto',
                padding: compact ? 0 : '4rem 1.25rem',
                textAlign: 'center',
            }}
        >
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '1.25rem', color: 'var(--gray-500)' }}>
                <LogoMark size={compact ? 36 : 40} />
            </div>
            <p style={{ fontSize: compact ? '1.05rem' : '1.1rem', fontWeight: 800, marginBottom: '0.5rem' }}>
                {text.title}
            </p>
            <p style={{ fontSize: '0.9rem', color: 'var(--gray-400)', marginBottom: '1.5rem', lineHeight: 1.55 }}>
                {text.body}
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', justifyContent: 'center' }}>
                <button
                    type="button"
                    onClick={onRetry}
                    className="press"
                    style={{
                        display: 'inline-flex', padding: '0.7rem 1.4rem',
                        borderRadius: 'var(--radius-pill)', background: 'var(--brand)',
                        color: 'var(--on-brand)', fontWeight: 700, fontSize: '0.9rem',
                        border: 'none',
                    }}
                >
                    {text.retry}
                </button>
                <Link
                    to="/"
                    className="press"
                    style={{
                        display: 'inline-flex', padding: '0.7rem 1.4rem',
                        borderRadius: 'var(--radius-pill)', border: '1px solid var(--border-strong)',
                        color: 'var(--gray-300)', fontWeight: 700, fontSize: '0.9rem',
                        textDecoration: 'none',
                    }}
                >
                    {t('providerPage.backToDirectory')}
                </Link>
            </div>
        </div>
    );
}
