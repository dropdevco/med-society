import type { Provider } from '../types/provider';
import { ratingOf } from './rating';

/**
 * The rating a clinic's own dashboard may show as its rating, with its count.
 *
 * A Google-only listing (`source = 'google'`) holds a copy of Google's rating
 * and review count, made at import (issue #79). Google's terms let us keep the
 * place ID, not those numbers, and the public profile already refuses to show
 * the copy (utils/profileRating.ts). So the dashboard does not present it to
 * the owner as their rating either, and the doctor-site checklist does not
 * offer it as a fact the site will use (#200 takes it off the site itself).
 *
 * Null for a Google-only listing and for a listing with no rating.
 */
export function ownRating(p: Pick<Provider, 'rating' | 'reviewCount' | 'source'>): { rating: number; count: number } | null {
    if (p.source === 'google') return null;
    const rating = ratingOf(p);
    return rating === null ? null : { rating, count: p.reviewCount };
}

/** True when the listing's stored figure is Google's copy, which no screen may show. */
export const isGoogleCopy = (p: Pick<Provider, 'source'>): boolean => p.source === 'google';
