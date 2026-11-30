/**
 * Test booking of one of our hotels through LiteAPI (Nuitee): rooms, prebook,
 * book, cancel. SANDBOX ONLY (docs/travel-booking.md).
 *
 *   GET  /api/hotel-book?hotel=<our id>&checkin&checkout&adults&children&rooms  → rooms to choose from (canonical order only)
 *   GET  /api/hotel-book?photos=<our id>                                         → the hotel's photos, shared at the edge for a day
 *   POST /api/hotel-book  {action:'prebook', hotel, offerId}                      → what the payment form needs
 *   POST /api/hotel-book  {action:'book', prebookId, transactionId, rooms, holder}
 *   POST /api/hotel-book  {action:'cancel', bookingId, cancelToken}
 *
 * It answers 404 unless BOTH are set: HOTEL_BOOKING_TEST=on and a NUITEE_API_KEY
 * that starts with `sand_`. A live key switches it off, so nothing here can ever
 * make a real booking or take real money. Nothing is stored on our side.
 *
 * Cancelling needs the token handed out when the booking was made, so knowing a
 * booking number is not enough.
 *
 * LiteAPI usage follows docs/travel-booking.md ("LiteAPI usage rules"): room
 * searches are shared at the edge for 5 minutes and in this instance for 5,
 * hotel details for a day; 20 requests a minute per visitor; 4 upstream calls
 * at once. A hotel we have no LiteAPI match for is answered without a call.
 *
 * Self-contained, like every file in api/: the hotel map, margin and the
 * usage guards are copies of api/hotel-rates.ts, kept in step by
 * scripts/hotels-selftest.ts.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

type Req = IncomingMessage & { body?: unknown };
type Res = ServerResponse;

const API = 'https://api.liteapi.travel/v3.0';
const BOOK = 'https://book.liteapi.travel/v3.0';
const ASSUMED_CHILD_AGE = 8;
const MAX_NIGHTS = 30;
const MAX_BODY = 12_000;
export const ROOMS_CACHE = 'public, s-maxage=300, stale-while-revalidate=600';
export const PHOTOS_CACHE = 'public, s-maxage=86400, stale-while-revalidate=604800';

/** Percent added to the supplier's net rate. 15 put every sandbox offer at its public selling price. */
export function margin(raw = process.env.NUITEE_MARGIN_PERCENT): number {
    const n = Number(raw);
    return raw?.trim() && Number.isFinite(n) && n >= 0 && n <= 50 ? n : 15;
}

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

export interface Stay { hotel: string; checkin: string; checkout: string; nights: number; adults: number; children: number; rooms: number }
export interface Room {
    offerId: string;
    name: string;
    board: string;
    /** The supplier's id for the physical room, when it can tell; else the name. */
    roomKey: string;
    /** Charged now, USD. */
    payNow: number;
    /** Taxes and fees the hotel collects itself, USD. */
    atHotel: number;
    total: number;
    refundable: boolean;
    /** Last moment for a free cancellation, ISO UTC, when the rate is refundable. */
    freeCancelUntil: string | null;
}
/** One physical room, with the ways of paying for it. */
export interface RoomType {
    key: string;
    name: string;
    photos: string[];
    beds: string;
    sleeps: number | null;
    options: Room[];
}
export interface Holder { firstName: string; lastName: string; email: string; phone: string }

const isDay = (d: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    const t = new Date(`${d}T00:00:00Z`);
    return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
};
const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5);
const int = (v: string | null, lo: number, hi: number, fallback: number) => {
    if (v === null) return fallback;
    const n = /^\d{1,2}$/.test(v) ? Number(v) : NaN;
    return n >= lo && n <= hi ? n : null;
};

/** The one form a rooms query may take. The booking page builds the same string. */
export function roomsQuery(q: { hotel: string; checkin: string; checkout: string; adults: number; children: number; rooms: number }): string {
    return new URLSearchParams({
        hotel: q.hotel, checkin: q.checkin, checkout: q.checkout,
        adults: String(q.adults), children: String(q.children), rooms: String(q.rooms),
    }).toString();
}

