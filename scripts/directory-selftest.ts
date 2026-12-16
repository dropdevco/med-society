/**
 * The directory loader's keyset paging (src/utils/keysetPages.ts), against a
 * fake table: every row exactly once, in order, at the sizes that break paging.
 *   npx tsx scripts/directory-selftest.ts
 */
import { randomUUID } from 'node:crypto';
import { readAllByKeyset, sliceBounds, type KeysetPage } from '../src/utils/keysetPages';
import { insurerSections, isUsPlan } from '../src/utils/insurers';
import { loadProvider, loadProviderOutcome, loadRegion, rowsAfterLoadFailure } from '../src/utils/directoryFallback';
import { PROFILE_LOAD_FAILED_TEXT, profileLoadLang } from '../src/utils/profileLoadText';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};

function table(ids: string[]) {
    const sorted = [...ids].sort();
    let requests = 0;
    let largest = 0;
    const page = (size: number): KeysetPage<{ id: string }> => async (dir, after, before) => {
        requests++;
        const inRange = sorted.filter((id) => (after === null || id > after) && (before === null || id < before));
        const out = (dir === 'up' ? inRange : [...inRange].reverse()).slice(0, size).map((id) => ({ id }));
        largest = Math.max(largest, out.length);
        return out;
    };
    return { sorted, page, stats: () => ({ requests, largest }) };
}

const ids = (n: number, prefix?: string) => Array.from({ length: n }, () => (prefix ? prefix + randomUUID().slice(1) : randomUUID()));

for (const [label, list, size] of [
    ['an empty region', ids(0), 10],
    ['one row', ids(1), 10],
    ['exactly one page per slice end', ids(80), 10],
    ['two full pages that meet exactly', ids(20, 'a'), 10],
    ['streams that cross mid-page', ids(27, '5'), 10],
    ['every row in one slice', ids(95, 'f'), 10],
    ['a region the size of Tijuana', ids(8571), 1000],
] as Array<[string, string[], number]>) {
    const t = table(list);
    const got = (await readAllByKeyset(t.page(size), size)).map((r) => r.id);
    check(`${label}: every row once, in order (${list.length})`, got.length === t.sorted.length && got.every((id, i) => id === t.sorted[i]), { got: got.length, want: t.sorted.length });
    check(`${label}: no page larger than the page size`, t.stats().largest <= size);
}

const bounds = sliceBounds(4);
check('slices: four, covering the whole id range with no gap', bounds.length === 4 && bounds[0].after === null && bounds[3].before === null
    && bounds.slice(1).every((b, i) => b.after! < bounds[i].before! && bounds[i].before!.startsWith(String.fromCharCode(b.after!.charCodeAt(0) + (b.after![0] === '9' ? 40 : 1)))));
check('slices: one slice means the whole range', JSON.stringify(sliceBounds(1)) === '[{"after":null,"before":null}]');
const t = table(ids(8571));
await readAllByKeyset(t.page(1000), 1000);
check('a Tijuana-sized region takes about 16 requests, not 9 offset pages reading 45,000 rows', t.stats().requests <= 20, t.stats());

// The insurance list: most accepted first, then US plans A–Z, then the rest A–Z; every name reachable.
{
    const byCount = ['AXA Seguros', 'MetLife México', 'GNP Seguros', 'Seguros Monterrey', 'Seguros Atlas', 'Allianz', 'MAPFRE', 'Zurich',
        'Aetna', 'Cigna Healthcare', 'BCBS', 'Quálitas', 'Blue Cross Blue Shield', 'Anthem Blue Cross', 'United Healthcare Global', 'Bupa México'];
    const s = insurerSections(byCount, '', []);
    const names = s.flatMap((x) => x.names);
    check('insurers: every one listed once, none cut off', names.length === byCount.length && new Set(names).size === byCount.length);
    check('insurers: the six most accepted come first, in demand order', JSON.stringify(s[0].names) === JSON.stringify(byCount.slice(0, 6)));
    check('insurers: US plans next, A–Z', s[1].key === 'us' && JSON.stringify(s[1].names) === JSON.stringify(['Aetna', 'Anthem Blue Cross', 'BCBS', 'Blue Cross Blue Shield', 'Cigna Healthcare', 'United Healthcare Global']), s[1]);
    check('insurers: the rest A–Z, accents ignored', s[2].key === 'all' && JSON.stringify(s[2].names) === JSON.stringify(['Bupa México', 'MAPFRE', 'Quálitas', 'Zurich']), s[2]);
    check('insurers: Mexican insurers and "Medical …" names are not US plans', !isUsPlan('MetLife México') && !isUsPlan('Medical Group') && isUsPlan('Medi-Cal') && !isUsPlan('GNP Seguros') && isUsPlan('BCBS'));
    const typed = insurerSections(byCount, 'blue', ['AXA Seguros']);
    check('insurers: typing narrows, keeps a selected insurer visible', typed.length === 1 && JSON.stringify(typed[0].names) === JSON.stringify(['AXA Seguros', 'Blue Cross Blue Shield', 'Anthem Blue Cross']), typed);
    check('insurers: nothing matches, no sections', insurerSections(byCount, 'zzz', []).length === 0);
}

