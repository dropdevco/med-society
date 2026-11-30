/**
 * Keeps a reservation made on the site and e-mails its confirmation.
 *
 *   POST /api/booking-record  {kind:'flight'|'hotel', bookingId, token, email, lang, details}
 *     → {ok, saved, emailed}
 *
 * `token` is the one handed out when the booking was made, so only the person
 * who made it can record it. The status, reference and amount are asked from
 * the supplier, never taken from the page; `details` (what the ticket shows) is
 * cleaned to a fixed shape. Calling it again refreshes the status, e.g. after a
 * cancellation, and never sends a second e-mail.
 *
 * With an `Authorization: Bearer <Supabase access token>` header the row is tied
 * to that account. The table is migration 0061; it is written with the service
 * role and read through my_travel_bookings().
 *
 * It answers 404 unless BOOKING_RECORDS=on and a sandbox NUITEE_API_KEY are set.
 * The e-mail goes through GoHighLevel and only when BOOKING_EMAIL=on (needs
 * GHL_PIT_MEDSOCIETY with the conversations/message.write scope, and
 * GHL_LOCATION_MEDSOCIETY).
 *
 * Self-contained, like every file in api/: the token and limiter rules are
 * copies of api/flight-book.ts and api/hotel-book.ts, checked by
 * scripts/bookings-selftest.ts.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

type Req = IncomingMessage & { body?: unknown };
type Res = ServerResponse;
export type Kind = 'flight' | 'hotel';

const API = 'https://api.liteapi.travel/v3.0';
const BOOK = 'https://book.liteapi.travel/v3.0';
const GHL = 'https://services.leadconnectorhq.com';
const SITE = 'https://www.medsociety.one';
const MAX_BODY = 12_000;
export const config = { maxDuration: 60 };

/** The booking's own token, the same one api/flight-book.ts and api/hotel-book.ts hand out. */
export const manageToken = (kind: Kind, bookingId: string, key: string) =>
    createHmac('sha256', key).update(`${kind === 'flight' ? 'flight' : 'cancel'}:${bookingId}`).digest('hex');

function tokenMatches(given: unknown, kind: Kind, bookingId: string, key: string) {
    const want = Buffer.from(manageToken(kind, bookingId, key));
    const got = Buffer.from(typeof given === 'string' ? given : '');
    return got.length === want.length && timingSafeEqual(got, want);
}

export interface Leg { from: string; to: string; depart: string; arrive: string; airline: string; flight: string }
export interface Details {
    title: string;
    travellers?: number;
    legs?: Leg[];
    airlineCodes?: { airline: string; code: string }[];
    fare?: string;
    address?: string;
    city?: string;
    room?: string;
    board?: string;
    checkin?: string;
    checkout?: string;
    atHotel?: number;
    freeCancelUntil?: string;
    photo?: string;
}

/** One line of plain words: no addresses of any kind, so our e-mail cannot be used to send someone a link. */
function words(v: unknown, max: number): string | undefined {
    if (typeof v !== 'string') return undefined;
    // eslint-disable-next-line no-control-regex
    const t = v.replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
    return t && !/https?:|www\.|@|:\/\//i.test(t) ? t : undefined;
}
const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
const moment = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) && v.length <= 32 ? v : undefined);
const count = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : undefined);

export function cleanDetails(raw: unknown): Details | null {
    const d = (raw ?? {}) as Record<string, unknown>;
    const title = words(d.title, 120);
    if (!title) return null;
    const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, 12) as Record<string, unknown>[] : []);
    const legs = list(d.legs).flatMap((l) => {
        const from = words(l.from, 4), to = words(l.to, 4), depart = moment(l.depart), arrive = moment(l.arrive);
        return from && to && depart && arrive ? [{ from, to, depart, arrive, airline: words(l.airline, 60) ?? '', flight: words(l.flight, 12) ?? '' }] : [];
    });
    const airlineCodes = list(d.airlineCodes).flatMap((a) => {
        const airline = words(a.airline, 60), code = words(a.code, 12);
        return airline && code ? [{ airline, code }] : [];
    });
    const photo = typeof d.photo === 'string' && /^https:\/\/static\.cupid\.travel\/[\w./-]{1,200}$/.test(d.photo) ? d.photo : undefined;
    const out: Details = {
        title, travellers: count(d.travellers, 30), legs: legs.length ? legs : undefined, airlineCodes: airlineCodes.length ? airlineCodes : undefined,
        fare: words(d.fare, 60), address: words(d.address, 160), city: words(d.city, 60), room: words(d.room, 120), board: words(d.board, 60),
        checkin: day(d.checkin), checkout: day(d.checkout), atHotel: count(d.atHotel, 100_000), freeCancelUntil: moment(d.freeCancelUntil), photo,
    };
    return JSON.parse(JSON.stringify(out)) as Details;
}

