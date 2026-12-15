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
 * ── Env (server-only) ───────────────────────────────────────────────────────
 *   GHL_PIT_MEDSOCIETY       required. Scopes: contacts.write, conversations/message.write
 *   GHL_LOCATION_MEDSOCIETY  defaults to the MedSociety location
 *   PATIENT_EMAIL_FROM       the sender patients see, "MedSociety <address>"; the address must be
 *                            one GHL is set up to send from. Unset: GHL's default sender.
 *                            Separate from CLAIM_EMAIL_FROM on purpose.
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
        from: (env.PATIENT_EMAIL_FROM ?? '').trim() || null,
    };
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
    if (!up.ok || typeof contactId !== 'string') throw new Error(`GHL contact upsert ${up.status}: ${up.text.slice(0, 200)}`);

    const message: Record<string, unknown> = { type: 'Email', contactId, subject: mail.subject, html: mail.html };
    if (cfg.from) message.emailFrom = cfg.from;
    const sent = await post(f, cfg, '/conversations/messages', '2021-04-15', message, timeoutMs);
    if (!sent.ok) throw new Error(`GHL send ${sent.status}: ${sent.text.slice(0, 200)}`);
    const id = sent.json?.messageId ?? sent.json?.emailMessageId ?? sent.json?.id;
    return typeof id === 'string' ? id : '';
}
