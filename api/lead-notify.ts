/**
 * E-mail to the team for every "Get listed" / pricing-form submission, through
 * GoHighLevel (api/_ghlMail.ts). Never Resend.
 *
 * Rows land in `public.leads` (supabase/migrations/0001_leads.sql) from the
 * browser. This function drains the ones not yet e-mailed (migration 0083:
 * lead_notify_take / lead_notify_done), the way api/claim-notify.ts drains its
 * queue. No Supabase Database Webhook is needed or wanted: with one as well,
 * every lead would be reported twice.
 *
 *   POST /api/lead-notify   the browser asks right after a submission. No sign-in
 *                           is needed: it carries nothing, and all it can do is send
 *                           what is already stored, at most once every 15 seconds
 *                           per server instance.
 *   GET  /api/lead-notify   the daily cron (Authorization: Bearer CRON_SECRET); it
 *                           picks up whatever the POST missed.
 *
 * Claim requests (message starting "Claim request") are not e-mailed from here:
 * api/claim-notify.ts already alerts the team about each claim.
 *
 * ── Env (server-only) ────────────────────────────────────────────────────────
 *   VITE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   required
 *   GHL_PIT_MEDSOCIETY, TEAM_NOTIFY_TO, EMAIL_FROM  see api/_ghlMail.ts
 *   LEAD_NOTIFY_TO          optional: a different list for leads only
 *   CRON_SECRET             for the daily cron
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ghlMailConfig, ghlTokenRejected, sendToTeam, teamRecipients, type GhlMailConfig } from './_ghlMail.js';

type Req = IncomingMessage & { body?: unknown };
type Res = ServerResponse & {
    status: (code: number) => Res;
    json: (body: unknown) => void;
};

/** Columns we render; mirrors lead_notify_take. */
export interface LeadRecord {
    id?: string;
    created_at?: string;
    clinic?: string;
    contact?: string;
    email?: string;
    phone?: string | null;
    specialty?: string | null;
    city?: string | null;
    message?: string | null;
    locale?: string | null;
    plan?: string | null;
}

const BATCH = 20;
const MIN_GAP_MS = 15_000;
let lastBrowserDrain = 0;

