import { Fragment, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { Hotel } from '../../types/hotel';
import { bookingHref, isAffiliateLink, type Occupancy } from '../../utils/hotelLinks';
import { formatCrossingDistance, nearestCrossing } from '../../utils/borderCrossings';
import { isRegionId } from '../../utils/region';
import { placePhotoProxyState, placePhotoUrl, subscribePlacePhotoProxy } from '../../utils/placePhoto';
import { track } from '../../lib/posthog';
import { hueOf } from '../../utils/images';
import type { HotelRate } from '../../utils/hotelRates';
import { BOOKING_ON, bookPath } from '../../utils/hotelBooking';
import { cardAmenities } from '../../utils/hotelAmenities';

export type HotelSurface = 'provider_page' | 'hotels_page' | 'home';

interface Props {
    hotel: Hotel;
    surface: HotelSurface;
    /** Kept for analytics only: the tile itself shows just the photo and the name. */
    distanceKm?: number;
    fromName?: string;
    /** The provider page this card sits on, for analytics. */
    providerId?: string;
    /** Stay dates (YYYY-MM-DD), passed on to Booking.com. */
    checkin?: string;
    /** Guests and rooms, passed on to Booking.com. */
    guests?: Occupancy;
    checkout?: string;
    compact?: boolean;
    /** Live price for the chosen stay (utils/hotelRates.ts), when there is one. */
    rate?: HotelRate;
    nights?: number;
}

/** Card photo width in CSS px; the 2x source doubles it. */
const PHOTO_W = 400;

/**
 * The hotel's own photo when an admin set one, else its Google cover photo
 * through /api/place-photo (nothing stored; see api/place-photo.ts), else a
 * monogram. A broken image falls back to the monogram too.
 */
function useHotelPhoto(hotel: Hotel): { src: string; srcSet?: string } | null {
    const proxyReady = useSyncExternalStore(subscribePlacePhotoProxy, placePhotoProxyState, placePhotoProxyState);
    if (hotel.photo_url) return { src: hotel.photo_url };
    if (proxyReady && hotel.google_place_id) {
        return {
            src: placePhotoUrl(hotel.google_place_id, PHOTO_W),
            srcSet: `${placePhotoUrl(hotel.google_place_id, PHOTO_W * 2)} 2x`,
        };
    }
    return null;
}

/**
 * One hotel as a photo tile: the picture and the name over it. The whole tile
 * is the link. Only US-side hotels add one line on the photo, the straight-line
 * distance to the border crossing, because that is why a patient would pick
 * them. Under the photo, up to four things the hotel has.
 */
export function HotelCard({ hotel, surface, distanceKm, providerId, checkin, checkout, guests, compact, rate, nights }: Props) {
    const { t, i18n } = useTranslation();
    const href = bookingHref(hotel, { lang: i18n.language, checkin, checkout, guests });
    const photo = useHotelPhoto(hotel);
    // US-side hotels say how far they are from the crossing; Mexican ones are photo and name only.
    const crossing = hotel.country === 'US' && isRegionId(hotel.region) ? nearestCrossing(hotel, hotel.region) : null;
    const lang2 = i18n.language.startsWith('es') ? 'es' : 'en';
    const caption = crossing
        ? t('hotels.toCrossing', { distance: formatCrossingDistance(crossing.km, lang2), name: crossing.crossing.name[lang2] })
        : null;
    const [photoFailed, setPhotoFailed] = useState(false);
    const money = (n: number) => new Intl.NumberFormat(lang2 === 'es' ? 'es-US' : 'en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(Math.ceil(n)) + '\u00A0USD';
    // The whole-stay total leads: it is what the guest would pay.
    const price = rate && nights ? t('hotels.rateTotal', { total: money(rate.total), count: nights }) : null;
    const extras = rate && nights
        ? [t('hotels.ratePerNight', { price: money(rate.nightly) }), rate.refundable ? t('hotels.rateRefundable') : '', rate.breakfast ? t('hotels.rateBreakfast') : ''].filter(Boolean).join(' · ')
        : '';

    const onOut = () => track('hotel_outbound_click', {
        hotel_id: hotel.id,
        hotel_name: hotel.name,
        region: hotel.region,
        surface,
        side: hotel.country === 'US' ? 'us' : 'mx',
        ...(crossing ? { crossing_id: crossing.crossing.id, crossing_km: Math.round(crossing.km * 10) / 10 } : {}),
        affiliate: isAffiliateLink(href),
        rate_shown: Boolean(price),
        dated: Boolean(checkin && checkout),
        ...(providerId ? { provider_id: providerId } : {}),
        ...(distanceKm !== undefined ? { distance_km: Math.round(distanceKm * 10) / 10 } : {}),
    });

    const inner = (
        <>
            {photo && !photoFailed
                ? <img src={photo.src} srcSet={photo.srcSet} alt="" loading="lazy" decoding="async" onError={() => setPhotoFailed(true)} />
                : <span className="ms-hotel-mono" aria-hidden="true">{hotel.name.slice(0, 1).toUpperCase()}</span>}
            <span className="ms-hotel-shade" aria-hidden="true" />
            <div className="ms-hotel-text">
                <h3 className="ms-hotel-name">{hotel.name}</h3>
                {caption && <p className="ms-hotel-cap">{caption}</p>}
                {price && (
                    <p className="ms-hotel-rate">
                        <b>{price}</b>
                        <small>{extras}</small>
                    </p>
                )}
            </div>
        </>
    );
    const cls = `ms-hotel${compact ? ' ms-hotel--compact' : ''}`;
    const has = cardAmenities(hotel);
    const under = (tile: React.ReactNode) => (
        <div className="ms-hotel-item">
            {tile}
            {has.length > 0 && (
                <p className="ms-hotel-has">
                    {/* Each amenity stays whole: lines break between them, never inside "Wi-Fi". */}
                    {has.map((a, i) => (
                        <Fragment key={a}>
                            <span>{t(`hotels.amenity.${a}`)}{i < has.length - 1 ? ' ·' : ''}</span>{' '}
                        </Fragment>
                    ))}
                </p>
            )}
        </div>
    );
    const style = { ['--mono-h' as string]: `${hueOf(hotel.id)}deg` } as React.CSSProperties;

    // Test booking on: every card opens our booking page, priced or not, on every surface.
    if (BOOKING_ON) {
        const bookTo = bookPath(hotel, { checkin, checkout }, guests);
        return under(
            <Link className={cls} style={style} data-hotel-id={hotel.id} to={bookTo}
                onClick={() => track('hotel_book_open', { hotel_id: hotel.id, region: hotel.region, surface, priced: Boolean(rate), dated: Boolean(checkin && checkout) })}
                aria-label={[hotel.name, price, extras, t('book.cardAction')].filter(Boolean).join(' – ')}>
                {inner}
            </Link>,
        );
    }

    return under(href ? (
        <a
            className={cls}
            style={style}
            data-hotel-id={hotel.id}
            href={href}
            target="_blank"
            rel={isAffiliateLink(href) ? 'sponsored noopener noreferrer' : 'noopener noreferrer'}
            onClick={onOut}
            aria-label={[hotel.name, price, extras, t('hotels.checkRates')].filter(Boolean).join(' – ')}
        >
            {inner}
        </a>
    ) : (
        <div className={cls} style={style} data-hotel-id={hotel.id}>{inner}</div>
    ));
}
