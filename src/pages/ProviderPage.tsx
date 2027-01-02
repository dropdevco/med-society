import { lazy, Suspense } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useProviderPage } from '../hooks/useProvider';
import { ProviderView } from '../components/provider/ProviderView';
import { ProviderUnavailable } from '../components/provider/ProviderUnavailable';
import { usePageMeta } from '../hooks/usePageMeta';
import { IconChevronLeft } from '../components/icons/Icons';
import { VISIT_FEEDBACK_ON, VISIT_PARAM, isQuestionId } from '../utils/visitFeedback';

// Loaded only when VITE_VISIT_FEEDBACK=on and the address carries `?visit=`, so with
// the flag off this page is as it was: no form, no styles, no call to migration 0074.
const VisitFeedback = lazy(() => import('../components/provider/VisitFeedback').then((m) => ({ default: m.VisitFeedback })));

const NAV_HEIGHT = 68;

/**
 * The dedicated page for one provider — what used to be a side-panel pop-up
 * (`ProviderDrawer`) that covered the results list. A URL of its own is the
 * whole point: it can be bookmarked, shared, opened in a new tab, and it
 * survives a refresh, none of which a `selectedProvider` piece of page state
 * ever could.
 */
export function ProviderPage() {
    const { t } = useTranslation();
    const { providerId } = useParams<{ providerId: string }>();
    const { provider, loading, failed, retry, retried } = useProviderPage(providerId);
    const navigate = useNavigate();
    const location = useLocation();
    const [params] = useSearchParams();
    const visitId = VISIT_FEEDBACK_ON ? params.get(VISIT_PARAM) : null;

    usePageMeta(provider);

    const goBack = () => {
        // `location.key === 'default'` means this tab has no in-app history to
        // go back to — a direct link or a hard refresh — so Back has nothing
        // to land on and would leave the app entirely (or do nothing).
        if (location.key !== 'default') navigate(-1);
        else navigate('/');
    };

    if (loading) {
        return (
            <main className="ms-page" id="main-content" style={{ paddingTop: NAV_HEIGHT }}>
                <div style={{ maxWidth: 1080, margin: '0 auto', padding: '2rem 1.25rem' }}>
                    <div className="skeleton" style={{ width: 140, height: 30, borderRadius: 8, marginBottom: '1.5rem' }} />
                    <div className="skeleton" style={{ width: '100%', height: 180, borderRadius: 'var(--radius)', marginBottom: '1.25rem' }} />
                    <div className="skeleton" style={{ width: '60%', height: 28, borderRadius: 8, marginBottom: '0.75rem' }} />
                    <div className="skeleton" style={{ width: '40%', height: 18, borderRadius: 8 }} />
                </div>
            </main>
        );
    }

    if (!provider) {
        return (
            <main className="ms-page" id="main-content" style={{ paddingTop: NAV_HEIGHT }}>
                <ProviderUnavailable failed={failed} onRetry={retry} focusRetry={retried} />
            </main>
        );
    }

    return (
        <main className="ms-page" id="main-content" style={{ paddingTop: NAV_HEIGHT }}>
            <div style={{ maxWidth: 1080, margin: '0 auto', padding: '1.5rem 1.25rem 4rem' }}>
                <button
                    onClick={goBack}
                    className="press"
                    style={{
                        display: 'inline-flex', alignItems: 'center', gap: '0.35rem',
                        background: 'none', color: 'var(--gray-400)', fontWeight: 650,
                        fontSize: '0.85rem', padding: '0.3rem 0', marginBottom: '1.25rem',
                    }}
                >
                    <IconChevronLeft size={16} weight={2} /> {t('providerPage.backToResults')}
                </button>
                {/* The "How did your visit go?" link the team sends (Admin → Inquiries). */}
                {isQuestionId(visitId) && <Suspense fallback={null}><VisitFeedback inquiryId={visitId} providerId={provider.id} clinicName={provider.name} /></Suspense>}
                <ProviderView provider={provider} focusTitle={retried} />
            </div>
        </main>
    );
}
