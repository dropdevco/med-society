import { useTranslation } from 'react-i18next';
import { IconStar } from '../icons/Icons';

/** Five stars for a rating that is already known. Reads as "4 out of 5" to a screen reader. */
export function Stars({ rating, size = 15 }: { rating: number; size?: number }) {
    const { t } = useTranslation();
    return (
        <span className="rv-stars-static" role="img" aria-label={t('patientReviews.outOf', { rating })}>
            {[1, 2, 3, 4, 5].map((n) => (
                <IconStar key={n} size={size} filled={n <= rating} style={{ color: n <= rating ? 'var(--star)' : 'var(--gray-700)' }} />
            ))}
        </span>
    );
}
