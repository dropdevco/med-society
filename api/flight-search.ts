/**
 * GET /api/flight-search?from=LAX&to=SAN&depart=2026-12-15[&return=2026-12-20]&adults=1&children=0&infants=0
 *
 * Live fares for one trip from LiteAPI (Nuitee). Prices are for everyone
 * travelling, taxes included.
 *
 * Off unless BOTH FLIGHT_SEARCH=on and NUITEE_API_KEY are set: the hotel key
 * alone must not start showing flight fares (docs/travel-booking.md).
 *
 * LiteAPI usage follows docs/travel-booking.md ("LiteAPI usage rules"): one
 * search per trip and travellers, in the one canonical form, shared at the edge
 * and in this instance for 4 minutes (an offer lives 10); 12 searches a minute
 * per visitor; 3 upstream calls at once. Only airports, dates and passenger
 * counts are sent.
 *
 * Self-contained, like every file in api/.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

type Req = IncomingMessage;
type Res = ServerResponse;

const API = 'https://api.liteapi.travel/v3.0';
/** The only places we send patients to. */
const DESTINATIONS = new Set(['SAN', 'TIJ', 'ELP', 'CJS']);
const MAX_SEATS = 9;
/** Airlines publish fares about 11 months ahead. */
const MAX_AHEAD = 330;
const MAX_JOURNEYS = 30;
const MAX_NONSTOP_EXTRA = 10;
const MAX_FARES = 4;
/** No stale-while-revalidate: an old answer would hold offers that have expired. */
export const SEARCH_CACHE = 'public, s-maxage=240';
export const config = { maxDuration: 30 };

/** Percent added to the fare. Unset = 0: the airline price, plus whatever LiteAPI itself charges. */
export function margin(raw = process.env.NUITEE_FLIGHT_MARGIN_PERCENT): number {
    const n = Number(raw);
    return raw?.trim() && Number.isFinite(n) && n >= 0 && n <= 50 ? n : 0;
}

export interface Trip { from: string; to: string; depart: string; ret: string; adults: number; children: number; infants: number }
export interface Segment { from: string; to: string; depart: string; arrive: string; airline: string; airlineName: string; logo: string; flight: string }
export interface Leg { minutes: number; segments: Segment[] }
export interface Fare {
    offerId: string;
    family: string;
    total: number;
    carryOn: boolean;
    checked: boolean;
    /** Cheapest way to add a bag that is not included, when the airline sells it here. */
    addCarryOn: number | null;
    addChecked: number | null;
    refundable: boolean;
    changeable: boolean;
    expires: string;
}
export interface Journey { key: string; legs: Leg[]; fares: Fare[] }

const isDay = (d: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    const t = new Date(`${d}T00:00:00Z`);
    return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
};
const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5);
const int = (v: string | null, lo: number, hi: number) => {
    const n = v !== null && /^\d$/.test(v) ? Number(v) : NaN;
    return n >= lo && n <= hi ? n : null;
};

/** The one form a search may take. The page builds the same string (src/utils/flightSearch.ts). */
export function flightQuery(t: Trip): string {
    return new URLSearchParams({
        from: t.from, to: t.to, depart: t.depart, ...(t.ret ? { return: t.ret } : {}),
        adults: String(t.adults), children: String(t.children), infants: String(t.infants),
    }).toString();
}

/** The trip asked for, or null. `today` is UTC; yesterday is allowed for visitors behind it. */
export function readTrip(search: string, today = new Date().toISOString().slice(0, 10)): Trip | null {
    const p = new URLSearchParams(search);
    const from = p.get('from') ?? '';
    const to = p.get('to') ?? '';
    const depart = p.get('depart') ?? '';
    const ret = p.get('return') ?? '';
    const adults = int(p.get('adults'), 1, MAX_SEATS);
    const children = int(p.get('children'), 0, MAX_SEATS);
    const infants = int(p.get('infants'), 0, MAX_SEATS);
    if (!/^[A-Z]{3}$/.test(from) || !DESTINATIONS.has(to) || from === to) return null;
    if (adults === null || children === null || infants === null || adults + children > MAX_SEATS || infants > adults) return null;
    if (!isDay(depart)) return null;
    const ahead = days(today, depart);
    if (ahead < -1 || ahead > MAX_AHEAD) return null;
    if (ret && (!isDay(ret) || ret <= depart || days(today, ret) > MAX_AHEAD)) return null;
    const trip = { from, to, depart, ret, adults, children, infants };
    return flightQuery(trip) === search ? trip : null;
}

