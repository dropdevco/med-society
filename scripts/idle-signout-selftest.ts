// Self-test for signing out after inactivity (src/lib/idle.ts): a clinic's team or doctor
// is signed out after 15 minutes without activity, with a minute's warning. No network.
//   npx tsx scripts/idle-signout-selftest.ts
import assert from 'node:assert/strict';
import { IDLE_LIMIT_MS, IDLE_WARN_MS, idleState } from '../src/lib/idle';

const START = Date.parse('2026-12-08T15:00:00Z');
const after = (minutes: number, seconds = 0) => idleState(START + minutes * 60_000 + seconds * 1000, START);

let passed = 0;
function check(label: string, fn: () => void) {
    try { fn(); passed += 1; console.log(`ok   ${label}`); } catch (err) { console.error(`FAIL ${label}\n     ${err instanceof Error ? err.message : err}`); process.exitCode = 1; }
}

check('the limit is 15 minutes, with a minute of warning', () => {
    assert.equal(IDLE_LIMIT_MS, 15 * 60_000);
    assert.equal(IDLE_WARN_MS, 60_000);
});
check('someone who just did something, or did 13 minutes ago, stays in', () => {
    assert.deepEqual(after(0), { phase: 'active' });
    assert.deepEqual(after(13, 59), { phase: 'active' });
});
check('in the last minute they are asked, with the seconds left', () => {
    assert.deepEqual(after(14), { phase: 'warn', secondsLeft: 60 });
    assert.deepEqual(after(14, 30), { phase: 'warn', secondsLeft: 30 });
    assert.deepEqual(after(14, 59), { phase: 'warn', secondsLeft: 1 });
});
check('at 15 minutes they are out, and stay out however long the screen was left', () => {
    assert.deepEqual(after(15), { phase: 'out' });
    assert.deepEqual(after(60 * 14), { phase: 'out' });
});
check('no record of any activity is out, not in', () => {
    assert.deepEqual(idleState(START, 0), { phase: 'out' });
    assert.deepEqual(idleState(START, Number.NaN), { phase: 'out' });
});
check('a clock set back does not sign anyone out', () => {
    assert.deepEqual(idleState(START - 3_600_000, START), { phase: 'active' });
});

console.info(process.exitCode ? `\nFAILED (${passed} passed)` : `\nall ${passed} checks passed`);