export const readEmail = (v: unknown) => {
    const t = typeof v === 'string' ? v.trim().toLowerCase() : '';
    return t.length <= 160 && /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[a-z]{2,}$/.test(t) ? t : null;
};

export interface SupplierBooking { status: string; reference: string; total: number | null; currency: string; airlineCodes: { airline: string; code: string }[] }

/** What matters from the supplier's own record of a booking. */
export function readBooking(kind: Kind, json: unknown): SupplierBooking | null {
    const outer = (json as { data?: unknown } | null)?.data;
    const data = (Array.isArray(outer) ? outer[0] : outer) as Record<string, unknown> | undefined;
    const b = (kind === 'flight' ? data?.booking ?? data : data) as Record<string, unknown> | undefined;
    if (!b || typeof b.status !== 'string') return null;
    const pricing = b.pricing as { totalAmount?: number; currency?: string } | undefined;
    const total = Number(kind === 'flight' ? pricing?.totalAmount : b.price ?? b.totalAmount);
    const locators = (b.airlineLocators ?? []) as { airlineName?: string; airlineCode?: string; airlinePnr?: string }[];
    return {
        status: b.status.slice(0, 40),
        reference: String((kind === 'flight' ? b.bookingRef : b.hotelConfirmationCode) ?? '').slice(0, 60),
        total: Number.isFinite(total) && total > 0 ? total : null,
        currency: String(pricing?.currency ?? b.currency ?? 'USD').slice(0, 3),
        airlineCodes: locators.flatMap((a) => (a.airlinePnr ? [{ airline: a.airlineName || a.airlineCode || 'Airline', code: a.airlinePnr }] : [])),
    };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The confirmation e-mail: the same facts as the ticket on the site, in tables so mail apps keep the layout. */
export function emailFor(input: { kind: Kind; details: Details; reference: string; total: number | null; currency: string; lang: 'en' | 'es'; test: boolean }) {
    const { kind, details: d, reference, total, lang, test } = input;
    const es = lang === 'es';
    const when = (v: string) => new Intl.DateTimeFormat(es ? 'es-US' : 'en-US', { dateStyle: 'medium', ...(v.length > 10 ? { timeStyle: 'short' } : {}), timeZone: 'UTC' })
        .format(new Date(v.length > 10 ? `${v.slice(0, 16)}:00Z` : `${v}T00:00:00Z`));
    const rows: [string, string][] = [[es ? 'Número de reservación' : 'Booking number', reference]];
    for (const a of d.airlineCodes ?? []) rows.push([`${es ? 'Código' : 'Code'} ${a.airline}`, a.code]);
    for (const l of d.legs ?? []) rows.push([`${l.from} → ${l.to}`, `${when(l.depart)} · ${[l.airline, l.flight].filter(Boolean).join(' ')}`]);
    if (d.room) rows.push([es ? 'Habitación' : 'Room', d.room]);
    if (d.address) rows.push([es ? 'Dirección' : 'Address', d.address]);
    if (d.checkin) rows.push([es ? 'Llegada' : 'Check-in', when(d.checkin)]);
    if (d.checkout) rows.push([es ? 'Salida' : 'Check-out', when(d.checkout)]);
    if (d.travellers) rows.push([es ? 'Personas' : 'People', String(d.travellers)]);
    const money = (n: number) => `${new Intl.NumberFormat(es ? 'es-US' : 'en-US', { style: 'currency', currency: input.currency }).format(n)} ${input.currency}`;
    if (total !== null) rows.push([es ? 'Pagado' : 'Paid', money(total)]);
    if (d.atHotel) rows.push([es ? 'Por pagar en el hotel' : 'To pay at the hotel', money(d.atHotel)]);

    const subject = `${test ? (es ? '[PRUEBA] ' : '[TEST] ') : ''}${es ? 'Tu reservación' : 'Your reservation'}: ${d.title} (${reference})`;
    const heading = kind === 'flight' ? (es ? 'Tu vuelo' : 'Your flight') : (es ? 'Tu estancia' : 'Your stay');
    const html = `<!doctype html><html lang="${lang}"><body style="margin:0;padding:24px;background:#f3f4f2;font-family:Arial,Helvetica,sans-serif;color:#14161a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden">
<tr><td style="background:#0f6b52;color:#ffffff;padding:22px 26px"><div style="font-size:13px;letter-spacing:1px">MEDSOCIETY · ${esc(heading.toUpperCase())}</div><div style="font-size:24px;font-weight:bold;margin-top:6px">${esc(d.title)}</div></td></tr>
${test ? `<tr><td style="background:#fff4d6;padding:10px 26px;font-size:13px">${es ? 'Reservación de prueba: no se cobró dinero real y no sirve para viajar.' : 'Test booking: no real money was charged and it cannot be used to travel.'}</td></tr>` : ''}
<tr><td style="padding:18px 26px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows.map(([k, v]) => `<tr><td style="padding:7px 12px 7px 0;font-size:13px;color:#6d7178;vertical-align:top">${esc(k)}</td><td style="padding:7px 0;font-size:14px;font-weight:bold;text-align:right">${esc(v)}</td></tr>`).join('')}</table></td></tr>
<tr><td style="border-top:2px dashed #d9dbd8;padding:20px 26px;text-align:center"><a href="${SITE}/reservations" style="display:inline-block;background:#14161a;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:100px">${es ? 'Ver mis reservaciones' : 'See my reservations'}</a>
<p style="font-size:12px;color:#6d7178;margin:14px 0 0">${es ? 'No es un pase de abordar. Presenta este número en la aerolínea o el hotel.' : 'This is not a boarding pass. Give this number to the airline or hotel.'}</p></td></tr>
</table></body></html>`;
    return { subject, html };
}

async function sendEmail(to: string, mail: { subject: string; html: string }, env: Record<string, string | undefined>): Promise<boolean> {
    const token = env.GHL_PIT_MEDSOCIETY?.trim();
    const locationId = env.GHL_LOCATION_MEDSOCIETY?.trim();
    if (env.BOOKING_EMAIL?.trim() !== 'on' || !token || !locationId) return false;
    const call = (path: string, version: string, body: unknown) => fetch(`${GHL}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, Version: version, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
    });
    // GoHighLevel e-mails a contact, so the traveller is added (or found) first.
    const contact = await call('/contacts/upsert', '2021-07-28', { locationId, email: to, source: 'MedSociety booking' });
    const contactId = ((await contact.json().catch(() => null)) as { contact?: { id?: string } } | null)?.contact?.id;
    if (!contactId) { console.warn('[booking-record] e-mail: no contact', contact.status); return false; }
    const sent = await call('/conversations/messages', '2021-04-15', { type: 'Email', contactId, subject: mail.subject, html: mail.html });
    if (!sent.ok) console.warn('[booking-record] e-mail not sent', sent.status);
    return sent.ok;
}

/** The account behind an access token, or null: asked of Supabase, never read from the token itself. */
async function userOf(req: Req, url: string, anon: string): Promise<string | null> {
    const auth = String(req.headers.authorization ?? '');
    if (!auth.startsWith('Bearer ')) return null;
    const r = await fetch(`${url}/auth/v1/user`, { headers: { apikey: anon, Authorization: auth }, signal: AbortSignal.timeout(8000) }).catch(() => null);
    return r?.ok ? ((await r.json()) as { id?: string }).id ?? null : null;
}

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
const allow = limiter(12);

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

export default async function handler(req: Req, res: Res) {
    const env = process.env;
    const key = env.NUITEE_API_KEY?.trim();
    const url = env.VITE_SUPABASE_URL?.trim();
    const anon = env.VITE_SUPABASE_ANON_KEY?.trim();
    const service = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    if (env.BOOKING_RECORDS?.trim() !== 'on' || !key?.startsWith('sand_') || !url || !anon || !service) return send(res, 404, { ok: false, error: 'records_off' });
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method_not_allowed' });
    try {
        const body = await readBody(req);
        const kind = body?.kind === 'flight' || body?.kind === 'hotel' ? body.kind : null;
        const bookingId = String(body?.bookingId ?? '');
        if (!body || !kind || !/^[A-Za-z0-9_-]{4,80}$/.test(bookingId)) return send(res, 400, { ok: false, error: 'invalid_body' });
        const who = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
        if (!allow(who)) return send(res, 429, { ok: false, error: 'slow_down' });
        if (!tokenMatches(body.token, kind, bookingId, key)) return send(res, 403, { ok: false, error: 'not_allowed' });

        const upstream = await fetch(kind === 'flight' ? `${API}/flights/bookings/${bookingId}` : `${BOOK}/bookings/${bookingId}`, {
            headers: { 'X-API-Key': key }, signal: AbortSignal.timeout(30_000),
        });
        console.info('[booking-record] upstream', kind, upstream.status);
        const booking = upstream.ok ? readBooking(kind, await upstream.json().catch(() => null)) : null;
        if (!booking) return send(res, 502, { ok: false, error: 'supplier' });

        const db = (path: string, init: RequestInit = {}) => fetch(`${url}/rest/v1/${path}`, {
            ...init,
            headers: { apikey: service, Authorization: `Bearer ${service}`, 'Content-Type': 'application/json', ...(init.headers as Record<string, string> | undefined) },
            signal: AbortSignal.timeout(10_000),
        });
        const where = `travel_bookings?kind=eq.${kind}&supplier_booking_id=eq.${bookingId}`;
        const found = await db(`${where}&select=id,details,emailed_at,email,user_id`);
        if (!found.ok) throw new Error(`read ${found.status}`);
        const existing = ((await found.json()) as { details: Details; emailed_at: string | null; email: string; user_id: string | null }[])[0];
        const userId = await userOf(req, url, anon);

        if (existing) {
            // Only what the supplier can change. Who it belongs to and what was bought stay as first recorded.
            const patch = {
                status: booking.status, updated_at: new Date().toISOString(),
                ...(booking.reference ? { reference: booking.reference } : {}),
                ...(booking.airlineCodes.length ? { details: { ...existing.details, airlineCodes: booking.airlineCodes } } : {}),
                ...(!existing.user_id && userId ? { user_id: userId } : {}),
            };
            const done = await db(where, { method: 'PATCH', body: JSON.stringify(patch) });
            if (!done.ok) throw new Error(`update ${done.status}`);
            return send(res, 200, { ok: true, saved: true, emailed: Boolean(existing.emailed_at) });
        }

        const email = readEmail(body.email);
        const details = cleanDetails(body.details);
        if (!email || !details) return send(res, 400, { ok: false, error: 'invalid_body' });
        if (booking.airlineCodes.length) details.airlineCodes = booking.airlineCodes;
        const reference = booking.reference || bookingId;
        const inserted = await db('travel_bookings', {
            method: 'POST',
            body: JSON.stringify({
                user_id: userId, email, kind, supplier_booking_id: bookingId, reference, status: booking.status, is_test: true,
                details, total: booking.total, currency: booking.currency, manage_token: manageToken(kind, bookingId, key),
            }),
        });
        // 409: recorded a moment ago by a second tab, which sends the e-mail.
        if (inserted.status === 409) return send(res, 200, { ok: true, saved: true, emailed: false });
        if (!inserted.ok) throw new Error(`insert ${inserted.status}`);

        const lang = body.lang === 'es' ? 'es' : 'en';
        const emailed = await sendEmail(email, emailFor({ kind, details, reference, total: booking.total, currency: booking.currency, lang, test: true }), env)
            .catch(() => false);
        if (emailed) await db(where, { method: 'PATCH', body: JSON.stringify({ emailed_at: new Date().toISOString() }) });
        return send(res, 200, { ok: true, saved: true, emailed });
    } catch (e) {
        console.warn('[booking-record] failed', e instanceof Error ? e.message : 'error');
        return send(res, 502, { ok: false, error: 'not_saved' });
    }
}
