/**
 * GET /api/hotel-rates?group=<region>:<side>&checkin=YYYY-MM-DD&checkout=YYYY-MM-DD&adults=2&children=0&rooms=1
 *
 * Live prices for every hotel we can price on one side of one region (say
 * Tijuana, Mexican side), for the stay the visitor chose. Nothing is booked
 * here (docs/travel-booking.md).
 *
 * How it uses LiteAPI (the rules are in docs/travel-booking.md, "LiteAPI usage
 * rules", and scripts/hotels-selftest.ts checks them):
 *   - one upstream search per city side and stay, never per hotel or per page;
 *   - the query must be in the one canonical form `rateQuery` builds, so the
 *     edge cache keeps a single copy for everyone asking the same thing;
 *   - answers are shared at the edge for 15 minutes (and served stale for 30
 *     more while refreshing), and kept in this instance for 15 minutes with one
 *     upstream call at a time per query;
 *   - at most 4 upstream calls at once per instance and 30 requests a minute per
 *     visitor that reach the function.
 *
 * Off until NUITEE_API_KEY (server only) is set: without it every request
 * answers with no rates. Any failure answers the same way. A `sand_` key
 * returns test prices and the answer says so (`test: true`).
 *
 * Price rules: the total covers the whole stay and every room, with taxes and
 * fees the supplier lists as not included added on top, and is never below the
 * supplier's suggested selling price.
 *
 * Self-contained, like every file in api/: the hotel map, margin and cache
 * helpers are copied in api/hotel-book.ts, kept in step by the self-test.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

type Req = IncomingMessage;
type Res = ServerResponse;

const ENDPOINT = 'https://api.liteapi.travel/v3.0/hotels/rates';
/** The age sent for each child: the page only asks how many. */
export const ASSUMED_CHILD_AGE = 8;
const MAX_NIGHTS = 30;
/** Shared at the edge: one upstream search serves every visitor with the same query. */
export const RATES_CACHE = 'public, s-maxage=900, stale-while-revalidate=1800';
export const MEMO_MS = 15 * 60_000;
export const PER_VISITOR_PER_MINUTE = 30;
export const UPSTREAM_AT_ONCE = 4;

/** Percent added to the supplier's net rate. 15 put every sandbox offer at its public selling price. */
export function margin(raw = process.env.NUITEE_MARGIN_PERCENT): number {
    const n = Number(raw);
    return raw?.trim() && Number.isFinite(n) && n >= 0 && n <= 50 ? n : 15;
}

/**
 * Our hotel (public.hotels.id) → LiteAPI hotel. Matched by position and name on
 * 28 Nov 2026; a hotel not listed here shows no price and is a lead (see the doc).
 */
