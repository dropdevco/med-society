import type { Provider } from '../types/provider';
import { ratingOf } from './rating';
import { unratedLabel, type UnratedLabel } from './unratedLabel';

/**
 * What a search card, a browse tile or a map preview shows in its rating slot.
 *
 * A Google-only listing (`source = 'google'`) carries a copy of Google's
 * rating and review count, made at import (issue #79). Google's terms let us
 * keep the place ID, not those numbers. The profile already shows Google's
 * live answer instead and never falls back to the copy (utils/profileRating.ts,
 * decision council 20 Dec 2026). A card cannot ask Google live: a results page
 * shows dozens, and each call is billed. So a card shows nothing for these
 * listings, not the copy and not "No reviews yet", which Google may contradict.
 *
 * Display only. Ranking, sorting and the minimum-rating filter still read the
 * copy (shared/rating.ts); changing them is the open decision in #79 step 4.
 *
 * - `stars`: our own stored figure (Doctoralia, manual, self-listed).
 * - `unrated`: no figure; the label says whether it is "New" or "No reviews yet".
 * - `hidden`: a Google-only listing; the slot stays empty.
 */
export type CardRating =
    | { kind: 'stars'; rating: number; count: number }
    | { kind: 'unrated'; label: UnratedLabel }
    | { kind: 'hidden' };

export function cardRating(p: Pick<Provider, 'rating' | 'reviewCount' | 'source'>): CardRating {
    if (p.source === 'google') return { kind: 'hidden' };
    const rating = ratingOf(p);
    if (rating === null) return { kind: 'unrated', label: unratedLabel(p) };
    return { kind: 'stars', rating, count: p.reviewCount };
}
