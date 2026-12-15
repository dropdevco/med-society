/**
 * Where Tab goes while the site menu is open.
 *
 * The menu is portaled to the end of <body>, so in plain DOM order it comes
 * after the whole page: a keyboard user who opened it would Tab through every
 * card before reaching "Sign in". While it is open, Tab cycles through a
 * closed ring instead: the burger (which closes it), then each menu item,
 * then back to the burger.
 *
 * Pure so `scripts/menu-focus-selftest.ts` can check it without a browser.
 *
 * @param count    number of focusable items in the menu
 * @param current  index of the focused menu item, or -1 when focus is on the
 *                 burger or anywhere outside the menu
 * @param back     true for Shift+Tab
 * @returns the menu item index to focus, or -1 for the burger
 */
export function nextMenuFocus(count: number, current: number, back: boolean): number {
    if (count <= 0) return -1;
    if (current < 0 || current >= count) return back ? count - 1 : 0;
    const next = current + (back ? -1 : 1);
    return next < 0 || next >= count ? -1 : next;
}