{
    // A failed region load: never the made-up sample clinics outside `vite dev`.
    const sample = [{ id: 'mock-1', phone: '+1 (915) 555-0101' }];
    const cached = [{ id: 'real-1', phone: '+52 656 000 0000' }];
    check('load failure, live site, nothing cached: empty, no sample clinics', rowsAfterLoadFailure(null, sample, false).length === 0);
    check('load failure, live site, empty cache: empty', rowsAfterLoadFailure([], sample, false).length === 0);
    check('load failure, live site, cache painted: keeps the cached real rows', JSON.stringify(rowsAfterLoadFailure(cached, sample, false)) === JSON.stringify(cached));
    check('load failure, local dev, nothing cached: sample clinics', JSON.stringify(rowsAfterLoadFailure(null, sample, true)) === JSON.stringify(sample));
    check('load failure, local dev, cache painted: cached real rows still win', JSON.stringify(rowsAfterLoadFailure(cached, sample, true)) === JSON.stringify(cached));
}

await (async () => {
    // The hook's load order (src/hooks/useProviders.ts runs loadRegion): when
    // the network fails before the cache read answers, wait for the cache.
    type Raw = { id: string };
    const later = <T>(ms: number, v: T) => new Promise<T>((r) => setTimeout(() => r(v), ms));
    const failAfter = (ms: number) => new Promise<Raw[]>((_, rej) => setTimeout(() => rej(new Error('offline')), ms));
    const run = async (o: { cache: () => Promise<Raw[] | null>; fetch: () => Promise<Raw[]>; dev: boolean; mounted?: () => boolean }) => {
        const painted: string[][] = [];
        await loadRegion<Raw, Raw>({
            readCache: o.cache, fetchRows: o.fetch, normalize: (r) => r,
            sample: () => [{ id: 'ep-001' }], dev: o.dev,
            isMounted: o.mounted ?? (() => true),
            paint: (rows) => painted.push(rows.map((r) => r.id)),
        });
        await later(30, null); // let any late cache paint land
        return painted;
    };
    const last = (p: string[][]) => JSON.stringify(p.at(-1));

    let p = await run({ cache: () => later(20, [{ id: 'real-1' }]), fetch: () => failAfter(1), dev: false });
    check('load order, live site, offline, cache slower than the failure: keeps the cached real rows', last(p) === '["real-1"]', p);
    p = await run({ cache: () => later(1, [{ id: 'real-1' }]), fetch: () => failAfter(10), dev: false });
    check('load order, live site, cache faster than the failure: cached real rows stay', last(p) === '["real-1"]', p);
    p = await run({ cache: () => later(20, null), fetch: () => failAfter(1), dev: false });
    check('load order, live site, nothing cached: empty, no sample clinics', last(p) === '[]', p);
    p = await run({ cache: () => Promise.reject(new Error('idb')), fetch: () => failAfter(1), dev: false });
    check('load order, live site, cache read throws: empty, no sample clinics', last(p) === '[]', p);
    p = await run({ cache: () => later(20, null), fetch: () => failAfter(1), dev: true });
    check('load order, local dev, nothing cached: sample clinics', last(p) === '["ep-001"]', p);
    p = await run({ cache: () => later(20, [{ id: 'stale' }]), fetch: () => later(1, [{ id: 'fresh' }]), dev: false });
    check('load order, network wins: a slower cache never replaces fresh rows', JSON.stringify(p) === '[["fresh"]]', p);
    p = await run({ cache: () => later(20, [{ id: 'real-1' }]), fetch: () => failAfter(1), dev: false, mounted: () => false });
    check('load order, unmounted: nothing painted', p.length === 0, p);
})();

