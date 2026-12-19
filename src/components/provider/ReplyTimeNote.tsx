import { REPLY_TIME_TEXT, type ReplyLang } from '../../utils/replyTime';

/**
 * The "Usually replies within a day" line, without data fetching (ReplyTime.tsx
 * decides whether to show it). Kept free of the icon set and the Supabase
 * client so scripts/reply-time-selftest.ts can render it under tsx.
 */
export function ReplyTimeNote({ show, lang }: { show: boolean; lang: ReplyLang }) {
    if (!show) return null;
    const text = REPLY_TIME_TEXT[lang];
    return (
        <p
            data-section="reply-time"
            title={text.why}
            style={{
                display: 'flex', alignItems: 'center', gap: '0.4rem',
                margin: '0 0 0.6rem', fontSize: '0.85rem', color: 'var(--gray-300)',
            }}
        >
            <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}
                strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"
                style={{ color: 'var(--accent)', flexShrink: 0 }}>
                <path d="M4.5 12.6l4.8 4.8L19.5 7.2" />
            </svg>
            <span>{text.line}</span>
            <span className="sr-only">. {text.why}</span>
        </p>
    );
}
