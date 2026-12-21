/**
 * E-mail to a patient, sent through GoHighLevel (GHL), the way api/claim-notify.ts
 * sends claim e-mails. Not Resend. Used by api/appointment-notify.ts and
 * api/inquiry.ts (the patient's receipt).
 *
 * The leading underscore keeps Vercel from deploying this as a function of its own.
 *
 * How it sends: find-or-create the GHL contact for the address (no tags, so an
 * upsert never touches a customer's billing tags), then send an Email message in
 * that contact's conversation. A patient's reply lands in the same GHL
 * conversation, which is where the team answers it.
 *
 * The site's own e-mail all goes through GoHighLevel; Resend is not used anywhere. Not all
 * of it through this file: claim-notify.ts, team-invite.ts and booking-record.ts send through
 * GHL themselves. Sign-up confirmations and password resets are
 * sent by Supabase Auth, not by us.
 *
 * ── Env (server-only) ───────────────────────────────────────────────────────
 *   GHL_PIT_MEDSOCIETY       required. Scopes: contacts.write, conversations/message.write
 *   GHL_LOCATION_MEDSOCIETY  defaults to the MedSociety location
 *   TEAM_NOTIFY_TO           where every alert for the team goes (comma-separated). One address
 *                            for everything. A job can have its own list (CLAIM_NOTIFY_TO,
 *                            FEEDBACK_NOTIFY_TO, REVIEW_ALERT_TO) but none is needed.
 *                            LEAD_NOTIFY_TO is still read as a last resort, for old setups.
 *   EMAIL_FROM               the sender every e-mail uses, "MedSociety <address>"; the address must
 *                            be one GHL is set up to send from. Unset: GHL's default sender.
 *   PATIENT_EMAIL_FROM       optional, overrides EMAIL_FROM for e-mail to patients.
 *
 * GHL API versions are per endpoint: contacts/upsert 2021-07-28, conversations/messages 2021-04-15.
 */

const GHL_BASE = 'https://services.leadconnectorhq.com';
const DEFAULT_LOCATION = 'HkBNfpRezC5hRkWJaeSx';

export interface GhlMailConfig {
    pit: string;
    location: string;
    /** The patient-facing sender, or null for GHL's default. */
    from: string | null;
}

