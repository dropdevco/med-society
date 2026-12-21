/**
 * The directory loader's keyset paging (src/utils/keysetPages.ts), against a
 * fake table: every row exactly once, in order, at the sizes that break paging.
 *   npx tsx scripts/directory-selftest.ts
 */
import { randomUUID } from 'node:crypto';
import { readAllByKeyset, sliceBounds, type KeysetPage } from '../src/utils/keysetPages';
import { insurerSections, isUsPlan } from '../src/utils/insurers';
import { loadProvider, loadRegion, rowsAfterLoadFailure } from '../src/utils/directoryFallback';
import { profileLoadFailedCopy } from '../src/utils/profileLoadCopy';
import { focusIsFree, retryFocusTracker } from '../src/utils/retryFocus';
import { providerFetch, providerLoadState, type ProviderFetch, type SettledProvider } from '../src/utils/providerLoadState';
import type { Provider } from '../src/types/provider';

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
    // Each paint's `failed` flag, in the order painted (the page shows "try again" on the last one).
    let flags: boolean[] = [];
    const run = async (o: { cache: () => Promise<Raw[] | null>; fetch: () => Promise<Raw[]>; dev: boolean; mounted?: () => boolean }) => {
        const painted: string[][] = [];
        flags = [];
        await loadRegion<Raw, Raw>({
            readCache: o.cache, fetchRows: o.fetch, normalize: (r) => r,
            sample: () => [{ id: 'ep-001' }], dev: o.dev,
            isMounted: o.mounted ?? (() => true),
            paint: (rows, failed) => { painted.push(rows.map((r) => r.id)); flags.push(failed); },
        });
        await later(30, null); // let any late cache paint land
        return painted;
    };
    const last = (p: string[][]) => JSON.stringify(p.at(-1));
    const failedAtEnd = () => flags.at(-1) === true;

    let p = await run({ cache: () => later(20, [{ id: 'real-1' }]), fetch: () => failAfter(1), dev: false });
    check('load order, live site, offline, cache slower than the failure: keeps the cached real rows', last(p) === '["real-1"]', p);
    check('load failed with cached rows on screen: not shown as failed', !failedAtEnd(), flags);
    p = await run({ cache: () => later(1, [{ id: 'real-1' }]), fetch: () => failAfter(10), dev: false });
    check('load order, live site, cache faster than the failure: cached real rows stay', last(p) === '["real-1"]', p);
    check('cache painted, then the load failed: not shown as failed', flags.every((f) => !f), flags);
    p = await run({ cache: () => later(20, null), fetch: () => failAfter(1), dev: false });
    check('load order, live site, nothing cached: empty, no sample clinics', last(p) === '[]', p);
    check('load failed, nothing cached: shown as failed (try again), not "no results"', failedAtEnd(), flags);
    p = await run({ cache: () => Promise.reject(new Error('idb')), fetch: () => failAfter(1), dev: false });
    check('load order, live site, cache read throws: empty, no sample clinics', last(p) === '[]', p);
    check('load failed, cache read throws: shown as failed', failedAtEnd(), flags);
    p = await run({ cache: () => later(20, null), fetch: () => failAfter(1), dev: true });
    check('load order, local dev, nothing cached: sample clinics', last(p) === '["ep-001"]', p);
    check('local dev, sample clinics on screen: not shown as failed', !failedAtEnd(), flags);
    p = await run({ cache: () => later(20, null), fetch: () => later(1, []), dev: false });
    check('a region that loads with no rows is a real answer, not a failure', last(p) === '[]' && !failedAtEnd(), { p, flags });
    p = await run({ cache: () => later(20, [{ id: 'stale' }]), fetch: () => later(1, [{ id: 'fresh' }]), dev: false });
    check('load order, network wins: a slower cache never replaces fresh rows', JSON.stringify(p) === '[["fresh"]]', p);
    check('fresh rows: not shown as failed', flags.every((f) => !f), flags);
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
    const throttled = async (): Promise<{ id: string; name: string } | null> => { throw Object.assign(new Error('rate limited'), { status: 429 }); };
    const notFound = (r: { provider: unknown; failed: boolean }) => r.provider === null && !r.failed;
    const tryAgain = (r: { provider: unknown; failed: boolean }) => r.provider === null && r.failed;
    check('provider page, live site, sample id not in the database: not found', notFound(await loadProvider('ep-001', none, norm, sample, false)));
    check('provider page, live site, no client: not found', notFound(await loadProvider('ep-001', null, norm, sample, false)));
    // A failed read is not proof the listing is gone: the page says "try
    // again" with a retry button, never "not found" (and never a sample clinic).
    check('provider page, live site, read fails: try again, not "not found"', tryAgain(await loadProvider('x-1', fails, norm, sample, false)));
    // provider_public takes p_id uuid: Postgres rejects any other id before the
    // function runs (22P02). That is the database saying "no such listing", so
    // old sample links and mangled ids are "not found", not "try again".
    const badUuid = async (id: string): Promise<{ id: string; name: string } | null> => {
        throw Object.assign(new Error(`invalid input syntax for type uuid: "${id}"`), { code: '22P02' });
    };
    check('provider page, live site, old sample id (not a uuid): not found', notFound(await loadProvider('ep-001', badUuid, norm, sample, false)));
    check('provider page, live site, mangled id (not a uuid): not found', notFound(await loadProvider('does-not-exist', badUuid, norm, sample, false)));
    check('provider page, local dev, sample id rejected as not a uuid: sample clinic', (await loadProvider('ep-001', badUuid, norm, sample, true)).provider?.name === 'Sample clinic');
    check('provider page, live site, throttled (429): try again', tryAgain(await loadProvider('x-1', throttled, norm, sample, false)));
    let calls = 0;
    const flaky = async (id: string) => { calls += 1; if (calls === 1) throw new Error('offline'); return { id, name: 'Real clinic' }; };
    check('provider page, retry after a failure: first try fails', tryAgain(await loadProvider('x-1', flaky, norm, sample, false)));
    const second = await loadProvider('x-1', flaky, norm, sample, false);
    check('provider page, retry after a failure: second try shows the clinic', second.provider?.name === 'Real clinic' && !second.failed);
    const shown = await loadProvider('x-1', real, norm, sample, false);
    check('provider page, live site, real row: shown', shown.provider?.name === 'Real clinic' && !shown.failed);
    check('provider page, local dev, sample id: sample clinic', (await loadProvider('ep-001', none, norm, sample, true)).provider?.name === 'Sample clinic');
    check('provider page, local dev, no client: sample clinic', (await loadProvider('ep-001', null, norm, sample, true)).provider?.name === 'Sample clinic');
    const devFails = await loadProvider('ep-001', fails, norm, sample, true);
    check('provider page, local dev, read fails, sample id: sample clinic, no retry', devFails.provider?.name === 'Sample clinic' && !devFails.failed);
    check('provider page, local dev, read fails, real id: try again', tryAgain(await loadProvider('x-1', fails, norm, sample, true)));
})();

