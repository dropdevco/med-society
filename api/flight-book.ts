/**
 * Test booking of a flight through LiteAPI (Nuitee): prebook, book, status,
 * cancel. SANDBOX ONLY (docs/travel-booking.md).
 *
 *   POST /api/flight-book  {action:'prebook', offerId, contact, passengers}  → what the payment form needs
 *   POST /api/flight-book  {action:'book', prebookId, transactionId}
 *   POST /api/flight-book  {action:'status', bookingId, token}
 *   POST /api/flight-book  {action:'quote', bookingId, token}                → what cancelling would refund
 *   POST /api/flight-book  {action:'cancel', bookingId, token}
 *
 * It answers 404 unless BOTH are set: FLIGHT_BOOKING_TEST=on and a
 * NUITEE_API_KEY that starts with `sand_`. A live key switches it off, so
 * nothing here can ever issue a real ticket or take real money. Nothing is
 * stored on our side; passenger details go to LiteAPI's sandbox and no further.
 * Passport details are not asked for (a real international ticket needs them).
 *
 * Status, quote and cancel need the token handed out when the booking was made.
 *
 * LiteAPI usage follows docs/travel-booking.md: prebook only on "Continue to
 * payment", 20 requests a minute per visitor.
 *
 * Self-contained, like every file in api/: the limiter is a copy of
 * api/flight-search.ts.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

type Req = IncomingMessage & { body?: unknown };
type Res = ServerResponse;

const API = 'https://api.liteapi.travel/v3.0';
const MAX_BODY = 20_000;
export const config = { maxDuration: 60 };

export interface Contact { firstName: string; lastName: string; email: string; phoneCountryCode: string; phoneNumber: string }
export interface Passenger { passengerType: 0 | 1 | 2; firstName: string; lastName: string; birthday: string; gender: 'M' | 'F' | 'X'; nationality: string }

const ID = /^[A-Za-z0-9_-]{4,80}$/;
const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : null);
/** Letters (any alphabet), spaces, apostrophes and hyphens: what an airline accepts. */
const name = (v: unknown) => {
    const t = text(v, 60);
    return t && /^[\p{L}\p{M}' .-]+$/u.test(t) ? t : null;
};

export function readContact(v: unknown): Contact | null {
    const c = (v ?? {}) as Record<string, unknown>;
    const firstName = name(c.firstName);
    const lastName = name(c.lastName);
    const email = text(c.email, 120);
    const phoneCountryCode = text(c.phoneCountryCode, 6)?.replace(/^\+/, '');
    const phoneNumber = text(c.phoneNumber, 30)?.replace(/[\s().-]/g, '');
    if (!firstName || !lastName || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
    if (!phoneCountryCode || !/^\d{1,4}$/.test(phoneCountryCode) || !phoneNumber || !/^\d{6,15}$/.test(phoneNumber)) return null;
    return { firstName, lastName, email, phoneCountryCode, phoneNumber };
}

export function readPassengers(v: unknown, today = new Date().toISOString().slice(0, 10)): Passenger[] | null {
    if (!Array.isArray(v) || v.length < 1 || v.length > 18) return null;
    const out: Passenger[] = [];
    for (const raw of v as Record<string, unknown>[]) {
        const passengerType = raw?.passengerType;
        const firstName = name(raw?.firstName);
        const lastName = name(raw?.lastName);
        const birthday = String(raw?.birthday ?? '');
        const gender = raw?.gender;
        const nationality = String(raw?.nationality ?? '');
        const born = new Date(`${birthday}T00:00:00Z`);
        if (passengerType !== 0 && passengerType !== 1 && passengerType !== 2) return null;
        if (!firstName || !lastName || (gender !== 'M' && gender !== 'F' && gender !== 'X') || !/^[A-Z]{2}$/.test(nationality)) return null;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(birthday) || Number.isNaN(born.getTime()) || born.toISOString().slice(0, 10) !== birthday || birthday > today || birthday < '1900-01-01') return null;
        // Only the fields above go on: nothing else a caller adds reaches the supplier.
        out.push({ passengerType, firstName, lastName, birthday, gender, nationality });
    }
    return out;
}

/** What the page can say about a refusal, from LiteAPI's error code. */
export function refusal(code: number | undefined): 'expired' | 'fare_changed' | 'sold_out' | 'bad_details' | 'supplier' {
    if (code === 43004 || code === 43017 || code === 43015 || code === 43019 || code === 45063) return 'expired';
    if (code === 53021) return 'fare_changed';
    if (code === 53010) return 'sold_out';
    if (code === 43002) return 'bad_details';
    return 'supplier';
}

export const bookingToken = (bookingId: string, key: string) => createHmac('sha256', key).update(`flight:${bookingId}`).digest('hex');

function tokenMatches(given: unknown, bookingId: string, key: string) {
    const want = Buffer.from(bookingToken(bookingId, key));
    const got = Buffer.from(typeof given === 'string' ? given : '');
    return got.length === want.length && timingSafeEqual(got, want);
}

/** The key, only when test booking is switched on and the key is a sandbox one. */
export function sandboxKey(env: Record<string, string | undefined> = process.env): string | null {
    const key = env.NUITEE_API_KEY?.trim();
    return env.FLIGHT_BOOKING_TEST?.trim() === 'on' && key?.startsWith('sand_') ? key : null;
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

export const visitorOf = (req: IncomingMessage) =>
    String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';

const allow = limiter(20);

function send(res: Res, status: number, body: unknown) {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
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

interface LiteBooking {
    bookingId?: string;
    bookingRef?: string;
    status?: string;
    airlineLocators?: { airlineCode?: string; airlineName?: string; airlinePnr?: string }[] | null;
    pricing?: { totalAmount?: number; currency?: string };
}

async function lite(key: string, method: 'GET' | 'POST', path: string, body?: unknown) {
    const r = await fetch(`${API}${path}`, {
        method,
        headers: { 'X-API-Key': key, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(45_000),
    });
    const json = await r.json().catch(() => null) as { data?: unknown; error?: { code?: number } } | null;
    const data = (Array.isArray(json?.data) ? json?.data[0] : json?.data) as Record<string, unknown> | undefined;
    // Path, status and error code only: the request holds passengers' names and contact details.
    console.info('[flight-book] upstream', method, path.replace(/\/[0-9a-f-]{20,}/, '/:id'), r.status, json?.error?.code ?? '');
    return { status: r.status, data: r.ok ? data : undefined, code: json?.error?.code };
}

const summary = (b: LiteBooking) => ({
    bookingId: b.bookingId,
    reference: b.bookingRef ?? '',
    status: b.status ?? '',
    airlineCodes: (b.airlineLocators ?? []).flatMap((a) => (a.airlinePnr ? [{ airline: a.airlineName || a.airlineCode || 'Airline', code: a.airlinePnr }] : [])),
    paid: b.pricing?.totalAmount ?? null,
});

export default async function handler(req: Req, res: Res) {
    const key = sandboxKey();
    if (!key) return send(res, 404, { ok: false, error: 'booking_off' });
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method_not_allowed' });
    try {
        const body = await readBody(req);
        if (!body) return send(res, 400, { ok: false, error: 'invalid_body' });
        if (!allow(visitorOf(req))) return send(res, 429, { ok: false, error: 'slow_down' });

        if (body.action === 'prebook') {
            const offerId = String(body.offerId ?? '');
            const contact = readContact(body.contact);
            const passengers = readPassengers(body.passengers);
            if (!/^[A-Za-z0-9_+/=-]{20,8000}$/.test(offerId) || !contact || !passengers) return send(res, 400, { ok: false, error: 'invalid_body' });
            const { data, code } = await lite(key, 'POST', '/flights/prebooks', { offerId, usePaymentSdk: true, contact, passengers });
            if (!data) {
                const why = refusal(code);
                return send(res, why === 'supplier' ? 502 : 409, { ok: false, error: why });
            }
            const price = Number(data.price);
            if (!(price > 0) || data.currency !== 'USD' || !data.prebookId || !data.transactionId || !data.secretKey) return send(res, 502, { ok: false, error: 'supplier' });
            return send(res, 200, { ok: true, prebookId: data.prebookId, transactionId: data.transactionId, secretKey: data.secretKey, price });
        }

        if (body.action === 'book') {
            const prebookId = String(body.prebookId ?? '');
            const transactionId = String(body.transactionId ?? '');
            if (!ID.test(prebookId) || !ID.test(transactionId)) return send(res, 400, { ok: false, error: 'invalid_body' });
            // The same prebookId twice answers with the first booking, so a reload cannot book twice.
            const { data, code } = await lite(key, 'POST', '/flights/bookings', { prebookId, payment: { method: 'TRANSACTION_ID', transactionId } });
            const booking = data?.booking as LiteBooking | undefined;
            if (!booking?.bookingId) return send(res, 502, { ok: false, error: code === 45035 || code === 45036 ? 'already_sent' : 'not_booked' });
            return send(res, 200, { ok: true, ...summary(booking), token: bookingToken(booking.bookingId, key) });
        }

        const bookingId = String(body.bookingId ?? '');
        if (!ID.test(bookingId) || !tokenMatches(body.token, bookingId, key)) return send(res, 403, { ok: false, error: 'not_allowed' });

        if (body.action === 'status') {
            const { data } = await lite(key, 'GET', `/flights/bookings/${bookingId}`);
            const booking = data?.booking as LiteBooking | undefined;
            if (!booking) return send(res, 502, { ok: false, error: 'supplier' });
            return send(res, 200, { ok: true, ...summary(booking) });
        }
        if (body.action === 'quote') {
            const { data } = await lite(key, 'GET', `/flights/bookings/${bookingId}/cancellations`);
            const money = (v: unknown) => Number((v as { display?: { amount?: number } } | undefined)?.display?.amount);
            const refund = money(data?.refund);
            const fee = money(data?.penalty);
            if (!data || !Number.isFinite(refund)) return send(res, 502, { ok: false, error: 'no_quote' });
            return send(res, 200, { ok: true, refund, fee: Number.isFinite(fee) ? fee : null, confirmed: data.confidence === 'confirmed' });
        }
        if (body.action === 'cancel') {
            const { data } = await lite(key, 'POST', `/flights/bookings/${bookingId}/cancellations`, {});
            if (!data) return send(res, 502, { ok: false, error: 'not_cancelled' });
            return send(res, 200, { ok: true, status: data.status ?? '', refund: Number(data.refund_amount) || 0, fee: Number(data.cancellation_fee) || 0 });
        }
        return send(res, 400, { ok: false, error: 'invalid_body' });
    } catch (e) {
        console.warn('[flight-book] failed', e instanceof Error ? e.name : 'error');
        return send(res, 502, { ok: false, error: 'supplier' });
    }
}
