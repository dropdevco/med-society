/**
 * The site's map pins, drawn the way Airbnb draws its own: a white price pill
 * where there is a price, a small round pin where there is none, and the
 * colours inverted for the one being pointed at.
 *
 * They are SVG images, not marker labels: a label is painted in its own layer,
 * so where two pills overlap the text of the lower one shows through the upper
 * one. An image carries its own text and stacks as one piece.
 */

const INK = '#1b1d22';
const WHITE = '#ffffff';
const PROMOTED = '#0f6b52';

/** System faces only: an SVG used as an image cannot see the page's web fonts. */
const FONT = "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const TEXT_SIZE = 13;

/** Room around a shape for its shadow, so the image does not clip it. */
const BLEED = 6;

export const PILL_HEIGHT = 28;
const PILL_PAD = 11;

let measurer: CanvasRenderingContext2D | null = null;

export function pillWidth(text: string): number {
    measurer ??= document.createElement('canvas').getContext('2d');
    if (!measurer) return Math.ceil(text.length * 8) + PILL_PAD * 2;
    measurer.font = `700 ${TEXT_SIZE}px ${FONT}`;
    return Math.ceil(measurer.measureText(text).width) + PILL_PAD * 2;
}

const cache = new Map<string, google.maps.Icon>();

function icon(key: string, width: number, height: number, body: string): google.maps.Icon {
    const hit = cache.get(key);
    if (hit) return hit;
    const w = width + BLEED * 2;
    const h = height + BLEED * 2;
    const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${-BLEED} ${-BLEED} ${w} ${h}">` +
        '<defs><filter id="s" x="-50%" y="-50%" width="200%" height="200%">' +
        '<feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="#000" flood-opacity="0.24"/></filter></defs>' +
        `${body}</svg>`;
    const made: google.maps.Icon = {
        url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`,
        size: new google.maps.Size(w, h),
        scaledSize: new google.maps.Size(w, h),
        anchor: new google.maps.Point(w / 2, h / 2),
    };
    cache.set(key, made);
    return made;
}

const xml = (s: string) => s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));

export function pricePin(text: string, state: { active?: boolean; promoted?: boolean } = {}): google.maps.Icon {
    const { active = false, promoted = false } = state;
    // The one being pointed at grows a little, as well as inverting.
    const grow = active ? 1.1 : 1;
    const baseW = pillWidth(text);
    const width = baseW * grow;
    const height = PILL_HEIGHT * grow;
    const fill = active ? INK : promoted ? PROMOTED : WHITE;
    const ink = active || promoted ? WHITE : INK;
    // The edge keeps an inverted pill visible on the dark map.
    const stroke = active || promoted ? WHITE : 'rgba(0,0,0,0.08)';
    return icon(
        `price:${text}:${active}:${promoted}`,
        width,
        height,
        `<g transform="scale(${grow})">` +
        `<rect width="${baseW}" height="${PILL_HEIGHT}" rx="${PILL_HEIGHT / 2}" fill="${fill}" stroke="${stroke}" stroke-width="1" filter="url(#s)"/>` +
        `<text x="${baseW / 2}" y="${PILL_HEIGHT / 2}" dy="0.35em" text-anchor="middle" font-family="${xml(FONT)}" ` +
        `font-size="${TEXT_SIZE}" font-weight="700" fill="${ink}">${xml(text)}</text></g>`,
    );
}

/** A provider with no published price, or one whose pill would sit on another's. */
export function dotPin(color: string, state: { active?: boolean; promoted?: boolean } = {}): google.maps.Icon {
    const { active = false, promoted = false } = state;
    const d = active ? 28 : promoted ? 22 : 18;
    const r = d / 2;
    return icon(
        `dot:${color}:${active}:${promoted}`,
        d,
        d,
        `<circle cx="${r}" cy="${r}" r="${r - 0.5}" fill="${active ? INK : WHITE}" stroke="${active ? WHITE : 'rgba(0,0,0,0.08)'}" stroke-width="1" filter="url(#s)"/>` +
        `<circle cx="${r}" cy="${r}" r="${active ? 5 : r - 4}" fill="${active ? WHITE : promoted ? PROMOTED : color}"/>`,
    );
}

/** 24×24 glyphs, stroked in the pin's ink. */
const GLYPHS = {
    clinic: '<path d="M12 5v14M5 12h14"/>',
    hotel: '<path d="M3 18V6M3 14h18v4M21 14v-2a3 3 0 0 0-3-3h-7v5"/><circle cx="7" cy="10.5" r="1.8"/>',
} as const;

/** The round pin for one particular place: the clinic on its own page, a hotel. */
export function placePin(glyph: keyof typeof GLYPHS, tone: 'dark' | 'light'): google.maps.Icon {
    const d = tone === 'dark' ? 42 : 34;
    const r = d / 2;
    const g = d * 0.52;
    const fill = tone === 'dark' ? INK : WHITE;
    const ink = tone === 'dark' ? WHITE : INK;
    return icon(
        `place:${glyph}:${tone}`,
        d,
        d,
        `<circle cx="${r}" cy="${r}" r="${r - 1}" fill="${fill}" stroke="${tone === 'dark' ? WHITE : 'rgba(0,0,0,0.08)'}" stroke-width="${tone === 'dark' ? 2 : 1}" filter="url(#s)"/>` +
        `<svg x="${r - g / 2}" y="${r - g / 2}" width="${g}" height="${g}" viewBox="0 0 24 24" fill="none" stroke="${ink}" ` +
        `stroke-width="${glyph === 'clinic' ? 3.4 : 2}" stroke-linecap="round" stroke-linejoin="round">${GLYPHS[glyph]}</svg>`,
    );
}
