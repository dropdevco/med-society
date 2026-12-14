/**
 * Self-test for the site menu's keyboard ring (src/utils/menuFocus.ts).
 * Run: npx tsx scripts/menu-focus-selftest.ts
 */
import { nextMenuFocus } from '../src/utils/menuFocus';

let failed = 0;
function check(name: string, got: unknown, want: unknown) {
    const ok = got === want;
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (got ${String(got)}, want ${String(want)})`}`);
}

// From the burger (or the page behind), Tab enters the menu at its first item…
check('Tab from burger goes to the first item', nextMenuFocus(5, -1, false), 0);
// …and Shift+Tab enters at its last.
check('Shift+Tab from burger goes to the last item', nextMenuFocus(5, -1, true), 4);
check('Tab moves down the list', nextMenuFocus(5, 1, false), 2);
check('Shift+Tab moves up the list', nextMenuFocus(5, 2, true), 1);
// The ends wrap to the burger, never into the page.
check('Tab from the last item returns to the burger', nextMenuFocus(5, 4, false), -1);
check('Shift+Tab from the first item returns to the burger', nextMenuFocus(5, 0, true), -1);
// A stale index (the list shrank on sign-out) is treated as outside the menu.
check('Index past the end enters at the first item', nextMenuFocus(3, 7, false), 0);
check('Empty menu keeps focus on the burger', nextMenuFocus(0, -1, false), -1);
check('One item: Tab from it returns to the burger', nextMenuFocus(1, 0, false), -1);

if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
}
console.log('\nmenu focus: all checks passed');
