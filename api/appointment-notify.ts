/**
 * POST /api/appointment-notify   { inquiryId }
 *
 * E-mails a patient the appointment the team saved for their question (Admin →
 * Trips → Patient requests, `admin_request_confirm`, migration 0065), in the
 * language they wrote in: date, time, the clinic's address with a map link,
 * the clinic's phone (a tap-to-call link), the team's note, and an "Add to
 * Google Calendar" link. Before this, a confirmed date reached the patient only
 * through My trips, which is off in production.
 *
 * ── Who may send ─────────────────────────────────────────────────────────────
 * Only an admin. The browser sends its Supabase access token; this function
 * asks the database `is_app_admin()` with that token, so the same rule as the
 * Admin page applies. A caller only names the question: the date, the note and
 * the address are read here from the database, so the e-mail always says what
 * is saved and nothing a caller typed.
 *
 * Nothing is sent automatically. The admin presses "E-mail the patient" after
 * saving, and confirms. A wrong date is fixed by saving the right one and
 * sending again; the e-mail says to reply if anything is off. Both kinds below
 * link the region's travel guide (/getting-here), in the e-mail's language.
 *
 * ── Reminders (switched off) ─────────────────────────────────────────────────
 * `{ inquiryId, kind: "reminder" }` sends the same details again as a
 * reminder (the admin presses "Send a reminder", best the day before). Off
 * unless APPOINTMENT_REMINDERS=on: until then it is refused with 403
 * reminders_off (`off: true`) before anything is read or sent. When on, it is
 * refused with 409 past_date once the day has passed on the clinic's clock,
 * and with 409 closed for a closed request. Its subject line leaves out the
 * clinic's name: a subject shows on a locked phone's screen.
 *
 * ── The "How did your visit go?" link (only when VITE_VISIT_FEEDBACK=on) ───
 * Both kinds end with the question's feedback link, in the e-mail's language
 * (the same link as api/visit-feedback-ask.ts `askLink`), so the patient has
 * it in their inbox after the visit even if the team never sends the separate
 * feedback e-mail. Left out when the switch is off, and for a question sent
 * without an account (the form opens only for the account that wrote). The
 * form itself says "tell us after <day>" when opened before the visit.
 *
 * ── Where it goes, and how ───────────────────────────────────────────────────
 * To the patient's confirmed account e-mail; only when the account has none
 * (or it is unconfirmed) to the e-mail they typed on the form, which nobody
 * has checked. It is sent through GoHighLevel, like the claim e-mails (no
 * Resend): the patient becomes a GHL contact and the e-mail goes out in their
 * conversation, so their reply lands in the GHL inbox. See api/_ghlMail.ts.
 *
 * ── Env (server-only) ───────────────────────────────────────────────────────
 *   VITE_SUPABASE_URL (or SUPABASE_URL), VITE_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
 *   GHL_PIT_MEDSOCIETY, GHL_LOCATION_MEDSOCIETY, PATIENT_EMAIL_FROM   see api/_ghlMail.ts
 *   APPOINTMENT_REMINDERS=on   allows kind "reminder" (the admin button is VITE_APPOINTMENT_REMINDERS)
 *   VITE_VISIT_FEEDBACK=on     adds the feedback link (the same switch as the form and api/visit-feedback-ask.ts)
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ghlMailConfig, ghlSendEmail } from './_ghlMail.js';

type Req = IncomingMessage & { body?: unknown };
type Res = ServerResponse & { status: (code: number) => Res; json: (body: unknown) => void };

const SITE = 'https://medsociety.one';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Reminders are sent only when APPOINTMENT_REMINDERS is exactly "on". Read per request, so the self-test can switch it. */
export const remindersOn = (): boolean => process.env.APPOINTMENT_REMINDERS === 'on';

/** The feedback form's switch, read per request like api/visit-feedback-ask.ts `visitFeedbackOn`. */
const feedbackOn = (): boolean => process.env.VITE_VISIT_FEEDBACK === 'on';

/**
 * The question's "How did your visit go?" link, as api/visit-feedback-ask.ts
 * `askLink` builds it (repeated because that file imports this one; the
 * self-test checks the two agree). Null without a provider or an account:
 * the form opens only for the account that sent the question.
 */
export function visitFeedbackLink(site: string, providerId: string | null, inquiryId: string, userId: string | null, language: 'en' | 'es'): string | null {
    if (!providerId || !UUID.test(providerId) || !userId || !UUID.test(userId) || !UUID.test(inquiryId)) return null;
    return `${site.replace(/\/+$/, '')}/providers/${encodeURIComponent(providerId)}?visit=${encodeURIComponent(inquiryId)}&lng=${language}`;
}

