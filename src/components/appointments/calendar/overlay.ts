import type { CSSProperties } from 'react';
import type { Place } from '../setup/place';

/** The width of an overlay beside the calendar, and the least of its height. */
export const CARD = { wide: 360, high: 380 };
/** With a form in it. */
export const FORM = { wide: 372, high: 560 };

/** Beside what was clicked, or (on a phone) from the bottom. */
export const placed = (at: Place | null, wide: number): { modal: boolean; style?: CSSProperties } =>
    (at ? { modal: false, style: { left: at.left, top: at.top, width: wide, maxHeight: at.height } } : { modal: true });
