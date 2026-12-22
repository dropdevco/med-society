import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ReviewItem } from '../../types/review';
import type { ReviewSummary } from '../../lib/reviews';
import { IconStar, IconChevronLeft, IconChevronRight, IconCheck } from '../icons/Icons';
import { GOOGLE_ATTRIBUTION_TEXT, GOOGLE_MAPS_MARK, attributionLang, googleAuthorUrl, hasGoogleReview } from '../../utils/googleAttribution';
import '../reviews/patientReviews.css';

interface ReviewCarouselProps {
    reviews: ReviewItem[];
    loading: boolean;
    /** Set only when patient reviews are on: adds our average, the Write a review button and the invitation. */
    patient?: { providerId: string; summary: ReviewSummary | null };
}

export function ReviewCarousel({ reviews, loading, patient }: ReviewCarouselProps) {
    const { t, i18n } = useTranslation();
    const lang = attributionLang(i18n.language);
    const scrollRef = useRef<HTMLDivElement>(null);
    const [canScrollLeft, setCanScrollLeft] = useState(false);
    const [canScrollRight, setCanScrollRight] = useState(true);

    const updateScrollButtons = () => {
        const el = scrollRef.current;
        if (!el) return;
        setCanScrollLeft(el.scrollLeft > 4);
        setCanScrollRight(el.scrollLeft < el.scrollWidth - el.clientWidth - 4);
    };

    const scroll = (direction: 'left' | 'right') => {
        const el = scrollRef.current;
        if (!el) return;
        const amount = el.clientWidth * 0.8;
        el.scrollBy({ left: direction === 'left' ? -amount : amount, behavior: 'smooth' });
    };

    if (loading) {
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                <SectionHeading>{t('drawer.topReviews')}</SectionHeading>
                {/* Clipped: two cards are wider than a phone, and the page must not be. */}
                <div style={{ display: 'flex', gap: '0.75rem', overflow: 'hidden' }}>
                    {[1, 2].map((i) => (
                        <div
                            key={i}
                            className="skeleton"
                            style={{
                                minWidth: 250, height: 132,
                                borderRadius: 'var(--radius)',
                                border: '1px solid var(--border)',
                            }}
                        />
                    ))}
                </div>
            </div>
        );
    }

    if (reviews.length === 0 && !patient) return null;

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem' }}>
                <SectionHeading>{t('drawer.topReviews')}</SectionHeading>

                {reviews.length > 1 && (
                    <div style={{ display: 'flex', gap: '0.3rem' }}>
                        <ScrollButton direction="left" disabled={!canScrollLeft} onClick={() => scroll('left')} />
                        <ScrollButton direction="right" disabled={!canScrollRight} onClick={() => scroll('right')} />
                    </div>
                )}
            </div>

            {patient && <PatientBar patient={patient} empty={reviews.length === 0} />}

            {hasGoogleReview(reviews) && (
                <p data-google-note style={{ fontSize: '0.75rem', color: 'var(--gray-500)', margin: '-0.35rem 0 0' }}>
                    {GOOGLE_ATTRIBUTION_TEXT[lang].note}
                </p>
            )}

            {reviews.length > 0 && (
            <div
                ref={scrollRef}
                onScroll={updateScrollButtons}
                className="review-scroll-track"
                style={{
                    display: 'flex',
                    gap: '0.75rem',
                    overflowX: 'auto',
                    scrollSnapType: 'x mandatory',
                    WebkitOverflowScrolling: 'touch',
                    paddingBottom: '0.25rem',
                    scrollbarWidth: 'none',
                    msOverflowStyle: 'none',
                }}
            >
                {reviews.map((review, idx) => (
                    <ReviewCard key={idx} review={review} lang={lang} />
                ))}
            </div>
            )}
        </div>
    );
}

/** Our average and count, the button that opens the write page, and the invitation when there is nothing to read. */
function PatientBar({ patient, empty }: { patient: NonNullable<ReviewCarouselProps['patient']>; empty: boolean }) {
    const { t } = useTranslation();
    const count = patient.summary?.review_count ?? 0;
    const average = patient.summary?.average;
    return (
        <div className="rv-bar">
            {count > 0 && average != null && (
                <p className="rv-bar-line">
                    <IconStar size={16} filled style={{ color: 'var(--star)' }} />
                    <strong>{average.toFixed(1)}</strong>
                    <span>{t('patientReviews.profile.fromPatients', { count })}</span>
                </p>
            )}
            {empty && <p className="rv-bar-invite">{t('patientReviews.profile.invite')}</p>}
            <Link to={`/providers/${patient.providerId}/review`} className="rv-write press">
                {t('patientReviews.profile.write')}
            </Link>
        </div>
    );
}

function SectionHeading({ children }: { children: React.ReactNode }) {
    return (
        <h3
            style={{
                fontSize: '0.72rem',
                fontWeight: 800,
                letterSpacing: '0.16em',
                textTransform: 'uppercase',
                color: 'var(--gray-400)',
                margin: 0,
            }}
        >
            {children}
        </h3>
    );
}

