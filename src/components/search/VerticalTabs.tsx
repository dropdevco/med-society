import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { IconPlane } from '../icons/Icons';
import { TAB_ART } from '../icons/categoryArt';

export type Vertical = 'care' | 'hotels' | 'flights';

/** Flights has no 3D render yet, so it keeps its line icon in the same box. */
const TABS: { id: Vertical; art?: string; labelKey: string }[] = [
    { id: 'care', art: TAB_ART.care, labelKey: 'hotels.tabCare' },
    { id: 'hotels', art: TAB_ART.hotels, labelKey: 'hotels.tabHotels' },
    { id: 'flights', labelKey: 'hotels.tabFlights' },
];

/**
 * What the homepage search is for, the way Expedia and Booking.com put Stays,
 * Flights and Cars above one box. A real tablist: arrow keys move between
 * tabs, and only the active tab is in the tab order.
 */
export function VerticalTabs({ value, onChange, panelId, showFlights = true }: { value: Vertical; onChange: (v: Vertical) => void; panelId: string; showFlights?: boolean }) {
    const { t } = useTranslation();
    const tabs = showFlights ? TABS : TABS.filter((x) => x.id !== 'flights');
    const refs = useRef<(HTMLButtonElement | null)[]>([]);
    const onKey = (e: React.KeyboardEvent, i: number) => {
        const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!dir) return;
        e.preventDefault();
        const next = (i + dir + tabs.length) % tabs.length;
        onChange(tabs[next].id);
        refs.current[next]?.focus();
    };
    return (
        <div className="ms-vertical-tabs" role="tablist" aria-label={t('hotels.tabsLabel')}>
            {tabs.map(({ id, art, labelKey }, i) => (
                <button
                    key={id}
                    ref={(el) => { refs.current[i] = el; }}
                    type="button"
                    role="tab"
                    id={`vertical-tab-${id}`}
                    aria-selected={value === id}
                    aria-controls={panelId}
                    tabIndex={value === id ? 0 : -1}
                    className={`press${value === id ? ' is-active' : ''}`}
                    onClick={() => onChange(id)}
                    onKeyDown={(e) => onKey(e, i)}
                >
                    <span className="ms-vertical-art">
                        {art
                            ? <img src={art} alt={t(labelKey)} width={64} height={64} decoding="async" />
                            : <IconPlane size={28} role="img" aria-hidden={false} aria-label={t(labelKey)} />}
                    </span>
                    <span aria-hidden="true">{t(labelKey)}</span>
                </button>
            ))}
        </div>
    );
}
