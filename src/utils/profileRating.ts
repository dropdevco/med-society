import type { Provider } from '../types/provider';
import { ratingOf, ratingSource } from './rating';

/**
 * The rating a profile's stats box shows, and where the number came from.
 *
 * Google's terms let us keep a place ID, not its rating or review count, yet
 * Google-only listings (`source = 'google'`) carry copies of both, made at
 * import (issue #79). The profile now asks Google for them live, in the same
 * Place Details call that already fetches the reviews, and shows that answer
 * instead of the copy. When Google gives no answer the profile shows no
 * rating: the copy is never a fallback (decision council, 20 Dec 2026). Cards,
 * ranking and filters still use the copy until step 3 of #79 removes it.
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

/**
 * What the box shows:
 * - `live`: Google's live answer (a rating, or `null` rating when Google holds
 *   none), credited to Google Maps.
 * - `pending`: a Google listing whose Google answer has not come yet. Nothing
 *   is shown yet, not even the stored copy.
 * - `unavailable`: a Google listing Google gave no answer for (no place id,
 *   error, quota). No rating at all: the stored copy is never a fallback.
 * - `stored`: any other listing, with its own stored figure, as before.
 */
export type ProfileRatingState = 'live' | 'pending' | 'unavailable' | 'stored';

export interface ProfileRating {
    /** Null when there is no rating to show ("—"). */
    rating: number | null;
    /** Null when there is no count to show ("—"). */
    count: number | null;
    state: ProfileRatingState;
}

/**
 * One source's figure, never a mix: a Google listing shows only Google's live
 * answer, any other listing only its own stored figure (Doctoralia's, say).
 * Reviews written on MedSociety have their own average, shown and labelled
 * apart in the review section (ReviewCarousel's PatientBar); none of these
 * numbers is ever averaged with another.
 *
 * @param live from useGoogleReviews: the rating, `null` when Google answered
 *   with none, `undefined` when it gave no answer.
 * @param pending true while Google's answer for this place is still coming.
 */
export function profileRating(
    p: Pick<Provider, 'rating' | 'reviewCount' | 'source'>,
    live: LiveGoogleRating | null | undefined,
    pending = false,
): ProfileRating {
    if (ratingSource(p as Provider) === 'google') {
        if (live) return { rating: live.rating, count: live.count, state: 'live' };
        if (live === null) return { rating: null, count: 0, state: 'live' };
        if (pending) return { rating: null, count: null, state: 'pending' };
        return { rating: null, count: null, state: 'unavailable' };
    }
    return { rating: ratingOf(p), count: p.reviewCount, state: 'stored' };
}