export const LITE_IDS: Record<string, string> = {
    'd9b5b0ee-1cb8-4472-8c5c-0261b2c7eea5': 'lp5f791', // City Express Junior by Marriott Ciudad Juárez Consulado
    '70479b0a-03ef-418b-affb-4523f11fca3e': 'lp57bf3', // Conquistador Inn
    '29b2a8c0-1fb4-4fe8-817f-54b0ad1ef141': 'lpf4b67', // Courtyard by Marriott Ciudad Juarez
    'd5109ba1-ff11-465c-835b-24892707256b': 'lpa719e', // Extended Suites Ciudad Juarez Consulado
    '738a5d15-2606-4d91-999b-aa3fdff1df56': 'lp2968e', // Fiesta Inn Ciudad Juárez
    'eaa2a765-dfb5-46ca-a552-c6d81eec7b82': 'lp4ef75', // Gamma Ciudad Juárez
    'bba2ef36-ba55-4d85-9a45-d2c06e26f26e': 'lp42146', // Holiday Inn Express & Suites
    '530a1748-5f3e-412b-ab32-9547df29fc8b': 'lp2252a', // Hotel Lucerna Ciudad Juárez
    'de5495d7-cb88-4f83-ac32-d6dd25590af8': 'lp66782', // Hotel María Bonita Consulado Americano
    '394acee9-5621-47d3-af19-09f785795b88': 'lp409af', // Hotel Mesaluna Ciudad Juárez
    '55415e8d-088e-48f1-881f-98b0ae99791f': 'lp42e57', // iStay Hotel Ciudad Juárez
    '62fcaac0-9ef4-4000-be20-16ac6b12eefd': 'lp31c15', // Microtel Inn & Suites by Wyndham
    'c39e2851-4f70-4405-b03e-bd0a18241ebf': 'lpc5cb3', // Aloft by Marriott El Paso Downtown
    '7a2099d5-93a0-4114-9c8a-ac6b3522ed6d': 'lp31324', // Americas Hotel El Paso Medical Center
    '45d400cc-6cb7-4ceb-a519-c90815df931c': 'lpca1bd', // Courtyard by Marriott El Paso Downtown/Convention Center
    '05933f10-5fcd-4673-8ef4-f023b7935047': 'lp1bb8d', // Embassy Suites by Hilton El Paso
    '7020bc20-6357-40d4-941c-5b919734fce0': 'lp3d1ca', // Hilton Garden Inn El Paso / University
    'cd4634e5-13ed-462e-8937-9fdb9d60a6c5': 'lp5169a', // Hotel Indigo El Paso Downtown by IHG
    'a4d1e0b7-abc7-4da2-a7df-1af199c25c68': 'lp1bff8', // Hotel Paso Del Norte, Autograph Collection
    '088fb0c5-371f-4e50-8cd2-f16db39c2eca': 'lp899d2', // The Gardner
    'd72efbd2-d2ed-4ead-ada5-90449f5b4a8f': 'lp52704', // City Express by Marriott Tijuana Río
    'e752e2e5-6fd9-4a2f-b5bb-a2e2bd07cbcc': 'lp1c7ea', // Grand Hotel Tijuana
    'e1d92ebc-5d58-4985-93d1-d81195da950c': 'lp1e845', // Holiday Inn
    '55a35f05-ee55-4469-ab9b-e65f18118da7': 'lp658281e7', // Hotel Caesars
    '79d36ca8-7b2b-41d1-a426-65e406c1c452': 'lp1cb16', // Hotel Lucerna Tijuana
    '7cbfb3d2-8e60-4742-967b-114e94d83e39': 'lp31a65', // Hotel Pueblo Amigo Plaza Casino Tijuana
    '554e6493-2af1-4c4d-b50b-9dc3346ec6db': 'lp32d3a', // Hotel Real del Río
    '643a637b-f773-4be0-bdf7-cf89b7187f1e': 'lp6f6d5', // Hotel Ticuán
    '24d1397d-7b56-4bd5-9e4a-bd87dc31817a': 'lp1bef2', // Real Inn Tijuana
    'f021572b-6e29-4400-9fab-317829151c1f': 'lp1c5e2', // Tijuana Marriott Hotel
    '8fa47a6f-0120-4652-b7c4-011b20307edf': 'lp76b30', // Hyatt Place Tijuana
    'ddfc3870-b353-4d77-bdfa-83b22b598bd6': 'lp3bc84', // Wyndham Garden Tijuana (LiteAPI: Hotel Palacio Azteca Tijuana, Trademark by Wyndham)
    '5e5f999b-3d27-48f9-b613-98499a7f6a27': 'lp1fb5a7', // Ayres Hotel San Diego South - Chula Vista
    'a059cc8c-d717-4451-955b-d0dc17979631': 'lp307f9', // Best Western Americana Inn
    '0acb3be7-2131-481d-b524-c5a636064a22': 'lp1f2bdb', // Hampton Inn Chula Vista Eastlake
    '9ddd6fcb-fd70-47fa-ba82-050d8dee51ad': 'lp3aed1', // Hercor Hotel
    '4e831618-1c68-4183-8051-77d405e7604e': 'lp4130e', // Holiday Inn Express & Suites San Diego Otay Mesa by IHG
    '9b9ff1a0-d9f7-4203-86fb-07856dd573e5': 'lp1f9ad', // La Quinta Inn by Wyndham San Diego Chula Vista
    'f768bbeb-d8f9-40ff-b6f5-308d09bb24bb': 'lpb1a1d', // Residence Inn by Marriott San Diego Chula Vista
    '5f35427d-9e50-4021-8c2b-a5b88d6ae83f': 'lp3fc55', // Studio 6 Suites San Ysidro, CA – San Diego South Bay
};

