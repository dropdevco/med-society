// Self-test for signing out after inactivity (src/lib/idle.ts): a clinic's team or doctor
// is signed out after 75 minutes without activity, with a minute's warning, and the messaging
// API still re-checks access at least once a minute. No network.
//   npx tsx scripts/idle-signout-selftest.ts
import assert from 'node:assert/strict';
import { IDLE_LIMIT_MS, IDLE_WARN_MS, idleState } from '../src/lib/idle';
import { supabaseResolver } from '../messaging/api/src/context';

const START = Date.parse('2026-12-08T15:00:00Z');
const after = (minutes: number, seconds = 0) => idleState(START + minutes * 60_000 + seconds * 1000, START);

let passed = 0;
function check(label: string, fn: () => void) {
    try { fn(); passed += 1; console.log(`ok   ${label}`); } catch (err) { console.error(`FAIL ${label}\n     ${err instanceof Error ? err.message : err}`); process.exitCode = 1; }
}

check('the limit is 75 minutes, with a minute of warning', () => {
    assert.equal(IDLE_LIMIT_MS, 75 * 60_000);
    assert.equal(IDLE_WARN_MS, 60_000);
});
check('a doctor in a 60-minute consultation without touching the screen stays in', () => {
    assert.deepEqual(after(15), { phase: 'active' });
    assert.deepEqual(after(60), { phase: 'active' });
});
check('someone who just did something, or did 73 minutes ago, stays in', () => {
    assert.deepEqual(after(0), { phase: 'active' });
    assert.deepEqual(after(73, 59), { phase: 'active' });
});
check('in the last minute they are asked, with the seconds left', () => {
    assert.deepEqual(after(74), { phase: 'warn', secondsLeft: 60 });
    assert.deepEqual(after(74, 30), { phase: 'warn', secondsLeft: 30 });
    assert.deepEqual(after(74, 59), { phase: 'warn', secondsLeft: 1 });
});
check('at 75 minutes they are out, and stay out however long the screen was left', () => {
    assert.deepEqual(after(75), { phase: 'out' });
    assert.deepEqual(after(60 * 14), { phase: 'out' });
});
check('no record of any activity is out, not in', () => {
    assert.deepEqual(idleState(START, 0), { phase: 'out' });
    assert.deepEqual(idleState(START, Number.NaN), { phase: 'out' });
});
check('a clock set back does not sign anyone out', () => {
    assert.deepEqual(idleState(START - 3_600_000, START), { phase: 'active' });
});

// The server checks access on every request. That catches removed access within a minute; it does
// not shorten how long an unattended screen stays signed in (the timer above is the only idle limit).
// Drive the messaging API's real resolver (supabaseResolver, what every route calls) with a fake
// Supabase: a team member removed from the clinic loses it within a minute, even with the screen open.
const CLINIC = '11111111-1111-4111-8111-111111111111';
let owners: { provider_id: string; role: string }[] = [{ provider_id: CLINIC, role: 'staff' }];
let clock = START;
const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const resolver = supabaseResolver({
    url: 'http://supabase.invalid', anonKey: 'anon', now: () => clock,
    fetch: (async (u: string | URL) => {
        const path = String(u);
        if (path.includes('/auth/v1/user')) return reply({ id: '22222222-2222-4222-8222-222222222222', email: 'desk@example.invalid', email_confirmed_at: '2026-12-01T00:00:00Z' });
        if (path.includes('/provider_owners')) return reply(owners);
        if (path.includes('/rest/v1/providers')) return reply(owners.map((o) => ({ id: o.provider_id, kind: 'clinic', status: 'active' })));
        return reply([]);
    }) as typeof fetch,
});
const token = `x.${Buffer.from(JSON.stringify({ exp: START / 1000 + 86_400 })).toString('base64url')}.y`;
const seen = async () => (await resolver.resolve(`Bearer ${token}`)).providerIds;
try {
    assert.deepEqual(await seen(), [CLINIC]);
    owners = [];
    clock += 61_000;
    assert.deepEqual(await seen(), []);
    passed += 1;
    console.log('ok   a removed team member loses the clinic within a minute (messaging/api/src/context.ts)');
} catch (err) {
    console.error(`FAIL a removed team member loses the clinic within a minute\n     ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
}

console.info(process.exitCode ? `\nFAILED (${passed} passed)` : `\nall ${passed} checks passed`);