export interface Appointment {
    patientName: string;
    clinic: string;
    providerId: string | null;
    address: string | null;
    day: string; // YYYY-MM-DD
    time: string | null; // HH:MM[:SS]
    note: string | null;
    language: 'en' | 'es';
    /** `providers.region` (migration 0021). Names the clinic's time zone; null or unknown → no city. */
    region?: string | null;
    /** `providers.phone`, as the listing shows it. Null → no phone line. */
    phone?: string | null;
    /** The question's feedback link (`visitFeedbackLink`). Null or absent → no feedback line. */
    feedbackLink?: string | null;
}

/**
 * The time zone a region's clinics keep, for the calendar link. Tijuana keeps
 * Pacific time with US daylight saving; Ciudad Juárez keeps Mountain time with
 * US daylight saving, the same rules as El Paso (America/Denver).
 */
const TIME_ZONE: Record<string, string> = {
    'sandiego-tijuana': 'America/Tijuana',
    'elpaso-juarez': 'America/Denver',
};

/**
 * "+52 (664) 123-4567" → "tel:+526641234567". The free-text field can carry an
 * extension ("664 123 4567 ext. 12", "x12", ", 12", "#12"), so only the number
 * before the first letter, `,`, `;` or `#` is dialled; the e-mail still shows
 * the whole text. Null (shown without a link) when that part is not 7–15 digits,
 * e.g. "Tel: 664…" or "ask at desk".
 */