/** Our hotels by region and side: what one search asks for. */
export const HOTEL_GROUPS: Record<string, string[]> = {
    'elpaso-juarez:mx': [
        '29b2a8c0-1fb4-4fe8-817f-54b0ad1ef141',
        '394acee9-5621-47d3-af19-09f785795b88',
        '530a1748-5f3e-412b-ab32-9547df29fc8b',
        '55415e8d-088e-48f1-881f-98b0ae99791f',
        '62fcaac0-9ef4-4000-be20-16ac6b12eefd',
        '70479b0a-03ef-418b-affb-4523f11fca3e',
        '738a5d15-2606-4d91-999b-aa3fdff1df56',
        'bba2ef36-ba55-4d85-9a45-d2c06e26f26e',
        'd5109ba1-ff11-465c-835b-24892707256b',
        'd9b5b0ee-1cb8-4472-8c5c-0261b2c7eea5',
        'de5495d7-cb88-4f83-ac32-d6dd25590af8',
        'eaa2a765-dfb5-46ca-a552-c6d81eec7b82',
    ],
    'elpaso-juarez:us': [
        '05933f10-5fcd-4673-8ef4-f023b7935047',
        '088fb0c5-371f-4e50-8cd2-f16db39c2eca',
        '45d400cc-6cb7-4ceb-a519-c90815df931c',
        '7020bc20-6357-40d4-941c-5b919734fce0',
        '7a2099d5-93a0-4114-9c8a-ac6b3522ed6d',
        'a4d1e0b7-abc7-4da2-a7df-1af199c25c68',
        'c39e2851-4f70-4405-b03e-bd0a18241ebf',
        'cd4634e5-13ed-462e-8937-9fdb9d60a6c5',
    ],
    'sandiego-tijuana:mx': [
        '24d1397d-7b56-4bd5-9e4a-bd87dc31817a',
        '554e6493-2af1-4c4d-b50b-9dc3346ec6db',
        '55a35f05-ee55-4469-ab9b-e65f18118da7',
        '643a637b-f773-4be0-bdf7-cf89b7187f1e',
        '79d36ca8-7b2b-41d1-a426-65e406c1c452',
        '7cbfb3d2-8e60-4742-967b-114e94d83e39',
        'd72efbd2-d2ed-4ead-ada5-90449f5b4a8f',
        'e1d92ebc-5d58-4985-93d1-d81195da950c',
        'e752e2e5-6fd9-4a2f-b5bb-a2e2bd07cbcc',
        'f021572b-6e29-4400-9fab-317829151c1f',
        '8fa47a6f-0120-4652-b7c4-011b20307edf',
        'ddfc3870-b353-4d77-bdfa-83b22b598bd6',
    ],
    'sandiego-tijuana:us': [
        '0acb3be7-2131-481d-b524-c5a636064a22',
        '4e831618-1c68-4183-8051-77d405e7604e',
        '5e5f999b-3d27-48f9-b613-98499a7f6a27',
        '5f35427d-9e50-4021-8c2b-a5b88d6ae83f',
        '9b9ff1a0-d9f7-4203-86fb-07856dd573e5',
        '9ddd6fcb-fd70-47fa-ba82-050d8dee51ad',
        'a059cc8c-d717-4451-955b-d0dc17979631',
        'f768bbeb-d8f9-40ff-b6f5-308d09bb24bb',
    ],
};

export interface RateQuery { group: string; ids: string[]; checkin: string; checkout: string; nights: number; adults: number; children: number; rooms: number }
export interface HotelRate {
    /** Whole stay, all rooms, taxes included, USD. */
    total: number;
    nightly: number;
    refundable: boolean;
    breakfast: boolean;
}

/** The one form a rates query may take. The page builds the same string (src/utils/hotelRates.ts). */
export function rateQuery(q: { group: string; checkin: string; checkout: string; adults: number; children: number; rooms: number }): string {
    return new URLSearchParams({
        group: q.group, checkin: q.checkin, checkout: q.checkout,
        adults: String(q.adults), children: String(q.children), rooms: String(q.rooms),
    }).toString();
}