/** null when there is no GHL token: nothing can be sent. */
export function ghlMailConfig(env: Record<string, string | undefined> = process.env): GhlMailConfig | null {
    const pit = (env.GHL_PIT_MEDSOCIETY ?? '').trim();
    if (!pit) return null;
    return {
        pit,
        location: (env.GHL_LOCATION_MEDSOCIETY ?? '').trim() || DEFAULT_LOCATION,
        from: (env.PATIENT_EMAIL_FROM ?? '').trim() || (env.EMAIL_FROM ?? '').trim() || null,
    };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** "a@x.com, B@y.com;c@z.com" → valid, lower-cased, de-duplicated addresses. */
export function emailList(v: string | undefined | null): string[] {
    const out: string[] = [];
    for (const raw of String(v ?? '').split(/[,;\s]+/)) {
        const a = raw.trim().toLowerCase();
        if (EMAIL_RE.test(a) && !out.includes(a)) out.push(a);
    }
    return out;
}

/**
 * Who gets the team's alerts: the first of `specific` (names of settings, such as
 * 'CLAIM_NOTIFY_TO') that holds an address, else TEAM_NOTIFY_TO, else LEAD_NOTIFY_TO.
 * Empty when nothing is set: callers say so in the log instead of sending nowhere.
 */
export function teamRecipients(env: Record<string, string | undefined> = process.env, ...specific: string[]): string[] {
    for (const key of [...specific, 'TEAM_NOTIFY_TO', 'LEAD_NOTIFY_TO']) {
        const list = emailList(env[key]);
        if (list.length) return list;
    }
    return [];
}

/** The sender for a job that has its own setting (e.g. CLAIM_EMAIL_FROM), else EMAIL_FROM, else null. */
export function senderFor(env: Record<string, string | undefined> = process.env, ...specific: string[]): string | null {
    for (const key of [...specific, 'EMAIL_FROM']) {
        const v = (env[key] ?? '').trim();
        if (v) return v;
    }
    return null;
}

const escHtml = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Plain lines as the paragraphs of a short alert e-mail; web addresses become links. */
export function htmlFromLines(lines: string[]): string {
    const linked = (l: string) => escHtml(l).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`);
    return `<div style="font:14px system-ui,sans-serif">${lines.map((l) => `<p style="margin:0 0 6px">${linked(l)}</p>`).join('')}</div>`;
}

export interface MailToSend {
    to: string;
    /** The patient's name, for the contact. */
    name: string | null;
    subject: string;
    html: string;
    /** Where the contact came from, as GHL shows it. */
    source: string;
}

type Fetch = typeof fetch;

/**
 * GHL answered 429. It allows about ten messages a minute to one contact, and
 * every team alert goes to the same contact, so a burst (a few claims at once)
 * can hit it. It is not the e-mail's fault: queues give the try back and stop
 * the batch (see rateLimited), and the next run sends the rest.
 */
export class GhlRateLimited extends Error {
    constructor(detail: string) { super(`GHL send 429: ${detail}`); this.name = 'GhlRateLimited'; }
}
export const rateLimited = (e: unknown): boolean => e instanceof GhlRateLimited || /\b429\b/.test(String((e as Error)?.message ?? e));

async function post(
    f: Fetch, cfg: GhlMailConfig, path: string, version: string, payload: unknown, timeoutMs: number,
): Promise<{ ok: boolean; status: number; json: Record<string, unknown> | null; text: string }> {
    const r = await f(`${GHL_BASE}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.pit}`, Version: version, 'content-type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await r.text().catch(() => '');
    let json: Record<string, unknown> | null = null;
    try { json = JSON.parse(text) as Record<string, unknown>; } catch { json = null; }
    return { ok: r.ok, status: r.status, json, text };
}

/**
 * Sends one e-mail. Throws on any failure; the callers treat sending as best-effort
 * or report it to an admin. The error text can hold GHL's answer but never the token.
 * Each of the two GHL calls has its own timeout.
 */
export async function ghlSendEmail(cfg: GhlMailConfig, mail: MailToSend, f: Fetch = fetch, timeoutMs = 6000): Promise<string> {
    const contact: Record<string, unknown> = { locationId: cfg.location, email: mail.to.toLowerCase(), source: mail.source };
    if (mail.name) contact.name = mail.name;
    const up = await post(f, cfg, '/contacts/upsert', '2021-07-28', contact, timeoutMs);
    const contactId = (up.json?.contact as { id?: unknown } | undefined)?.id;
    if (up.status === 429) throw new GhlRateLimited(up.text.slice(0, 200));
    if (!up.ok || typeof contactId !== 'string') throw new Error(`GHL contact upsert ${up.status}: ${up.text.slice(0, 200)}`);

    const message: Record<string, unknown> = { type: 'Email', contactId, subject: mail.subject, html: mail.html };
    if (cfg.from) message.emailFrom = cfg.from;
    const sent = await post(f, cfg, '/conversations/messages', '2021-04-15', message, timeoutMs);
    if (sent.status === 429) throw new GhlRateLimited(sent.text.slice(0, 200));
    if (!sent.ok) throw new Error(`GHL send ${sent.status}: ${sent.text.slice(0, 200)}`);
    const id = sent.json?.messageId ?? sent.json?.emailMessageId ?? sent.json?.id;
    return typeof id === 'string' ? id : '';
}

/**
 * Sends one alert to every team address, one after the other. Never throws: the
 * caller decides what a failure means. `error` is the last failure's text.
 */
export async function sendToTeam(
    cfg: GhlMailConfig,
    to: string[],
    mail: { subject: string; html: string; source: string },
    f: Fetch = fetch,
    timeoutMs = 6000,
): Promise<{ sent: number; failed: number; error: string | null; rateLimited: boolean }> {
    let sent = 0, failed = 0, error: string | null = null, limited = false;
    for (const address of to) {
        try {
            await ghlSendEmail(cfg, { to: address, name: null, subject: mail.subject, html: mail.html, source: mail.source }, f, timeoutMs);
            sent++;
        } catch (e) {
            failed++;
            error = String((e as Error).message ?? e).slice(0, 200);
            if (rateLimited(e)) { limited = true; break; }
        }
    }
    return { sent, failed, error, rateLimited: limited };
}

export type SendResult = { ok: true; id: string } | { ok: false; error: string };

/**
 * Sends many e-mails, a few at a time, within a time budget so a serverless
 * function is never cut off halfway. Results come back in the order of `mails`;
 * anything not reached before the budget ran out is `{ ok: false, error: 'deadline' }`,
 * and once GHL says 429 the rest are `{ ok: false, error: 'rate_limited' }` without being tried;
 * both can be retried by the next run.
 */
export async function sendMany(
    cfg: GhlMailConfig,
    mails: MailToSend[],
    opts: { concurrency?: number; budgetMs?: number; timeoutMs?: number } = {},
    f: Fetch = fetch,
): Promise<SendResult[]> {
    const results: SendResult[] = new Array(mails.length);
    const stopAt = Date.now() + (opts.budgetMs ?? 40_000);
    let next = 0;
    let limited = false;
    const worker = async () => {
        for (;;) {
            const i = next++;
            if (i >= mails.length) return;
            if (Date.now() > stopAt) { results[i] = { ok: false, error: 'deadline' }; continue; }
            if (limited) { results[i] = { ok: false, error: 'rate_limited' }; continue; }
            try {
                results[i] = { ok: true, id: await ghlSendEmail(cfg, mails[i], f, opts.timeoutMs ?? 6000) };
            } catch (e) {
                if (rateLimited(e)) limited = true;
                results[i] = { ok: false, error: limited ? 'rate_limited' : String((e as Error).message ?? e).slice(0, 200) };
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 4, mails.length) }, worker));
    return results;
}

/**
 * Asks GHL whether the token is accepted, before a job takes work off a queue.
 * Only an outright 401 counts as "rejected": a missing scope (403), a slow
 * answer or an outage must not stop sending that might still work. A rejected
 * token otherwise uses up each queued e-mail's five attempts without sending.
 */
export async function ghlTokenRejected(cfg: GhlMailConfig, f: Fetch = fetch): Promise<boolean> {
    try {
        const r = await f(`${GHL_BASE}/contacts/?locationId=${encodeURIComponent(cfg.location)}&limit=1`, {
            headers: { Authorization: `Bearer ${cfg.pit}`, Version: '2021-07-28', Accept: 'application/json' },
            signal: AbortSignal.timeout(5000),
        });
        return r.status === 401;
    } catch {
        return false;
    }
}