(() => {
    // What useProvider returns (src/hooks/useProvider.ts spreads
    // providerLoadState). `retried` is what moves focus after Try again: to
    // the profile title on success, back to Try again on a second failure.
    // Without it, the pressed button is unmounted and focus falls to <body>.
    // The page and modal stay mounted while the id changes, so one hook
    // instance sees every navigation. This drives the hook's state the way
    // useProvider does: the effect runs providerFetch on [id, attempt], the
    // settled read is stored with its retry flag, providerLoadState reads it.
    const doc = { id: 'x-1', name: 'Real clinic' } as unknown as Provider;
    const hook = () => {
        let last: ProviderFetch | null = null;
        let attempt = 0;
        let result: SettledProvider | null = null;
        let id: string | undefined;
        const view = () => providerLoadState(id, attempt, result);
        return {
            /** Effect runs (id or attempt changed); returns the loading view. */
            start(next: string, doubleRun = false) {
                id = next;
                last = providerFetch(last, id, attempt);
                if (doubleRun) last = providerFetch(last, id, attempt);
                return view();
            },
            /** The read started last settles. */
            settle(answer: { provider: Provider | null; failed: boolean }) {
                result = { id: id!, attempt, ...answer, retry: last!.retry };
                return view();
            },
            pressRetry(doubleRun = false) { attempt += 1; return this.start(id!, doubleRun); },
        };
    };
    const ok = { provider: doc, failed: false };
    const down = { provider: null, failed: true };

    const h = hook();
    h.start('x-1');
    const s0 = h.settle(down);
    check('retry focus, first load fails: try again shown, focus left alone', s0.failed && !s0.loading && !s0.retried, s0);
    const s1 = h.pressRetry();
    check('retry focus, while the retry loads: skeleton, nothing to focus yet', s1.loading && !s1.retried, s1);
    const s3 = h.settle(down);
    check('retry focus, retry fails again: try again shown, focus moves back to it', s3.failed && !s3.loading && s3.retried, s3);
    h.pressRetry();
    const s2 = h.settle(ok);
    check('retry focus, retry succeeds: profile shown, focus moves to it', s2.provider === doc && !s2.loading && s2.retried, s2);
    // After a retry, opening another profile is a fresh load, not a retry.
    h.start('y-2');
    const s4 = h.settle(ok);
    check('retry focus, another profile opened after a retry: focus left alone', s4.provider === doc && !s4.retried, s4);
    // A retried, B opened, back to A (Back, or a "practises at" link): attempt
    // still has the value the retry gave it, but this is a plain navigation.
    h.start('x-1');
    const s7 = h.settle(ok);
    check('retry focus, A retried, B opened, back to A: focus left alone', s7.provider === doc && !s7.retried, s7);
    // A retry on B after all that still counts as a retry.
    h.start('y-2');
    h.settle(down);
    h.pressRetry();
    const s8 = h.settle(ok);
    check('retry focus, retry on B after A → B → A → B: focus moves', s8.provider === doc && s8.retried, s8);

    const plain = hook();
    plain.start('x-1', true); // React dev runs the effect twice on mount
    const s5 = plain.settle(ok);
    check('retry focus, plain load: focus left alone', s5.provider === doc && !s5.retried, s5);
    plain.start('y-2');
    plain.settle(down);
    plain.pressRetry(true); // the effect runs twice for the retry too
    const s9 = plain.settle(ok);
    check('retry focus, effect run twice for a retry: still a retry', s9.provider === doc && s9.retried, s9);
    const s6 = providerLoadState(undefined, 0, null);
    check('retry focus, no id: not loading, nothing to focus', !s6.loading && !s6.retried && s6.provider === null, s6);
})();