export function telLink(phone: string): string | null {
    const number = phone.trim().split(/[\p{L},;#]/u)[0];
    const digits = number.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) return null;
    return `tel:${number.startsWith('+') ? '+' : ''}${digits}`;
}

/**
 * A Google Calendar "add event" link for the appointment. With a time, the
 * event is one hour long in the clinic's own time zone, so it lands at the
 * right hour on a phone set to any zone; when the region is unknown the zone
 * is unknown, so no link is offered rather than one that may be an hour off.
 * Without a time it is an all-day event on that date.
 */
export function calendarLink(a: Appointment): string | null {
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(a.day);
    if (!day) return null;
    const ymd = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, '');
    let dates: string;
    let zone: string | null = null;
    if (a.time) {
        const t = /^(\d{2}):(\d{2})/.exec(a.time);
        zone = a.region && Object.hasOwn(TIME_ZONE, a.region) ? TIME_ZONE[a.region] : null;
        if (!t || !zone) return null;
        // Wall-clock arithmetic in UTC, so an 11:30 PM visit ends the next day.
        const start = new Date(Date.UTC(+day[1], +day[2] - 1, +day[3], +t[1], +t[2]));
        if (Number.isNaN(start.getTime())) return null;
        const end = new Date(start.getTime() + 3600e3);
        const stamp = (d: Date) => `${ymd(d)}T${d.toISOString().slice(11, 16).replace(':', '')}00`;
        dates = `${stamp(start)}/${stamp(end)}`;
    } else {
        const start = new Date(Date.UTC(+day[1], +day[2] - 1, +day[3]));
        if (Number.isNaN(start.getTime())) return null;
        dates = `${ymd(start)}/${ymd(new Date(start.getTime() + 864e5))}`;
    }
    const q = new URLSearchParams({
        action: 'TEMPLATE',
        text: a.language === 'es' ? `Cita en ${a.clinic}` : `Appointment at ${a.clinic}`,
        dates,
    });
    if (zone) q.set('ctz', zone);
    if (a.address) q.set('location', a.address);
    return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

/**
 * The cities whose clock a region's clinics keep. Each pair shares one time zone
 * (Tijuana/San Diego: Pacific; Ciudad Juárez/El Paso: Mountain, an hour ahead),
 * and a region holds clinics on both sides, so both cities are named.
 */
const TIME_CITY: Record<string, string> = {
    'sandiego-tijuana': 'Tijuana / San Diego',
    'elpaso-juarez': 'Ciudad Juárez / El Paso',
};

/** "The time is the clinic's local time (Ciudad Juárez / El Paso)." — no city when the region is unknown. */
export function timeZoneLine(region: string | null | undefined, lang: 'en' | 'es'): string {
    const city = region && Object.hasOwn(TIME_CITY, region) ? TIME_CITY[region] : null;
    if (lang === 'es') return city ? `La hora es la de la clínica (hora de ${city}).` : 'La hora es la de la clínica.';
    return city ? `The time is the clinic's local time (${city}).` : "The time is the clinic's local time.";
}

function esc(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/** "Wednesday, January 6, 2027" / "miércoles, 6 de enero de 2027". The date is a calendar day, so UTC keeps it from shifting. */
export function formatDay(day: string, lang: 'en' | 'es'): string {
    const d = new Date(`${day}T12:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(d.getTime())) return day;
    return new Intl.DateTimeFormat(lang === 'es' ? 'es-MX' : 'en-US', {
        weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC',
    }).format(d);
}

/** "10:30" → "10:30 AM" (en) or "10:30" (es, 24-hour as in Mexico). */
export function formatTime(time: string, lang: 'en' | 'es'): string {
    const m = /^(\d{2}):(\d{2})/.exec(time);
    if (!m) return time;
    const h = Number(m[1]);
    if (lang === 'es') return `${m[1]}:${m[2]}`;
    return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
}

export function mapsLink(address: string): string {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

/**
 * The site's travel guide for the clinic's region (src/pages/GettingHerePage.tsx):
 * which crossing, what to bring. Null when the region is unknown, so a patient
 * is never sent to the wrong city's guide. `lng` opens the page in the
 * e-mail's language (src/i18n/index.ts reads it before the phone's own), so a
 * Spanish e-mail never lands on an English guide; the toggle still works.
 */
export function gettingHereLink(region: string | null | undefined, language: 'es' | 'en', site = SITE): string | null {
    return region && Object.hasOwn(TIME_CITY, region) ? `${site}/getting-here?region=${region}&lng=${language}` : null;
}

/**
 * Today's date (YYYY-MM-DD) on the clinic's clock, so "is this visit still
 * ahead?" is asked in the clinic's time zone. Tijuana's when the region is
 * unknown: the pilot is there.
 */
export function clinicToday(region: string | null | undefined, now = new Date()): string {
    const zone = region && Object.hasOwn(TIME_ZONE, region) ? TIME_ZONE[region] : TIME_ZONE['sandiego-tijuana'];
    // en-CA formats as YYYY-MM-DD.
    return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** `confirm`: the clinic gave a date (sent after saving it). `reminder`: the same details again, sent by the team before the visit. */
export type MailKind = 'confirm' | 'reminder';

/** The e-mail, in the patient's language only. Pure, so the self-test can read it. */
export function renderAppointmentEmail(a: Appointment, site = SITE, kind: MailKind = 'confirm'): { subject: string; html: string; text: string } {
    const es = a.language === 'es';
    const reminder = kind === 'reminder';
    const when = formatDay(a.day, a.language) + (a.time ? (es ? `, ${formatTime(a.time, 'es')} h` : ` at ${formatTime(a.time, 'en')}`) : '');
    // The reminder's subject names no clinic: a subject shows on a locked phone, and a clinic's name says what care someone is getting.
    const subject = reminder
        ? (es ? `Recordatorio: tu cita, ${when}` : `Reminder: your appointment, ${when}`)
        : (es ? `Tu cita en ${a.clinic}: ${formatDay(a.day, 'es')}` : `Your appointment at ${a.clinic}: ${formatDay(a.day, 'en')}`);
    // `lng` opens the clinic's page in the e-mail's language, as the guide and feedback links do.
    const profile = a.providerId ? `${site}/providers/${encodeURIComponent(a.providerId)}?lng=${a.language}` : null;
    const phone = a.phone?.trim() || '';
    const lines: [string, string, string | null][] = [
        [es ? 'Clínica' : 'Clinic', a.clinic, profile],
        [es ? 'Fecha' : 'Date', when, null],
        [es ? 'Dirección' : 'Address', a.address ?? '', a.address ? mapsLink(a.address) : null],
        [es ? 'Teléfono de la clínica' : "Clinic's phone", phone, phone ? telLink(phone) : null],
        [es ? 'Nota' : 'Note', a.note ?? '', null],
    ];
    const cal = calendarLink(a);
    const calLabel = es ? 'Agregar a Google Calendar' : 'Add to Google Calendar';
    const shown = lines.filter(([, v]) => v);
    const hi = es ? `Hola ${a.patientName}:` : `Hi ${a.patientName},`;
    const intro = reminder
        ? (es ? 'Te recordamos tu cita. Estos son los datos:' : 'A reminder of your appointment. Here are the details:')
        : (es ? `La clínica confirmó tu cita. Estos son los datos:` : `The clinic confirmed your appointment. Here are the details:`);
    const tz = timeZoneLine(a.region, a.language);
    const guide = gettingHereLink(a.region, a.language, site);
    const guideLine = es ? 'Cómo llegar, por dónde cruzar y qué llevar:' : 'How to get there, where to cross and what to bring:';
    const outro = reminder
        ? (es
            ? 'Si ya no puedes ir o necesitas cambiar la cita, responde a este correo y avisamos a la clínica.'
            : "If you can no longer go or need to change it, reply to this e-mail and we'll let the clinic know.")
        : (es
            ? 'Si algo no está bien o necesitas cambiar la cita, responde a este correo y lo arreglamos con la clínica.'
            : "If anything looks wrong or you need to change it, reply to this e-mail and we'll sort it out with the clinic.");
    const feedback = a.feedbackLink || null;
    const feedbackLine = es
        ? 'Después de tu cita, cuéntanos cómo te fue (toma un minuto; entra con la cuenta con la que escribiste a la clínica):'
        : 'After your visit, tell us how it went (it takes a minute; sign in with the account you used to write to the clinic):';
    const p = (s: string) => `<p style="margin:0 0 12px;font:15px/1.5 system-ui,sans-serif">${s}</p>`;
    const html =
        p(esc(hi)) + p(esc(intro)) +
        '<table style="border-collapse:collapse;font:15px system-ui,sans-serif;margin:0 0 12px">' +
        shown.map(([l, v, href]) =>
            `<tr><td style="padding:4px 16px 4px 0;color:#666;vertical-align:top">${esc(l)}</td>` +
            `<td style="padding:4px 0;white-space:pre-wrap"><strong>${href ? `<a href="${esc(href)}">${esc(v)}</a>` : esc(v)}</strong></td></tr>`).join('') +
        '</table>' +
        (a.time ? p(esc(tz)) : '') +
        (cal ? p(`<a href="${esc(cal)}">${esc(calLabel)}</a>`) : '') +
        (guide ? p(`${esc(guideLine)} <a href="${esc(guide)}">${esc(guide)}</a>`) : '') +
        p(esc(outro)) +
        (feedback ? p(`${esc(feedbackLine)} <a href="${esc(feedback)}">${esc(feedback)}</a>`) : '') +
        p('MedSociety');
    const text = [hi, '', intro, '', ...shown.map(([l, v, href]) => `${l}: ${v}${href ? `\n  ${href}` : ''}`), '', ...(a.time ? [tz] : []), ...(cal ? [`${calLabel}: ${cal}`] : []), ...(guide ? [`${guideLine} ${guide}`] : []), outro, ...(feedback ? [`${feedbackLine} ${feedback}`] : []), '', 'MedSociety'].join('\n');
    return { subject, html, text };
}

/**
 * Where the e-mail goes: the patient's confirmed account e-mail first (it has been checked, so a typo on the
 * form cannot send their appointment to a stranger), else the e-mail they typed. `accountEmail` is null
 * unless the account's e-mail is confirmed.
 */
export function recipientFor(contactKind: string | null, contact: string | null, accountEmail: string | null): string | null {
    if (accountEmail && EMAIL.test(accountEmail)) return accountEmail;
    if (contactKind === 'email' && contact && EMAIL.test(contact)) return contact;
    return null;
}

/** "patient@example.com" → "pa•••@example.com", so the admin sees where it went without the page holding the address. */
export function maskEmail(email: string): string {
    const [user, domain] = email.split('@');
    return `${user.slice(0, 2)}•••@${domain}`;
}

interface Cfg { url: string; anon: string; service: string }

function cfg(): Cfg | null {
    const url = (process.env.VITE_SUPABASE_URL ?? process.env.SUPABASE_URL ?? '').replace(/\/$/, '');
    const service = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
    const anon = process.env.VITE_SUPABASE_ANON_KEY ?? process.env.SUPABASE_ANON_KEY ?? service;
    return url && service ? { url, anon, service } : null;
}

/** True only when the token's owner is an admin, asked of the database itself. */
export async function isAdmin(c: Cfg, token: string): Promise<boolean> {
    try {
        const r = await fetch(`${c.url}/rest/v1/rpc/is_app_admin`, {
            method: 'POST',
            headers: { apikey: c.anon, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: '{}',
        });
        return r.ok && (await r.json()) === true;
    } catch {
        return false;
    }
}

interface InquiryRecord {
    patient_name: string; contact: string | null; contact_kind: string | null; language: string | null;
    user_id: string | null; provider_id: string | null; provider_name: string | null;
    appointment_on: string | null; appointment_time: string | null; appointment_note: string | null;
    status?: string | null;
}

async function serviceGet<T>(c: Cfg, path: string): Promise<T | null> {
    const r = await fetch(`${c.url}${path}`, { headers: { apikey: c.service, Authorization: `Bearer ${c.service}` } });
    if (!r.ok) return null;
    return (await r.json()) as T;
}

async function readBody(req: Req): Promise<Record<string, unknown>> {
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
    if (body === undefined) {
        const chunks: Buffer[] = [];
        for await (const ch of req) chunks.push(ch as Buffer);
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = {}; }
    }
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}

export default async function handler(req: Req, res: Res) {
    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return res.status(405).json({ ok: false, error: 'method_not_allowed' });
    }
    const m = /^Bearer\s+(\S+)$/.exec(String(req.headers.authorization ?? '').trim());
    if (!m) return res.status(401).json({ ok: false, error: 'not_signed_in' });

    const c = cfg();
    const ghl = ghlMailConfig();
    if (!c || !ghl) {
        console.error('[appointment-notify] not configured (Supabase service key or GHL_PIT_MEDSOCIETY missing)');
        return res.status(500).json({ ok: false, error: 'not_configured' });
    }
    if (!(await isAdmin(c, m[1]))) return res.status(403).json({ ok: false, error: 'admins_only' });

    const body = await readBody(req);
    const id = String(body.inquiryId ?? '');
    if (!UUID.test(id)) return res.status(400).json({ ok: false, error: 'bad_id' });
    const kind: MailKind = body.kind === 'reminder' ? 'reminder' : 'confirm';
    // Switched off: refused before the request is read, so nothing is read, written or sent.
    if (kind === 'reminder' && !remindersOn()) return res.status(403).json({ ok: false, error: 'reminders_off', off: true });

    const cols = 'patient_name,contact,contact_kind,language,user_id,provider_id,provider_name,appointment_on,appointment_time,appointment_note,status';
    const rows = await serviceGet<InquiryRecord[]>(c, `/rest/v1/patient_inquiries?select=${cols}&id=eq.${id}&limit=1`);
    const row = rows?.[0];
    if (!row) return res.status(404).json({ ok: false, error: 'not_found' });
    if (!row.appointment_on) return res.status(409).json({ ok: false, error: 'no_date' });

    let account: string | null = null;
    if (row.user_id && UUID.test(row.user_id)) {
        const u = await serviceGet<{ email?: string; email_confirmed_at?: string | null }>(c, `/auth/v1/admin/users/${row.user_id}`);
        account = u?.email && u.email_confirmed_at ? u.email : null;
    }
    const to = recipientFor(row.contact_kind, row.contact, account);
    if (!to) return res.status(422).json({ ok: false, error: 'no_email' });

    let address: string | null = null;
    let region: string | null = null;
    let phone: string | null = null;
    if (row.provider_id && UUID.test(row.provider_id)) {
        // Service role: phone is revoked from anon reads (migration 0032), but it is the number the profile shows.
        const p = await serviceGet<{ address: string | null; region: string | null; phone: string | null }[]>(c, `/rest/v1/providers?select=address,region,phone&id=eq.${row.provider_id}&limit=1`);
        address = p?.[0]?.address?.trim() || null;
        region = p?.[0]?.region ?? null;
        phone = p?.[0]?.phone?.trim() || null;
    }

    // A reminder of a visit that has already happened would only confuse the patient.
    if (kind === 'reminder' && row.appointment_on < clinicToday(region)) return res.status(409).json({ ok: false, error: 'past_date' });
    // Nor of a request the team has closed (the button is hidden there too).
    if (kind === 'reminder' && row.status === 'closed') return res.status(409).json({ ok: false, error: 'closed' });

    const language = row.language === 'en' ? 'en' : 'es';
    const mail = renderAppointmentEmail({
        patientName: row.patient_name,
        clinic: row.provider_name ?? 'MedSociety',
        providerId: row.provider_id,
        address,
        day: row.appointment_on,
        time: row.appointment_time,
        note: row.appointment_note,
        language,
        region,
        phone,
        feedbackLink: feedbackOn() ? visitFeedbackLink(SITE, row.provider_id, id, row.user_id, language) : null,
    }, SITE, kind);
    try {
        await ghlSendEmail(ghl, { to, name: row.patient_name, subject: mail.subject, html: mail.html, source: kind === 'reminder' ? 'MedSociety appointment reminder' : 'MedSociety appointment' });
    } catch (e) {
        console.error('[appointment-notify] GHL send failed:', String(e).slice(0, 300));
        return res.status(502).json({ ok: false, error: 'send_failed' });
    }
    return res.status(200).json({ ok: true, sentTo: maskEmail(to) });
}
