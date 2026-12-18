import { useTranslation } from 'react-i18next';
import type { Provider } from '../../types/provider';
import { ratingSource } from '../../utils/rating';
import { profileRating, type LiveGoogleRating } from '../../utils/profileRating';
import { GOOGLE_ATTRIBUTION_TEXT, GOOGLE_MAPS_MARK, attributionLang } from '../../utils/googleAttribution';
import { IconStar, IconReviews } from '../icons/Icons';

/**
 * The profile's rating and review-count box. On a Google-only listing it shows
 * Google's live answer once Google gives one (utils/profileRating.ts, issue
 * #79). Whenever the figure is Google's live one, the box is credited to Google
 * Maps, unaltered, with the line that Google does not verify reviews, as
 * Google's terms ask (#79 step 2). That credit is here, not only in the review
 * carousel, because the carousel is hidden when Google returns no reviews.
 */
export function ProfileStats({ provider, liveRating }: {
    provider: Pick<Provider, 'rating' | 'reviewCount' | 'source'>;
    /** From useGoogleReviews: undefined = no answer, null = Google holds no rating. */
    liveRating: LiveGoogleRating | null | undefined;
}) {
    const { t, i18n } = useTranslation();
    const { rating, count, live } = profileRating(provider, liveRating);
    const lang = attributionLang(i18n.language);
    return (
        <div
            data-profile-stats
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
                    label={rating !== null ? t('drawer.rating') : t('card.unrated')}
                    stat="rating"
                />
                <Divider />
                <StatBox
                    icon={<IconReviews size={19} style={{ color: 'var(--gray-500)' }} />}
                    value={count.toLocaleString()}
                    label={t(`drawer.reviewsOn.${ratingSource(provider as Provider)}`)}
                    stat="count"
                />
            </div>
            {live && (
                <p
                    data-google-rating-note
                    style={{ fontSize: '0.72rem', color: 'var(--gray-500)', textAlign: 'center', margin: 0 }}
                >
                    <span data-google-mark translate="no" style={{ fontWeight: 600 }}>{GOOGLE_MAPS_MARK}</span>
                    {' · '}
                    {GOOGLE_ATTRIBUTION_TEXT[lang].ratingNote}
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
