import { useTranslation } from 'react-i18next';
import { IconChevronLeft, IconChevronRight } from '../icons/Icons';

/**
 * The pair of arrows in the header of a horizontally scrolling row. Every
 * homepage row uses this one, so doctors and hotels scroll the same way.
 * Hidden on phones, where the row is swiped.
 */
export function RowArrows({ start, end, onPage }: {
    /** True when the row is at its start / end, so that arrow is disabled. */
    start: boolean;
    end: boolean;
    onPage: (dir: 1 | -1) => void;
}) {
    const { t } = useTranslation();
    return (
        <div className="desktop-only" style={{ display: 'flex', gap: '0.4rem', flexShrink: 0 }}>
            <Arrow dir="left" disabled={start} label={t('discover.scrollBack')} onClick={() => onPage(-1)} />
            <Arrow dir="right" disabled={end} label={t('discover.scrollOn')} onClick={() => onPage(1)} />
        </div>
    );
}

function Arrow({ dir, disabled, label, onClick }: {
    dir: 'left' | 'right'; disabled: boolean; label: string; onClick: () => void;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            aria-label={label}
            title={label}
            className="press"
            style={{
                width: 32, height: 32, borderRadius: '50%',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                background: 'var(--navy-800)',
                border: '1px solid var(--border)',
                color: disabled ? 'var(--gray-600)' : 'var(--white)',
                opacity: disabled ? 0.45 : 1,
                cursor: disabled ? 'default' : 'pointer',
            }}
        >
            {dir === 'left' ? <IconChevronLeft size={16} weight={2.2} /> : <IconChevronRight size={16} weight={2.2} />}
        </button>
    );
}
