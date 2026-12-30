import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { Provider } from '../types/provider';
import { useSession } from '../hooks/useSession';
import { RECORDS_ON } from '../utils/trips';
import { useMyClinic, type PendingClinicLink } from '../hooks/useMyClinic';
import { claimsToList } from '../lib/claimsList';
import { MyClaims } from '../components/account/MyClaims';
import { hasPasskey, registerPasskey, signOut, supportsPasskeys } from '../lib/auth';
import type { PlanKey } from '../lib/billing';
import { supabase } from '../lib/supabase';
import { useProviderStats, type ProviderStats } from '../hooks/useProviderStats';
import { AuthShell } from '../components/account/AuthShell';
import { authButton } from '../components/account/authStyles';
import { ClinicProfileForm } from '../components/account/ClinicProfileForm';
import { ClinicPhotoManager } from '../components/account/ClinicPhotoManager';
import { ClinicPlanPanel } from '../components/account/ClinicPlanPanel';
import { ClinicSitePanel, type SiteRow } from '../components/account/ClinicSitePanel';
import { ClinicTeamPanel } from '../components/account/ClinicTeamPanel';
import { updatePractitionerLink } from '../lib/team';
import { fetchMyListingReview } from '../lib/listingReview';
import { useToast } from '../components/account/toastContext';
import { InboxCard } from '../components/account/InboxCard';
import { StatsPanel, StatsSummary } from '../components/account/StatsPanel';
import { ClinicAvatar } from '../components/account/ClinicAvatar';
import { ProfileCompleteness } from '../components/account/ProfileCompleteness';
import { ToastProvider } from '../components/account/ToastProvider';
import { ForumDashCard } from '../components/forum/ForumPromos';
import { FORUMS_LISTED } from '../lib/forumRoutes';
import type { CompletenessTarget } from '../utils/profileCompleteness';
import { IconViews } from '../components/icons/Icons';
import { Select } from '../components/form/Select';
import { confirmDialog } from '../components/form/confirm';
import { REVIEWS_ON } from '../lib/reviews';
import { OwnerReviewsPanel } from '../components/account/OwnerReviewsPanel';

type Tab = 'overview' | 'insights' | 'profile' | 'photos' | 'website' | 'team' | 'plan' | 'reviews';

/**
 * What a clinic can actually do once it has claimed a listing — which, until
 * now, was nothing.
 *
 * Single page with tabs rather than nested routes: there are a handful of panels, they
 * all operate on one listing, and giving each its own URL would mostly buy the
 * ability to deep-link into a form nobody links to.
 */
