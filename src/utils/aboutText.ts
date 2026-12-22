/**
 * The paragraph a clinic writes about itself in its dashboard ("About the
 * practice", `providers.description`), tidied for the public profile. It is
 * shown as plain text: no links, no markup. Checked by scripts/about-selftest.ts.
 */

/** Lines a folded text shows; `.ms-about.is-folded` in index.css clamps to the same number. */
const FOLDED_LINES = 6;
/** Six lines hold about 480 characters at the column's full width, so past this a fold always hides something. */
const FOLD_AT = 560;

/** The text to show, or null when there is none. Blank lines are kept, one at a time. */
export function aboutTextOf(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const text = raw.replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return text || null;
}

export const isLongAbout = (text: string): boolean => text.length > FOLD_AT || text.split('\n').length > FOLDED_LINES;