const HOTEL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function readStay(search: string, today = new Date().toISOString().slice(0, 10)): Stay | null {
    const params = new URLSearchParams(search);
    const hotel = params.get('hotel') ?? '';
    const checkin = params.get('checkin') ?? '';
    const checkout = params.get('checkout') ?? '';
    const adults = int(params.get('adults'), 1, 12, -1);
    const children = int(params.get('children'), 0, 8, -1);
    const rooms = int(params.get('rooms'), 1, 6, -1);
    if (!HOTEL_ID.test(hotel) || adults === null || children === null || rooms === null || adults < 0 || children < 0 || rooms < 0 || rooms > adults) return null;
    if (!isDay(checkin) || !isDay(checkout)) return null;
    const nights = days(checkin, checkout);
    const ahead = days(today, checkin);
    if (nights < 1 || nights > MAX_NIGHTS || ahead < -1 || ahead > 365) return null;
    const stay = { hotel, checkin, checkout, nights, adults, children, rooms };
    return roomsQuery(stay) === search ? stay : null;
}

export function occupancies(adults: number, children: number, rooms: number): { adults: number; children?: number[] }[] {
    return Array.from({ length: rooms }, (_, room) => {
        const share = (n: number) => Math.floor(n / rooms) + (room < n % rooms ? 1 : 0);
        const kids = share(children);
        return { adults: share(adults), ...(kids ? { children: Array<number>(kids).fill(ASSUMED_CHILD_AGE) } : {}) };
    });
}

const ID = /^[A-Za-z0-9_-]{4,80}$/;
const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : null);

export function readHolder(v: unknown): Holder | null {
    const h = (v ?? {}) as Record<string, unknown>;
    const firstName = text(h.firstName, 60);
    const lastName = text(h.lastName, 60);
    const email = text(h.email, 120);
    const phone = text(h.phone, 30)?.replace(/[\s().-]/g, '');
    if (!firstName || !lastName || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !phone || !/^\+?\d{7,15}$/.test(phone)) return null;
    return { firstName, lastName, email, phone };
}

interface Money { amount?: number; currency?: string }
interface LiteRate {
    name?: string;
    boardName?: string;
    mappedRoomId?: number;
    retailRate?: { taxesAndFees?: (Money & { included?: boolean })[] | null };
    cancellationPolicies?: { refundableTag?: string; cancelPolicyInfos?: { cancelTime?: string }[] | null };
}
interface LiteOffer { offerId?: string; offerRetailRate?: Money; suggestedSellingPrice?: Money; rates?: LiteRate[] }

const cents = (n: number) => Math.round(n * 100) / 100;

/** Fees the hotel collects itself, or null when one is not in USD. */
function feesAtHotel(rates: LiteRate[]): number | null {
    let sum = 0;
    for (const rate of rates) {
        for (const fee of rate.retailRate?.taxesAndFees ?? []) {
            if (fee.included !== false) continue;
            if (fee.currency !== 'USD' || typeof fee.amount !== 'number') return null;
            sum += fee.amount;
        }
    }
    return cents(sum);
}

/** The earliest free-cancellation limit across rooms ("2026-12-27 17:59:00", GMT). */
export function freeUntil(rates: LiteRate[]): string | null {
    if (!rates.length || !rates.every((r) => r.cancellationPolicies?.refundableTag === 'RFN')) return null;
    const times = rates.flatMap((r) => r.cancellationPolicies?.cancelPolicyInfos?.[0]?.cancelTime ?? [])
        .map((t) => Date.parse(`${t.replace(' ', 'T')}Z`))
        .filter((t) => !Number.isNaN(t));
    return times.length === rates.length ? new Date(Math.min(...times)).toISOString() : null;
}

/**
 * Offers we can sell: what is charged is the supplier's retail price, so one
 * priced under the public selling price (beyond rounding) is left out.
 */
