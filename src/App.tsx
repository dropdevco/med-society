import { lazy, Suspense, useEffect } from 'react';
import { BOOKING_ON } from './utils/hotelBooking';
import { RECORDS_ON, TRIPS_ON } from './utils/trips';
import { REVIEWS_ON } from './lib/reviews';
import { TRIP_AI_ACCOUNT_ON } from './lib/tripPlanner';
import { FLIGHT_BOOKING_ON, FLIGHT_LIVE } from './utils/flightSearch';
import { MESSAGING_DEMO, MESSAGING_DEV, MESSAGING_ON, NEW_APPOINTMENTS } from './lib/messaging';
import { MessagingGate } from './components/messages/Unavailable';
import { BrowserRouter, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Navbar } from './components/layout/Navbar';
import { Footer } from './components/layout/Footer';
import { SearchPage } from './pages/SearchPage';
import { PricingPage } from './pages/PricingPage';
import { ContactPage } from './pages/ContactPage';
import { LoginPage } from './pages/LoginPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { supabase } from './lib/supabase';
import { ClaimPage } from './pages/ClaimPage';
import { FindClaimPage } from './pages/FindClaimPage';
import { DashboardPage } from './pages/DashboardPage';
import { InvitePage } from './pages/InvitePage';
import { ProviderPage } from './pages/ProviderPage';
import { BorderhealthPage } from './pages/BorderhealthPage';
import { NotFoundPage } from './pages/NotFoundPage';
const AdminPage = lazy(() => import('./pages/AdminPage').then((m) => ({ default: m.AdminPage })));
const AddDoctorPage = lazy(() => import('./pages/AddDoctorPage').then((m) => ({ default: m.AddDoctorPage })));
const GettingHerePage = lazy(() => import('./pages/GettingHerePage').then((m) => ({ default: m.GettingHerePage })));
const HotelsPage = lazy(() => import('./pages/HotelsPage').then((m) => ({ default: m.HotelsPage })));
const HotelBookPage = lazy(() => import('./pages/HotelBookPage').then((m) => ({ default: m.HotelBookPage })));
const HotelBookDonePage = lazy(() => import('./pages/HotelBookPage').then((m) => ({ default: m.HotelBookDonePage })));
const ReservationsPage = lazy(() => import('./pages/ReservationsPage').then((m) => ({ default: m.ReservationsPage })));
const TripsPage = lazy(() => import('./pages/MyTripsPage').then((m) => ({ default: m.TripsPage })));
const TripPage = lazy(() => import('./pages/MyTripsPage').then((m) => ({ default: m.TripPage })));
const SharedTripPage = lazy(() => import('./pages/MyTripsPage').then((m) => ({ default: m.SharedTripPage })));
const JoinTripPage = lazy(() => import('./pages/MyTripsPage').then((m) => ({ default: m.JoinTripPage })));
const WriteReviewPage = lazy(() => import('./pages/WriteReviewPage').then((m) => ({ default: m.WriteReviewPage })));
const MyReviewsPage = lazy(() => import('./pages/MyReviewsPage').then((m) => ({ default: m.MyReviewsPage })));
const OAuthConsentPage = lazy(() => import('./pages/OAuthConsentPage').then((m) => ({ default: m.OAuthConsentPage })));
const FlightsPage = lazy(() => import('./pages/FlightsPage').then((m) => ({ default: m.FlightsPage })));
const FlightBookDonePage = lazy(() => import('./pages/FlightsPage').then((m) => ({ default: m.FlightBookDonePage })));
const MessagesPage = lazy(() => import('./pages/MessagesPage').then((m) => ({ default: m.MessagesPage })));
const PatientsPage = lazy(() => import('./pages/PatientsPage').then((m) => ({ default: m.PatientsPage })));
const AlertSettingsPage = lazy(() => import('./pages/AlertSettingsPage').then((m) => ({ default: m.AlertSettingsPage })));
const PatientPage = lazy(() => import('./pages/PatientPage').then((m) => ({ default: m.PatientPage })));
const MessagingPrivacyPage = lazy(() => import('./pages/MessagingPrivacyPage').then((m) => ({ default: m.MessagingPrivacyPage })));
const BookAppointmentPage = lazy(() => import('./pages/BookAppointmentPage').then((m) => ({ default: m.BookAppointmentPage })));
const MyAppointmentsPage = lazy(() => import('./pages/MyAppointmentsPage').then((m) => ({ default: m.MyAppointmentsPage })));
const ClinicAppointmentsPage = lazy(() => import('./pages/ClinicAppointmentsPage').then((m) => ({ default: m.ClinicAppointmentsPage })));
const ClinicCalendarPage = lazy(() => import('./pages/ClinicCalendarPage').then((m) => ({ default: m.ClinicCalendarPage })));
const ClinicHistoryPage = lazy(() => import('./pages/ClinicHistoryPage').then((m) => ({ default: m.ClinicHistoryPage })));
const ClinicHoursPage = lazy(() => import('./pages/ClinicHoursPage').then((m) => ({ default: m.ClinicHoursPage })));
const ClinicServicesPage = lazy(() => import('./pages/ClinicServicesPage').then((m) => ({ default: m.ClinicServicesPage })));
const MyHoursPage = lazy(() => import('./pages/MyHoursPage').then((m) => ({ default: m.MyHoursPage })));
const MyCalendarPage = lazy(() => import('./pages/MyCalendarPage').then((m) => ({ default: m.MyCalendarPage })));
const GoogleCalendarReturnPage = lazy(() => import('./pages/GoogleCalendarReturnPage').then((m) => ({ default: m.GoogleCalendarReturnPage })));
const AppointmentSettingsPage = lazy(() => import('./pages/AppointmentSettingsPage').then((m) => ({ default: m.AppointmentSettingsPage })));
const IdleSignOut = lazy(() => import('./components/messages/IdleSignOut').then((m) => ({ default: m.IdleSignOut })));
const DemoBar = lazy(() => import('./components/messages/DemoBar').then((m) => ({ default: m.DemoBar })));
const DevLabel = lazy(() => import('./components/messages/DevLabel').then((m) => ({ default: m.DevLabel })));
import { ForumPage } from './pages/ForumPage';
import { ForumThreadPage } from './pages/ForumThreadPage';
import { FORUM_PATH } from './lib/forumRoutes';
import { ProviderModal } from './components/provider/ProviderModal';
import { AnalyticsBridge } from './components/AnalyticsBridge';
import { RouteMeta } from './components/RouteMeta';
import { AcerbacPage } from './pages/AcerbacPage';
import { hostSite } from './utils/hostSite';
import { AgentBridge } from './components/AgentBridge';
import { FeedbackWidget } from './components/feedback/FeedbackWidget';
import { FormNotices } from './components/form/FormNotices';
import './hooks/useLeaveGuard'; // from the start: it has to hear the Back button before the router does
import './index.css';