export function DashboardPage() {
    const { t } = useTranslation();
    const { user, loading: sessionLoading } = useSession();
    const { owned, access, unpublished, canEditContact, pendingLinks, claims, loading, failed, reload } = useMyClinic(user?.id ?? null);
    const location = useLocation();
    const [params] = useSearchParams();
    // The pricing page sends `?tab=plan&buy=<plan>`; the payment page sends the
    // customer back to `?tab=plan&paid=<plan>`; the claim-approved e-mail links
    // to `?tab=profile` and `?tab=photos`. Read once, at mount.
    const [tab, setTab] = useState<Tab>(() => {
        const wanted = params.get('tab');
        return wanted === 'plan' || wanted === 'insights' || wanted === 'website' || wanted === 'team'
            || wanted === 'profile' || wanted === 'photos' || (wanted === 'reviews' && REVIEWS_ON) ? wanted : 'overview';
    });
    const planParam = (key: string): PlanKey | null => {
        const v = params.get(key);
        return v === 'promoted' || v === 'featured' ? v : null;
    };
    const [activeId, setActiveId] = useState<string | null>(null);
    const [galleryCount, setGalleryCount] = useState(0);
    // A field to scroll to and focus once the target tab has rendered. `n`
    // makes asking for the same field twice in a row still fire the effect.
    const [focusTarget, setFocusTarget] = useState<{ id: string; n: number } | null>(null);
    // The profile form reports unsaved edits here so leaving its tab (or
    // switching clinic) can ask first, without lifting the whole draft up.
    const dirtyRef = useRef(false);
    const setDirty = useCallback((d: boolean) => { dirtyRef.current = d; }, []);

    const activeClinicId = (owned.find((p) => p.id === activeId) ?? owned[0])?.id ?? null;
    // The clinic's website, if it has one (a row in doctor_sites). The tab only exists then.
    const [siteState, setSiteState] = useState<{ id: string; row: SiteRow | null } | null>(null);
    const [siteNonce, setSiteNonce] = useState(0);
    const site = siteState && siteState.id === activeClinicId ? siteState.row : null;
    const reloadSite = () => setSiteNonce((n) => n + 1);
    useEffect(() => {
        if (!supabase || !activeClinicId) return;
        let live = true;
        void supabase.from('doctor_sites').select('subdomain, status, content').eq('provider_id', activeClinicId).maybeSingle()
            .then(({ data }) => { if (live) setSiteState({ id: activeClinicId, row: (data as SiteRow | null) ?? null }); });
        return () => { live = false; };
    }, [activeClinicId, siteNonce]);

    // The listing's analytics, fetched once and shared by the Overview summary and the Insights tab.
    const { stats, loading: statsLoading, error: statsError } = useProviderStats(activeClinicId);

    useEffect(() => {
        if (!supabase || !activeClinicId) return;
        let cancelled = false;
        void supabase
            .from('provider_photos')
            .select('id', { count: 'exact', head: true })
            .eq('provider_id', activeClinicId)
            // On a failed read keep the last count: 0 would tell the doctor to add photos they have.
            .then(({ count, error }) => { if (!cancelled && !error) setGalleryCount(count ?? 0); });
        return () => { cancelled = true; };
    }, [activeClinicId]);

    useEffect(() => {
        if (!focusTarget) return;
        const id = window.setTimeout(() => {
            const el = document.getElementById(focusTarget.id);
            if (!el) return;
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            el.classList.remove('acct-flash');
            void el.offsetWidth; // restart the animation if it is still running
            el.classList.add('acct-flash');
            const focusable = el.matches('input,textarea,button,select')
                ? el
                : el.querySelector<HTMLElement>('input,textarea,button,select');
            (focusable ?? el).focus({ preventScroll: true });
        }, 80);
        return () => window.clearTimeout(id);
    }, [focusTarget, tab]);

    const confirmLeave = async () =>
        !dirtyRef.current || confirmDialog(t('account.unsavedConfirm'), { confirm: t('form.leave'), cancel: t('form.stay') });

    const goTab = async (next: Tab) => {
        if (next === tab) return;
        if (tab === 'profile' && !await confirmLeave()) return;
        dirtyRef.current = false;
        setTab(next);
    };

    const goTo = async (target: CompletenessTarget) => {
        if (target.tab !== tab && tab === 'profile' && !await confirmLeave()) return;
        if (target.tab !== tab) dirtyRef.current = false;
        setTab(target.tab);
        if (target.field) setFocusTarget((prev) => ({ id: target.field!, n: (prev?.n ?? 0) + 1 }));
    };

    if (!sessionLoading && !user) {
        // Keep the query: someone sent here to buy a plan should land back on it.
        return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
    }

    // `loading` flips true on every reload (after a save); only the first load
    // should replace the page, or an unsaved form would be torn down under the user.
    if (sessionLoading || (loading && owned.length === 0 && claims.length === 0)) {
        return <AuthShell title={t('account.loading')} />;
    }

    // A read failed before anything could be shown: say so. "No clinic" here would
    // send an approved doctor off to claim their own listing again.
    if (failed && owned.length === 0) {
        return (
            <AuthShell title={t('account.loadFailedTitle')} subtitle={t('account.loadFailedBody')}>
                <button type="button" className="press" style={{ ...authButton, width: '100%' }} onClick={() => void reload()}>
                    {t('account.tryAgain')}
                </button>
                <SignOutRow />
            </AuthShell>
        );
    }

    // Claimed but not yet approved, or nothing at all. Both are "there is
    // nothing to manage here yet", and both need to say what happens next.
    if (owned.length === 0) {
        // The claim that most needs this person's attention decides the screen; with more
        // than one, every one is listed with its status underneath.
        const listed = claimsToList(claims, []);
        const ORDER = ['needs_info', 'incomplete', 'pending', 'rejected'] as const;
        const claim = ORDER.map((s) => listed.find((c) => c.status === s)).find(Boolean);
        const copy = {
            needs_info: ['account.needsInfoTitle', 'account.needsInfoBody'],
            incomplete: ['account.incompleteTitle', 'account.incompleteBody'],
            pending: ['account.pendingTitle', 'account.pendingBody'],
            rejected: ['account.rejectedTitle', 'account.noClinicBody'],
        } as const;
        const [title, body] = claim ? copy[claim.status as keyof typeof copy] : ['account.noClinicTitle', 'account.noClinicBody'];
        return (
            <AuthShell title={t(title)} subtitle={t(body)}>
                {claim?.review_note && (claim.status === 'needs_info' || claim.status === 'rejected') && (
                    <p className="ms-claim-note warn" style={{ marginBottom: '1.25rem' }}>{claim.review_note}</p>
                )}
                {claim && claim.status !== 'rejected' && (
                    <Link to={`/claim/${claim.provider_id}`} className="press" style={{ ...authButton, textDecoration: 'none', marginBottom: '0.75rem' }}>
                        {t('account.openClaim')}
                    </Link>
                )}
                {listed.length > 1 && <MyClaims claims={listed} heading="title" />}
                <Link
                    to="/"
                    className="press"
                    style={{
                        display: 'block', textAlign: 'center', padding: '0.85rem 1.5rem',
                        borderRadius: 'var(--radius-pill)', background: 'var(--brand)',
                        color: 'var(--on-brand)', fontWeight: 700, textDecoration: 'none',
                    }}
                >
                    {t('account.findYourClinic')}
                </Link>
                <SignOutRow />
            </AuthShell>
        );
    }

    const clinic = owned.find((p) => p.id === activeId) ?? owned[0];
    // A doctor's listing run on a clinic's behalf: the clinic edits the profile
    // and photos; insights, website, team and plan stay the doctor's.
    const managed = access[clinic.id] === 'managed';
    // Not published by our team: visitors can't see it, and the database lets nobody speak or invite in its name (0097).
    const published = !unpublished.has(clinic.id);
    const switchTo = async (id: string, nextTab?: Tab) => {
        if (tab === 'profile' && !await confirmLeave()) return;
        dirtyRef.current = false;
        setActiveId(id);
        if (nextTab) setTab(nextTab);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };
    const myPending = pendingLinks.filter((l) => l.practitioner_id === clinic.id);

    // Insights stays out of sight until the database says the listing has enough
    // traffic (`ready`: 30-day views past the threshold in stats_settings, or a
    // manual override). It appears by itself the moment that flips; a deep link to
    // it falls back to Overview until then.
    const insightsReady = Boolean(stats?.ready);
    const visibleTabs = (managed
        ? ['overview', 'profile', 'photos'] as Tab[]
        : (['overview', 'insights', 'profile', 'photos', 'website', 'team', 'reviews', 'plan'] as Tab[])
            .filter((key) => (key !== 'insights' || insightsReady) && (key !== 'website' || site !== null)
                // Reviews: only with the feature on, and not for a managed listing (already excluded above).
                && (key !== 'reviews' || REVIEWS_ON)));
    const activeTab: Tab = visibleTabs.includes(tab) ? tab : 'overview';

    return (
        <ToastProvider>
        <AuthShell wide title={clinic.name} subtitle={t('account.dashboardSubtitle')}>
            {RECORDS_ON && <p style={{ textAlign: 'center', marginBottom: '1rem' }}><Link to="/reservations" style={{ textDecoration: 'underline', fontWeight: 700 }}>{t('ticket.mine')}</Link></p>}
            {/* Most clinics own one listing; a group owns several. The picker
                only earns its space in the second case. */}
            {owned.length > 1 && (
                <Select
                    value={clinic.id}
                    onChange={(v) => switchTo(v)}
                    style={{ marginBottom: '1.25rem' }}
                    aria-label={t('account.switchClinic')}
                >
                    {owned.map((p) => (
                        <option key={p.id} value={p.id}>
                            {access[p.id] === 'managed' ? `${p.name} · ${t('team.pickerSpecialist')}` : p.name}
                        </option>
                    ))}
                </Select>
            )}

            <div className="acct-header">
                <button
                    type="button"
                    className="acct-header-avatar"
                    onClick={() => goTo({ tab: 'profile', field: 'acct-avatar' })}
                    aria-label={t('account.avatarChange')}
                    title={t('account.avatarChange')}
                >
                    <ClinicAvatar src={clinic.imageUrl} name={clinic.name} size={52} />
                </button>
                <div className="acct-header-text">
                    <strong>{clinic.name}</strong>
                    <span>{clinic.city}</span>
                </div>
                <Link to={`/providers/${clinic.id}`} className="press acct-viewpublic">
                    <IconViews size={15} />
                    {t('account.viewPublic')}
                </Link>
            </div>

            {managed && <p className="acct-muted acct-banner">{t('team.managedBanner')}</p>}

            {!published && (
                <div className="acct-banner" role="status">
                    <NotPublic key={clinic.id} id={clinic.id} />
                </div>
            )}

            {/* A clinic asked to list this doctor: answer here, not only in the Team tab. */}
            {myPending.map((l) => (
                <ClinicLinkRequest key={l.clinic_id} link={l} isOwner={access[clinic.id] === 'owner'} onDone={reload} />
            ))}

            {/* Claims on other listings, still in review or answered: running one listing must not hide them. */}
            <MyClaims claims={claimsToList(claims, owned.map((p) => p.id))} heading="other" />

            <div
                role="tablist"
                style={{
                    display: 'flex', gap: '0.3rem', marginBottom: '1.6rem',
                    borderBottom: '1px solid var(--border)', flexWrap: 'wrap',
                }}
            >
                {visibleTabs.map((key) => (
                    <button
                        key={key}
                        role="tab"
                        aria-selected={activeTab === key}
                        onClick={() => goTab(key)}
                        style={{
                            background: 'none',
                            padding: '0.6rem 0.85rem',
                            fontWeight: 700,
                            fontSize: '0.88rem',
                            color: activeTab === key ? 'var(--white)' : 'var(--gray-500)',
                            borderBottom: `2px solid ${activeTab === key ? 'var(--accent)' : 'transparent'}`,
                            marginBottom: '-1px',
                        }}
                    >
                        {key === 'reviews' ? t('patientReviews.owner.tab') : t(`account.tab.${key}`)}
                    </button>
                ))}
            </div>

            {activeTab === 'overview' && (
                <Overview
                    clinic={clinic}
                    published={published}
                    galleryCount={galleryCount}
                    onGo={goTo}
                    stats={stats}
                    statsLoading={statsLoading}
                    onSeeInsights={() => goTab('insights')}
                />
            )}
            {activeTab === 'insights' && (
                <StatsPanel
                    key={clinic.id}
                    clinic={clinic}
                    stats={stats}
                    loading={statsLoading}
                    error={statsError}
                    galleryCount={galleryCount}
                    onGo={goTo}
                    onSeePlans={() => goTab('plan')}
                />
            )}
            {activeTab === 'profile' && (
                <ClinicProfileForm key={clinic.id} clinic={clinic} onSaved={reload} onDirtyChange={setDirty} canSetKind={access[clinic.id] === 'owner'} canEditContact={canEditContact(clinic.id)} />
            )}
            {activeTab === 'photos' && (
                <ClinicPhotoManager
                    key={clinic.id}
                    clinic={clinic}
                    onCountChange={setGalleryCount}
                    onGoToProfile={() => goTo({ tab: 'profile', field: 'acct-avatar' })}
                />
            )}
            {activeTab === 'website' && site && (
                <ClinicSitePanel key={`${clinic.id}:${siteNonce}`} clinic={clinic} site={site} onSaved={reloadSite} onEditProfile={(field) => goTo({ tab: 'profile', field })} />
            )}
            {activeTab === 'team' && (
                <ClinicTeamPanel
                    key={clinic.id}
                    clinic={clinic}
                    published={published}
                    onChanged={() => { void reload(); }}
                    onEdit={(id) => switchTo(id, 'profile')}
                />
            )}
            {activeTab === 'reviews' && <OwnerReviewsPanel key={clinic.id} clinic={clinic} canReply={access[clinic.id] === 'owner'} />}
            {activeTab === 'plan' && (
                <ClinicPlanPanel
                    key={clinic.id}
                    clinic={clinic}
                    email={user?.email ?? ''}
                    onRefresh={reload}
                    highlight={planParam('buy')}
                    returnedFrom={planParam('paid')}
                    fromPortal={params.get('portal') === '1'}
                />
            )}

            <SignOutRow />
        </AuthShell>
        </ToastProvider>
    );
}