const isDay = (d: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    const t = new Date(`${d}T00:00:00Z`);
    return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
};
const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5);
const int = (v: string | null, lo: number, hi: number) => {
    const n = v !== null && /^\d{1,2}$/.test(v) ? Number(v) : NaN;
    return n >= lo && n <= hi ? n : null;
};

/** The query, or null when anything is off or it is not in canonical form. `today` is UTC; yesterday is allowed. */
export function readQuery(search: string, today = new Date().toISOString().slice(0, 10)): RateQuery | null {
    const params = new URLSearchParams(search);
    const group = params.get('group') ?? '';
    const checkin = params.get('checkin') ?? '';
    const checkout = params.get('checkout') ?? '';
    const adults = int(params.get('adults'), 1, 12);
    const children = int(params.get('children'), 0, 8);
    const rooms = int(params.get('rooms'), 1, 6);
    if (!Object.hasOwn(HOTEL_GROUPS, group) || adults === null || children === null || rooms === null || rooms > adults) return null;
    if (!isDay(checkin) || !isDay(checkout)) return null;
    const nights = days(checkin, checkout);
    const ahead = days(today, checkin);
    if (nights < 1 || nights > MAX_NIGHTS || ahead < -1 || ahead > 365) return null;
    const q = { group, ids: HOTEL_GROUPS[group], checkin, checkout, nights, adults, children, rooms };
    return rateQuery(q) === search ? q : null;
}

/** One entry per room, adults and children dealt out in turn. */
export function occupancies(adults: number, children: number, rooms: number): { adults: number; children?: number[] }[] {
    return Array.from({ length: rooms }, (_, room) => {
        const share = (n: number) => Math.floor(n / rooms) + (room < n % rooms ? 1 : 0);
        const kids = share(children);
        return { adults: share(adults), ...(kids ? { children: Array<number>(kids).fill(ASSUMED_CHILD_AGE) } : {}) };
    });
}

export function upstreamBody(q: RateQuery) {
    return {
        hotelIds: q.ids.map((id) => LITE_IDS[id]),
        checkin: q.checkin,
        checkout: q.checkout,
        occupancies: occupancies(q.adults, q.children, q.rooms),
        currency: 'USD',
        guestNationality: 'US',
        maxRatesPerHotel: 1,
        timeout: 8,
        margin: margin(),
    };
}

interface Money { amount?: number; currency?: string }
interface LiteRate {
    boardType?: string;
    retailRate?: { taxesAndFees?: (Money & { included?: boolean })[] | null };
    cancellationPolicies?: { refundableTag?: string };
}
interface LiteOffer { offerRetailRate?: Money; suggestedSellingPrice?: Money; rates?: LiteRate[] }

const usd = (m?: Money) => (m && m.currency === 'USD' && typeof m.amount === 'number' && m.amount > 0 ? m.amount : null);
const cents = (n: number) => Math.round(n * 100) / 100;

/** What a guest would pay for this offer, or null when it cannot be told for sure. */
function offerPrice(offer: LiteOffer): number | null {
    const retail = usd(offer.offerRetailRate);
    if (retail === null || !offer.rates?.length) return null;
    let extra = 0;
    for (const rate of offer.rates) {
        for (const fee of rate.retailRate?.taxesAndFees ?? []) {
            if (fee.included !== false) continue;
            if (fee.currency !== 'USD' || typeof fee.amount !== 'number') return null; // no total we could stand behind
            extra += fee.amount;
        }
    }
    return cents(Math.max(retail, usd(offer.suggestedSellingPrice) ?? 0) + extra);
}

/** The cheapest offer per hotel, keyed by our hotel id. */
export function pickRates(body: unknown, q: Pick<RateQuery, 'ids' | 'nights'>): Record<string, HotelRate> {
    const data = (body as { data?: unknown } | null)?.data;
    const out: Record<string, HotelRate> = {};
    if (!Array.isArray(data)) return out;
    const ours = new Map(q.ids.map((id) => [LITE_IDS[id], id]));
    for (const hotel of data as { hotelId?: string; roomTypes?: LiteOffer[] }[]) {
        const id = hotel?.hotelId ? ours.get(hotel.hotelId) : undefined;
        if (!id) continue;
        for (const offer of hotel.roomTypes ?? []) {
            const total = offerPrice(offer);
            if (total === null || (out[id] && out[id].total <= total)) continue;
            const rates = offer.rates ?? [];
            out[id] = {
                total,
                nightly: cents(total / q.nights),
                refundable: rates.every((r) => r.cancellationPolicies?.refundableTag === 'RFN'),
                breakfast: rates.every((r) => Boolean(r.boardType) && r.boardType !== 'RO'),
            };
        }
    }
    return out;
}