/**
 * A refresh keeps `history.state`, so a reload on a modal URL would reopen the
 * modal over its background page. A reload (like a shared link) should show
 * the full provider page instead, so the background reference is dropped once,
 * before the router reads the state.
 */
try {
  const st = window.history.state;
  if (st?.usr?.backgroundLocation) {
    window.history.replaceState({ ...st, usr: { ...st.usr, backgroundLocation: undefined } }, '');
  }
} catch { /* history unavailable, nothing to strip */ }

interface BackgroundState { backgroundLocation?: ReturnType<typeof useLocation> }

/**
 * "Background location" routing: opening a provider from a list navigates to
 * /providers/:id with the current location in state. The main <Routes> keeps
 * rendering that background page (so it stays mounted: results, filters, map
 * camera and scroll are untouched) while the second <Routes> layers the modal
 * on top. With no background (direct visit, refresh, shared link) the full
 * ProviderPage route below renders as before.
 */
function AppRoutes() {
  const location = useLocation();
  const background = (location.state as BackgroundState | null)?.backgroundLocation;
  return (
    <>
      <Routes location={background || location}>
        <Route path="/" element={<SearchPage />} />
        <Route path="/pricing" element={<PricingPage />} />
        <Route path="/contact" element={<ContactPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/claim/:providerId" element={<ClaimPage />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/invite/:token" element={<InvitePage />} />
        <Route path="/providers/:providerId" element={<ProviderPage />} />
        {/* Patient reviews (docs/patient-reviews.md). Off in builds without VITE_REVIEWS=on. */}
        {REVIEWS_ON && <Route path="/providers/:providerId/review" element={<Suspense fallback={null}><WriteReviewPage /></Suspense>} />}
        {REVIEWS_ON && <Route path="/my-reviews" element={<Suspense fallback={null}><MyReviewsPage /></Suspense>} />}
        {/* Curated hotels near the clinics (docs/hotels.md). */}
        <Route path="/hotels" element={<Suspense fallback={null}><HotelsPage /></Suspense>} />
        {/* Test booking through LiteAPI's sandbox (docs/travel-booking.md). Off in builds without the flag. */}
        {BOOKING_ON && <Route path="/hotels/book" element={<Suspense fallback={null}><HotelBookPage /></Suspense>} />}
        {BOOKING_ON && <Route path="/hotels/book/done" element={<Suspense fallback={null}><HotelBookDonePage /></Suspense>} />}
        {FLIGHT_LIVE && <Route path="/flights" element={<Suspense fallback={null}><FlightsPage /></Suspense>} />}
        {FLIGHT_BOOKING_ON && <Route path="/flights/done" element={<Suspense fallback={null}><FlightBookDonePage /></Suspense>} />}
        {RECORDS_ON && <Route path="/reservations" element={<Suspense fallback={null}><ReservationsPage /></Suspense>} />}
        {MESSAGING_ON && <Route path="/messages" element={<Suspense fallback={null}><MessagingGate><MessagesPage /></MessagingGate></Suspense>} />}
        {MESSAGING_ON && <Route path="/messages/:threadId" element={<Suspense fallback={null}><MessagingGate><MessagesPage /></MessagingGate></Suspense>} />}
        {MESSAGING_ON && <Route path="/messages/patients" element={<Suspense fallback={null}><MessagingGate><PatientsPage /></MessagingGate></Suspense>} />}
        {MESSAGING_ON && <Route path="/messages/privacy" element={<Suspense fallback={null}><MessagingPrivacyPage /></Suspense>} />}
        {MESSAGING_ON && <Route path="/messages/alerts" element={<Suspense fallback={null}><MessagingGate><AlertSettingsPage /></MessagingGate></Suspense>} />}
        {MESSAGING_ON && <Route path="/messages/patients/:listingId/:patientId" element={<Suspense fallback={null}><MessagingGate><PatientPage /></MessagingGate></Suspense>} />}
        {/* Appointments (ADR 0025): on their own, but kept in messaging's database and behind its switch. */}
        {MESSAGING_ON && <Route path="/appointments" element={<Suspense fallback={null}><MessagingGate><MyAppointmentsPage /></MessagingGate></Suspense>} />}
        {MESSAGING_ON && <Route path="/appointments/book/:listingId" element={<Suspense fallback={null}><MessagingGate><BookAppointmentPage /></MessagingGate></Suspense>} />}
        {MESSAGING_ON && <Route path="/appointments/clinic" element={<Suspense fallback={null}><MessagingGate>{NEW_APPOINTMENTS ? <ClinicCalendarPage /> : <ClinicAppointmentsPage />}</MessagingGate></Suspense>} />}
        {MESSAGING_ON && <Route path="/appointments/clinic/settings" element={<Suspense fallback={null}><MessagingGate><AppointmentSettingsPage /></MessagingGate></Suspense>} />}
        {NEW_APPOINTMENTS && <Route path="/appointments/clinic/history" element={<Suspense fallback={null}><MessagingGate><ClinicHistoryPage /></MessagingGate></Suspense>} />}
        {NEW_APPOINTMENTS && <Route path="/appointments/clinic/hours" element={<Suspense fallback={null}><MessagingGate><ClinicHoursPage /></MessagingGate></Suspense>} />}
        {NEW_APPOINTMENTS && <Route path="/appointments/clinic/services" element={<Suspense fallback={null}><MessagingGate><ClinicServicesPage /></MessagingGate></Suspense>} />}
        {MESSAGING_ON && <Route path="/appointments/hours" element={<Suspense fallback={null}><MessagingGate><MyHoursPage /></MessagingGate></Suspense>} />}
        {MESSAGING_ON && <Route path="/appointments/calendar" element={<Suspense fallback={null}><MessagingGate><MyCalendarPage /></MessagingGate></Suspense>} />}
        {MESSAGING_ON && <Route path="/appointments/google" element={<Suspense fallback={null}><MessagingGate><GoogleCalendarReturnPage /></MessagingGate></Suspense>} />}
        {TRIPS_ON && <Route path="/trips" element={<Suspense fallback={null}><TripsPage /></Suspense>} />}
        {TRIPS_ON && <Route path="/trips/join/:token" element={<Suspense fallback={null}><JoinTripPage /></Suspense>} />}
        {TRIPS_ON && <Route path="/trips/:id" element={<Suspense fallback={null}><TripPage /></Suspense>} />}
        {TRIPS_ON && <Route path="/share/:token" element={<Suspense fallback={null}><SharedTripPage /></Suspense>} />}
        {/* Where an AI assistant asks to use a traveller's trips (Supabase OAuth server, docs/roadmap/ai-trip-planner.md). */}
        {TRIP_AI_ACCOUNT_ON && <Route path="/oauth/consent" element={<Suspense fallback={null}><OAuthConsentPage /></Suspense>} />}
        {/* How to get to the clinics: airports, crossing, what to bring (docs/travel-booking.md, F2). */}
        <Route path="/getting-here" element={<Suspense fallback={null}><GettingHerePage /></Suspense>} />
        {/* The two forums, deployed but unlisted: random paths, no links
            anywhere (see lib/forumRoutes.ts). Patients ask and clinicians
            answer; Med Society is clinicians only. */}
        <Route path={FORUM_PATH.patients} element={<ForumPage forum="patients" />} />
        <Route path={`${FORUM_PATH.patients}/:threadId`} element={<ForumThreadPage forum="patients" />} />
        <Route path={FORUM_PATH.society} element={<ForumPage forum="society" />} />
        <Route path={`${FORUM_PATH.society}/:threadId`} element={<ForumThreadPage forum="society" />} />
        {/* The border health study, moved here from borderhealth.dropdev.co.
            Providers who finish it go straight into claiming or listing. */}
        <Route path="/borderhealth" element={<BorderhealthPage />} />
        <Route path="/research" element={<BorderhealthPage research />} />
        {/* ACERBAC (Tijuana recovery-center association): own chrome, draft copy. */}
        <Route path="/acerbac" element={<AcerbacPage />} />
        {/* Internal analytics. Admin-only, enforced in the database. */}
        <Route path="/admin" element={<Suspense fallback={null}><AdminPage /></Suspense>} />
        {/* Admins add a doctor, check the profile and send the doctor its link
            (migration 0068, docs/add-doctor.md). Enforced in the database. */}
        <Route path="/add-doctor" element={<Suspense fallback={null}><AddDoctorPage /></Suspense>} />
        {/*
          /sales was the clinic-facing page and is now /pricing. The old path
          is in sent emails and in the lead rows, so it redirects rather than
          404s — and it replaces the history entry, so Back from /pricing goes
          where the user came from instead of bouncing through the redirect.
        */}
        <Route path="/sales" element={<Navigate to="/pricing" replace />} />
        {/* /claim without a listing: find it by name or cédula, then its claim form.
            The border health study stays at /borderhealth, linked from there. */}
        <Route path="/claim" element={<FindClaimPage />} />
        {/* Anything else is a mistyped or stale link. It used to redirect to the
            directory, which hid broken links and showed crawlers the home page
            at every bad URL; now it says so (noindex) and links onward. */}
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      {background && (
        <Routes>
          <Route path="/providers/:providerId" element={<ProviderModal />} />
        </Routes>
      )}
    </>
  );
}

/** /research is a co-branded study page: no MedSociety navigation on it. */
function SiteNavbar() {
  const { pathname } = useLocation();
  return pathname.startsWith('/research') || pathname.startsWith('/acerbac') ? null : <Navbar />;
}

/** ACERBAC has its own chrome and a sticky mobile CTA the widget would cover. */
function SiteFeedback() {
  const { pathname } = useLocation();
  // Messages: the button would sit on the composer. Appointments: a report would say who books where.
  return pathname.startsWith('/acerbac') || pathname.startsWith('/messages') || pathname.startsWith('/appointments') ? null : <FeedbackWidget />;
}

/** Same hide rules as the nav; admin keeps a clean chrome without site chrome. Messages fill the screen. */
function SiteFooter() {
  const { pathname } = useLocation();
  if (pathname.startsWith('/messages') || pathname.startsWith('/research') || pathname.startsWith('/acerbac') || pathname.startsWith('/admin') || pathname.startsWith('/add-doctor')) return null;
  return <Footer />;
}

/**
 * A password-recovery link signs the person in with a one-time session. If the
 * link landed anywhere but /reset-password (Supabase falls back to the site
 * root when the address is not on its redirect allowlist), take them there.
 */
function RecoveryRedirect() {
  const navigate = useNavigate();
  useEffect(() => {
    if (!supabase) return;
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') navigate('/reset-password', { replace: true });
    });
    return () => data.subscription.unsubscribe();
  }, [navigate]);
  return null;
}

export default function App() {
  // acerbac.medsociety.one: the ACERBAC page on every path, without the
  // directory's meta, agent bridge or chrome (see utils/hostSite.ts).
  if (hostSite() === 'acerbac') {
    return (
      <BrowserRouter>
        <AnalyticsBridge />
        <FormNotices />
        <AcerbacPage />
      </BrowserRouter>
    );
  }
  return (
    <BrowserRouter>
      <AnalyticsBridge />
      <RecoveryRedirect />
      <FormNotices />
      <RouteMeta />
      <AgentBridge />
      <SiteNavbar />
      <AppRoutes />
      <SiteFooter />
      <SiteFeedback />
      {/* A clinic's team or doctor is signed out after 75 minutes without activity. */}
      {MESSAGING_ON && <Suspense fallback={null}><IdleSignOut /></Suspense>}
      {/* Local messaging demo only: "Sign in as" an invented person. */}
      {MESSAGING_DEMO && <Suspense fallback={null}><DemoBar /></Suspense>}
      {MESSAGING_DEV && <Suspense fallback={null}><DevLabel /></Suspense>}
    </BrowserRouter>
  );
}
