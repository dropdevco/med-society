import { useCallback, useEffect, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useSession } from '../hooks/useSession';
import { useNoIndex } from '../hooks/useNoIndex';
import { fetchClaimQueue, fetchFeedback, fetchForms, fetchSite, isAdmin, type FeedbackOverview, type FormsOverview, type SiteOverview } from '../lib/adminApi';
import { Card, DailyChart, HBars, Kpi, SplitBar } from '../components/admin/charts';
import { SERIES, fmt, pct, type Series } from '../components/admin/format';
import { TrafficPanel, ResponsesPanel } from '../components/admin/FormsPanel';
import { DirectoryPanel, AccountsPanel } from '../components/admin/SitePanel';
import { ClinicLookup } from '../components/admin/ClinicLookup';
import { BillingPanel } from '../components/admin/BillingPanel';
import { FeedbackPanel } from '../components/admin/FeedbackPanel';
import { VerificationPanel } from '../components/admin/VerificationPanel';
import { ClaimsPanel } from '../components/admin/ClaimsPanel';
import { DoctorRequestsPanel } from '../components/admin/DoctorRequestsPanel';
import { fetchDoctorRequests } from '../lib/addDoctor';
import { HotelsPanel } from '../components/admin/HotelsPanel';
import { TripActivitiesPanel, TripRequestsPanel } from '../components/admin/TripsAdminPanel';
import { ReviewsPanel } from '../components/admin/ReviewsPanel';
import { REVIEWS_ON, fetchAdminReviews } from '../lib/reviews';
import { InquiryQueuePanel } from '../components/admin/InquiryQueuePanel';
import { MessageAlertsPanel } from '../components/admin/MessageAlertsPanel';
import { MESSAGING_ON, fetchTeamAlerts, type TeamAlerts } from '../lib/messaging';
import { HospitalListPanel } from '../components/admin/HospitalListPanel';
import { NewListings } from '../components/admin/NewListings';
import { fetchListingQueue } from '../lib/listingReview';
import { LicencePanel } from '../components/admin/LicencePanel';
import { PilotScoreboard } from '../components/admin/PilotScoreboard';
import { fetchInquiryQueue } from '../lib/inquiryQueue';
import { fetchVisitFeedbackIds } from '../lib/visitFeedback';
import { queueCounts, type QueueCounts } from '../utils/inquiryQueue';
import { SEGMENTS, SEGMENT_LABEL, regionName } from '../components/admin/labels';
import '../components/admin/admin.css';

const TABS = [
    ['overview', 'Overview'],
    ['inquiries', 'Inquiries'],
    ['alerts', 'Message alerts'],
    ['traffic', 'Form traffic'],
    ['responses', 'Survey responses'],
    ['directory', 'Directory'],
    ['accounts', 'Accounts & leads'],
    ['claims', 'Claims'],
    ['listings', 'New listings'],
    ['reviews', 'Reviews'],
    ['licences', 'Licence checks'],
    ['doctors', 'Added doctors'],
    ['hospitals', 'Hospital lists'],
    ['feedback', 'Feedback'],
    ['verification', 'Verification'],
    ['billing', 'Billing'],
    ['hotels', 'Hotels'],
    ['requests', 'Trip requests'],
    ['activities', 'Things to do'],
    ['clinic', 'Clinic lookup'],
] as const;
type Tab = (typeof TABS)[number][0];

function NotFound() {
    return (
        <main className="adm-gate" id="main-content">
            <h1>Page not found</h1>
            <p>That page doesn’t exist.</p>
            <Link to="/">Back to MedSociety</Link>
        </main>
    );
}

/**
 * Admin analytics. Access is decided by the database (public.app_admins), so
 * a non-admin gets the same page as a mistyped URL and every data call is
 * refused server-side regardless of what this component renders.
 */