/* ── Individual review card ───────────────────────────────────────────── */
function ReviewCard({ review, lang }: { review: ReviewItem; lang: 'en' | 'es' }) {
    const { t } = useTranslation();
    const [expanded, setExpanded] = useState(false);
    const isLong = review.text.length > 120 || (review.reply?.text.length ?? 0) > 90;
    const authorUrl = googleAuthorUrl(review);

    return (
        <div
            style={{
                minWidth: 265,
                maxWidth: 285,
                flexShrink: 0,
                scrollSnapAlign: 'start',
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                borderRadius: 'var(--radius)',
                padding: '0.95rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.6rem',
                transition: 'border-color 0.2s var(--ease-out)',
            }}
            onMouseEnter={(e) => { e.currentTarget.style.borderColor = 'var(--border-strong)'; }}
            onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'var(--border)'; }}
        >
            {/* Author */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
                {review.profile_photo_url ? (
                    <img
                        src={review.profile_photo_url}
                        alt=""
                        referrerPolicy="no-referrer"
                        style={{
                            width: 32, height: 32, borderRadius: '50%',
                            objectFit: 'cover',
                            border: '1px solid var(--border)',
                        }}
                    />
                ) : (
                    <div
                        style={{
                            width: 32, height: 32, borderRadius: '50%',
                            background: 'var(--brand)', color: 'var(--on-brand)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            fontSize: '0.8rem', fontWeight: 800,
                        }}
                    >
                        {review.author_name.charAt(0).toUpperCase()}
                    </div>
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                        style={{
                            fontSize: '0.85rem', fontWeight: 700,
                            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                        }}
                    >
                        {authorUrl ? (
                            <a
                                href={authorUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={`${GOOGLE_ATTRIBUTION_TEXT[lang].authorLink} ${review.author_name}`}
                                style={{ color: 'inherit', textDecoration: 'underline', textDecorationColor: 'var(--border-strong)' }}
                            >
                                {review.author_name}
                            </a>
                        ) : review.author_name}
                    </div>
                    <div style={{ fontSize: '0.72rem', color: 'var(--gray-500)' }}>
                        {review.relative_time_description}
                    </div>
                </div>
            </div>

            {/* Stars, and the Google Maps mark on reviews that come from Google */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                <div style={{ display: 'flex', gap: '2px' }} aria-label={`${review.rating} / 5`}>
                    {Array.from({ length: 5 }).map((_, i) => (
                        <IconStar
                            key={i}
                            size={13}
                            filled={i < review.rating}
                            style={{ color: i < review.rating ? 'var(--star)' : 'var(--gray-700)' }}
                        />
                    ))}
                </div>
                {review.source === 'google' && (
                    <span
                        data-google-mark
                        translate="no"
                        style={{ fontSize: '0.7rem', fontWeight: 600, color: 'var(--gray-500)', whiteSpace: 'nowrap' }}
                    >
                        {GOOGLE_MAPS_MARK}
                    </span>
                )}
            </div>

            <p
                style={{
                    fontSize: '0.84rem',
                    lineHeight: 1.55,
                    color: 'var(--gray-300)',
                    margin: 0,
                    overflow: 'hidden',
                    display: '-webkit-box',
                    WebkitLineClamp: expanded ? 999 : 3,
                    WebkitBoxOrient: 'vertical',
                }}
            >
                {review.text || t('drawer.noWrittenReview')}
            </p>

            {(review.visit_confirmed || review.visit_label) && (
                <div className="rv-meta">
                    {review.visit_confirmed && (
                        <span className="rv-chip"><IconCheck size={12} weight={2.4} />{t('patientReviews.profile.visitConfirmed')}</span>
                    )}
                    {review.visit_label && <span>{t('patientReviews.profile.visitedIn', { month: review.visit_label })}</span>}
                </div>
            )}

            {review.reply && (
                <div className="rv-reply">
                    <span className="rv-reply-h">{t('patientReviews.profile.reply')}{review.reply.relative_time_description ? ` · ${review.reply.relative_time_description}` : ''}</span>
                    {review.reply.outdated && <span className="rv-reply-note">{t('patientReviews.profile.replyOutdated')}</span>}
                    <p style={{ WebkitLineClamp: expanded ? 999 : 2 }}>{review.reply.text}</p>
                </div>
            )}

            {review.translated && (
                <span style={{ fontSize: '0.72rem', color: 'var(--gray-500)', fontStyle: 'italic' }}>
                    {t('reviews.translated')}
                </span>
            )}

            {isLong && (
                <button
                    onClick={() => setExpanded(!expanded)}
                    style={{
                        background: 'none', border: 'none', padding: 0,
                        fontSize: '0.78rem', color: 'var(--gold)',
                        alignSelf: 'flex-start', fontWeight: 700,
                    }}
                >
                    {expanded ? t('drawer.showLess') : t('drawer.readMore')}
                </button>
            )}
        </div>
    );
}

/* ── Scroll arrow ─────────────────────────────────────────────────────── */
function ScrollButton({ direction, disabled, onClick }: {
    direction: 'left' | 'right';
    disabled: boolean;
    onClick: () => void;
}) {
    return (
        <button
            onClick={onClick}
            disabled={disabled}
            aria-label={direction === 'left' ? 'Previous reviews' : 'Next reviews'}
            style={{
                width: 28, height: 28,
                borderRadius: '50%',
                background: 'var(--navy-800)',
                border: '1px solid var(--border)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                cursor: disabled ? 'default' : 'pointer',
                opacity: disabled ? 0.35 : 1,
                transition: 'opacity 0.15s var(--ease-out)',
                color: 'var(--gray-300)',
                padding: 0,
            }}
        >
            {direction === 'left' ? <IconChevronLeft size={15} weight={2} /> : <IconChevronRight size={15} weight={2} />}
        </button>
    );
}