/** Why a profile is not public: still waiting for our team, or declined with their reason (0099). */
function NotPublic({ id }: { id: string }) {
    const { t } = useTranslation();
    const [declined, setDeclined] = useState<string | null>(null);
    useEffect(() => {
        let on = true;
        // Without the answer (0099 not applied, or offline) it reads as waiting.
        fetchMyListingReview(id).then((r) => { if (on && r?.decision === 'declined') setDeclined(r.reason ?? ''); }).catch(() => undefined);
        return () => { on = false; };
    }, [id]);
    return declined === null ? (
        <>
            <strong>{t('account.notPublicTitle')}</strong>
            <p className="acct-muted">{t('account.notPublicBody')}</p>
        </>
    ) : (
        <>
            <strong>{t('account.declinedTitle')}</strong>
            {declined && <p>“{declined}”</p>}
            <p className="acct-muted">{t('account.declinedBody')}</p>
        </>
    );
}

function Overview({ clinic, published, galleryCount, onGo, stats, statsLoading, onSeeInsights }: {
    clinic: Provider;
    published: boolean;
    galleryCount: number;
    onGo: (target: CompletenessTarget) => void;
    stats: ProviderStats | null;
    statsLoading: boolean;
    onSeeInsights: () => void;
}) {
    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
            <InboxCard />
            <ProfileCompleteness clinic={clinic} galleryCount={galleryCount} onGo={onGo} />
            {FORUMS_LISTED && published && <ForumDashCard specialties={clinic.specialty ?? []} />}
            {/*
              Measured traffic only. Until a listing has enough of it the numbers
              read "collecting data" instead of falling back to a modelled
              estimate: a figure a clinic later finds out was invented costs more
              trust than an empty tile ever could.
            */}
            <StatsSummary clinic={clinic} stats={stats} loading={statsLoading} onSeeInsights={onSeeInsights} />
        </div>
    );
}

