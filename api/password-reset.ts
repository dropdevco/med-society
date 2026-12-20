/**
 * POST /api/password-reset   { email, lang? }
 *
 * "Forgot my password". Supabase makes the one-time link (admin generate_link);
 * the e-mail itself goes through GoHighLevel like every other e-mail, in the
 * premium layout (api/_mail.ts), so it does not depend on Supabase's own mailer.
 *
 * Off unless PASSWORD_RESET=on (and VITE_PASSWORD_RESET=on shows the link): the
 * one-time link would stay readable in the GoHighLevel conversation. Admins are
 * never sent one even when it is on; they reset from the Supabase dashboard.
 *
 * When on, it always answers `{ ok: true }`, whether or not the address has an account, so
 * the form cannot be used to find out who is registered. At most 3 links an hour
 * per address and 10 an hour per IP (in memory, per server instance: it blunts a
 * noisy client, it does not stop a determined one; Supabase has its own limits).
 *
 * The link lands on /reset-password, which asks for the new password. If that
 * address is not on Supabase's redirect allowlist, Supabase falls back to the
 * site root and the app sends a recovery session on to /reset-password itself.
 *
 * ── Env ──────────────────────────────────────────────────────────────────────
 *   PASSWORD_RESET ("on" to enable), VITE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
 *   GHL_PIT_MEDSOCIETY, EMAIL_FROM
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ghlMailConfig, ghlSendEmail } from './_ghlMail.js';
import { esc, hello, renderMail } from './_mail.js';

type Req = IncomingMessage & { body?: unknown; socket?: { remoteAddress?: string } };
type Res = ServerResponse & { status: (code: number) => Res; json: (body: unknown) => void };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const HOUR = 3600_000;
const hits = new Map<string, number[]>();

function limited(key: string, max: number, now = Date.now()): boolean {
    const recent = (hits.get(key) ?? []).filter((t) => now - t < HOUR);
    if (recent.length >= max) { hits.set(key, recent); return true; }
    recent.push(now);
    hits.set(key, recent);
    return false;
}

/** Subject and HTML of the reset e-mail. Exported for the self-test. */
export function renderReset(opts: { link: string; name?: string | null; lang: 'es' | 'en' }): { subject: string; html: string } {
    const es = opts.lang === 'es';
    return {
        subject: es ? 'Restablece tu contraseña de MedSociety' : 'Reset your MedSociety password',
        html: renderMail({
            lang: opts.lang,
            preheader: es ? 'Este enlace funciona una sola vez y vence en una hora.' : 'This link works once and expires in one hour.',
            reason: es ? 'Recibes esto porque alguien pidió restablecer la contraseña de esta cuenta.' : 'You get this because someone asked to reset the password on this account.',
            sections: [{
                kicker: es ? 'Tu cuenta' : 'Your account',
                heading: es ? 'Elige una contraseña nueva' : 'Choose a new password',
                greeting: hello(opts.name, opts.lang),
                paragraphs: [es
                    ? 'Pediste restablecer tu contraseña. Toca el botón y elige una nueva. El enlace funciona una sola vez y vence en una hora.'
                    : 'You asked to reset your password. Tap the button and choose a new one. The link works once and expires in one hour.'],
                button: { label: es ? 'Elegir mi contraseña' : 'Choose my password', href: opts.link },
                after: [es
                    ? '¿No fuiste tú? Ignora este correo: tu contraseña no cambia hasta que uses el enlace.'
                    : 'Not you? Ignore this e-mail: your password does not change unless the link is used.'],
                lang: opts.lang,
            }],
        }),
    };
}

async function readBody(req: Req): Promise<Record<string, unknown>> {
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
    if (body === undefined) {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = {}; }
    }
    return (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
}

export default async function handler(req: Req, res: Res) {
    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return res.status(405).json({ ok: false, error: 'method_not_allowed' });
    }
    if (process.env.PASSWORD_RESET !== 'on') return res.status(404).json({ ok: false, error: 'not_enabled' });
    const body = await readBody(req);
    const email = String(body.email ?? '').trim().toLowerCase();
    const lang: 'es' | 'en' = body.lang === 'en' ? 'en' : 'es';
    if (!EMAIL.test(email) || email.length > 200) return res.status(400).json({ ok: false, error: 'bad_email' });

    // The same answer every time from here on: nothing below says whether the account exists.
    const done = () => res.status(200).json({ ok: true });
    const ip = String(req.headers['x-forwarded-for'] ?? req.socket?.remoteAddress ?? 'unknown').split(',')[0].trim();
    if (limited(`ip:${ip}`, 10) || limited(`email:${email}`, 3)) return done();

    const url = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').replace(/\/$/, '');
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    const cfg = ghlMailConfig();
    if (!url || !key || !cfg) {
        console.error('[password-reset] not configured: Supabase service key or GHL_PIT_MEDSOCIETY missing');
        return res.status(503).json({ ok: false, error: 'not_configured' });
    }
    const site = (process.env.PUBLIC_SITE_URL || 'https://medsociety.one').replace(/\/$/, '');

    try {
        // Admin rights go by e-mail address. If the list cannot be read, send nothing.
        const admin = await fetch(`${url}/rest/v1/app_admins?select=email&email=eq.${encodeURIComponent(email)}`, {
            headers: { apikey: key, Authorization: `Bearer ${key}` },
            signal: AbortSignal.timeout(4000),
        });
        if (!admin.ok || ((await admin.json()) as unknown[]).length > 0) return done();

        const r = await fetch(`${url}/auth/v1/admin/generate_link`, {
            method: 'POST',
            headers: { apikey: key, Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
            body: JSON.stringify({ type: 'recovery', email, redirect_to: `${site}/reset-password` }),
            signal: AbortSignal.timeout(6000),
        });
        if (!r.ok) return done(); // no such account (or not allowed): say nothing
        const data = (await r.json()) as { action_link?: string; user_metadata?: { full_name?: string; name?: string } };
        const link = data.action_link;
        if (!link || !/^https:\/\//.test(link)) return done();
        const name = data.user_metadata?.full_name ?? data.user_metadata?.name ?? null;
        const { subject, html } = renderReset({ link, name, lang });
        await ghlSendEmail(cfg, { to: email, name, subject, html, source: 'MedSociety password reset' });
    } catch (e) {
        console.error('[password-reset] failed:', esc(String(e).slice(0, 200)));
    }
    return done();
}
