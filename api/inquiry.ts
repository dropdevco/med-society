/**
 * POST /api/inquiry
 *
 * A patient asks MedSociety a question about a provider. We store it in
 * `public.patient_inquiries` (supabase/migrations/0009_patient_inquiries.sql)
 * and email the team through GoHighLevel (who asked, and a link to Admin → Inquiries;
 * never the question itself, see renderTeamAlert), then we contact the clinic
 * on the patient's behalf. This replaces the old "Book on Doctoralia" link.
 *
 * The insert happens here with the service role, not from the browser with the
 * anon key (as the `leads` table does): the table has RLS on and no policies,
 * so this function's validation, honeypot and rate limit cannot be bypassed by
 * talking to Supabase directly.
 *
 * ── Who may send ─────────────────────────────────────────────────────────────
 * Only a signed-in patient. The browser sends its Supabase access token as
 * `Authorization: Bearer <token>`; this function asks Supabase Auth who it
 * belongs to (the signature is never trusted locally) and refuses anonymous,
 * email-less and unconfirmed accounts with 401. The account is recorded on the
 * row (`user_id`, migration 0026) and its verified email goes to the team, so a
 * message can always be traced to a real, reachable person. Hiding the Send
 * button is only manners; this is the actual gate.
 *
 * ── Env (server-only, Vercel → Settings → Environment Variables) ─────────────
 *   VITE_SUPABASE_URL (or SUPABASE_URL)   already set
 *   SUPABASE_SERVICE_ROLE_KEY             must be set in Vercel (was scripts-only)
 *   GHL_PIT_MEDSOCIETY, TEAM_NOTIFY_TO, EMAIL_FROM   see api/_ghlMail.ts
 *
 * The email is best-effort: if it fails after the row is saved we log it and
 * still return ok, because the inquiry is safely stored either way.
 *
 * The patient also gets a receipt (renderReceipt) in the language they wrote
 * in, at their verified account e-mail: who the question went to and what
 * happens next. It does not repeat the question. Both e-mails go through
 * GoHighLevel (api/_ghlMail.ts), so they need GHL_PIT_MEDSOCIETY and, for the
 * team alert, TEAM_NOTIFY_TO. Best-effort, like the alert.
 *
 * ── What a stored question answers ───────────────────────────────────────────
 * `{ ok: true, team_alert, receipt }`, each `'sent' | 'not_configured' | 'failed'`
 * (MailOutcome). The patient still sees "sent" either way; this is so a caller
 * (a live-site check, the logs) can tell a skipped alert from a sent one.
 * No addresses and no GHL text. The honeypot answer stays a bare `{ ok: true }`.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { inLang, renderMail } from './_mail.js';
import { renderNewQuestion } from './_lifecycle.js';
import { ghlMailConfig, ghlSendEmail, sendToTeam, teamRecipients } from './_ghlMail.js';

type Req = IncomingMessage & { body?: unknown; socket?: { remoteAddress?: string } };
type Res = ServerResponse & {
    status: (code: number) => Res;
    json: (body: unknown) => void;
};

const SITE = 'https://medsociety.one';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/* Best-effort per-IP limit. In-memory: each serverless instance keeps its own
 * counter and it resets on cold start, so a determined attacker spread across
 * instances is not stopped. It only blunts a single noisy client. */
const HITS = new Map<string, number[]>();
const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_WINDOW = 5;