function SignOutRow() {
    const { t } = useTranslation();
    const { user } = useSession();
    const [passkeyMsg, setPasskeyMsg] = useState<string | null>(null);
    // The prompt is for people who have none: hidden once there is one, and
    // not shown while that is still being looked up.
    const [passkeyState, setPasskeyState] = useState<'unknown' | 'none' | 'has'>('unknown');
    useEffect(() => {
        if (!supportsPasskeys()) return;
        let live = true;
        void hasPasskey().then((has) => { if (live) setPasskeyState(has ? 'has' : 'none'); });
        return () => { live = false; };
    }, []);
    return (
        <p style={{ marginTop: '2rem', textAlign: 'center' }}>
            {/* Which account this is matters once Google exists: a Gmail and a work
                address are two accounts, and only one of them owns the listing. */}
            {user?.email && (
                <span style={{ display: 'block', marginBottom: '0.4rem', color: 'var(--gray-500)', fontSize: '0.82rem' }}>
                    {t('account.signedInAs', { email: user.email })}
                </span>
            )}
            {supportsPasskeys() && (passkeyState === 'none' || passkeyMsg) && (
                <span style={{ display: 'block', marginBottom: '0.6rem' }}>
                    {passkeyState === 'none' && (
                    <button
                        onClick={async () => {
                            const r = await registerPasskey();
                            if (!r.error) setPasskeyState('has');
                            setPasskeyMsg(r.error ? `${t('account.passkeyAddFailed')} (${r.error})` : t('account.passkeyAdded'));
                        }}
                        style={{ background: 'none', color: 'var(--accent)', fontSize: '0.84rem', textDecoration: 'underline' }}
                    >
                        {t('account.passkeyAdd')}
                    </button>
                    )}
                    {passkeyMsg && <span role="status" style={{ display: 'block', marginTop: '0.3rem', color: 'var(--gray-500)', fontSize: '0.8rem' }}>{passkeyMsg}</span>}
                </span>
            )}
            <button
                onClick={() => { void signOut(); }}
                style={{ background: 'none', color: 'var(--gray-500)', fontSize: '0.84rem', textDecoration: 'underline' }}
            >
                {t('account.signOut')}
            </button>
        </p>
    );
}

