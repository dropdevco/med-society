import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LogoMark } from '../brand/Logo';
import { profileLoadFailedCopy } from '../../utils/profileLoadCopy';

const button: React.CSSProperties = {
    display: 'inline-flex', padding: '0.7rem 1.4rem',
    borderRadius: 'var(--radius-pill)', fontWeight: 700, fontSize: '0.9rem',
    textDecoration: 'none',
};

/**
 * What the provider page and modal show when there is no provider to render.
 *
 * Two different situations, two different messages:
 * - `failed`: the read failed (offline, throttled with HTTP 429, a server
 *   error). The listing may well exist, so the patient gets "try again" and
 *   a button that reads it again, never "not found".
 * - otherwise: the database answered and there is no such listing.
 */
export function ProviderUnavailable({ failed, onRetry, compact = false, focusRetry = false }: {
    failed: boolean;
    onRetry: () => void;
    /** Tighter spacing inside the modal. */
    compact?: boolean;
    /**
     * Focus Try again on mount. Set when this panel is the answer to a Try
     * again press that failed again: the skeleton replaced the pressed
     * button, so without this focus falls to <body> and Enter does nothing.
     */
    focusRetry?: boolean;
}) {
    const { t, i18n } = useTranslation();
    const copy = failed ? profileLoadFailedCopy(i18n.language) : null;
    const retryRef = useRef<HTMLButtonElement>(null);
    // Mount only: a later change to `focusRetry` must not pull focus back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => { if (focusRetry) retryRef.current?.focus(); }, []);

    return (
        <div
            role={failed ? 'alert' : undefined}
            style={{
                maxWidth: compact ? 420 : 480, textAlign: 'center',
                margin: compact ? '2.5rem auto 1rem' : '0 auto',
                padding: compact ? 0 : '4rem 1.25rem',
            }}
        >
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: compact ? '1rem' : '1.25rem', color: 'var(--gray-500)' }}>
                <LogoMark size={compact ? 36 : 40} />
            </div>
            <p style={{ fontSize: compact ? '1.05rem' : '1.1rem', fontWeight: 800, marginBottom: '0.5rem' }}>
                {copy ? copy.title : t('providerPage.notFoundTitle')}
            </p>
            <p style={{ fontSize: '0.9rem', color: 'var(--gray-400)', marginBottom: compact ? '1.5rem' : '1.75rem', lineHeight: 1.55 }}>
                {copy ? copy.body : t('providerPage.notFoundBody')}
            </p>
            <div style={{ display: 'flex', gap: '0.6rem', justifyContent: 'center', flexWrap: 'wrap' }}>
                {copy && (
                    <button
                        ref={retryRef}
                        type="button"
                        onClick={onRetry}
                        className="press"
                        style={{ ...button, background: 'var(--brand)', color: 'var(--on-brand)' }}
                    >
                        {copy.retry}
                    </button>
                )}
                <Link
                    to="/"
                    className="press"
                    style={copy
                        ? { ...button, background: 'none', color: 'var(--gray-400)', border: '1px solid var(--gray-700)' }
                        : { ...button, background: 'var(--brand)', color: 'var(--on-brand)' }}
                >
                    {t('providerPage.backToDirectory')}
                </Link>
            </div>
        </div>
    );
}