/** Escapes interpolated lead text so a submission can't inject HTML. */
function esc(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/** A claim request: claim-notify tells the team about those. Exported for the self-test. */
export const isClaimLead = (lead: LeadRecord) => lead.plan === 'claim' || /^Claim (request|awaiting review)/i.test(lead.message ?? '');

/** Subject and HTML for one lead. GHL cannot set a reply-to, so the lead's address is a link in the body. Exported for the self-test. */
export function renderEmail(lead: LeadRecord): { subject: string; html: string } {
    const rows: [string, string | null | undefined][] = [
        ['Clinic', lead.clinic],
        ['Contact', lead.contact],
        ['Email', lead.email],
        ['Phone', lead.phone],
        ['Specialty', lead.specialty],
        ['City', lead.city],
        ['Plan clicked', lead.plan],
        ['Language', lead.locale],
    ];
    const present = rows.filter(([, v]) => v);
    const subject = `New listing request: ${lead.clinic ?? 'unknown clinic'}`;

    const html =
        `<h2 style="margin:0 0 16px;font:600 18px system-ui,sans-serif">${esc(subject)}</h2>` +
        '<table style="border-collapse:collapse;font:14px system-ui,sans-serif">' +
        present
            .map(
                ([label, value]) =>
                    `<tr><td style="padding:4px 16px 4px 0;color:#666">${esc(label)}</td>` +
                    `<td style="padding:4px 0"><strong>${esc(value)}</strong></td></tr>`
            )
            .join('') +
        '</table>' +
        (lead.message
            ? `<p style="margin:16px 0 0;font:14px system-ui,sans-serif;white-space:pre-wrap">${esc(lead.message)}</p>`
            : '') +
        (lead.email
            ? `<p style="margin:24px 0 0"><a href="mailto:${esc(lead.email)}" ` +
              `style="font:14px system-ui,sans-serif">Write to ${esc(lead.contact ?? lead.email)} (${esc(lead.email)})</a></p>`
            : '');
    return { subject, html };
}

interface Db { url: string; key: string }

async function rpc<T>(db: Db, fn: string, args: Record<string, unknown>): Promise<T> {
    const r = await fetch(`${db.url}/rest/v1/rpc/${fn}`, {
        method: 'POST',
        headers: { apikey: db.key, Authorization: `Bearer ${db.key}`, 'content-type': 'application/json' },
        body: JSON.stringify(args),
    });
    if (!r.ok) throw new Error(`${fn} ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
    const text = await r.text();
    return (text ? JSON.parse(text) : null) as T;
}

/** Sends every lead not yet e-mailed, up to one batch. Never throws for a send; failures stay queued. */
export async function drainLeads(
    db: Db, cfg: GhlMailConfig, team: string[], f: typeof fetch = fetch,
): Promise<{ sent: number; failed: number; skipped: number; limited: boolean }> {
    const rows = (await rpc<(LeadRecord & { id: string })[]>(db, 'lead_notify_take', { p_limit: BATCH })) ?? [];
    let sent = 0, failed = 0, skipped = 0, limited = false;
    for (const lead of rows) {
        if (limited) {
            // GHL's limit: give the try back, the next run sends it.
            await rpc(db, 'lead_notify_release', { p_id: lead.id }).catch(() => undefined);
            continue;
        }
        if (isClaimLead(lead)) {
            skipped++;
            await rpc(db, 'lead_notify_done', { p_id: lead.id, p_ok: true }).catch(() => undefined);
            continue;
        }
        const { subject, html } = renderEmail(lead);
        const r = await sendToTeam(cfg, team, { subject, html, source: 'MedSociety team alert' }, f);
        if (r.sent > 0) {
            // One address got it: the team has been told.
            sent++;
            await rpc(db, 'lead_notify_done', { p_id: lead.id, p_ok: true }).catch(() => undefined);
        } else if (r.rateLimited) {
            limited = true;
            await rpc(db, 'lead_notify_release', { p_id: lead.id }).catch(() => undefined);
        } else {
            failed++;
            await rpc(db, 'lead_notify_done', { p_id: lead.id, p_ok: false, p_error: r.error ?? 'send failed' }).catch(() => undefined);
        }
    }
    return { sent, failed, skipped, limited };
}

export default async function handler(req: Req, res: Res) {
    if (req.method !== 'GET' && req.method !== 'POST') {
        res.setHeader('Allow', 'GET, POST');
        return res.status(405).json({ error: 'method_not_allowed' });
    }

    if (req.method === 'GET') {
        const secret = process.env.CRON_SECRET;
        if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: 'unauthorized' });
    } else {
        // The browser's ping: at most one drain every MIN_GAP_MS on this instance.
        const now = Date.now();
        if (now - lastBrowserDrain < MIN_GAP_MS) return res.status(202).json({ ok: true, throttled: true });
        lastBrowserDrain = now;
    }

    const db: Db = {
        url: (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').replace(/\/$/, ''),
        key: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    };
    const cfg = ghlMailConfig();
    const team = teamRecipients(process.env, 'LEAD_NOTIFY_TO');
    if (!db.url || !db.key || !cfg || team.length === 0) {
        console.error('[lead-notify] misconfigured: Supabase, GHL_PIT_MEDSOCIETY or TEAM_NOTIFY_TO is missing');
        return res.status(503).json({ error: 'not_configured' });
    }
    // A rejected token would use up each lead's five tries without sending anything.
    if (await ghlTokenRejected(cfg)) {
        console.error('[lead-notify] GHL rejected the token (401); nothing was taken');
        return res.status(503).json({ error: 'ghl_token_rejected' });
    }

    try {
        const out = await drainLeads(db, cfg, team);
        if (out.failed) console.error(`[lead-notify] ${out.failed} lead e-mail(s) failed; they stay queued`);
        return res.status(200).json({ ok: true, ...out });
    } catch (err) {
        console.error('[lead-notify]', (err as Error).message);
        return res.status(500).json({ error: 'drain_failed' });
    }
}
