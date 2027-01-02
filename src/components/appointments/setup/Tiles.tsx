import type { CSSProperties } from 'react';

/** Choices of the same size, side by side: one of them, or (many) any number, with a tick each. */
export function Tiles<T extends string | number>({ label, options, on, onPick, across, many = false }: {
    label: string; options: { id: T; text: string }[]; on: readonly T[]; onPick: (id: T) => void; across: number; many?: boolean;
}) {
    return (
        <div role="group" aria-label={label} className="su-tiles-of">
            <strong aria-hidden="true">{label}</strong>
            <div className={`su-tiles${many ? ' is-many' : ''}`} style={{ '--across': across } as CSSProperties}>
                {options.map((o) => <button key={o.id} type="button" aria-pressed={on.includes(o.id)} onClick={() => onPick(o.id)}>{o.text}</button>)}
            </div>
        </div>
    );
}
