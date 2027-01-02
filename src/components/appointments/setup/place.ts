/** Where a small overlay opens, inside its board, and how tall it may be. */
export interface Place { left: number; top: number; height: number }
/** The site's bar stays over the page. */
const BAR = 76;

/** Beside what was clicked, where it can be seen: to its right, or its left, or as near as there is room. `y`: where on the screen it was clicked; `under`: below it instead. */
export function placeBeside(root: Element, target: Element, { wide, high, y, under = false }: { wide: number; high: number; y?: number; under?: boolean }): Place {
    const r = root.getBoundingClientRect();
    const b = target.getBoundingClientRect();
    const roof = Math.max(0, BAR - r.top);
    const floor = window.innerHeight - r.top - 12;
    const fit = (top: number) => Math.max(roof, Math.min(top, floor - high));
    const right = b.right - r.left + 8;
    const left = under ? Math.min(b.left - r.left, r.width - wide) : right + wide <= r.width ? right : b.left - r.left - wide - 8;
    const top = fit(under ? b.bottom - r.top + 8 : (y ?? b.top + 80) - r.top - 70);
    return { left: Math.max(0, left), top, height: Math.max(high, floor - top) };
}