export function pickRooms(body: unknown): Room[] {
    const data = (body as { data?: { roomTypes?: LiteOffer[] }[] } | null)?.data;
    const out: Room[] = [];
    for (const offer of (Array.isArray(data) ? data[0]?.roomTypes : []) ?? []) {
        const rates = offer.rates ?? [];
        const retail = offer.offerRetailRate;
        if (!offer.offerId || !rates.length || retail?.currency !== 'USD' || typeof retail.amount !== 'number') continue;
        const floor = offer.suggestedSellingPrice?.currency === 'USD' ? offer.suggestedSellingPrice.amount ?? 0 : 0;
        const atHotel = feesAtHotel(rates);
        if (atHotel === null || retail.amount < floor - 1) continue;
        const until = freeUntil(rates);
        out.push({
            offerId: offer.offerId,
            name: rates[0].name ?? '',
            board: rates[0].boardName ?? '',
            roomKey: String(rates[0].mappedRoomId ?? rates[0].name ?? ''),
            payNow: cents(retail.amount),
            atHotel,
            total: cents(retail.amount + atHotel),
            refundable: until !== null,
            freeCancelUntil: until,
        });
    }
    // Suppliers repeat the same thing at slightly different prices: keep the cheapest of each.
    const cheapest = new Map<string, Room>();
    for (const room of out.sort((a, b) => a.total - b.total)) {
        const same = `${room.roomKey}|${room.board}|${room.refundable}`;
        if (!cheapest.has(same)) cheapest.set(same, room);
    }
    return [...cheapest.values()];
}

interface RoomDetail {
    id?: number;
    maxOccupancy?: number;
    bedTypes?: { quantity?: number; bedType?: string }[] | null;
    photos?: { url?: string; mainPhoto?: boolean }[] | null;
}

/** Only the supplier's own image host: nothing else it sends is put in an <img>. */
const photoUrls = (list: { url?: string; main: boolean }[], limit: number) => [...new Set(
    [...list].sort((a, b) => Number(b.main) - Number(a.main))
        .flatMap((p) => (p.url?.startsWith('https://static.cupid.travel/') ? [p.url] : [])),
)].slice(0, limit);

/** The hotel's own photos, its main one first. */
export function hotelPhotos(hotel: unknown, limit = 30): string[] {
    const images = (hotel as { data?: { hotelImages?: { url?: string; defaultImage?: boolean }[] | null } } | null)?.data?.hotelImages ?? [];
    return photoUrls(images.map((p) => ({ url: p.url, main: Boolean(p.defaultImage) })), limit);
}

/** The offers gathered by room, cheapest room first, with what the hotel's record says about each. */
export function groupRooms(rooms: Room[], hotel: unknown, limit = 8): RoomType[] {
    const details = (hotel as { data?: { rooms?: RoomDetail[] | null } } | null)?.data?.rooms ?? [];
    const byId = new Map(details.map((d) => [String(d.id), d]));
    const groups = new Map<string, RoomType>();
    for (const room of rooms) {
        let group = groups.get(room.roomKey);
        if (!group) {
            const detail = byId.get(room.roomKey);
            group = {
                key: room.roomKey,
                name: room.name,
                photos: photoUrls((detail?.photos ?? []).map((p) => ({ url: p.url, main: Boolean(p.mainPhoto) })), 12),
                beds: (detail?.bedTypes ?? []).filter((b) => b.bedType).map((b) => `${b.quantity ?? 1} × ${b.bedType}`).join(', '),
                sleeps: detail?.maxOccupancy || null,
                options: [],
            };
            groups.set(room.roomKey, group);
        }
        group.options.push(room);
    }
    return [...groups.values()].slice(0, limit);
}

export const cancelToken = (bookingId: string, key: string) => createHmac('sha256', key).update(`cancel:${bookingId}`).digest('hex');

function tokenMatches(given: unknown, bookingId: string, key: string) {
    const want = Buffer.from(cancelToken(bookingId, key));
    const got = Buffer.from(typeof given === 'string' ? given : '');
    return got.length === want.length && timingSafeEqual(got, want);
}

/** The key, only when test booking is switched on and the key is a sandbox one. */
export function sandboxKey(env: Record<string, string | undefined> = process.env): string | null {
    const key = env.NUITEE_API_KEY?.trim();
    return env.HOTEL_BOOKING_TEST?.trim() === 'on' && key?.startsWith('sand_') ? key : null;
}

// ── Usage guards (copies of api/hotel-rates.ts) ─────────────────────────────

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

const rememberRooms = memo<Room[]>(5 * 60_000, 300);
const rememberHotel = memo<unknown>(24 * 60 * 60_000, 100);
const allow = limiter(20);
const upstream = gate(4);

