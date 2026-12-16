import type { ReviewItem } from '../types/review';

/**
 * One list of reviews out of every source we hold (the Doctoralia ones we
 * store, Google's), latest first. The visitor sees "reviews", not where each
 * came from. A review with no date goes after the dated ones, in the order it
 * arrived, so nothing is dropped and nothing undated jumps ahead.
 */
export function mergeReviews(...lists: ReviewItem[][]): ReviewItem[] {
    return lists
        .flat()
        .map((review, order) => ({ review, order }))
        .sort((a, b) => {
            const ta = a.review.published_ms;
            const tb = b.review.published_ms;
            if (ta != null && tb != null && ta !== tb) return tb - ta;
            if ((ta != null) !== (tb != null)) return ta != null ? -1 : 1;
            return a.order - b.order;
        })
        .map((x) => x.review);
}