await (async () => {
    // The provider page (src/hooks/useProvider.ts runs loadProvider): an old
    // link to a sample id is "not found" on the live site.
    const sample = [{ id: 'ep-001', name: 'Sample clinic' }];
    const norm = (r: { id: string; name: string }) => r;
    const none = async () => null;
    const fails = async (): Promise<{ id: string; name: string } | null> => { throw new Error('offline'); };
    const real = async (id: string) => ({ id, name: 'Real clinic' });
    check('provider page, live site, sample id not in the database: not found', (await loadProvider('ep-001', none, norm, sample, false)) === null);
    check('provider page, live site, read fails: no clinic (the page reads the outcome below)', (await loadProvider('ep-001', fails, norm, sample, false)) === null);
    check('provider page, live site, no client: not found', (await loadProvider('ep-001', null, norm, sample, false)) === null);
    check('provider page, live site, real row: shown', (await loadProvider('x-1', real, norm, sample, false))?.name === 'Real clinic');
    check('provider page, local dev, sample id: sample clinic', (await loadProvider('ep-001', none, norm, sample, true))?.name === 'Sample clinic');
    check('provider page, local dev, no client: sample clinic', (await loadProvider('ep-001', null, norm, sample, true))?.name === 'Sample clinic');

    // What useProvider reads (loadProviderOutcome): a failed read is "couldn't
    // load, try again", never "not found"; a missing row is still "not found".
    const throttled = async (): Promise<{ id: string; name: string } | null> => { throw Object.assign(new Error('Too Many Requests'), { status: 429 }); };
    type FetchRow = ((id: string) => Promise<{ id: string; name: string } | null>) | null;
    const outcome = (fetchRow: FetchRow, dev = false, id = 'x-1') =>
        loadProviderOutcome(id, fetchRow, norm, sample, dev);
    let o = await outcome(fails);
    check('provider outcome, live site, read fails: failed, not "not found"', o.failed === true && o.provider === null, o);
    o = await outcome(throttled);
    check('provider outcome, live site, throttled (429): failed', o.failed === true && o.provider === null, o);
    o = await outcome(none);
    check('provider outcome, live site, no such row: not found, not failed', o.failed === false && o.provider === null, o);
    o = await outcome(null);
    check('provider outcome, live site, no client: not found, not failed', o.failed === false && o.provider === null, o);
    o = await outcome(real);
    check('provider outcome, real row: shown, not failed', o.failed === false && o.provider?.name === 'Real clinic', o);
    o = await outcome(fails, true, 'ep-001');
    check('provider outcome, local dev, read fails, sample id: sample clinic, not failed', o.failed === false && o.provider?.name === 'Sample clinic', o);
    const badNorm = await loadProviderOutcome('x-1', real, () => { throw new Error('bad row'); }, sample, false);
    check('provider outcome, row that cannot be read: failed', badNorm.failed === true && badNorm.provider === null, badNorm);
    // Retry: the same id asked again after a failure gets the row.
    let calls = 0;
    const flaky = async (id: string) => { calls++; if (calls === 1) throw new Error('offline'); return { id, name: 'Real clinic' }; };
    const first = await outcome(flaky);
    const second = await outcome(flaky);
    check('provider outcome, retry after a failure: shown', first.failed && !second.failed && second.provider?.name === 'Real clinic', { first, second });

    for (const [lang, text] of Object.entries(PROFILE_LOAD_FAILED_TEXT)) {
        check(`profile load failed text, ${lang}: every string filled`, Object.values(text).every((s) => s.trim().length > 0), text);
    }
    check('profile load failed text: EN and ES differ', PROFILE_LOAD_FAILED_TEXT.en.title !== PROFILE_LOAD_FAILED_TEXT.es.title);
    check('profile load lang: es-MX is Spanish, unknown is English', profileLoadLang('es-MX') === 'es' && profileLoadLang('fr') === 'en' && profileLoadLang(undefined) === 'en');
})();

console.log(failures ?`\n${failures} check(s) FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