export function upstreamBody(t: Trip, percent = margin()) {
    return {
        legs: [
            { origin: t.from, destination: t.to, date: t.depart, ...(t.ret ? { direction: 'OUTBOUND' } : {}) },
            ...(t.ret ? [{ origin: t.to, destination: t.from, date: t.ret, direction: 'INBOUND' }] : []),
        ],
        adults: t.adults,
        ...(t.children ? { children: t.children } : {}),
        ...(t.infants ? { infants: t.infants } : {}),
        currency: 'USD',
        country: 'US',
        margin: { rateSearch: percent },
    };
}

interface LiteBag { bagType?: string; pricing?: { display?: { amount?: number; currency?: string } } }
interface LiteOffer {
    offerId?: string;
    expiration?: string;
    pricing?: { display?: { total?: number; currency?: string } };
    baggage?: { hasCarryOnBag?: boolean; hasCheckedBag?: boolean; paid?: LiteBag[] | null };
    fare?: { family?: string };
    terms?: { refundable?: boolean; changeable?: boolean };
}
interface LiteSegment {
    originCode?: string;
    destinationCode?: string;
    departureTime?: string;
    arrivalTime?: string;
    direction?: string;
    duration?: { minutes?: number };
    carrier?: { marketingCode?: string; marketingName?: string; marketingLogo?: string };
    flight?: { marketingNumber?: string };
}
interface LiteJourney {
    journeyKey?: string;
    segments?: LiteSegment[];
    offers?: LiteOffer[];
    cheapestOffer?: LiteOffer;
    legDurations?: { direction?: string; duration?: { minutes?: number } }[];
}

const cents = (n: number) => Math.round(n * 100) / 100;
/** Only the supplier's own image host: nothing else it sends is put in an <img>. */
const logo = (url?: string) => (url?.startsWith('https://assets.nuitee.flights/') ? url : '');

function addPrice(bags: LiteBag[], type: string): number | null {
    const prices = bags.filter((b) => b.bagType === type && b.pricing?.display?.currency === 'USD')
        .map((b) => Number(b.pricing?.display?.amount)).filter((n) => n > 0);
    return prices.length ? cents(Math.min(...prices)) : null;
}

/** The ways of buying one journey, cheapest first, one per distinct set of conditions. */
export function pickFares(offers: LiteOffer[]): Fare[] {
    const out: Fare[] = [];
    for (const o of offers) {
        const price = o.pricing?.display;
        if (!o.offerId || price?.currency !== 'USD' || !(Number(price.total) > 0)) continue;
        const bags = o.baggage?.paid ?? [];
        const carryOn = Boolean(o.baggage?.hasCarryOnBag);
        const checked = Boolean(o.baggage?.hasCheckedBag);
        out.push({
            offerId: o.offerId,
            family: String(o.fare?.family ?? '').slice(0, 60),
            total: cents(Number(price.total)),
            carryOn,
            checked,
            addCarryOn: carryOn ? null : addPrice(bags, 'cabin'),
            addChecked: checked ? null : addPrice(bags, 'checked'),
            refundable: Boolean(o.terms?.refundable),
            changeable: Boolean(o.terms?.changeable),
            expires: o.expiration ?? '',
        });
    }
    const cheapest = new Map<string, Fare>();
    for (const f of out.sort((a, b) => a.total - b.total)) {
        const same = `${f.family}|${f.carryOn}|${f.checked}|${f.refundable}|${f.changeable}`;
        if (!cheapest.has(same)) cheapest.set(same, f);
    }
    return [...cheapest.values()].slice(0, MAX_FARES);
}

