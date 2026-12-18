import type { Provider } from '../types/provider';
import { ratingOf, ratingSource } from './rating';

/**
 * The rating a profile's stats box shows, and where the number came from.
 *
 * Google's terms let us keep a place ID, not its rating or review count, yet
 * Google-only listings (`source = 'google'`) carry copies of both, made at
 * import (issue #79). The profile now asks Google for them live, in the same
 * Place Details call that already fetches the reviews, and shows that answer
 * instead of the copy. Cards, ranking and filters still use the copy until
 * step 3 of #79 removes it.
 *
 * Doctoralia and other listings keep their own stored figure: it is not
 * Google's number, so a live Google answer must not replace it.
 */

/**
 * The fields useGoogleReviews asks Place Details for, in its one call: the
 * reviews, plus the live rating and count this file reads. Kept here so the
 * self-test checks the list the hook really sends.
 */
export const PLACE_DETAILS_FIELDS = ['reviews', 'rating', 'user_ratings_total'];

/** Google's live answer: a rating with the review count behind it. */
export interface LiveGoogleRating {
    rating: number;
    count: number;
}

/**
 * Reads `rating` and `user_ratings_total` from a Place Details answer.
 * Null when Google holds no usable rating for the place (none, zero reviews,
 * or a value outside 1 to 5).
 */
export function liveGoogleRating(
    place: { rating?: number | null; user_ratings_total?: number | null } | null | undefined,
): LiveGoogleRating | null {
    const rating = place?.rating;
    const count = place?.user_ratings_total;
    if (typeof rating !== 'number' || !Number.isFinite(rating) || rating < 1 || rating > 5) return null;
    if (typeof count !== 'number' || !Number.isFinite(count) || count < 1) return null;
    return { rating, count: Math.round(count) };
}

export interface ProfileRating {
    /** Null when there is no rating to show ("—"). */
    rating: number | null;
    count: number;
    /** True when the figure is Google's live answer, not a stored copy. */
    live: boolean;
}

/**
 * @param live `undefined` while Google has not answered (loading, error,
 *   quota, no place ID): the stored figure stays, as before. `null` when
 *   Google answered and holds no rating: the profile says so instead of
 *   showing an old copy.
 */
export function profileRating(
    p: Pick<Provider, 'rating' | 'reviewCount' | 'source'>,
    live: LiveGoogleRating | null | undefined,
): ProfileRating {
    if (ratingSource(p as Provider) === 'google' && live !== undefined) {
        return live
            ? { rating: live.rating, count: live.count, live: true }
            : { rating: null, count: 0, live: true };
    }
    return { rating: ratingOf(p), count: p.reviewCount, live: false };
}