// ── Usage guards (copied in api/hotel-book.ts) ──────────────────────────────

/** Answers kept for `ttlMs`, at most `max` of them; callers asking the same thing share one upstream call. Failures are not kept. */
export function memo<T>(ttlMs: number, max: number, now = () => Date.now()) {
    const store = new Map<string, { at: number; value: Promise<T> }>();
    return (key: string, load: () => Promise<T>): Promise<T> => {
        const hit = store.get(key);
        if (hit && now() - hit.at < ttlMs) return hit.value;
        const value = load();
        const entry = { at: now(), value };
        store.delete(key);
        store.set(key, entry);
        value.catch(() => { if (store.get(key) === entry) store.delete(key); });
        while (store.size > max) store.delete(store.keys().next().value as string);
        return value;
    };
}

/** At most `perMinute` requests a minute from one visitor. */
export function limiter(perMinute: number, now = () => Date.now()) {
    const seen = new Map<string, number[]>();
    return (who: string): boolean => {
        const t = now();
        const recent = (seen.get(who) ?? []).filter((at) => t - at < 60_000);
        const ok = recent.length < perMinute;
        if (ok) recent.push(t);
        if (seen.size > 5000) seen.clear();
        seen.set(who, recent);
        return ok;
    };
}

/** At most `max` jobs running at once; the rest wait their turn. */
export function gate(max: number) {
    let active = 0;
    const waiting: (() => void)[] = [];
    return async <T>(job: () => Promise<T>): Promise<T> => {
        if (active >= max) await new Promise<void>((go) => waiting.push(go));
        active++;
        try { return await job(); } finally { active--; waiting.shift()?.(); }
    };
}

export const visitorOf = (req: IncomingMessage) =>
    String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';

const remember = memo<Record<string, HotelRate>>(MEMO_MS, 300);
const allow = limiter(PER_VISITOR_PER_MINUTE);
const upstream = gate(UPSTREAM_AT_ONCE);

function send(res: Res, status: number, body: unknown, cache: string) {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', cache);
    res.end(JSON.stringify(body));
}

export default async function handler(req: Req, res: Res) {
    if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'method_not_allowed' }, 'no-store');
    const q = readQuery(new URL(req.url ?? '/', 'http://local').search.slice(1));
    if (!q) return send(res, 400, { ok: false, error: 'invalid_query' }, 'public, s-maxage=3600');
    const key = process.env.NUITEE_API_KEY?.trim();
    const none = { ok: true, test: false, nights: q.nights, rates: {} };
    if (!key) return send(res, 200, none, 'public, s-maxage=300');
    if (!allow(visitorOf(req))) return send(res, 429, { ok: false, error: 'slow_down' }, 'no-store');
    try {
        const rates = await remember(rateQuery(q), () => upstream(async () => {
            const started = Date.now();
            const r = await fetch(ENDPOINT, {
                method: 'POST',
                headers: { 'X-API-Key': key, 'Content-Type': 'application/json' },
                body: JSON.stringify(upstreamBody(q)),
                signal: AbortSignal.timeout(9500),
            });
            // One line per upstream search, so the usage can be counted in the logs. No visitor data.
            console.info('[hotel-rates] upstream', rateQuery(q), q.ids.length, r.status, Date.now() - started);
            if (!r.ok) throw new Error(`upstream ${r.status}`);
            return pickRates(await r.json(), q);
        }));
        return send(res, 200, { ok: true, test: key.startsWith('sand_'), nights: q.nights, rates }, RATES_CACHE);
    } catch (e) {
        console.warn('[hotel-rates] failed', e instanceof Error ? e.message : 'error');
        return send(res, 200, none, 'public, s-maxage=60');
    }
}
