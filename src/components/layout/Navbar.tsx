import { Link, useLocation } from 'react-router-dom';
import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Logo } from '../brand/Logo';
import { IconSun, IconMoon, IconLanguage, IconMenu, IconClose } from '../icons/Icons';
import { useSession } from '../../hooks/useSession';
import { RECORDS_ON, TRIPS_ON } from '../../utils/trips';
import { REVIEWS_ON } from '../../lib/reviews';
import { MESSAGING_DEMO, MESSAGING_ON, useMenuCounts } from '../../lib/messaging';
import { useIsClinician } from '../../hooks/useIsClinician';
import { FORUMS_LISTED, FORUM_PATH } from '../../lib/forumRoutes';
import { nextMenuFocus } from '../../utils/menuFocus';
import { TRAVEL_SHOWN } from '../../utils/travelVisibility';

/**
 * Light is the product default. A previously stored preference still wins,
 * so anyone who deliberately chose dark keeps it across visits.
 */
function initialTheme(): string {
    return localStorage.getItem('theme') || 'light';
}

export function Navbar() {
    const { pathname } = useLocation();
    const { t, i18n } = useTranslation();
    const [theme, setTheme] = useState<string>(initialTheme);
    const { session, user } = useSession();
    // Only the (unlisted-until-launch) Med Society link needs this answer.
    const { isClinician } = useIsClinician(FORUMS_LISTED ? user?.id ?? null : null);

    useEffect(() => {
        document.documentElement.setAttribute('data-theme', theme);
        localStorage.setItem('theme', theme);
    }, [theme]);

    const isSpanish = i18n.language.startsWith('es');

    // Conversations with something unread and appointment requests to answer: together on the
    // menu button, and each beside its own link. A number only: nothing about who or what.
    const showMessages = MESSAGING_ON && Boolean(session || MESSAGING_DEMO);
    const { threads: unread, appointments } = useMenuCounts(showMessages);
    const unreadLabel = unread > 0 ? t('messaging.unreadMenu', { count: unread }) : '';
    const toAnswerLabel = appointments.toAnswer > 0 ? t('appointments.toAnswer', { count: appointments.toAnswer }) : '';
    const waiting = unread + appointments.toAnswer;
    const waitingLabel = [unreadLabel, toAnswerLabel].filter(Boolean).join(', ');
    const short = (n: number) => (n > 99 ? '99+' : String(n));

    // The menu, at every width: the bar keeps the logo, language and (from
    // 700px up) "List your clinic"; everything else lives here, theme included.
    const [menuOpen, setMenuOpen] = useState(false);
    // Following a link, or going back, lands on a new page: close the menu.
    // Adjusted during render (React's pattern for state that follows a prop),
    // so no frame paints the old menu over the new page.
    const [menuPath, setMenuPath] = useState(pathname);
    if (menuPath !== pathname) {
        setMenuPath(pathname);
        setMenuOpen(false);
    }
    const burgerRef = useRef<HTMLButtonElement>(null);
    const menuRef = useRef<HTMLElement>(null);

    useEffect(() => {
        if (!menuOpen) return;
        // Visible ones only: from 700px up the menu's own "List your clinic"
        // is hidden (the bar shows it), and focus() on it would do nothing.
        const menuItems = () =>
            Array.from(menuRef.current?.querySelectorAll<HTMLElement>('a[href], button') ?? [])
                .filter((el) => el.getClientRects().length > 0);
        // The menu is portaled to the end of <body>: without this, the next
        // Tab would walk the whole page before reaching "Sign in".
        menuItems()[0]?.focus();
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Tab') {
                // Keep Tab in a ring of burger + menu items while it is open.
                const items = menuItems();
                const at = items.indexOf(document.activeElement as HTMLElement);
                const next = nextMenuFocus(items.length, at, e.shiftKey);
                e.preventDefault();
                (next < 0 ? burgerRef.current : items[next])?.focus();
                return;
            }
            if (e.key !== 'Escape') return;
            setMenuOpen(false);
            burgerRef.current?.focus();
        };
        // Only the full-width phone sheet locks the page: on desktop, hiding
        // the scrollbar would shift the whole layout sideways.
        const overflow = document.documentElement.style.overflow;
        if (window.matchMedia('(max-width: 700px)').matches) {
            document.documentElement.style.overflow = 'hidden';
        }
        document.addEventListener('keydown', onKey);
        return () => {
            document.documentElement.style.overflow = overflow;
            document.removeEventListener('keydown', onKey);
        };
    }, [menuOpen]);

    /** Every browsing destination. */
    const menuLinks: { to: string; label: string; active: boolean }[] = [
        { to: '/', label: t('nav.findProviders'), active: pathname === '/' },
        ...(TRAVEL_SHOWN ? [{ to: '/hotels', label: t('nav.hotels'), active: pathname === '/hotels' }] : []),
        ...(FORUMS_LISTED
            ? [{ to: FORUM_PATH.patients, label: t('nav.askDoctor'), active: pathname.startsWith(FORUM_PATH.patients) }]
            : []),
        ...(FORUMS_LISTED && isClinician
            ? [{ to: FORUM_PATH.society, label: t('nav.medSociety'), active: pathname.startsWith(FORUM_PATH.society) }]
            : []),
    ];

    return (
        <nav
            className="ms-nav"
            aria-label={t('nav.primaryNav')}
            style={{
                position: 'fixed',
                top: 0, left: 0, right: 0,
                zIndex: 100,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '0 1.5rem',
                height: '68px',
                background: 'var(--nav-bg)',
                backdropFilter: 'blur(20px)',
                WebkitBackdropFilter: 'blur(20px)',
                borderBottom: '1px solid var(--nav-border)',
            }}
        >
            {/* Invisible until it takes keyboard focus (see .ms-skip-link). */}
            <a
                href="#main-content"
                className="ms-skip-link"
                onClick={(e) => {
                    const main = document.getElementById('main-content');
                    if (!main) return;
                    e.preventDefault();
                    main.setAttribute('tabindex', '-1');
                    main.focus();
                    main.scrollIntoView();
                }}
            >
                {t('nav.skipToContent')}
            </a>

            {/* On a phone the wordmark is hidden and the shield alone is 34px.
                The padding grows the tap target to 44px; the negative margin
                keeps the layout where it was. */}
            <Link
                to="/"
                aria-label="MedSociety home"
                style={{ display: 'flex', alignItems: 'center', padding: '0.4rem 0.5rem', margin: '-0.4rem -0.5rem' }}
            >
                <Logo size={34} idle />
            </Link>

            <div className="ms-nav-controls" style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                {/*
                  Both languages stay on screen rather than showing only the
                  active one — a single "ES" pill makes you guess whether
                  clicking it means "switch to Spanish" or "you're in
                  Spanish, click to leave". Two labels with one highlighted
                  removes the guess.
                */}
                <div
                    role="group"
                    className="ms-nav-lang"
                    aria-label={t('nav.languageGroup', { defaultValue: 'Language' })}
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.2rem',
                        background: 'var(--surface)',
                        border: '1px solid var(--border)',
                        borderRadius: 'var(--radius-pill)',
                        padding: '3px',
                    }}
                >
                    <IconLanguage size={14} style={{ color: 'var(--gray-400)', margin: '0 0.2rem' }} />
                    <LangOption
                        label="EN"
                        active={!isSpanish}
                        title={t('nav.switchToEnglish')}
                        onClick={() => i18n.changeLanguage('en')}
                    />
                    <LangOption
                        label="ES"
                        active={isSpanish}
                        title={t('nav.switchToSpanish')}
                        onClick={() => i18n.changeLanguage('es')}
                    />
                </div>

                {/*
                  The clinic-facing page used to be a peer nav link, which made
                  the one thing we want a clinic owner to do look like a second
                  tab of the directory they were already reading. It is a call
                  to action now, and it goes straight to what a listing costs
                  rather than to a page about the idea of listing.
                */}
                <Link
                    to="/pricing"
                    className="ms-nav-cta press"
                    aria-current={pathname === '/pricing' ? 'page' : undefined}
                >
                    {t('nav.listYourClinic')}
                </Link>

                <button
                    ref={burgerRef}
                    type="button"
                    className="ms-nav-burger press"
                    onClick={() => setMenuOpen((o) => !o)}
                    aria-expanded={menuOpen}
                    aria-controls="ms-site-menu"
                    aria-label={menuOpen ? t('nav.closeMenu') : waitingLabel ? `${t('nav.openMenu')} (${waitingLabel})` : t('nav.openMenu')}
                    title={menuOpen ? t('nav.closeMenu') : t('nav.openMenu')}
                >
                    {menuOpen ? <IconClose size={20} weight={1.9} /> : <IconMenu size={20} weight={1.9} />}
                    {!menuOpen && waiting > 0 && <span className="ms-nav-unread" aria-hidden="true">{short(waiting)}</span>}
                </button>
            </div>

            {/* Portaled to <body>: the bar's backdrop-filter would otherwise
                make it the containing block of anything position:fixed in it. */}
            {menuOpen && createPortal(
                <>
                    <div className="ms-menu-scrim" onClick={() => setMenuOpen(false)} aria-hidden="true" />
                    <nav ref={menuRef} id="ms-site-menu" className="ms-menu" aria-label={t('nav.menu')}>
                        {menuLinks.map((l) => (
                            <Link
                                key={l.to}
                                to={l.to}
                                className="ms-menu-link press"
                                aria-current={l.active ? 'page' : undefined}
                            >
                                {l.label}
                            </Link>
                        ))}
                        {showMessages && (
                            <Link to="/messages" className="ms-menu-link press" aria-current={pathname.startsWith('/messages') ? 'page' : undefined}>
                                {t('messaging.title')}
                                {unread > 0 && <span className="ms-menu-unread" aria-label={unreadLabel}>{short(unread)}</span>}
                            </Link>
                        )}
                        {showMessages && appointments.clinic && (
                            <Link to="/appointments/clinic" className="ms-menu-link press" aria-current={pathname.startsWith('/appointments/clinic') ? 'page' : undefined}>
                                {t('appointments.clinic.title')}
                                {appointments.toAnswer > 0 && <span className="ms-menu-unread" aria-label={toAnswerLabel}>{short(appointments.toAnswer)}</span>}
                            </Link>
                        )}
                        {/* Someone at a clinic sees this one only if they have asked for an appointment themselves. */}
                        {showMessages && (appointments.mine || !appointments.clinic) && (
                            <Link to="/appointments" className="ms-menu-link press" aria-current={pathname === '/appointments' || pathname.startsWith('/appointments/book') ? 'page' : undefined}>
                                {t('appointments.mine.title')}
                            </Link>
                        )}
                        {TRIPS_ON && session ? (
                            <Link to="/trips" className="ms-menu-link press" aria-current={pathname.startsWith('/trips') ? 'page' : undefined}>
                                {t('mytrips.title')}
                            </Link>
                        ) : RECORDS_ON && session && (
                            <Link to="/reservations" className="ms-menu-link press" aria-current={pathname === '/reservations' ? 'page' : undefined}>
                                {t('ticket.mine')}
                            </Link>
                        )}
                        {REVIEWS_ON && session && (
                            <Link to="/my-reviews" className="ms-menu-link press" aria-current={pathname === '/my-reviews' ? 'page' : undefined}>
                                {t('patientReviews.my.menu')}
                            </Link>
                        )}
                        <Link
                            to={session ? '/dashboard' : '/login'}
                            className="ms-menu-link press"
                            aria-current={pathname === '/dashboard' ? 'page' : undefined}
                        >
                            {session ? t('nav.myClinic') : t('nav.signIn')}
                        </Link>
                        {/* A setting, not a destination: the menu stays open so the change is seen. */}
                        <button
                            type="button"
                            className="ms-menu-link ms-menu-theme press"
                            onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
                        >
                            {theme === 'dark' ? <IconSun size={18} /> : <IconMoon size={18} />}
                            {theme === 'dark' ? t('nav.lightMode') : t('nav.darkMode')}
                        </button>
                        {/* The one thing we ask a clinic to do, set apart from the browsing links. */}
                        <Link
                            to="/pricing"
                            className="ms-menu-cta press"
                            aria-current={pathname === '/pricing' ? 'page' : undefined}
                        >
                            {t('nav.listYourClinic')}
                        </Link>
                    </nav>
                </>,
                document.body,
            )}
        </nav>
    );
}

function LangOption({ label, active, title, onClick }: {
    label: string; active: boolean; title: string; onClick: () => void;
}) {
    return (
        <button
            className="press"
            onClick={onClick}
            aria-pressed={active}
            title={title}
            aria-label={title}
            style={{
                padding: '0.3rem 0.6rem',
                borderRadius: 'var(--radius-pill)',
                fontSize: '0.76rem',
                fontWeight: 700,
                letterSpacing: '0.04em',
                whiteSpace: 'nowrap',
                color: active ? 'var(--on-brand)' : 'var(--gray-400)',
                background: active ? 'var(--brand)' : 'transparent',
            }}
            onMouseEnter={(e) => { if (!active) e.currentTarget.style.color = 'var(--white)'; }}
            onMouseLeave={(e) => { if (!active) e.currentTarget.style.color = 'var(--gray-400)'; }}
        >
            {label}
        </button>
    );
}
