/**
 * The server's answers, asked for over HTTP the way the page will ask
 * (/api/find/:region/*, docs/server-search-plan.md section 4), and put in the
 * shape the comparison reads. `get` is either the handler in this process or a
 * deployment.
 */
import { normalizeProvider } from '../../src/utils/normalizeProvider';
import { suggest } from '../../src/utils/facets';
import { defaultFilters } from '../../src/utils/filters';
import { facetParams, findParams } from '../../src/utils/filterParams';
import type { ProviderFilters } from '../../src/types/provider';
import type { RegionId } from '../../src/utils/region';
import { roundBox, sortedCounts, SUGGEST_PREFIXES } from './reference';
import { PAGE_SIZE as PAGE } from './compare';
import type { Engine } from './types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are compared field by field
export type GetJson = (path: string) => Promise<any>;
type RawRow = Record<string, unknown>;

export function serverEngine(name: string, get: GetJson): Engine {
    const idsOf = (rows: RawRow[]) => rows.map((r) => normalizeProvider(r).id);
    return {
        name,
        async region(region: RegionId, lang) {
            const meta = await get(`/api/find/${region}/meta?ui=${lang}`);
            const { postals, ...rest } = meta.vocabulary;
            const vocabulary = { ...rest, postals: postals.map((p: { label: string; count: number }) => ({ label: p.label, count: p.count })) };
            const home = await get(`/api/find/${region}/home`);
            const suggestions = [];
            for (const q of SUGGEST_PREFIXES) {
                const { names } = await get(`/api/find/${region}/names?q=${encodeURIComponent(q)}`);
                suggestions.push({ q, items: suggest({ ...vocabulary, providers: names }, q).map((s) => `${s.kind}:${s.value}`) });
            }
            return {
                region, lang, rows: meta.rows, prior: meta.prior, bounds: roundBox(meta.bounds),
                postalCentres: postals
                    .map((p: { label: string; lat: number; lng: number }) => [p.label, { lat: p.lat, lng: p.lng }])
                    .sort((a: [string, unknown], b: [string, unknown]) => (a[0] < b[0] ? -1 : 1)),
                vocabulary,
                providerNames: meta.rows,
                suggestions,
                home: home.rows.map((r: { id: string; providers: RawRow[] }) => ({ id: r.id, ids: idsOf(r.providers) })),
            };
        },
        async search(region: RegionId, lang, c) {
            const filters: ProviderFilters = { ...defaultFilters, region, ...c.filters };
            const extras = { ui: lang, geocoded: c.geocoded ?? null, smartSpecialties: c.aiSpecialties };
            const query = findParams(filters, extras);
            const page = (offset: number, v?: string) => get(`/api/find/${region}/results?${query}&limit=${PAGE}&offset=${offset}${v ? `&v=${v}` : ''}`);
            const first = await page(0);
            const pages = [{ offset: 0, ids: idsOf(first.rows) }];
            // The next pages, one from the middle, and the last: enough to show the order is the page's all the way down.
            const wanted = new Set([PAGE, PAGE * 2, Math.floor(first.total / 2), Math.max(0, first.total - PAGE)].filter((o) => o > 0 && o < first.total));
            for (const offset of wanted) {
                const next = await page(offset, first.v);
                if (next.changed) throw new Error('the server\'s rows changed while paging');
                pages.push({ offset, ids: idsOf(next.rows) });
            }
            const facets = await get(`/api/find/${region}/facets?${facetParams(filters, extras)}`);
            return {
                case: c.name, total: first.total, ids: [], pages, sortApplied: first.sort, centre: first.centre, frame: roundBox(first.frame),
                pins: first.pins.map((p: { id: string }) => p.id),
                facets: {
                    specialty: sortedCounts(new Map(facets.specialty)), insurance: sortedCounts(new Map(facets.insurance)),
                    language: sortedCounts(new Map(facets.language)), org: sortedCounts(new Map(facets.org)),
                    verified: facets.verified, clinics: facets.clinics, withPricing: facets.withPricing,
                },
            };
        },
    };
}

/**
 * The real handler (api/agent.ts) in this process, with Supabase replaced by
 * the given rows: cut into directory_snapshot's eight parts, as production is.
 */
export async function inProcessGet(rowsOf: (region: RegionId) => RawRow[]): Promise<GetJson> {
    process.env.VITE_SUPABASE_URL = 'https://parity.invalid';
    process.env.VITE_SUPABASE_ANON_KEY = 'parity';
    const stamp = new Date().toISOString();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        if (!url.pathname.endsWith('/directory_snapshot')) return new Response('only the snapshot is stubbed', { status: 500 });
        const region = url.searchParams.get('region')!.slice(3) as RegionId;
        const asked = url.searchParams.get('part');
        const parts = Array.from({ length: 8 }, (_, part) => part).filter((part) => !asked || asked === `eq.${part}`);
        return Response.json(parts.map((part) => {
            const rows = rowsOf(region).filter((r) => parseInt(String(r.id)[0], 16) >> 1 === part);
            return { part, built_at: stamp, checked_at: stamp, row_count: rows.length, ...(asked ? { rows } : {}) };
        }));
    }) as typeof fetch;

    const { default: handler } = await import('../../api/agent');
    return async (path) => {
        const [, region, what, query] = /^\/api\/find\/([a-z-]+)\/([a-z]+)\??(.*)$/.exec(path)!;
        const res = { statusCode: 200, body: '', setHeader() { /* not read */ }, end(b?: string) { this.body = b ?? ''; } };
        const req = {
            method: 'GET', url: `/api/agent?route=find&region=${region}&what=${what}&${query}`,
            // A new visitor each time, so the per-visitor limit does not cut the run short.
            headers: { 'x-forwarded-for': `parity-${calls++}` }, socket: { remoteAddress: '127.0.0.1' },
        };
        await handler(req as never, res as never);
        if (res.statusCode !== 200) throw new Error(`${path}: ${res.statusCode} ${res.body.slice(0, 200)}`);
        return JSON.parse(res.body);
    };
}
let calls = 0;

/** A deployment, e.g. a Vercel preview (PARITY_COOKIE for a protected one). */
export function deploymentGet(origin: string): GetJson {
    const cookie = process.env.PARITY_COOKIE;
    return async (path) => {
        const r = await fetch(`${origin.replace(/\/$/, '')}${path}`, { headers: cookie ? { cookie } : {} });
        if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
        return r.json();
    };
}