export function AdminPage() {
    useNoIndex();
    const { user, loading: sessionLoading } = useSession();
    const [params, setParams] = useSearchParams();
    const [allowed, setAllowed] = useState<boolean | null>(null);
    const [forms, setForms] = useState<FormsOverview | null>(null);
    const [site, setSite] = useState<SiteOverview | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    // Null until loaded, and stays null if migration 0030 has not been applied: the tab then says so.
    const [feedback, setFeedback] = useState<FeedbackOverview | null>(null);
    // Claims waiting for a decision; null until loaded or if migration 0047 is not applied.
    const [claimsPending, setClaimsPending] = useState<number | null>(null);
    // Doctors added at /add-doctor whose link has not gone out; null until loaded or if 0068 is not applied.
    const [doctorsToCheck, setDoctorsToCheck] = useState<number | null>(null);
    // Patient questions waiting for the clinic; null until loaded or if migration 0072 is not applied.
    const [inquiries, setInquiries] = useState<QueueCounts | null>(null);

    // Patient reviews waiting; null until loaded, if the feature is off, or if migration 0090 is not applied.
    const [reviewCounts, setReviewCounts] = useState<{ waiting: number; replies: number; reported: number; failed_emails: number } | null>(null);

    const userId = user?.id ?? null;
    useEffect(() => {
        if (!userId) return;
        let cancelled = false;
        void isAdmin().then((ok) => { if (!cancelled) setAllowed(ok); });
        return () => { cancelled = true; };
    }, [userId]);

    const apply = useCallback((p: Promise<[FormsOverview, SiteOverview]>) => {
        p.then(([f, s]) => { setForms(f); setSite(s); setError(null); })
            .catch((e: Error) => setError(e.message))
            .finally(() => setLoading(false));
    }, []);
    const fetchAll = () => Promise.all([fetchForms(), fetchSite()]);
    const loadFeedback = useCallback(() => { fetchFeedback().then(setFeedback).catch(() => setFeedback(null)); }, []);
    const loadClaims = useCallback(() => { fetchClaimQueue().then((q) => setClaimsPending(q.counts.pending)).catch(() => setClaimsPending(null)); }, []);
    // null until loaded, or when migration 0099 is not applied.
    const [listingsWaiting, setListingsWaiting] = useState<number | null>(null);
    const loadListings = useCallback(() => { fetchListingQueue().then((q) => setListingsWaiting(q.waiting)).catch(() => setListingsWaiting(null)); }, []);
    const loadDoctors = useCallback(() => { fetchDoctorRequests().then((d) => setDoctorsToCheck(d.counts.to_check + d.counts.queued)).catch(() => setDoctorsToCheck(null)); }, []);
    const loadInquiries = useCallback(() => { fetchInquiryQueue().then((q) => setInquiries(queueCounts(q))).catch(() => setInquiries(null)); }, []);
    const loadReviews = useCallback(() => { if (REVIEWS_ON) fetchAdminReviews('waiting', 1).then((r) => setReviewCounts(r.counts)).catch(() => setReviewCounts(null)); }, []);
    // Message alerts that failed in the last 7 days; null until loaded, or while the messaging server can't say.
    const [alertsFailed, setAlertsFailed] = useState<number | null>(null);
    const countAlerts = useCallback((c: TeamAlerts['counts']) => setAlertsFailed(c.failed + c.unrecorded), []);
    const loadAlerts = useCallback(() => { if (MESSAGING_ON) fetchTeamAlerts('problems').then((a) => countAlerts(a.counts)).catch(() => setAlertsFailed(null)); }, [countAlerts]);
    const refresh = () => { setLoading(true); apply(fetchAll()); loadFeedback(); loadClaims(); loadDoctors(); loadInquiries(); loadReviews(); loadListings(); loadAlerts(); };

    useEffect(() => {
        if (allowed) { apply(Promise.all([fetchForms(), fetchSite()])); loadFeedback(); loadClaims(); loadDoctors(); loadInquiries(); loadReviews(); loadListings(); loadAlerts(); }
    }, [allowed, apply, loadFeedback, loadClaims, loadDoctors, loadInquiries, loadReviews, loadListings, loadAlerts]);

    if (sessionLoading) return <main className="adm-gate" id="main-content"><p>Loading…</p></main>;
    if (!user) return <Navigate to="/login?next=/admin" replace />;
    if (allowed === null) return <main className="adm-gate" id="main-content"><p>Loading…</p></main>;
    if (!allowed) return <NotFound />;

    const tabs = TABS.filter(([k]) => (k !== 'reviews' || REVIEWS_ON) && (k !== 'alerts' || MESSAGING_ON));
    const tab = (tabs.find(([k]) => k === params.get('tab'))?.[0] ?? 'overview') as Tab;
    const reviewsWaiting = reviewCounts ? reviewCounts.waiting + reviewCounts.replies : 0;

    return (
        <main className="adm" id="main-content">
            <header className="adm-top">
                <div>
                    <h1>MedSociety analytics</h1>
                    <p>{user.email} · {forms ? `data as of ${forms.generated_at.slice(0, 16).replace('T', ' ')} UTC` : 'loading…'}</p>
                </div>
                <button type="button" className="adm-btn" onClick={refresh} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
            </header>

            <nav className="adm-tabs" aria-label="Dashboard sections">
                {tabs.map(([k, l]) => (
                    <button key={k} type="button" className={tab === k ? 'on' : ''} aria-current={tab === k ? 'page' : undefined}
                        onClick={() => setParams(k === 'overview' ? {} : { tab: k }, { replace: true })}>
                        {l}{k === 'feedback' && feedback && feedback.counts.needs_attention > 0 ? ` (${feedback.counts.needs_attention})` : ''}
                        {k === 'claims' && claimsPending ? ` (${claimsPending})` : ''}
                        {k === 'listings' && listingsWaiting ? ` (${listingsWaiting})` : ''}
                        {k === 'reviews' && reviewsWaiting ? ` (${reviewsWaiting})` : ''}
                        {k === 'doctors' && doctorsToCheck ? ` (${doctorsToCheck})` : ''}
                        {k === 'alerts' && alertsFailed ? ` (${alertsFailed})` : ''}
                        {k === 'inquiries' && inquiries?.waiting ? ` (${inquiries.waiting})` : ''}
                    </button>
                ))}
            </nav>

            {error && <p className="adm-err" role="alert">Could not load data: {error}</p>}
            {!error && tab !== 'clinic' && tab !== 'billing' && tab !== 'feedback' && tab !== 'verification' && tab !== 'claims' && tab !== 'listings' && tab !== 'licences' && tab !== 'doctors' && tab !== 'hospitals' && tab !== 'hotels' && tab !== 'inquiries' && tab !== 'alerts' && tab !== 'reviews' && (!forms || !site) && <p className="adm-empty">Loading data…</p>}

            {forms && site && tab === 'overview' && <Overview forms={forms} site={site} feedback={feedback} claimsPending={claimsPending} doctorsToCheck={doctorsToCheck} inquiries={inquiries} reviewCounts={reviewCounts} alertsFailed={alertsFailed} go={(t) => setParams({ tab: t }, { replace: true })} />}
            {forms && tab === 'traffic' && <TrafficPanel data={forms} />}
            {forms && tab === 'responses' && <ResponsesPanel data={forms} />}
            {site && tab === 'directory' && <DirectoryPanel site={site} />}
            {site && tab === 'accounts' && <AccountsPanel site={site} />}
            {tab === 'feedback' && <FeedbackPanel data={feedback} onChanged={loadFeedback} />}
            {tab === 'claims' && <ClaimsPanel onChanged={loadClaims} />}
            {tab === 'listings' && <NewListings onChanged={loadListings} />}
            {tab === 'reviews' && <ReviewsPanel onChanged={loadReviews} />}
            {tab === 'licences' && <LicencePanel />}
            {tab === 'doctors' && <DoctorRequestsPanel onChanged={loadDoctors} />}
            {tab === 'hospitals' && <HospitalListPanel />}
            {tab === 'verification' && <VerificationPanel />}
            {tab === 'billing' && <BillingPanel />}
            {tab === 'hotels' && <HotelsPanel />}
            {tab === 'inquiries' && <InquiryQueuePanel onChanged={loadInquiries} />}
            {tab === 'alerts' && <MessageAlertsPanel onChanged={countAlerts} />}
            {tab === 'requests' && <TripRequestsPanel />}
            {tab === 'activities' && <TripActivitiesPanel />}
            {tab === 'clinic' && <ClinicLookup />}
        </main>
    );
}

