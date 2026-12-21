import { normalizeWebsite } from './socials';

/**
 * What the contact card may honestly say about where a listing is, and where
 * its "Visit website" button goes.
 *
 * Every way a listing is created by a form can put a made-up pin on the map:
 * - `bh_submit_listing` (migration 0005), the self-listing function in
 *   migration 0025 and `admin_doctor_submit` / `doctor_point()` (migration
 *   0068, also behind the connector in 0071) store the centre of the city
 *   (or of the region's main city) when no geocoded point came with the form.
 * - 0025 and 0068 store the city as the address when no street address was given.
 * A pin on downtown Tijuana and "Get directions" to it then send a patient to
 * a place nothing we hold says the doctor is at.
 *
 * Kept apart from the component so scripts/contact-card-selftest.ts can check it.
 */

/** Every fallback point those two functions write, exactly as written. */
export const CITY_CENTRE_FALLBACKS: readonly (readonly [number, number])[] = [
    [31.6904, -106.4245], // juarez
    [31.7619, -106.4850], // paso
    [28.6320, -106.0691], // chihuahua
    [32.5149, -117.0382], // tijuana
    [32.7157, -117.1611], // diego
    [32.6401, -117.0842], // chula
    [32.3661, -117.0618], // rosarito
    [31.8667, -116.5964], // ensenada
    [32.5762, -116.6265], // tecate
];

const same = (a: number, b: number) => Math.abs(a - b) < 1e-6;

/** True when the point is one of the city-centre fallbacks, not a geocoded address. */
export function isCityCentreFallback(lat: number, lng: number): boolean {
    return CITY_CENTRE_FALLBACKS.some(([cLat, cLng]) => same(lat, cLat) && same(lng, cLng));
}

export interface ContactLocationInput {
    name: string;
    address: string;
    city: string;
    lat: number;
    lng: number;
    googlePlaceId?: string;
}

export interface ContactLocation {
    /** A pin we can stand behind, or null: then the card shows no map. */
    pin: { lat: number; lng: number } | null;
    /** True when the stored address is only the city name. */
    addressIsCityOnly: boolean;
    directionsUrl: string;
}

export function contactLocation(p: ContactLocationInput): ContactLocation {
    const address = (p.address ?? '').trim();
    const city = (p.city ?? '').trim();
    const addressIsCityOnly = !address || (city !== '' && address.toLowerCase() === city.toLowerCase());
    const hasCoords = Number.isFinite(p.lat) && Number.isFinite(p.lng);
    const precise = hasCoords && !isCityCentreFallback(p.lat, p.lng);

    if (precise) {
        return {
            pin: { lat: p.lat, lng: p.lng },
            addressIsCityOnly,
            directionsUrl: `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}`
                + (p.googlePlaceId ? `&destination_place_id=${encodeURIComponent(p.googlePlaceId)}` : ''),
        };
    }

    // No point we trust: let Google Maps find the place by what we do know.
    // With only a city, the name has to carry the search ("Dr. X, Tijuana").
    const query = addressIsCityOnly ? [p.name.trim(), city].filter(Boolean).join(', ') : address;
    return {
        pin: null,
        addressIsCityOnly,
        directionsUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`
            + (p.googlePlaceId ? `&query_place_id=${encodeURIComponent(p.googlePlaceId)}` : ''),
    };
}

export interface AddressLines {
    /** The street address, or null when we hold none (empty, or only the city's name). */
    street: string | null;
    /** "City, MX · 22000", the city alone, or null when we hold neither. */
    place: string | null;
}

/**
 * What the card's address rows say. Only what we hold, once each:
 * - no street address (empty, or just the city's name): the city, never an
 *   empty row next to the pin icon;
 * - a city-only address with a postal code: "Tijuana, MX · 22000", not
 *   "Tijuana" and then "Tijuana, MX · 22000" under it.
 */
export function addressLines(p: { address?: string; city?: string; country?: string; postalCode?: string }): AddressLines {
    const address = (p.address ?? '').trim();
    const city = (p.city ?? '').trim();
    const postal = (p.postalCode ?? '').trim();
    const cityOnly = !address || (city !== '' && address.toLowerCase() === city.toLowerCase());
    const street = cityOnly ? null : address;
    const where = [city, (p.country ?? '').trim()].filter(Boolean).join(', ');
    const place = postal
        ? [where, postal].filter(Boolean).join(' · ')
        : street ? null : (city || null);
    return { street, place };
}

/**
 * The website as a link that leaves our site, or null. Stored websites are
 * kept as typed on some paths (the admin form suggests `clinic.com`), and a
 * bare `clinic.com` in an href is a relative link to /providers/clinic.com.
 */
export function websiteHref(raw: string | undefined | null): string | null {
    return normalizeWebsite(raw ?? '').url ?? null;
}