(() => {
    // The directory's "couldn't load" panel (src/pages/SearchPage.tsx keeps one
    // retryFocusTracker): the Try again click calls press, each panel's mount
    // effect calls mounted (true = focus its button), and an effect on the
    // directory's loading/failed calls settled. Children's mount effects run
    // before the page's, so `mounted` comes before `settled` in one render.
    const home = { region: 'sandiego-tijuana', view: 'home' } as const;
    const results = { region: 'sandiego-tijuana', view: 'results' } as const;
    const other = { region: 'elpaso-juarez', view: 'results' } as const;
    const loadingNow = { loading: true, failed: false };
    const failedNow = { loading: false, failed: true };
    const loadedNow = { loading: false, failed: false };

    // `mounted` is told whether focus is free (document.activeElement is null
    // or <body>). After Try again is pressed, the button is removed and focus
    // falls to <body>, so `true` is what the page passes unless the person has
    // clicked somewhere else since.
    const f = retryFocusTracker();
    f.settled(loadingNow);
    check('directory retry focus, first load fails: focus left alone', !f.mounted(home, true));
    f.settled(failedNow);
    f.press(home);
    f.settled(loadingNow);
    check('directory retry focus, Try again fails again: focus moves to the new Try again', f.mounted(home, true));
    f.settled(failedNow);
    // The reviewer's steps: after that, a search (or a specialty tile) mounts the results panel.
    check('directory retry focus, searched after a failed retry: focus left alone', !f.mounted(results, true));
    check('directory retry focus, back home after that: focus left alone', !f.mounted(home, true));

    // A retry that loads, then another city that fails with nothing cached.
    const g = retryFocusTracker();
    g.mounted(results, true);
    g.press(results);
    g.settled(loadingNow);
    g.settled(loadedNow);
    g.settled(loadingNow);
    check('directory retry focus, retry loaded, later city fails: focus left alone', !g.mounted(other, true));

    // Pressed on the home page, then searched before the retry answered.
    const h = retryFocusTracker();
    h.press(home);
    h.settled(loadingNow);
    check('directory retry focus, searched while the retry loaded: focus left alone', !h.mounted(results, true));

    // Pressed in one city, switched city before the retry answered.
    const k = retryFocusTracker();
    k.press(results);
    k.settled(loadingNow);
    check('directory retry focus, changed city while the retry loaded: focus left alone', !k.mounted(other, true));

    // Pressed on the results, then clicked into the search box (or a filter)
    // and changed the search while it loaded, still in the results view. The
    // retry fails: the results panel answers the press, but focus is in the
    // search box, so it stays there.
    const m = retryFocusTracker();
    m.press(results);
    m.settled(loadingNow);
    check('directory retry focus, changed the search on the results while the retry loaded: focus left alone', !m.mounted(results, false));
    m.settled(failedNow);
    check('directory retry focus, and the press is used up after that', !m.mounted(results, true));

    // Pressed on the home page, clicked into the search box without typing.
    const n = retryFocusTracker();
    n.press(home);
    n.settled(loadingNow);
    check('directory retry focus, clicked into the search box on home while the retry loaded: focus left alone', !n.mounted(home, false));

    // A second press after the first one was used still moves focus.
    f.press(results);
    f.settled(loadingNow);
    check('directory retry focus, a second Try again that fails: focus moves again', f.mounted(results, true));

    // What the page passes as "focus is free".
    const body = {};
    check('directory retry focus, focus free when nothing is active', focusIsFree(null, body));
    check('directory retry focus, focus free when <body> is active', focusIsFree(body, body));
    check('directory retry focus, focus not free when the search box is active', !focusIsFree({ tag: 'input' }, body));
})();

(() => {
    // The "couldn't load" words exist in both languages and are not the same text.
    const en = profileLoadFailedCopy('en');
    const es = profileLoadFailedCopy('es-MX');
    const filled = (c: typeof en) => c.title.trim() !== '' && c.body.trim() !== '' && c.retry.trim() !== '';
    check('profile load failure copy: English filled', filled(en));
    check('profile load failure copy: Spanish filled', filled(es));
    check('profile load failure copy: Spanish is not the English text', es.title !== en.title && es.retry !== en.retry);
    check('profile load failure copy: unknown language falls back to English', profileLoadFailedCopy(undefined) === en);
})();

console.log(failures ?`\n${failures} check(s) FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