function send(res: Res, status: number, body: unknown, cache = 'no-store') {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', cache);
    res.end(JSON.stringify(body));
}

async function readBody(req: Req): Promise<Record<string, unknown> | null> {
    // JSON only, so another site's plain form cannot post here.
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return null;
    try {
        if (req.body !== undefined) return typeof req.body === 'string' ? JSON.parse(req.body) : req.body as Record<string, unknown>;
        let raw = '';
        for await (const chunk of req) {
            raw += chunk;
            if (raw.length > MAX_BODY) return null;
        }
        return JSON.parse(raw);
    } catch { return null; }
}

async function lite(key: string, method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) {
    const r = await fetch(url, {
        method,
        headers: { 'X-API-Key': key, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(25_000),
    });
    const json = await r.json().catch(() => null) as { data?: Record<string, unknown>; error?: { code?: number } } | null;
    // Status and error code only: the request holds a guest's name and contact details.
    if (!r.ok || !json?.data) console.warn('[hotel-book]', method, new URL(url).pathname.split('/').slice(0, 4).join('/'), r.status, json?.error?.code ?? '');
    return { status: r.status, data: r.ok ? json?.data : undefined, code: json?.error?.code };
}

/** The hotel's record (photos, rooms, beds): it hardly changes, so one call a day per instance. */
function hotelDetails(key: string, hotel: string): Promise<unknown> {
    return rememberHotel(hotel, () => upstream(async () => {
        const r = await fetch(`${API}/data/hotel?hotelId=${LITE_IDS[hotel]}&timeout=6`, { headers: { 'X-API-Key': key }, signal: AbortSignal.timeout(7000) });
        console.info('[hotel-book] upstream details', r.status);
        if (!r.ok) throw new Error(`upstream ${r.status}`);
        return r.json();
    }));
}

export default async function handler(req: Req, res: Res) {
    const key = sandboxKey();
    if (!key) return send(res, 404, { ok: false, error: 'booking_off' });
    if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, { ok: false, error: 'method_not_allowed' });
    try {
        if (req.method === 'GET') {
            const search = new URL(req.url ?? '/', 'http://local').search.slice(1);
            const photosOf = new URLSearchParams(search).get('photos');
            if (photosOf !== null) {
                if (!HOTEL_ID.test(photosOf) || search !== new URLSearchParams({ photos: photosOf }).toString()) return send(res, 400, { ok: false, error: 'invalid_query' });
                if (!Object.hasOwn(LITE_IDS, photosOf)) return send(res, 200, { ok: true, photos: [] }, PHOTOS_CACHE);
                if (!allow(visitorOf(req))) return send(res, 429, { ok: false, error: 'slow_down' });
                return send(res, 200, { ok: true, photos: hotelPhotos(await hotelDetails(key, photosOf).catch(() => null)) }, PHOTOS_CACHE);
            }
            const stay = readStay(search);
            if (!stay) return send(res, 400, { ok: false, error: 'invalid_query' });
            // No LiteAPI match: nothing to ask. The page offers Booking.com instead.
            if (!Object.hasOwn(LITE_IDS, stay.hotel)) return send(res, 200, { ok: true, unmatched: true, nights: stay.nights, rooms: [] }, ROOMS_CACHE);
            if (!allow(visitorOf(req))) return send(res, 429, { ok: false, error: 'slow_down' });
            const details = hotelDetails(key, stay.hotel).catch(() => null);
            const rooms = await rememberRooms(roomsQuery(stay), () => upstream(async () => {
                const started = Date.now();
                const r = await fetch(`${API}/hotels/rates`, {
                    method: 'POST',
                    headers: { 'X-API-Key': key, 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        hotelIds: [LITE_IDS[stay.hotel]], checkin: stay.checkin, checkout: stay.checkout,
                        occupancies: occupancies(stay.adults, stay.children, stay.rooms),
                        currency: 'USD', guestNationality: 'US', maxRatesPerHotel: 30, timeout: 8, margin: margin(), roomMapping: true,
                    }),
                    signal: AbortSignal.timeout(9500),
                });
                console.info('[hotel-book] upstream rates', roomsQuery(stay), r.status, Date.now() - started);
                if (!r.ok) throw new Error(`upstream ${r.status}`);
                return pickRooms(await r.json());
            })).catch(() => null);
            if (!rooms) return send(res, 502, { ok: false, error: 'supplier' });
            return send(res, 200, { ok: true, nights: stay.nights, rooms: groupRooms(rooms, await details) }, ROOMS_CACHE);
        }

        const body = await readBody(req);
        if (!body) return send(res, 400, { ok: false, error: 'invalid_body' });

        if (body.action === 'prebook') {
            const hotel = String(body.hotel ?? '');
            const offerId = String(body.offerId ?? '');
            if (!Object.hasOwn(LITE_IDS, hotel) || !/^[A-Za-z0-9_+/=-]{20,8000}$/.test(offerId)) return send(res, 400, { ok: false, error: 'invalid_body' });
            const { data } = await lite(key, 'POST', `${BOOK}/rates/prebook`, { offerId, usePaymentSdk: true });
            if (!data) return send(res, 409, { ok: false, error: 'room_gone' });
            if (data.hotelId !== LITE_IDS[hotel] || data.currency !== 'USD') return send(res, 409, { ok: false, error: 'room_gone' });
            const rates = ((data.roomTypes as { rates?: LiteRate[] }[] | undefined) ?? []).flatMap((t) => t.rates ?? []);
            const atHotel = feesAtHotel(rates);
            const payNow = Number(data.price);
            if (atHotel === null || !(payNow > 0)) return send(res, 502, { ok: false, error: 'supplier' });
            const until = freeUntil(rates);
            return send(res, 200, {
                ok: true,
                prebookId: data.prebookId, transactionId: data.transactionId, secretKey: data.secretKey,
                payNow: cents(payNow), atHotel, total: cents(payNow + atHotel),
                refundable: until !== null, freeCancelUntil: until,
                changed: Boolean(data.priceDifferencePercent) || Boolean(data.cancellationChanged) || Boolean(data.boardChanged),
            });
        }

        if (body.action === 'book') {
            const prebookId = String(body.prebookId ?? '');
            const transactionId = String(body.transactionId ?? '');
            const rooms = Number(body.rooms);
            const holder = readHolder(body.holder);
            if (!ID.test(prebookId) || !ID.test(transactionId) || !Number.isInteger(rooms) || rooms < 1 || rooms > 6 || !holder) {
                return send(res, 400, { ok: false, error: 'invalid_body' });
            }
            const { data, status, code } = await lite(key, 'POST', `${BOOK}/rates/book`, {
                prebookId,
                // The same reference twice is refused, so a reload cannot book twice.
                clientReference: prebookId,
                holder,
                guests: Array.from({ length: rooms }, (_, i) => ({ occupancyNumber: i + 1, firstName: holder.firstName, lastName: holder.lastName, email: holder.email })),
                payment: { method: 'TRANSACTION_ID', transactionId },
            });
            if (!data?.bookingId) {
                const duplicate = code === 4005 || status === 409;
                return send(res, duplicate ? 409 : 502, { ok: false, error: duplicate ? 'already_sent' : 'not_booked' });
            }
            const bookingId = String(data.bookingId);
            return send(res, 200, {
                ok: true,
                bookingId,
                status: data.status,
                confirmation: data.hotelConfirmationCode ?? null,
                paid: data.price, currency: data.currency,
                cancelToken: cancelToken(bookingId, key),
            });
        }

        if (body.action === 'cancel') {
            const bookingId = String(body.bookingId ?? '');
            if (!ID.test(bookingId) || !tokenMatches(body.cancelToken, bookingId, key)) return send(res, 403, { ok: false, error: 'not_allowed' });
            const { data } = await lite(key, 'PUT', `${BOOK}/bookings/${bookingId}`);
            if (!data) return send(res, 502, { ok: false, error: 'not_cancelled' });
            return send(res, 200, { ok: true, status: data.status, refund: data.refund_amount, fee: data.cancellation_fee, currency: data.currency });
        }

        return send(res, 400, { ok: false, error: 'invalid_body' });
    } catch (e) {
        console.warn('[hotel-book] failed', e instanceof Error ? e.name : 'error');
        return send(res, 502, { ok: false, error: 'supplier' });
    }
}
