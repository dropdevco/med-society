import type { ReviewItem } from '../types/review';

/**
 * How the profile credits the reviews it shows live from Google Places.
 *
 * Google's Places terms (goal g_google_rating, researched 2026-12-11) ask that
 * content from Google be credited to Google Maps, set visually apart from our
 * own, that review authors are credited, and that users are told Google does
 * not verify reviews. The carousel stays one list, newest first (PR #115); each
 * Google card carries the "Google Maps" mark, and one line under the heading
 * says where those reviews come from.
 *
 * The text lives here rather than in src/i18n/locales because it is two short
 * lines in two languages, checked by scripts/google-attribution-selftest.ts.
 * "Google Maps" is a name and stays the same in both languages.
 */
export type AttributionLang = 'en' | 'es';

export const GOOGLE_MAPS_MARK = 'Google Maps';

export const GOOGLE_ATTRIBUTION_TEXT: Record<AttributionLang, { note: string; authorLink: string }> = {
    en: {
        note: 'Reviews marked Google Maps come from Google. Google does not verify them.',
        authorLink: 'Google profile of',
    },
    es: {
        note: 'Las reseñas marcadas con Google Maps vienen de Google. Google no las verifica.',
        authorLink: 'Perfil de Google de',
    },
};

export function attributionLang(language: string | undefined): AttributionLang {
    return language?.startsWith('es') ? 'es' : 'en';
}

/** True when the list shows at least one review from Google, so the note is needed. */
export function hasGoogleReview(reviews: ReviewItem[]): boolean {
    return reviews.some((r) => r.source === 'google');
}

/**
 * The author's Google profile URL, only when it is an https link on a Google
 * domain. Anything else (missing, http, another host) gets no link: the name is
 * still shown, and we never send a visitor to an address Google did not give.
 */
export function googleAuthorUrl(review: ReviewItem): string | undefined {
    if (review.source !== 'google' || !review.author_url) return undefined;
    try {
        const u = new URL(review.author_url);
        const host = u.hostname.toLowerCase();
        const google = host === 'google.com' || host.endsWith('.google.com');
        return u.protocol === 'https:' && google ? u.href : undefined;
    } catch {
        return undefined;
    }
}