/**
 * A clinic asked to list this doctor: answer here, not only in the Team tab.
 * Only the listing's owner says yes to a clinic (0078); staff may decline. A
 * failed answer says so, and the buttons wait while one is on its way.
 */
function ClinicLinkRequest({ link, isOwner, onDone }: { link: PendingClinicLink; isOwner: boolean; onDone: () => Promise<void> | void }) {
    const { t } = useTranslation();
    const toast = useToast();
    const [busy, setBusy] = useState(false);
    const answer = async (accept: boolean) => {
        setBusy(true);
        const res = await updatePractitionerLink(link.clinic_id, link.practitioner_id, { accept });
        if (res.error) {
            toast(t(`team.err.${res.error}`, { defaultValue: t('team.err.unknown') }), 'error');
            setBusy(false);
            return;
        }
        await onDone();
        setBusy(false);
    };
    return (
        <div className="acct-banner acct-row" role="status">
            <span style={{ flex: '1 1 240px' }}>{t('team.pendingBanner', { clinic: link.clinic_name, city: link.clinic_city ?? '' })}</span>
            {isOwner ? (
                <button type="button" className="acct-btn acct-btn--sm" disabled={busy} onClick={() => void answer(true)}>
                    {t('team.accept')}
                </button>
            ) : (
                <span className="acct-hint">{t('team.ownerAccepts')}</span>
            )}
            <button type="button" className="acct-link" disabled={busy} onClick={() => void answer(false)}>
                {t('team.decline')}
            </button>
        </div>
    );
}
