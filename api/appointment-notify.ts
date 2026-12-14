/**
 * POST /api/appointment-notify   { inquiryId }
 *
 * E-mails a patient the appointment the team saved for their question (Admin →
 * Trips → Patient requests, `admin_request_confirm`, migration 0065), in the
 * language they wrote in: date, time, the clinic's address with a map link,
 * and the team's note. Before this, a confirmed date reached the patient only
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
 * sending again; the e-mail says to reply if anything is off.
 *
 * ── Env (server-only) ───────────────────────────────────────────────────────
 *   VITE_SUPABASE_URL (or SUPABASE_URL), VITE_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
 *   RESEND_API_KEY, LEAD_NOTIFY_FROM   same as api/inquiry.ts
 *   LEAD_NOTIFY_TO                     the patient's replies go here (reply_to)
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

type Req = IncomingMessage & { body?: unknown };
type Res = ServerResponse & { status: (code: number) => Res; json: (body: unknown) => void };

const SITE = 'https://medsociety.one';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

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

/** The e-mail, in the patient's language only. Pure, so the self-test can read it. */
export function renderAppointmentEmail(a: Appointment, site = SITE): { subject: string; html: string; text: string } {
    const es = a.language === 'es';
    const when = formatDay(a.day, a.language) + (a.time ? (es ? `, ${formatTime(a.time, 'es')} h` : ` at ${formatTime(a.time, 'en')}`) : '');
    const subject = es ? `Tu cita en ${a.clinic}: ${formatDay(a.day, 'es')}` : `Your appointment at ${a.clinic}: ${formatDay(a.day, 'en')}`;
    const profile = a.providerId ? `${site}/providers/${a.providerId}` : null;
    const lines: [string, string, string | null][] = [
        [es ? 'Clínica' : 'Clinic', a.clinic, profile],
        [es ? 'Fecha' : 'Date', when, null],
        [es ? 'Dirección' : 'Address', a.address ?? '', a.address ? mapsLink(a.address) : null],
        [es ? 'Nota' : 'Note', a.note ?? '', null],
    ];
    const shown = lines.filter(([, v]) => v);
    const hi = es ? `Hola ${a.patientName}:` : `Hi ${a.patientName},`;
    const intro = es
        ? `La clínica confirmó tu cita. Estos son los datos:`
        : `The clinic confirmed your appointment. Here are the details:`;
    const tz = timeZoneLine(a.region, a.language);
    const outro = es
        ? 'Si algo no está bien o necesitas cambiar la cita, responde a este correo y lo arreglamos con la clínica.'
        : "If anything looks wrong or you need to change it, reply to this e-mail and we'll sort it out with the clinic.";
    const p = (s: string) => `<p style="margin:0 0 12px;font:15px/1.5 system-ui,sans-serif">${s}</p>`;
    const html =
        p(esc(hi)) + p(esc(intro)) +
        '<table style="border-collapse:collapse;font:15px system-ui,sans-serif;margin:0 0 12px">' +
        shown.map(([l, v, href]) =>
            `<tr><td style="padding:4px 16px 4px 0;color:#666;vertical-align:top">${esc(l)}</td>` +
            `<td style="padding:4px 0;white-space:pre-wrap"><strong>${href ? `<a href="${esc(href)}">${esc(v)}</a>` : esc(v)}</strong></td></tr>`).join('') +
        '</table>' +
        (a.time ? p(esc(tz)) : '') + p(esc(outro)) + p('MedSociety');
    const text = [hi, '', intro, '', ...shown.map(([l, v, href]) => `${l}: ${v}${href ? `\n  ${href}` : ''}`), '', ...(a.time ? [tz] : []), outro, '', 'MedSociety'].join('\n');
    return { subject, html, text };
}

/** Where the patient is answered: the e-mail they gave, else their confirmed account e-mail. */
export function recipientFor(contactKind: string | null, contact: string | null, accountEmail: string | null): string | null {
    if (contactKind === 'email' && contact && EMAIL.test(contact)) return contact;
    if (accountEmail && EMAIL.test(accountEmail)) return accountEmail;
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
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.LEAD_NOTIFY_FROM;
    if (!c || !apiKey || !from) {
        console.error('[appointment-notify] not configured (Supabase service key, RESEND_API_KEY or LEAD_NOTIFY_FROM missing)');
        return res.status(500).json({ ok: false, error: 'not_configured' });
    }
    if (!(await isAdmin(c, m[1]))) return res.status(403).json({ ok: false, error: 'admins_only' });

    const id = String((await readBody(req)).inquiryId ?? '');
    if (!UUID.test(id)) return res.status(400).json({ ok: false, error: 'bad_id' });

    const cols = 'patient_name,contact,contact_kind,language,user_id,provider_id,provider_name,appointment_on,appointment_time,appointment_note';
    const rows = await serviceGet<InquiryRecord[]>(c, `/rest/v1/patient_inquiries?select=${cols}&id=eq.${id}&limit=1`);
    const row = rows?.[0];
    if (!row) return res.status(404).json({ ok: false, error: 'not_found' });
    if (!row.appointment_on) return res.status(409).json({ ok: false, error: 'no_date' });

    let account: string | null = null;
    if (row.contact_kind !== 'email' && row.user_id && UUID.test(row.user_id)) {
        const u = await serviceGet<{ email?: string; email_confirmed_at?: string | null }>(c, `/auth/v1/admin/users/${row.user_id}`);
        account = u?.email && u.email_confirmed_at ? u.email : null;
    }
    const to = recipientFor(row.contact_kind, row.contact, account);
    if (!to) return res.status(422).json({ ok: false, error: 'no_email' });

    let address: string | null = null;
    let region: string | null = null;
    if (row.provider_id && UUID.test(row.provider_id)) {
        const p = await serviceGet<{ address: string | null; region: string | null }[]>(c, `/rest/v1/providers?select=address,region&id=eq.${row.provider_id}&limit=1`);
        address = p?.[0]?.address?.trim() || null;
        region = p?.[0]?.region ?? null;
    }

    const mail = renderAppointmentEmail({
        patientName: row.patient_name,
        clinic: row.provider_name ?? 'MedSociety',
        providerId: row.provider_id,
        address,
        day: row.appointment_on,
        time: row.appointment_time,
        note: row.appointment_note,
        language: row.language === 'en' ? 'en' : 'es',
        region,
    });
    const team = (process.env.LEAD_NOTIFY_TO ?? '').split(',').map((a) => a.trim()).filter(Boolean);
    try {
        const r = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ from, to: [to], subject: mail.subject, html: mail.html, text: mail.text, ...(team[0] ? { reply_to: team[0] } : {}) }),
        });
        if (!r.ok) {
            console.error('[appointment-notify] resend failed:', r.status, (await r.text().catch(() => '')).slice(0, 300));
            return res.status(502).json({ ok: false, error: 'send_failed' });
        }
    } catch (e) {
        console.error('[appointment-notify] resend threw:', String(e).slice(0, 200));
        return res.status(502).json({ ok: false, error: 'send_failed' });
    }
    return res.status(200).json({ ok: true, sentTo: maskEmail(to) });
}
