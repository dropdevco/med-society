/**
 * The claim page (/claim/:providerId) tells "the read failed" apart from
 * "listing not found" and from "no claim yet".
 *
 *   npx tsx scripts/claim-load-selftest.ts
 *
 * `loadClaimPage` is what ClaimPage calls with the real `fetchProviderRow` and
 * `fetchMyClaim`; the source checks at the end make sure the page still does,
 * that the failed state offers Try again, and that `fetchMyClaim` no longer
 * swallows a failed read. No network, no secrets.
 */
import { readFileSync } from 'node:fs';
import { loadClaimPage } from '../src/utils/claimLoad';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      ${detail}`}`);
    if (!ok) failures++;
}

const ID = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b';
const row = { id: ID, name: 'Clínica Demo' };
const pending = { id: 'c1', status: 'pending' };
const ok = <T,>(v: T) => async () => v;
const boom = async (): Promise<never> => { throw new TypeError('Failed to fetch'); };

{
    const r = await loadClaimPage(ID, ok(row), ok(pending));
    check('listing and claim both read: ready with both', r.kind === 'ready' && r.row === row && r.claim === pending, JSON.stringify(r));
}
{
    const r = await loadClaimPage(ID, ok(row), ok(null));
    check('no claim yet: ready, claim null (the form shows)', r.kind === 'ready' && r.row === row && r.claim === null, JSON.stringify(r));
}
{
    const r = await loadClaimPage(ID, ok(null), ok(null));
    check('unknown listing (provider_public answers null): ready, row null ("not found")', r.kind === 'ready' && r.row === null, JSON.stringify(r));
}
{
    const r = await loadClaimPage(ID, boom, ok(pending));
    check('listing read fails: "failed", not "Listing not found"', r.kind === 'failed', JSON.stringify(r));
}
{
    const r = await loadClaimPage(ID, ok(row), boom);
    check('claim read fails: "failed", not an empty claim form', r.kind === 'failed', JSON.stringify(r));
}
{
    let asked = 0;
    const count = async () => { asked++; return null; };
    const r = await loadClaimPage('not-a-uuid', count, count);
    check('a non-uuid id is "not found" without asking the database', r.kind === 'ready' && r.row === null && asked === 0, `${JSON.stringify(r)} asked=${asked}`);
}
{
    const seen: string[] = [];
    await loadClaimPage(ID, async (id) => { seen.push(id); return row; }, async (id) => { seen.push(id); return null; });
    check('both reads are for the id in the URL', seen.length === 2 && seen.every((s) => s === ID), seen.join(','));
}

{
    const page = readFileSync(new URL('../src/pages/ClaimPage.tsx', import.meta.url), 'utf8');
    check('ClaimPage reads through loadClaimPage(providerId, fetchProviderRow, fetchMyClaim)',
        /loadClaimPage\(providerId,\s*fetchProviderRow,\s*fetchMyClaim\)/.test(page));
    check('ClaimPage no longer turns a failed read into null', !/\.catch\(\(\) => null\)/.test(page));
    check('ClaimPage re-reads on Try again (attempt is an effect dependency)', /\[providerId,\s*userId,\s*attempt\]/.test(page));
    check('the failed screen comes before "not found" and has a Try again button',
        /if \(failed\)[\s\S]{0,700}inquiry\.retry[\s\S]*if \(!provider\)/.test(page));

    const lib = readFileSync(new URL('../src/lib/claims.ts', import.meta.url), 'utf8');
    const fn = lib.slice(lib.indexOf('export async function fetchMyClaim'), lib.indexOf('export async function uploadClaimDocument'));
    check('fetchMyClaim throws when the read fails', /const \{ data, error \}/.test(fn) && /if \(error\) throw error/.test(fn));
}

{
    const en = JSON.parse(readFileSync(new URL('../src/i18n/locales/en.json', import.meta.url), 'utf8'));
    const es = JSON.parse(readFileSync(new URL('../src/i18n/locales/es.json', import.meta.url), 'utf8'));
    const pairs: [string, unknown, unknown][] = [
        ['account.claimError.unknown', en.account?.claimError?.unknown, es.account?.claimError?.unknown],
        ['inquiry.retry', en.inquiry?.retry, es.inquiry?.retry],
    ];
    for (const [k, a, b] of pairs) check(`${k} exists in EN and ES`, typeof a === 'string' && typeof b === 'string' && a !== b, `${a} / ${b}`);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall claim-load checks passed');
process.exit(failures ? 1 : 0);
