// Self-test: a mistyped VITE_MESSAGING_API_URL makes messaging unavailable, never an error
// while the site loads. No network.
//   npx tsx scripts/messaging-api-base-selftest.ts
import assert from 'node:assert/strict';
import { messagingApiBase } from '../src/lib/messagingApiBase';

let n = 0;
const is = (value: string | undefined, demo: boolean, want: string | null) => {
    assert.equal(messagingApiBase(value, demo), want, `${value} (demo ${demo})`);
    n += 1;
};
is(undefined, false, '/messaging-api/v1');
is('  ', false, '/messaging-api/v1');
is('https://messaging-api.medsociety.one', false, 'https://messaging-api.medsociety.one/v1');
is(' https://messaging-api.medsociety.one/ ', false, 'https://messaging-api.medsociety.one/v1');
is('https://messaging-api.medsociety.one', true, '/messaging-api/v1');
for (const bad of [
    'messaging-api.medsociety.one', 'http://messaging-api.medsociety.one', 'https://messaging-api.medsociety.one/v1',
    'https://messaging-api.medsociety.one/?a=1', 'https://', 'not a url', 'https://user:pass@messaging-api.medsociety.one',
]) is(bad, false, null);
console.log(`messaging API address: ${n} checks, all passing`);