function rateLimited(ip: string): boolean {
    const now = Date.now();
    const seen = (HITS.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
    if (seen.length >= MAX_PER_WINDOW) {
        HITS.set(ip, seen);
        return true;
    }
    seen.push(now);
    HITS.set(ip, seen);
    if (HITS.size > 500) {
        for (const [k, v] of HITS) if (!v.some((t) => now - t < WINDOW_MS)) HITS.delete(k);
    }
    return false;
}

/** Strips control chars, collapses whitespace (optionally keeping newlines), caps length. */
function clean(v: unknown, max: number, multiline = false): string {
    let s = typeof v === 'string' ? v : v == null ? '' : String(v);
    // eslint-disable-next-line no-control-regex
    s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
    s = multiline
        ? s.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n')
        : s.replace(/\s+/g, ' ');
    return s.trim().slice(0, max);
}

function esc(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/** The account behind a request, as far as this function needs to know. */
export interface AuthUser {
    id: string;
    email: string;
}

/** `Authorization: Bearer <token>` → the token, or null for anything else. */
export function bearerToken(header: string | string[] | undefined): string | null {
    const raw = Array.isArray(header) ? header[0] : header;
    const m = /^Bearer\s+([A-Za-z0-9._~+/-]+=*)$/.exec((raw ?? '').trim());
    return m ? m[1] : null;
}

/**
 * Who a token belongs to, asked of Supabase Auth itself (GET /auth/v1/user) so a
 * forged, expired or revoked token fails here. Null means "not a usable
 * account": no such user, an anonymous sign-in, or no confirmed email.
 */
export async function getAuthUser(
    token: string,
    url: string,
    apikey: string,
    doFetch: typeof fetch = fetch,
): Promise<AuthUser | null> {
    try {
        const r = await doFetch(`${url.replace(/\/$/, '')}/auth/v1/user`, {
            headers: { apikey, Authorization: `Bearer ${token}` },
        });
        if (!r.ok) return null;
        const u = (await r.json()) as {
            id?: unknown;
            email?: unknown;
            email_confirmed_at?: unknown;
            is_anonymous?: unknown;
        };
        if (typeof u.id !== 'string' || !UUID.test(u.id)) return null;
        if (typeof u.email !== 'string' || !EMAIL.test(u.email)) return null;
        if (u.is_anonymous === true || !u.email_confirmed_at) return null;
        return { id: u.id, email: u.email };
    } catch {
        return null;
    }
}

export interface InquiryRow {
    provider_id: string | null;
    provider_name: string | null;
    /**
     * On a clinic page, the doctor the patient chose (their own listing id).
     * Only sent when chosen, so an inquiry still inserts before migration 0049.
     */
    practitioner_id?: string;
    patient_name: string;
    contact: string;
    contact_kind: 'phone' | 'email';
    message: string;
    language: 'en' | 'es';
    source_url: string | null;
}

export type Parsed =
    | { ok: true; honeypot: false; row: InquiryRow }
    | { ok: false; honeypot: boolean; error: string };

/** Validation layer, exported so it can be tested without any I/O. */
export function parseInquiry(body: unknown): Parsed {
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;

    if (clean(b.website, 200)) return { ok: false, honeypot: true, error: 'honeypot' };

    if (typeof b.message === 'string' && b.message.trim().length > 2000) {
        return { ok: false, honeypot: false, error: 'message_too_long' };
    }
    const name = clean(b.name, 120);
    const message = clean(b.message, 2000, true);
    if (name.length < 2) return { ok: false, honeypot: false, error: 'bad_name' };
    if (message.length < 5) return { ok: false, honeypot: false, error: 'bad_message' };

    const contact = clean(b.contact, 200);
    let kind: 'phone' | 'email';
    if (contact.includes('@')) {
        if (!EMAIL.test(contact)) return { ok: false, honeypot: false, error: 'bad_contact' };
        kind = 'email';
    } else {
        const digits = contact.replace(/\D/g, '');
        if (digits.length < 8 || digits.length > 15 || !/^[\d\s+().-]+$/.test(contact)) {
            return { ok: false, honeypot: false, error: 'bad_contact' };
        }
        kind = 'phone';
    }

    const providerId = clean(b.providerId, 64);
    const chosen = clean(b.practitionerId, 64);
    const sourceUrl = clean(b.sourceUrl, 500);

    return {
        ok: true,
        honeypot: false,
        row: {
            provider_id: UUID.test(providerId) ? providerId : null,
            provider_name: clean(b.providerName, 200) || null,
            ...(UUID.test(chosen) && chosen !== providerId ? { practitioner_id: chosen } : {}),
            patient_name: name,
            contact,
            contact_kind: kind,
            message,
            language: clean(b.language, 2) === 'en' ? 'en' : 'es',
            source_url: /^https?:\/\//i.test(sourceUrl) ? sourceUrl : null,
        },
    };
}

type StoredRow = InquiryRow & { user_id: string };

async function insertRow(row: StoredRow, url: string, key: string): Promise<boolean> {
    const r = await fetch(`${url.replace(/\/$/, '')}/rest/v1/patient_inquiries`, {
        method: 'POST',
        headers: {
            apikey: key,
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
            Prefer: 'return=minimal',
        },
        body: JSON.stringify(row),
    });
    if (!r.ok) console.error('[inquiry] insert failed:', r.status, (await r.text().catch(() => '')).slice(0, 300));
    return r.ok;
}

/**
 * What happened to one e-mail. `failed` also covers a team alert that reached
 * only some of the team's addresses: someone on the list did not get it.
 */
export type MailOutcome = 'sent' | 'not_configured' | 'failed';

/** Mail is best-effort: a slow call must not hold the patient's "sent" past this. */
const MAIL_TIMEOUT_MS = 4000;

/** Where the team reads the question and records each step (migration 0072). */
export const ADMIN_INQUIRIES = `${SITE}/admin?tab=inquiries`;
const READ_IN_ADMIN = 'The question is not copied into e-mail. Read it, and record each step, in Admin → Inquiries:';

/**
 * The team's alert for a new question: who asked, about which clinic, how to
 * reach them, and a link to Admin → Inquiries. It does not quote the question.
 * Team decision of 2026-12-14: symptoms, procedures and intake stay out of
 * e-mail; the question is read in Admin, where it is stored. Exported for the
 * self-test.
 */
export function renderTeamAlert(row: InquiryRow, account: AuthUser): { subject: string; html: string; text: string } {
    const link = row.provider_id ? `${SITE}/providers/${row.provider_id}` : null;
    const clinic = row.provider_name ?? 'unknown provider';
    const subject = `Patient question for ${clinic}`;
    const rows: [string, string | null][] = [
        ['Provider', clinic],
        ['Provider id', row.provider_id],
        ['Doctor chosen', row.practitioner_id ? `${SITE}/providers/${row.practitioner_id}` : null],
        ['Patient', row.patient_name],
        [row.contact_kind === 'email' ? 'Email' : 'Phone', row.contact],
        // The verified sign-in, which can differ from the contact they chose to be answered at.
        ['Account', account.email],
        ['Language', row.language],
    ];
    const present = rows.filter((r): r is [string, string] => Boolean(r[1]));
    const html =
        `<h2 style="margin:0 0 16px;font:600 18px system-ui,sans-serif">${esc(subject)}</h2>` +
        '<table style="border-collapse:collapse;font:14px system-ui,sans-serif">' +
        present
            .map(
                ([l, v]) =>
                    `<tr><td style="padding:4px 16px 4px 0;color:#666">${esc(l)}</td>` +
                    `<td style="padding:4px 0"><strong>${esc(v)}</strong></td></tr>`
            )
            .join('') +
        '</table>' +
        `<p style="margin:16px 0 0;font:14px system-ui,sans-serif">${esc(READ_IN_ADMIN)} <a href="${esc(ADMIN_INQUIRIES)}">${esc(ADMIN_INQUIRIES)}</a></p>` +
        (link
            ? `<p style="margin:16px 0 0;font:14px system-ui,sans-serif">Profile: <a href="${esc(link)}">${esc(link)}</a></p>`
            : '');
    const text =
        present.map(([l, v]) => `${l}: ${v}`).join('\n') + `\n\n${READ_IN_ADMIN} ${ADMIN_INQUIRIES}` + (link ? `\n\nProfile: ${link}` : '');
    return { subject, html, text };
}

/**
 * Alerts the team through GoHighLevel. The patient's addresses are in the body
 * (GHL cannot set a reply-to), and the question itself is read in Admin. A
 * failure is logged and the patient still sees "sent": the question is stored,
 * and the daily unanswered-question reminder (api/stats.ts) catches it.
 */
async function sendEmail(row: InquiryRow, account: AuthUser): Promise<MailOutcome> {
    const cfg = ghlMailConfig();
    const team = teamRecipients(process.env);
    if (!cfg || team.length === 0) {
        console.error('[inquiry] team alert not sent: GHL_PIT_MEDSOCIETY or TEAM_NOTIFY_TO is not set');
        return 'not_configured';
    }
    const { subject, html } = renderTeamAlert(row, account);
    const r = await sendToTeam(cfg, team, { subject, html, source: 'MedSociety team alert' }, fetch, MAIL_TIMEOUT_MS);
    if (r.failed) console.error('[inquiry] team alert failed for', r.failed, 'of', team.length, 'addresses:', r.error);
    // sendToTeam stops at a 429, so the addresses after it were never tried: count them as not sent.
    return r.sent === team.length ? 'sent' : 'failed';
}

/**
 * The patient's receipt: who their question went to and what happens next, in
 * the language they wrote in. It does not quote the question: a medical
 * question does not belong in an ordinary e-mail. Exported for the self-test.
 * Wording matches the form's own success line (inquiry.successReply / inquiry.privacy).
 */
export function renderReceipt(row: InquiryRow): { subject: string; html: string; text: string } {
    const es = row.language === 'es';
    const clinic = row.provider_name ?? (es ? 'la clínica' : 'the clinic');
    const link = row.provider_id ? inLang(`${SITE}/providers/${row.provider_id}`, row.language) : null;
    const subject = es ? `Recibimos tu pregunta para ${clinic}` : `We received your question for ${clinic}`;
    const hi = es ? `Hola, ${row.patient_name}:` : `Hi ${row.patient_name},`;
    const got = es ? `Recibimos tu pregunta para ${clinic}.` : `We received your question for ${clinic}.`;
    const next = es
        ? `Qué sigue: contactaremos a ${clinic} por ti y te responderemos a ${row.contact} en cuanto tengamos su respuesta.`
        : `What happens next: we'll contact ${clinic} for you and get back to you at ${row.contact} as soon as we have their answer.`;
    const help = es
        ? '¿Quieres agregar algo o no has sabido de nosotros? Responde a este correo.'
        : 'Want to add something, or haven’t heard from us? Reply to this e-mail.';
    const privacy = es
        ? 'Solo MedSociety ve tus datos. Los compartimos con la clínica únicamente para responder tu pregunta.'
        : 'Only MedSociety sees your details. We share them with the clinic only to answer your question.';
    const linkLabel = es ? `Ver el perfil de ${clinic}` : `See ${clinic}'s profile`;

    const html = renderMail({
        lang: row.language,
        preheader: es ? 'Contactaremos a la clínica por ti.' : 'We will contact the clinic for you.',
        reason: privacy,
        sections: [{
            kicker: es ? 'Tu pregunta' : 'Your question', lang: row.language,
            heading: es ? 'Recibimos tu pregunta' : 'We received your question',
            greeting: hi,
            paragraphs: [got, next],
            after: [help],
            button: link ? { label: linkLabel, href: link } : undefined,
        }],
    });
    const text = [hi, '', got, '', next, ...(link ? ['', `${linkLabel}: ${link}`] : []), '', help, '', privacy].join('\n');
    return { subject, html, text };
}

/**
 * Sends the receipt to the account's verified e-mail, never to the typed
 * contact: that one is unconfirmed, and this must not mail strangers. Through
 * GoHighLevel; the patient's reply lands in the GHL inbox. Best-effort, like
 * the team alert.
 */
async function sendReceipt(row: InquiryRow, account: AuthUser): Promise<MailOutcome> {
    const cfg = ghlMailConfig();
    if (!cfg) {
        console.error('[inquiry] receipt not sent: GHL_PIT_MEDSOCIETY is not set');
        return 'not_configured';
    }
    const { subject, html } = renderReceipt(row);
    await ghlSendEmail(cfg, { to: account.email, name: row.patient_name, subject, html, source: 'MedSociety patient question' }, fetch, MAIL_TIMEOUT_MS);
    return 'sent';
}

/** A settled send as a MailOutcome: a throw (GHL down, timeout, refused token) is `failed`. */
export function outcomeOf(s: PromiseSettledResult<MailOutcome>): MailOutcome {
    return s.status === 'fulfilled' ? s.value : 'failed';
}

/**
 * Tells the doctor who manages the listing (an approved claim) that a patient wrote, without the
 * question: the team calls to pass it on. Nothing for an unclaimed listing. Best-effort.
 */
async function notifyDoctor(row: InquiryRow, url: string, key: string): Promise<void> {
    const cfg = ghlMailConfig();
    if (!cfg || !row.provider_id) return;
    const get = async (path: string) => fetch(`${url.replace(/\/$/, '')}${path}`, { headers: { apikey: key, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(MAIL_TIMEOUT_MS) });
    const c = await get(`/rest/v1/provider_claims?select=user_id&provider_id=eq.${encodeURIComponent(row.provider_id)}&status=eq.approved&limit=1`);
    if (!c.ok) return;
    const owner = ((await c.json().catch(() => [])) as { user_id?: string }[])[0]?.user_id;
    if (!owner) return;
    const u = await get(`/auth/v1/admin/users/${encodeURIComponent(owner)}`);
    if (!u.ok) return;
    const acct = (await u.json().catch(() => ({}))) as { email?: string; email_confirmed_at?: string | null; user_metadata?: { full_name?: string; name?: string } };
    if (!acct.email || !acct.email_confirmed_at) return;
    const { subject, html } = renderNewQuestion({ name: acct.user_metadata?.full_name ?? acct.user_metadata?.name ?? null, listing: row.provider_name ?? 'tu perfil' });
    await ghlSendEmail(cfg, { to: acct.email, name: acct.user_metadata?.full_name ?? null, subject, html, source: 'MedSociety new patient question' }, fetch, MAIL_TIMEOUT_MS);
}

/**
 * Server-side PostHog event, so revenue and leads are counted even when the
 * browser blocked or never sent its own. Fire-and-forget with a short timeout:
 * analytics must never delay or fail a webhook. No-op without the key.
 */
async function capture(event: string, distinctId: string, properties: Record<string, unknown>): Promise<void> {
    const key = process.env.VITE_POSTHOG_KEY ?? process.env.POSTHOG_KEY;
    if (!key) return;
    const host = (process.env.VITE_POSTHOG_HOST ?? process.env.POSTHOG_HOST ?? 'https://us.i.posthog.com').replace(/\/$/, '');
    try {
        await fetch(`${host}/capture/`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ api_key: key, event, distinct_id: distinctId, properties: { ...properties, source: 'server' } }),
            signal: AbortSignal.timeout(2000),
        });
    } catch { /* never surface an analytics failure */ }
}

