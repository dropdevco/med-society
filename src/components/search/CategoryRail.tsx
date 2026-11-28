import { useTranslation } from 'react-i18next';
import type { Specialty } from '../../types/provider';
import { SpecialtyIcon } from '../icons/Icons';
import { SPECIALTY_ART } from '../icons/categoryArt';
import { ScrollRail } from './ScrollRail';

interface CategoryRailProps {
    /** Specialties in directory order, largest first. */
    order: Specialty[];
    active: Specialty[];
    onToggle: (s: Specialty) => void;
    /** Home page: big icon tiles instead of the toolbar's slim rail. */
    tiles?: boolean;
}

/**
 * The icon rail across the top, and the fastest path through the whole app.
 *
 * Airbnb puts its categories above the search box because most arrivals are
 * one word away from what they want — and so are these. A tap sets the
 * specialty filter directly, which means the shortest possible query is one
 * click, no typing, no map.
 */
export function CategoryRail({ order, active, onToggle, tiles }: CategoryRailProps) {
    const { t } = useTranslation();

    return (
        <ScrollRail className={`ms-cats${tiles ? ' is-tiles' : ''}`} role="tablist" label={t('filters.specialtyGroup')}>
            {order.map((s) => {
                const on = active.includes(s);
                return (
                    <button
                        key={s}
                        role="tab"
                        aria-selected={on}
                        onClick={() => onToggle(s)}
                        className={`ms-cat${on ? ' is-active' : ''}`}
                        // One colour for the whole rail: the house green. Each
                        // specialty is told apart by its drawing, not its hue.
                        // The label stays on the text ramp — tinting both would
                        // cost the contrast the label needs at 0.72rem.
                        style={{ ['--cat-c' as string]: 'var(--accent)' }}
                    >
                        <span className="ms-cat-ico">
                            {SPECIALTY_ART[s]
                                ? <img src={SPECIALTY_ART[s]} alt={t(`specialties.${s}`)} width={64} height={64} decoding="async" />
                                : <SpecialtyIcon specialty={s} size={tiles ? 40 : 28} weight={1.25} role="img" aria-hidden={false} aria-label={t(`specialties.${s}`)} />}
                        </span>
                        {/* The icon's alt text already names the tab; hearing it twice helps no one. */}
                        <span aria-hidden="true">{t(`specialties.${s}`)}</span>
                    </button>
                );
            })}
        </ScrollRail>
    );
}
