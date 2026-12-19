import { isNewListing } from './profileViews';

/**
 * What a card or tile says about a listing that has no rating.
 *
 * "New" used to be printed for every unrated listing. Most of them are not
 * new: 1,849 of the Doctoralia imports have simply never been rated
 * (shared/rating.ts), some listed for years. Nothing we hold says when they
 * were added, so calling them "New" is a claim we cannot back.
 * Only a listing the clinic created itself (`source = 'self'`) is known to
 * be new.
 *
 * - `new`: self-listed. The card keeps "New · no reviews yet" (`card.unrated`),
 *   the tile keeps "New" (`card.new`).
 * - `no-reviews`: any other unrated listing. The card says "No reviews yet";
 *   the tile, too narrow for that, shows nothing in the rating slot.
 */
export type UnratedLabel = 'new' | 'no-reviews';

export function unratedLabel(p: { source?: string }): UnratedLabel {
    return isNewListing(p) ? 'new' : 'no-reviews';
}

/**
 * "No reviews yet" in both languages. Kept here rather than in
 * src/i18n/locales/*.json while another open change holds those files;
 * move it to `card.noReviews` once that lands. scripts/profile-honesty-selftest.ts
 * checks both languages are filled.
 */
const NO_REVIEWS_YET = { en: 'No reviews yet', es: 'Sin reseñas todavía' } as const;

export function noReviewsYet(language: string | undefined): string {
    return language?.toLowerCase().startsWith('es') ? NO_REVIEWS_YET.es : NO_REVIEWS_YET.en;
}
