import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { REVIEWS_ON, fetchPublicReviews, fetchReviewSummary, type PublicReview, type ReviewSummary } from '../lib/reviews';
import { formatVisitMonth } from '../utils/reviewRules';
import { timeAgo } from '../utils/timeAgo';
import type { ReviewItem } from '../types/review';

interface Fetched { id: string; rows: PublicReview[]; summary: ReviewSummary }

/**
 * The reviews written on MedSociety for one listing, and their average and
 * count. With the feature off (VITE_REVIEWS unset) this does nothing at all:
 * no request, `enabled: false`, and the profile is as it was before.
 *
 * A failed request is an empty list: a review is never made up.
 */
export function usePatientReviews(providerId?: string) {
    const { t, i18n } = useTranslation();
    const [fetched, setFetched] = useState<Fetched | null>(null);

    useEffect(() => {
        if (!REVIEWS_ON || !providerId) return;
        let live = true;
        Promise.all([fetchPublicReviews(providerId), fetchReviewSummary(providerId)])
            .then(([rows, summary]) => { if (live) setFetched({ id: providerId, rows, summary }); })
            .catch(() => { if (live) setFetched({ id: providerId, rows: [], summary: { average: null, review_count: 0 } }); });
        return () => { live = false; };
    }, [providerId]);

    const ready = fetched && fetched.id === providerId ? fetched : null;

    const reviews = useMemo<ReviewItem[]>(
        () => (ready?.rows ?? []).map((r) => ({
            author_name: r.author_label ?? t('patientReviews.profile.anonymous'),
            rating: Math.min(5, Math.max(1, Math.round(Number(r.rating)))),
            text: r.body,
            relative_time_description: r.published_at ? timeAgo(r.published_at, i18n.language) : '',
            published_ms: r.published_at ? Date.parse(r.published_at) || undefined : undefined,
            ours: true,
            visit_confirmed: r.visit_confirmed,
            visit_label: formatVisitMonth(r.visit_month, i18n.language) || undefined,
            reply: r.reply_body
                ? { text: r.reply_body, relative_time_description: r.reply_at ? timeAgo(r.reply_at, i18n.language) : '', outdated: r.reply_outdated }
                : undefined,
        })),
        [ready, t, i18n.language],
    );

    return {
        enabled: REVIEWS_ON,
        reviews,
        summary: ready?.summary ?? null,
        loading: REVIEWS_ON && Boolean(providerId) && ready === null,
    };
}
