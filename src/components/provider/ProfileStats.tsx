import { useTranslation } from 'react-i18next';
import type { Provider } from '../../types/provider';
import { ratingSource } from '../../utils/rating';
import { profileRating, type LiveGoogleRating } from '../../utils/profileRating';
import { GOOGLE_ATTRIBUTION_TEXT, attributionLang } from '../../utils/googleAttribution';
import { IconStar, IconReviews } from '../icons/Icons';
import { GoogleMapsMark } from './GoogleMapsMark';

/**
 * The profile's rating and review-count box, one source's figure only
 * (utils/profileRating.ts, issue #79):
 * - a Google-only listing shows Google's live answer, credited to Google Maps
 *   with the line that Google does not verify reviews, as Google's terms ask.
 *   That credit is here, not only in the review carousel, because the carousel
 *   is hidden when Google returns no reviews. While Google's answer is coming
 *   the box waits, and when Google gives none it says the rating is not
 *   available: the copy stored at import is never shown in its place.
 * - every other listing shows its own stored figure, labelled with its source
 *   (Doctoralia opinions, say), exactly as before.
 */
export function ProfileStats({ provider, liveRating, pending = false }: {
    provider: Pick<Provider, 'rating' | 'reviewCount' | 'source'>;
    /** From useGoogleReviews: undefined = no answer, null = Google holds no rating. */
    liveRating: LiveGoogleRating | null | undefined;
    /** From useGoogleReviews: Google's answer for this place is still coming. */
    pending?: boolean;
}) {
    const { t, i18n } = useTranslation();
    const { rating, count, state } = profileRating(provider, liveRating, pending);
    const text = GOOGLE_ATTRIBUTION_TEXT[attributionLang(i18n.language)];
    const ratingLabel = state === 'pending' ? text.ratingPending
        : state === 'unavailable' ? text.ratingUnavailable
        : rating !== null ? t('drawer.rating') : t('card.unrated');
    return (
        <div
            data-profile-stats
            data-rating-state={state}
            aria-busy={state === 'pending' || undefined}
            style={{
                background: 'var(--surface)', border: '1px solid var(--border)',
                borderRadius: 'var(--radius)', padding: '1.1rem 0.75rem',
                display: 'flex', flexDirection: 'column', gap: '0.75rem',
            }}
        >
            <div style={{ display: 'flex', justifyContent: 'space-around' }}>
                <StatBox
                    icon={<IconStar size={19} filled style={{ color: 'var(--star)' }} />}
                    value={rating !== null ? rating.toFixed(1) : '—'}
                    label={ratingLabel}
                    stat="rating"
                />
                <Divider />
                <StatBox
                    icon={<IconReviews size={19} style={{ color: 'var(--gray-500)' }} />}
                    value={count !== null ? count.toLocaleString() : '—'}
                    label={t(`drawer.reviewsOn.${ratingSource(provider as Provider)}`)}
                    stat="count"
                />
            </div>
            {state === 'live' && (
                <p
                    data-google-rating-note
                    style={{ fontSize: '0.75rem', color: 'var(--gray-500)', textAlign: 'center', margin: 0 }}
                >
                    <GoogleMapsMark />
                    {' · '}
                    {text.ratingNote}
                </p>
            )}
        </div>
    );
}

function Divider() {
    return <div style={{ width: 1, background: 'var(--border)' }} />;
}

function StatBox({ icon, value, label, stat }: { icon: React.ReactNode; value: string; label: string; stat: string }) {
    return (
        <div data-stat={stat} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.35rem', minWidth: 0 }}>
            {icon}
            <span data-stat-value style={{ fontWeight: 800, fontSize: '1.2rem' }}>{value}</span>
            <span style={{ fontSize: '0.72rem', color: 'var(--gray-400)', textAlign: 'center' }}>{label}</span>
        </div>
    );
}