function leg(j: LiteJourney, direction: 'OUTBOUND' | 'INBOUND'): Leg | null {
    const parts = (j.segments ?? []).filter((s) => (s.direction ?? 'OUTBOUND') === direction);
    if (!parts.length || parts.some((s) => !s.originCode || !s.destinationCode || !s.departureTime || !s.arrivalTime)) return null;
    const total = j.legDurations?.find((d) => d.direction === direction)?.duration?.minutes
        ?? parts.reduce((sum, s) => sum + (s.duration?.minutes ?? 0), 0);
    return {
        minutes: total,
        segments: parts.map((s) => ({
            from: s.originCode as string,
            to: s.destinationCode as string,
            // Local airport times, no zone: shown as they are.
            depart: s.departureTime as string,
            arrive: s.arrivalTime as string,
            airline: s.carrier?.marketingCode ?? '',
            airlineName: s.carrier?.marketingName ?? s.carrier?.marketingCode ?? '',
            logo: logo(s.carrier?.marketingLogo),
            flight: `${s.carrier?.marketingCode ?? ''}${s.flight?.marketingNumber ?? ''}`,
        })),
    };
}

/**
 * The journeys worth showing: the cheapest ones, plus the cheapest nonstops when
 * those did not make it. A search for one airport can return a neighbour (SAN
 * also gives Carlsbad), so anything not landing where asked is left out.
 */
export function pickJourneys(body: unknown, trip: Trip): Journey[] {
    const data = (body as { data?: { journeys?: LiteJourney[] }[] } | null)?.data;
    const all: Journey[] = [];
    for (const j of (Array.isArray(data) ? data[0]?.journeys : []) ?? []) {
        const out = leg(j, 'OUTBOUND');
        const back = trip.ret ? leg(j, 'INBOUND') : null;
        if (!out || out.segments[out.segments.length - 1].to !== trip.to) continue;
        if (trip.ret && (!back || back.segments[0].from !== trip.to)) continue;
        const fares = pickFares(j.offers?.length ? j.offers : j.cheapestOffer ? [j.cheapestOffer] : []);
        if (!fares.length || !j.journeyKey) continue;
        all.push({ key: j.journeyKey, legs: back ? [out, back] : [out], fares });
    }
    all.sort((a, b) => a.fares[0].total - b.fares[0].total);
    const shown = all.slice(0, MAX_JOURNEYS);
    const nonstop = all.slice(MAX_JOURNEYS).filter((j) => j.legs.every((l) => l.segments.length === 1)).slice(0, MAX_NONSTOP_EXTRA);
    return [...shown, ...nonstop];
}

// ── Usage guards (same as api/hotel-rates.ts) ───────────────────────────────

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

const remember = memo<Journey[]>(4 * 60_000, 100);
const allow = limiter(12);
const upstream = gate(3);

function send(res: Res, status: number, body: unknown, cache = 'no-store') {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', cache);
    res.end(JSON.stringify(body));
}

export default async function handler(req: Req, res: Res) {
    if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'method_not_allowed' });
    const key = process.env.NUITEE_API_KEY?.trim();
    if (process.env.FLIGHT_SEARCH?.trim() !== 'on' || !key) return send(res, 404, { ok: false, error: 'search_off' });
    const trip = readTrip(new URL(req.url ?? '/', 'http://local').search.slice(1));
    if (!trip) return send(res, 400, { ok: false, error: 'invalid_query' });
    if (!allow(visitorOf(req))) return send(res, 429, { ok: false, error: 'slow_down' });
    const query = flightQuery(trip);
    try {
        const journeys = await remember(query, () => upstream(async () => {
            const started = Date.now();
            const r = await fetch(`${API}/flights/rates`, {
                method: 'POST',
                headers: { 'X-API-Key': key, 'Content-Type': 'application/json' },
                body: JSON.stringify(upstreamBody(trip)),
                signal: AbortSignal.timeout(25_000),
            });
            const found = r.ok ? pickJourneys(await r.json(), trip) : null;
            console.info('[flight-search] upstream', query, found?.length ?? '-', r.status, Date.now() - started);
            if (!found) throw new Error(`upstream ${r.status}`);
            return found;
        }));
        return send(res, 200, { ok: true, journeys }, SEARCH_CACHE);
    } catch (e) {
        console.warn('[flight-search] failed', e instanceof Error ? e.name : 'error');
        return send(res, 502, { ok: false, error: 'supplier' });
    }
}