function Overview({ forms, site, feedback, claimsPending, doctorsToCheck, inquiries, reviewCounts, alertsFailed, go }: { forms: FormsOverview; site: SiteOverview; feedback: FeedbackOverview | null; claimsPending: number | null; doctorsToCheck: number | null; inquiries: QueueCounts | null; reviewCounts: { waiting: number; replies: number; reported: number; failed_emails: number } | null; alertsFailed: number | null; go: (t: Tab) => void }) {
    const live = site.providers.completeness.live ?? 0;
    const liveBy = (r: string) => site.providers.by_region.filter((x) => x.region === r && x.status === 'live').reduce((s, x) => s + x.n, 0);
    const regs = [...new Set(site.providers.by_region.map((r) => r.region))].filter((r) => r !== '(none)').sort();
    const visits = forms.summary.reduce((s, r) => s + r.visits, 0);
    const subs = forms.summary.reduce((s, r) => s + r.submissions, 0);

    const dayMap = (f: (r: FormsOverview['daily'][number]) => number) => {
        const m = new Map<string, number>();
        for (const r of forms.daily) m.set(r.day, (m.get(r.day) ?? 0) + f(r));
        return m;
    };
    const series: Series[] = [
        { name: 'Form visits', color: SERIES[0], byDay: dayMap((r) => r.visits) },
        { name: 'Submissions', color: SERIES[1], byDay: dayMap((r) => r.submissions) },
    ];

    const attention: string[] = [];
    if (inquiries?.late) attention.push(`${inquiries.late} patient question(s) waiting over 24 hours for a clinic reply (Inquiries tab)`);
    if (reviewCounts) {
        const n = reviewCounts.waiting + reviewCounts.replies + reviewCounts.reported;
        if (n) attention.push(`${n} patient review(s), reply(ies) or report(s) waiting for a decision (Reviews tab)`);
        if (reviewCounts.failed_emails) attention.push(`${reviewCounts.failed_emails} review e-mail(s) failed to send (Reviews tab)`);
    }
    if (alertsFailed) attention.push(`${alertsFailed} message alert(s) failed to send in the last 7 days (Message alerts tab)`);
    if (claimsPending) attention.push(`${claimsPending} listing claim(s) waiting for verification (Claims tab)`);
    if (doctorsToCheck) attention.push(`${doctorsToCheck} added doctor(s) have not been sent their profile link (Added doctors tab)`);
    if (site.providers.flags.pending_review > 0) attention.push(`${site.providers.flags.pending_review} listing(s) waiting to be published (New listings tab)`);
    const sendErrors = forms.summary.reduce((s, r) => s + r.visits_with_send_error, 0);
    if (sendErrors > 0) attention.push(`${sendErrors} form visit(s) hit a send error`);
    if (feedback && feedback.counts.needs_attention > 0) attention.push(`${feedback.counts.needs_attention} site bug report(s) confirmed by evidence`);
    if (site.community.leads > 0 && site.community.leads_by_status.some((l) => l.status === 'new')) attention.push('New sales leads are waiting');

    return (
        <div className="adm-stack">
            <div className="adm-kpis">
                <Kpi label="Live clinics" value={fmt(live)} sub={regs.map((r) => `${fmt(liveBy(r))} ${regionName(r)}`).join(' · ')} />
                <Kpi label="Clinics claimed" value={fmt(site.accounts.claimed_listings)} sub={`${pct(site.accounts.claimed_listings, live)} of live`} tone={site.accounts.claimed_listings > 0 ? 'good' : undefined} />
                <Kpi label="Accounts" value={fmt(site.accounts.users)} sub={`${fmt(site.accounts.signed_in_30d)} active in 30 days`} />
                <Kpi label="Survey responses" value={fmt(forms.responses_total)} tone={forms.responses_total > 0 ? 'good' : undefined} />
                <Kpi label="Form visits" value={fmt(visits)} sub={`${pct(subs, visits)} submitted`} />
                <Kpi label="Patient inquiries" value={fmt(site.community.inquiries)} sub={`${fmt(site.community.leads)} sales leads`} />
            </div>

            {attention.length > 0 && (
                <Card title="Needs attention">
                    <ul className="adm-attn">{attention.map((a) => <li key={a}>{a}</li>)}</ul>
                </Card>
            )}

            <PilotScoreboard load={fetchInquiryQueue} loadFeedback={fetchVisitFeedbackIds} />

            <div className="adm-grid2">
                <Card title="Form visits and submissions" hint="last 90 days">
                    <DailyChart series={series} />
                    <button type="button" className="adm-link" onClick={() => go('traffic')}>Open form traffic →</button>
                </Card>
                <Card title="Survey responses by audience">
                    <HBars rows={SEGMENTS.map((s) => ({ label: SEGMENT_LABEL[s], value: forms.responses_by.filter((r) => r.segment === s).reduce((t, r) => t + r.n, 0) }))} total={forms.responses_total || undefined} />
                    <button type="button" className="adm-link" onClick={() => go('responses')}>Open responses →</button>
                </Card>
            </div>

            <div className="adm-grid2">
                <Card title="Clinics per region" hint="live listings">
                    <SplitBar rows={regs.map((r, i) => ({ label: regionName(r), value: liveBy(r), color: SERIES[i % SERIES.length] }))} />
                    <button type="button" className="adm-link" onClick={() => go('directory')}>Open directory →</button>
                </Card>
                <Card title="Newest survey responses">
                    {forms.recent.filter((r) => r.session !== 'test').slice(0, 5).map((r) => (
                        <div className="adm-line" key={r.id}>
                            <b>{r.contact_name || r.contact_org || 'Anonymous'}</b>
                            <span>{SEGMENT_LABEL[r.segment] ?? r.segment} · {r.form_slug} · {r.created_at.slice(0, 10)}</span>
                        </div>
                    ))}
                    {forms.responses_total === 0 && <p className="adm-empty">No responses yet</p>}
                    <button type="button" className="adm-link" onClick={() => go('responses')}>See all →</button>
                </Card>
            </div>
        </div>
    );
}