export default async function handler(req: Req, res: Res) {
    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return res.status(405).json({ ok: false, error: 'method_not_allowed' });
    }

    const fwd = req.headers['x-forwarded-for'];
    const fwdValue = Array.isArray(fwd) ? fwd[0] : fwd;
    const ip = (fwdValue ?? '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
    if (rateLimited(ip)) return res.status(429).json({ ok: false, error: 'too_many' });

    // No token, no message. Checked before the body is even read.
    const token = bearerToken(req.headers.authorization);
    if (!token) return res.status(401).json({ ok: false, error: 'auth_required' });

    let body = req.body;
    if (typeof body === 'string') {
        try {
            body = JSON.parse(body);
        } catch {
            body = {};
        }
    }
    if (body === undefined) {
        // Dev server (and any runtime that doesn't pre-parse): read the stream.
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
            body = {};
        }
    }

    const parsed = parseInquiry(body);
    // Honeypot: look successful so a bot learns nothing, store nothing.
    if (!parsed.ok && parsed.honeypot) return res.status(200).json({ ok: true });
    if (!parsed.ok) return res.status(400).json({ ok: false, error: parsed.error });

    const url = process.env.VITE_SUPABASE_URL ?? process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) {
        console.error('[inquiry] misconfigured: Supabase URL or service role key missing');
        return res.status(500).json({ ok: false, error: 'server_error' });
    }

    // Verified only now, after the cheap checks, so malformed requests cost no
    // round trip. The anon key is enough for /auth/v1/user; the service key
    // is the fallback so a missing anon var cannot lock every patient out.
    const apikey = process.env.VITE_SUPABASE_ANON_KEY ?? process.env.SUPABASE_ANON_KEY ?? key;
    const user = await getAuthUser(token, url, apikey);
    if (!user) return res.status(401).json({ ok: false, error: 'auth_required' });

    // One account, not just one IP: signing up again from a new address does
    // not reset the count for the account that is already sending.
    if (rateLimited(`user:${user.id}`)) return res.status(429).json({ ok: false, error: 'too_many' });

    try {
        if (!(await insertRow({ ...parsed.row, user_id: user.id }, url, key))) {
            return res.status(500).json({ ok: false, error: 'server_error' });
        }
    } catch (e) {
        console.error('[inquiry] insert threw:', String(e).slice(0, 200));
        return res.status(500).json({ ok: false, error: 'server_error' });
    }

    // The same user id the browser identifies with, so this joins the visitor's
    // journey. Ids only: nothing the patient wrote leaves this function.
    await capture('inquiry_received', user.id, { provider_id: parsed.row.provider_id });

    // Side by side, each with its own timeout, so a slow mail service costs one wait, not two.
    const [alert, receipt, doctor] = await Promise.allSettled([sendEmail(parsed.row, user), sendReceipt(parsed.row, user), notifyDoctor(parsed.row, url, key)]);
    if (doctor.status === 'rejected') console.error('[inquiry] doctor notice threw:', String(doctor.reason).slice(0, 200));
    if (alert.status === 'rejected') console.error('[inquiry] email threw:', String(alert.reason).slice(0, 200));
    if (receipt.status === 'rejected') console.error('[inquiry] receipt threw:', String(receipt.reason).slice(0, 200));

    return res.status(200).json({ ok: true, team_alert: outcomeOf(alert), receipt: outcomeOf(receipt) });
}
