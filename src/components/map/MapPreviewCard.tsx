import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '../../types/provider';
import { usePortraitPhoto } from '../../hooks/usePortraitPhoto';
import { cardRating } from '../../utils/cardRating';
import { noReviewsYet, unratedLabel } from '../../utils/unratedLabel';
import { formatPrice } from '../../utils/currency';
import { IconStar, SpecialtyIcon } from '../icons/Icons';

export const PREVIEW_WIDTH = 260;
/** Photo plus four lines of text; used to decide which side of the pin has room. */
export const PREVIEW_HEIGHT = 272;

/**
 * The card a pin shows when pointed at: photo first, then name and rating,
 * what they do, where, and the starting price, the order Airbnb's map card
 * reads in. A preview only (it never takes the pointer): clicking the pin
 * opens the provider.
 */
export function MapPreviewCard({ provider, left, top }: { provider: Provider; left: number; top: number }) {
    const { t, i18n } = useTranslation();
    const { url, srcSet } = usePortraitPhoto(provider, 'large');
    const [brokenUrl, setBrokenUrl] = useState<string | undefined>(undefined);
    const photo = url && url !== brokenUrl ? url : undefined;
    // Nothing for a Google-only listing: its figure is Google's copy (utils/cardRating.ts).
    const shown = cardRating(provider);
    const specialties = provider.specialty
        .map((s) => t(`specialties.${s}`, { defaultValue: s }))
        .join(' · ');
    const price = provider.priceFromMxn != null ? formatPrice(provider.priceFromMxn, i18n.language) : null;

    return (
        <div className="ms-map-card" style={{ left, top, width: PREVIEW_WIDTH }} aria-hidden="true">
            <div className="ms-map-card-photo">
                {photo ? (
                    <img src={photo} srcSet={srcSet} alt="" onError={() => setBrokenUrl(photo)} />
                ) : (
                    <SpecialtyIcon specialty={provider.specialty[0]} size={44} />
                )}
                {provider.promoted && <span className="ms-map-card-tag">{t('drawer.promoted')}</span>}
            </div>
            <div className="ms-map-card-body">
                <div className="ms-map-card-top">
                    <strong>{provider.name}</strong>
                    {shown.kind === 'stars' && (
                        <span className="ms-map-card-rating">
                            <IconStar size={13} filled />
                            {shown.rating.toFixed(1)} ({shown.count.toLocaleString()})
                        </span>
                    )}
                </div>
                <div className="ms-map-card-line">{specialties}</div>
                <div className="ms-map-card-line">
                    {provider.city}{shown.kind === 'unrated'
                        ? ` · ${unratedLabel(provider) === 'new' ? t('card.unrated') : noReviewsYet(i18n.language)}`
                        : ''}
                </div>
                {price && (
                    <div className="ms-map-card-price">
                        {t('card.priceFrom', { price, defaultValue: `From ${price}` })}
                    </div>
                )}
            </div>
        </div>
    );
}
