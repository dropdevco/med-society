/**
 * Claim e-mails, sent through GHL.
 *
 * The database queues one row in public.claim_emails per e-mail-worthy claim
 * status change (migration 0048), in the same transaction as the change. This
 * function takes queued rows and sends them:
 *
 *   claimant_received    "we received your claim, here is what happens next"
 *   claimant_needs_info  the reviewer's question, and where to answer it
 *   claimant_approved    "the listing is yours", with the dashboard link
 *   claimant_rejected    the reviewer's reason, and when they may try again
 *   team_new_claim       to the team: a claim is waiting in /admin
 *   team_needs_person    to the team: the rules could not approve it, and why
 *   team_auto_approved   to the team: the rules approved it
 *
 * The same drain sends one more e-mail, from public.doctor_request_emails
 * (migration 0068): the link to their profile, to a doctor, queued only when an
 * admin has checked the listing and pressed send in /add-doctor or /admin.
 *
 * Every claimant e-mail is in both languages, Spanish first for a Mexican
 * listing. No e-mail ever carries the claimant's documents or ID numbers.
 *
 * Before draining, it can judge pending claims with the auto-approval rules
 * (shared/claimRules.ts, migration 0081, ADR 0024): CLAIM_AUTO_APPROVE=shadow
 * records what the rules would do; =on approves the claims that pass, queues
 * the approval e-mail and a team_auto_approved notice to CLAIM_NOTIFY_TO.
 * Unset, it does nothing.
 *
 * Who calls it:
 *   POST  the browser, right after a claim is submitted or decided, with the
 *         user's Supabase access token. It only sends what the database already
 *         queued, so a caller cannot make it mail anything else.
 *   GET   ?job=drain, the daily Vercel cron (Authorization: Bearer CRON_SECRET),
 *         for anything the POST missed.
 *   GET   ?job=pending, the daily Vercel cron: one e-mail to CLAIM_NOTIFY_TO
 *         listing every claim still waiting for a person, oldest first.
 *         Nothing waiting, nothing sent. Reads claim_pending_digest (0081).
 *   GET   ?job=review, the daily Vercel cron: one e-mail to REVIEW_ALERT_TO
 *         listing the records the AI match scorer judged in the last day near
 *         the 80 auto-link bar (REVIEW_ALERT_BAND, default 70-89, either side)
 *         and every cédula conflict it saw. Nothing to report, nothing sent.
 *         Reads review_near_bar (migration 0055); docs/adr/0014.
 *   GET   ?job=cleanup, the daily Vercel cron: deletes claim documents (photo
 *         ID, cédula) whose retention period has ended, 90 days after the claim
 *         stopped needing them (migration 0081 section 6). Off unless
 *         CLAIM_DOC_CLEANUP is "dry" (count only) or "on". Needs no GHL token.
 *
 * ── Setup (Vercel → Settings → Environment Variables, server-side) ──────────
 *   VITE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   required
 *   GHL_PIT_MEDSOCIETY       required. The token needs the scopes
 *                            contacts.write and conversations/message.write
 *   GHL_LOCATION_MEDSOCIETY  defaults to the MedSociety location
 *   CLAIM_NOTIFY_TO          team inboxes, comma-separated (falls back to
 *                            TEAM_NOTIFY_TO, then LEAD_NOTIFY_TO). Each becomes a GHL contact.
 *   CLAIM_EMAIL_FROM         optional sender address; GHL's default otherwise
 *   REVIEW_ALERT_TO          who gets the scorer alert, comma-separated (falls
 *                            back to CLAIM_NOTIFY_TO, then LEAD_NOTIFY_TO)
 *   REVIEW_ALERT_BAND        "low-high" scores to report, default 70-89
 *   PUBLIC_SITE_URL          defaults to https://medsociety.one
 *   CRON_SECRET              for the daily drain
 *   CLAIM_AUTO_APPROVE       off (default) | shadow | on. ADR 0024
 *   CLAIM_AUTO_DAILY_CAP     auto-approvals per rolling 24 h, default 10
 *   CLAIM_DOC_READ           off (default) | on: Claude reads the ID and cédula
 *                            document (api/_claimDocs.ts). Privacy decision first
 *   ANTHROPIC_API_KEY        needed when CLAIM_DOC_READ is on
 *   CLAIM_DOC_MODEL          default claude-opus-5-5
 *   CLAIM_DOC_CLEANUP        off (default) | dry | on: delete expired claim documents
 *
 * GHL API versions are per endpoint: contacts/upsert 2021-07-28,
 * conversations/messages 2021-04-15.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { autoMode, dailyCap, docReadMode, evaluateClaim, type AutoMode, type ClaimEvaluation, type ClaimFacts } from '../shared/claimRules.js';
import { DEFAULT_DOC_MODEL, readClaimDocuments } from './_claimDocs.js';

type Req = IncomingMessage & { body?: unknown; query?: Record<string, string | string[]> };
type Res = ServerResponse & { status: (code: number) => Res; json: (body: unknown) => void };

const GHL_BASE = 'https://services.leadconnectorhq.com';
const DEFAULT_LOCATION = 'HkBNfpRezC5hRkWJaeSx';
const BATCH = 20;

export type EmailKind = 'claimant_received' | 'team_new_claim' | 'claimant_needs_info' | 'claimant_approved' | 'claimant_rejected' | 'team_auto_approved' | 'team_needs_person';

export interface QueuedEmail {
    id: string;
    kind: EmailKind;
    claim_id: string;
    attempts: number;
    claimant_email: string | null;
    legal_name: string | null;
    claimant_role: string | null;
    review_note: string | null;
    provider_id: string;
    provider_name: string;
    provider_city: string | null;
    provider_country: string | null;
    /** team_needs_person: why the rules left it to a person (0081). Missing before that migration. */
    auto_reasons?: string[] | null;
}

/** Vercel reads this: sending and judging together stay well under a minute. */
export const config = { maxDuration: 60 };

interface Cfg {
    url: string;
    key: string;
    pit: string;
    location: string;
    team: string[];
    /** Who gets the daily scorer alert. */
    review: string[];
    band: { low: number; high: number };
    from: string | null;
    site: string;
    /** CLAIM_AUTO_APPROVE: off (default), shadow (record only) or on. ADR 0024. */
    auto: AutoMode;
    /** CLAIM_AUTO_DAILY_CAP: auto-approvals per rolling 24 hours. */
    autoCap: number;
    /** CLAIM_DOC_READ: "on" has Claude read the ID and cédula document (api/_claimDocs.ts). */
    docRead: 'off' | 'on';
    anthropicKey: string;
    docModel: string;
    /** CLAIM_DOC_CLEANUP: off (default), dry (count only) or on (delete). */
    docCleanup: CleanupMode;
}

export function claimConfig(): Cfg {
    const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s));
    return {
        url: (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').replace(/\/$/, ''),
        key: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
        pit: process.env.GHL_PIT_MEDSOCIETY || '',
        location: process.env.GHL_LOCATION_MEDSOCIETY || DEFAULT_LOCATION,
        team: list(process.env.CLAIM_NOTIFY_TO || process.env.TEAM_NOTIFY_TO || process.env.LEAD_NOTIFY_TO),
        review: list(process.env.REVIEW_ALERT_TO || process.env.CLAIM_NOTIFY_TO || process.env.TEAM_NOTIFY_TO || process.env.LEAD_NOTIFY_TO),
        band: parseBand(process.env.REVIEW_ALERT_BAND),
        from: (process.env.CLAIM_EMAIL_FROM || '').trim() || null,
        site: (process.env.PUBLIC_SITE_URL || 'https://medsociety.one').replace(/\/$/, ''),
        auto: autoMode(process.env.CLAIM_AUTO_APPROVE),
        autoCap: dailyCap(process.env.CLAIM_AUTO_DAILY_CAP),
        docRead: docReadMode(process.env.CLAIM_DOC_READ),
        anthropicKey: process.env.ANTHROPIC_API_KEY || '',
        docModel: (process.env.CLAIM_DOC_MODEL || '').trim() || DEFAULT_DOC_MODEL,
        docCleanup: cleanupMode(process.env.CLAIM_DOC_CLEANUP),
    };
}

/** "70-89" → { low: 70, high: 89 }; anything unreadable falls back to 70-89. Exported for the self-test. */
export function parseBand(v: string | undefined): { low: number; high: number } {
    const m = /^\s*(\d{1,3})\s*-\s*(\d{1,3})\s*$/.exec(v ?? '');
    const low = m ? Number(m[1]) : NaN, high = m ? Number(m[2]) : NaN;
    return m && low <= high && high <= 100 ? { low, high } : { low: 70, high: 89 };
}

// ── Rendering ───────────────────────────────────────────────────────────────
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** `after`: paragraphs that follow the quote, so text that introduces the quote ("The reason:") sits right above it. */
interface Block { heading: string; paragraphs: string[]; button?: { label: string; href: string }; quote?: string; after?: string[] }

const para = (p: string) => `<p style="margin:0 0 12px;font:15px/1.55 system-ui,sans-serif;color:#27384a">${esc(p)}</p>`;

function blockHtml(b: Block): string {
    return [
        `<h2 style="margin:0 0 12px;font:700 19px/1.3 system-ui,sans-serif;color:#0b1f33">${esc(b.heading)}</h2>`,
        ...b.paragraphs.map(para),
        b.quote ? `<blockquote style="margin:0 0 14px;padding:10px 14px;border-left:3px solid #c98a12;background:#fbf6ea;font:15px/1.55 system-ui,sans-serif;color:#27384a;white-space:pre-wrap">${esc(b.quote)}</blockquote>` : '',
        ...(b.after ?? []).map(para),
        b.button ? `<p style="margin:16px 0 4px"><a href="${esc(b.button.href)}" style="display:inline-block;padding:11px 18px;border-radius:999px;background:#0e7a5f;color:#fff;font:600 15px system-ui,sans-serif;text-decoration:none">${esc(b.button.label)}</a></p>` : '',
    ].join('');
}

function page(blocks: Block[]): string {
    const body = blocks.map(blockHtml).join('<hr style="border:0;border-top:1px solid #dfe5ea;margin:26px 0">');
    return `<div style="max-width:560px;margin:0 auto;padding:24px 20px">${body}`
        + `<p style="margin:28px 0 0;font:12px/1.5 system-ui,sans-serif;color:#6b7b8a">MedSociety · medsociety.one</p></div>`;
}

/**
 * The "your listing is approved" e-mail: branded, both languages (Spanish
 * first unless the listing is in the US), a link to the listing and the
 * dashboard, and three first steps, each one something the dashboard can do today. The same e-mail whether a person or the
 * auto-approval rules approved the claim. Carries only the listing's name and
 * the claimant's own name: never an ID number, a document or contact data.
 * Table layout and inline styles, so it holds together in Gmail and Outlook.
 */
export function renderApprovedHtml(e: Pick<QueuedEmail, 'legal_name' | 'provider_id' | 'provider_name' | 'provider_country'>, site: string): string {
    const ink = '#1b1d22', accent = '#0f6b52', soft = '#e9f5f0', muted = '#5c6670', line = '#e3e7ea';
    const font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
    const name = (e.legal_name || '').trim();
    const listingUrl = `${site}/providers/${e.provider_id}`;
    const dash = `${site}/dashboard`;
    const spanishFirst = (e.provider_country || 'MX') !== 'US';
    const listing = esc(e.provider_name);

    const btn = (label: string, href: string, solid: boolean) =>
        `<a href="${esc(href)}" style="display:inline-block;margin:0 8px 8px 0;padding:12px 20px;border-radius:999px;`
        + (solid ? `background:${ink};color:#ffffff;border:1px solid ${ink};` : `background:#ffffff;color:${ink};border:1px solid ${ink};`)
        + `font:600 15px/1 ${font};text-decoration:none">${esc(label)}</a>`;

    const steps = (items: { title: string; body: string; href: string; link: string }[]) => items.map((s, i) =>
        `<tr><td valign="top" style="padding:0 12px 14px 0;width:28px">`
        + `<div style="width:26px;height:26px;border-radius:13px;background:${soft};color:${accent};font:700 13px/26px ${font};text-align:center">${i + 1}</div></td>`
        + `<td valign="top" style="padding:0 0 14px;font:15px/1.5 ${font};color:${ink}"><b>${esc(s.title)}</b><br>`
        + `<span style="color:${muted}">${esc(s.body)}</span> <a href="${esc(s.href)}" style="color:${accent};font-weight:600;text-decoration:none">${esc(s.link)} →</a></td></tr>`).join('');

    const block = (lang: 'es' | 'en') => {
        const es = lang === 'es';
        const hi = es ? (name ? `Hola ${esc(name)}:` : 'Hola:') : (name ? `Hi ${esc(name)},` : 'Hi,');
        return `<div lang="${lang}">`
            + `<p style="margin:0 0 6px;font:600 13px/1.4 ${font};letter-spacing:.06em;text-transform:uppercase;color:${accent}">${es ? 'Solicitud aprobada' : 'Claim approved'}</p>`
            + `<h1 style="margin:0 0 14px;font:700 24px/1.25 ${font};color:${ink}">${es ? `¡Felicidades! ${listing} ya es tuyo` : `Congratulations! ${listing} is now yours`}</h1>`
            + `<p style="margin:0 0 12px;font:16px/1.55 ${font};color:${ink}">${hi}</p>`
            + `<p style="margin:0 0 18px;font:16px/1.55 ${font};color:${ink}">${es
                ? `Aprobamos tu solicitud. Desde hoy administras <b>${listing}</b> en MedSociety, el directorio donde pacientes de Estados Unidos encuentran atención médica en la frontera.`
                : `We approved your claim. From today you manage <b>${listing}</b> on MedSociety, the directory where patients from the US find care across the border.`}</p>`
            + `<p style="margin:0 0 22px">${btn(es ? 'Ir a mi panel' : 'Go to my dashboard', dash, true)}${btn(es ? 'Ver mi perfil' : 'See my listing', listingUrl, false)}</p>`
            + `<p style="margin:0 0 12px;font:700 17px/1.3 ${font};color:${ink}">${es ? 'Tus primeros pasos' : 'Your first steps'}</p>`
            + `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%">${steps(es ? [
                { title: 'Sube fotos', body: 'Tu consultorio, tu equipo y tú. Los perfiles con fotos reciben más mensajes.', href: `${dash}?tab=photos`, link: 'Subir fotos' },
                { title: 'Revisa tus datos', body: 'Teléfono, WhatsApp, dirección, redes e idiomas que hablas.', href: `${dash}?tab=profile`, link: 'Editar mi perfil' },
                { title: 'Conoce los planes', body: 'Destaca tu perfil en las búsquedas y ten tu propio sitio web.', href: `${dash}?tab=plan`, link: 'Ver planes' },
            ] : [
                { title: 'Add photos', body: 'Your office, your team and you. Listings with photos get more messages.', href: `${dash}?tab=photos`, link: 'Add photos' },
                { title: 'Check your details', body: 'Phone, WhatsApp, address, social links and the languages you speak.', href: `${dash}?tab=profile`, link: 'Edit my profile' },
                { title: 'Look at the plans', body: 'Stand out in search and get a website of your own.', href: `${dash}?tab=plan`, link: 'See plans' },
            ])}</table>`
            // One claim per listing (docs/claim-verification.md): everyone else joins by invite.
            + `<p style="margin:4px 0 14px;font:15px/1.5 ${font};color:${ink}">${es
                ? '¿Alguien más de tu equipo necesita acceso, como recepción u otro administrador? Invítalo desde la pestaña Equipo de tu panel. No hace falta que envíe su propia solicitud.'
                : 'Does anyone else on your team need access, such as the front desk or another administrator? Invite them from the Team tab of your dashboard. They don\'t need to send a claim of their own.'}</p>`
            + `<p style="margin:8px 0 0;font:14px/1.5 ${font};color:${muted}">${es
                ? '¿No hiciste esta solicitud? Responde a este correo y lo revisamos de inmediato.'
                : 'Did not request this? Reply to this e-mail and we will look into it right away.'}</p>`
            + `</div>`;
    };

    const [first, second] = spanishFirst ? (['es', 'en'] as const) : (['en', 'es'] as const);
    return `<div style="margin:0;padding:24px 12px;background:#f4f6f7">`
        + `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="width:100%;max-width:580px;margin:0 auto;background:#ffffff;border:1px solid ${line};border-radius:16px">`
        + `<tr><td style="padding:22px 28px;border-bottom:1px solid ${line}">`
        + `<span style="font:800 20px/1 ${font};color:${ink};letter-spacing:-.01em">MedSociety</span>`
        + `<span style="display:inline-block;width:7px;height:7px;margin-left:3px;border-radius:4px;background:${accent}"></span></td></tr>`
        + `<tr><td style="padding:28px">${block(first)}</td></tr>`
        + `<tr><td style="padding:0 28px"><div style="border-top:1px solid ${line}"></div></td></tr>`
        + `<tr><td style="padding:28px">${block(second)}</td></tr>`
        + `<tr><td style="padding:18px 28px;border-top:1px solid ${line};font:12px/1.5 ${font};color:${muted}">`
        + `MedSociety · <a href="${esc(site)}" style="color:${muted}">medsociety.one</a> · `
        + (spanishFirst ? 'Recibes este correo porque solicitaste administrar este perfil. · You get this e-mail because you asked to manage this listing.'
            : 'You get this e-mail because you asked to manage this listing. · Recibes este correo porque solicitaste administrar este perfil.')
        + `</td></tr></table></div>`;
}

/** Subject and HTML for one queued e-mail. Exported for the self-test. */
export function renderEmail(e: QueuedEmail, site: string): { subject: string; html: string } {
    const listing = e.provider_name;
    const name = (e.legal_name || '').trim();
    const claimUrl = `${site}/claim/${e.provider_id}`;
    const spanishFirst = (e.provider_country || 'MX') !== 'US';
    const pick = (es: Block, en: Block) => (spanishFirst ? [es, en] : [en, es]);
    const subj = (es: string, en: string) => (spanishFirst ? `${es} · ${en}` : `${en} · ${es}`);
    const hiEs = name ? `Hola ${name}:` : 'Hola:';
    const hiEn = name ? `Hi ${name},` : 'Hi,';

    switch (e.kind) {
        case 'claimant_received':
            return {
                subject: subj(`Recibimos tu solicitud para ${listing}`, `We received your claim for ${listing}`),
                html: page(pick(
                    { heading: 'Recibimos tu solicitud', paragraphs: [
                        hiEs,
                        `Recibimos tu solicitud para administrar ${listing} en MedSociety. Antes de aprobarla, una persona de nuestro equipo revisa tu identificación, verifica tu cédula o licencia en el registro oficial, y llama o manda mensaje a la clínica al teléfono que ya aparece en el perfil. Avísale a tu recepción que esperen nuestra llamada.`,
                        'Normalmente toma de 1 a 3 días hábiles. Nada cambia en el perfil hasta que se apruebe.',
                        '¿No hiciste esta solicitud? Responde a este correo y la detenemos.',
                    ], button: { label: 'Ver el estado de mi solicitud', href: claimUrl } },
                    { heading: 'We received your claim', paragraphs: [
                        hiEn,
                        `We received your request to manage ${listing} on MedSociety. Before approving it, a person on our team reviews your ID, checks your cédula or licence at the official registry, and calls or messages the clinic at the phone already on the listing. Please let your front desk know to expect us.`,
                        'This usually takes 1–3 business days. Nothing changes on the listing until it is approved.',
                        'Did not request this? Reply to this e-mail and we will stop it.',
                    ], button: { label: 'Check my claim', href: claimUrl } },
                )),
            };
        case 'claimant_needs_info':
            return {
                subject: subj(`Necesitamos algo más para verificar ${listing}`, `We need a little more to verify ${listing}`),
                html: page(pick(
                    { heading: 'Necesitamos algo más', paragraphs: [hiEs, `Revisamos tu solicitud para ${listing}. Antes de aprobarla, nuestro equipo te pide lo siguiente:`],
                      quote: e.review_note || undefined, button: { label: 'Responder y subir documentos', href: claimUrl } },
                    { heading: 'We need a little more', paragraphs: [hiEn, `We reviewed your claim for ${listing}. Before we can approve it, our team asks for the following:`],
                      quote: e.review_note || undefined, button: { label: 'Answer and upload documents', href: claimUrl } },
                )),
            };
        case 'claimant_approved':
            return {
                subject: subj(`¡Felicidades! ${listing} ya es tuyo en MedSociety`, `Congratulations! ${listing} is now yours on MedSociety`),
                html: renderApprovedHtml(e, site),
            };
        case 'team_auto_approved':
            return {
                subject: `New doctor approved: ${listing}`,
                html: page([{
                    heading: 'The automatic check approved a claim',
                    paragraphs: [
                        `Listing: ${listing}${e.provider_city ? ` (${e.provider_city}${e.provider_country ? `, ${e.provider_country}` : ''})` : ''}`,
                        `Claimant: ${name || 'no name given'} · ${e.claimant_role ?? 'role not given'} · ${e.claimant_email ?? 'unknown account'}`,
                        'It passed every rule (ADR 0024), and the doctor has been told and can edit the listing. No person has looked at the ID yet. Please look at it today, then mark the claim audited or undo it.',
                    ],
                    button: { label: 'Audit it in the Claims queue', href: `${site}/admin?tab=claims` },
                }]),
            };
        case 'team_needs_person': {
            const why = (e.auto_reasons ?? []).filter((r) => typeof r === 'string' && r.trim());
            return {
                subject: `Claim needs you: ${listing}`,
                html: page([{
                    heading: 'The automatic check could not approve this claim',
                    paragraphs: [
                        `Listing: ${listing}${e.provider_city ? ` (${e.provider_city}${e.provider_country ? `, ${e.provider_country}` : ''})` : ''}`,
                        `Claimant: ${name || 'no name given'} · ${e.claimant_role ?? 'role not given'} · ${e.claimant_email ?? 'unknown account'}`,
                        ...(why.length ? ['Why it was left to a person:'] : []),
                    ],
                    quote: why.length ? why.map((r) => `• ${r}`).join('\n') : undefined,
                    after: ['Nothing has changed on the listing, and the doctor knows a person is checking. Check the ID and the licence, confirm with the clinic, then decide. Do not forward ID documents by e-mail.'],
                    button: { label: 'Open the Claims queue', href: `${site}/admin?tab=claims` },
                }]),
            };
        }
        case 'claimant_rejected': {
            // "The reason:" introduces the reviewer's note, so the note comes right after it and the
            // 30-day line after the note. Without a note, the sentence ends instead of pointing at nothing.
            const note = e.review_note?.trim() || undefined;
            return {
                subject: subj(`No pudimos aprobar tu solicitud para ${listing}`, `We could not approve your claim for ${listing}`),
                html: page(pick(
                    { heading: 'Solicitud no aprobada', paragraphs: [hiEs, `Revisamos tu solicitud para ${listing} y no pudimos aprobarla.${note ? ' El motivo:' : ''}`],
                      quote: note,
                      after: ['Puedes enviar una nueva solicitud para este perfil 30 días después de esta decisión. Si crees que es un error, responde a este correo.'] },
                    { heading: 'Claim not approved', paragraphs: [hiEn, `We reviewed your claim for ${listing} and could not approve it.${note ? ' The reason:' : ''}`],
                      quote: note,
                      after: ['You can submit a new claim for this listing 30 days after this decision. If you think this is a mistake, reply to this e-mail.'] },
                )),
            };
        }
        case 'team_new_claim':
            return {
                subject: `Claim to review: ${listing}`,
                html: page([{
                    heading: 'A listing claim is waiting for review',
                    paragraphs: [
                        `Listing: ${listing}${e.provider_city ? ` (${e.provider_city}${e.provider_country ? `, ${e.provider_country}` : ''})` : ''}`,
                        `Claimant: ${name || 'no name given'} · ${e.claimant_role ?? 'role not given'} · ${e.claimant_email ?? 'unknown account'}`,
                        'Documents and the automatic checks are in the admin queue only. Do not forward ID documents by e-mail.',
                    ],
                    button: { label: 'Open the Claims queue', href: `${site}/admin?tab=claims` },
                }]),
            };
    }
}

// ── GHL ─────────────────────────────────────────────────────────────────────
async function ghl(path: string, pit: string, version: string, payload: unknown): Promise<{ ok: boolean; status: number; json: Record<string, unknown> | null; text: string }> {
    const r = await fetch(`${GHL_BASE}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${pit}`, Version: version, 'content-type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
    });
    const text = await r.text().catch(() => '');
    let json: Record<string, unknown> | null = null;
    try { json = JSON.parse(text) as Record<string, unknown>; } catch { json = null; }
    return { ok: r.ok, status: r.status, json, text };
}

/** Find-or-create the GHL contact for an address. No tags: an upsert must not touch a customer's billing tags. */
async function contactFor(cfg: Cfg, email: string, name: string | null, source: string): Promise<string> {
    const payload: Record<string, unknown> = { locationId: cfg.location, email, source };
    if (name) payload.name = name;
    const r = await ghl('/contacts/upsert', cfg.pit, '2021-07-28', payload);
    const id = (r.json?.contact as { id?: unknown } | undefined)?.id;
    if (!r.ok || typeof id !== 'string') throw new Error(`GHL contact upsert ${r.status}: ${r.text.slice(0, 200)}`);
    return id;
}

async function sendEmail(cfg: Cfg, to: string, name: string | null, subject: string, html: string, source = 'MedSociety claim'): Promise<string> {
    const contactId = await contactFor(cfg, to, name, source);
    const payload: Record<string, unknown> = { type: 'Email', contactId, subject, html };
    if (cfg.from) payload.emailFrom = cfg.from;
    const r = await ghl('/conversations/messages', cfg.pit, '2021-04-15', payload);
    if (!r.ok) throw new Error(`GHL send ${r.status}: ${r.text.slice(0, 200)}`);
    const id = r.json?.messageId ?? r.json?.emailMessageId ?? r.json?.id;
    return typeof id === 'string' ? id : '';
}

// ── Scorer alert ────────────────────────────────────────────────────────────

/** One row of review_near_bar (migration 0055). */
export interface NearBarItem {
    source_slug: string; external_id: string; score: number; verdict: 'approve' | 'reject' | 'needs_human'; reason: string;
    scored_at: string; status: string; tier: number; name: string; label: string | null; region: string | null;
    candidate: string | null; linked: boolean;
}

/**
 * The daily alert: cédula conflicts first, then the linked ones (already on
 * the site, so the most worth a second look), then those waiting. Names and
 * scores only: no cédula numbers or contact data in an e-mail. Exported for
 * the self-test.
 */
/** A record a person has already confirmed (no scorer link behind it) needs nobody; it is left out. */
export const stillOpen = (items: NearBarItem[]) => items.filter((i) => i.linked || i.status === 'probable');

export function renderReviewDigest(all: NearBarItem[], site: string, band: { low: number; high: number }): { subject: string; html: string } {
    const items = stillOpen(all);
    const conflicts = items.filter((i) => i.tier === 1);
    const linked = items.filter((i) => i.tier !== 1 && i.linked);
    const waiting = items.filter((i) => i.tier !== 1 && !i.linked);
    const line = (i: NearBarItem) => `${i.name}${i.candidate ? ` → ${i.candidate}` : ''} · AI ${i.score} · ${i.reason}`;
    const blocks: Block[] = [{
        heading: `${items.length} AI match${items.length === 1 ? '' : 'es'} to look at`,
        paragraphs: [
            `The match scorer links a source record to a doctor at a score of 80 or more. In the last day it judged these within ${band.low}-${band.high}, or found a cédula that belongs to another doctor.`,
            `Open each one in Verification to see the record and the doctor side by side.`,
        ],
        button: { label: 'Open Verification', href: `${site}/admin?tab=verification` },
    }];
    const section = (heading: string, why: string, list: NearBarItem[]) => {
        if (list.length) blocks.push({ heading: `${heading} (${list.length})`, paragraphs: [why, ...list.slice(0, 40).map(line), ...(list.length > 40 ? [`…and ${list.length - 40} more in Verification.`] : [])] });
    };
    section('Cédula conflicts', 'Never linked automatically. A person decides.', conflicts);
    section('Linked, badge live', 'Scored at or above 80, so the badge is on the site now. Worth a second look.', linked);
    section('Waiting for a person', 'Not linked: below the 80 bar, or auto-linking was off for that run.', waiting);
    return { subject: `MedSociety: ${items.length} AI match${items.length === 1 ? '' : 'es'} near the 80 bar`, html: page(blocks) };
}

/** Sends the daily alert. Nothing near the bar, nothing sent. */
export async function reviewAlert(cfg: Cfg, now = new Date()): Promise<{ items: number; sent: number; failed: number }> {
    const since = new Date(now.getTime() - 24 * 3600_000).toISOString();
    const items = stillOpen(await rpc<NearBarItem[]>(cfg, 'review_near_bar', { p_since: since, p_low: cfg.band.low, p_high: cfg.band.high, p_limit: 500 }) ?? []);
    if (!items.length) return { items: 0, sent: 0, failed: 0 };
    if (!cfg.review.length) throw new Error('REVIEW_ALERT_TO is not set');
    const { subject, html } = renderReviewDigest(items, cfg.site, cfg.band);
    let sent = 0, failed = 0;
    for (const to of cfg.review) {
        try { await sendEmail(cfg, to, null, subject, html); sent++; } catch (err) { failed++; console.error('claim-notify review:', (err as Error).message); }
    }
    return { items: items.length, sent, failed };
}

// ── Supabase (service role) ─────────────────────────────────────────────────
async function rpc<T>(cfg: Cfg, fn: string, args: Record<string, unknown>): Promise<T> {
    const r = await fetch(`${cfg.url}/rest/v1/rpc/${fn}`, {
        method: 'POST',
        headers: { apikey: cfg.key, Authorization: `Bearer ${cfg.key}`, 'content-type': 'application/json' },
        body: JSON.stringify(args),
    });
    if (!r.ok) throw new Error(`${fn} ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
    const text = await r.text();
    return (text ? JSON.parse(text) : null) as T;
}

async function signedIn(cfg: Cfg, header: string | string[] | undefined): Promise<boolean> {
    const raw = Array.isArray(header) ? header[0] : header;
    const m = /^Bearer\s+([A-Za-z0-9._~+/-]+=*)$/.exec((raw ?? '').trim());
    if (!m) return false;
    try {
        const apikey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || cfg.key;
        const r = await fetch(`${cfg.url}/auth/v1/user`, { headers: { apikey, Authorization: `Bearer ${m[1]}` } });
        if (!r.ok) return false;
        const u = (await r.json()) as { id?: unknown; is_anonymous?: unknown };
        return typeof u.id === 'string' && u.is_anonymous !== true;
    } catch {
        return false;
    }
}

/** Sends everything queued, up to one batch. Never throws; failures stay queued for the next run. */
export async function drain(cfg: Cfg): Promise<{ sent: number; failed: number; skipped: number }> {
    const rows = await rpc<QueuedEmail[]>(cfg, 'claim_emails_take', { p_limit: BATCH });
    let sent = 0, failed = 0, skipped = 0;
    for (const e of rows ?? []) {
        const { subject, html } = renderEmail(e, cfg.site);
        const toTeam = e.kind.startsWith('team_');
        const recipients = toTeam ? cfg.team : (e.claimant_email ? [e.claimant_email.toLowerCase()] : []);
        if (recipients.length === 0) {
            skipped++;
            await rpc(cfg, 'claim_emails_done', { p_id: e.id, p_ok: false, p_error: toTeam ? 'CLAIM_NOTIFY_TO is not set' : 'claimant has no e-mail' }).catch(() => undefined);
            continue;
        }
        try {
            const ids: string[] = [];
            for (const to of recipients) ids.push(await sendEmail(cfg, to, toTeam ? null : e.legal_name, subject, html));
            await rpc(cfg, 'claim_emails_done', { p_id: e.id, p_ok: true, p_message_id: ids.filter(Boolean).join(',') || null });
            sent++;
        } catch (err) {
            failed++;
            await rpc(cfg, 'claim_emails_done', { p_id: e.id, p_ok: false, p_error: (err as Error).message }).catch(() => undefined);
        }
    }
    return { sent, failed, skipped };
}

// ── Daily reminder: claims waiting for a person (migration 0081) ───────────

export interface PendingDigest {
    needs_info: number;
    pending: { claim_id: string; provider_name: string; city: string | null; country: string | null; legal_name: string | null;
        claimant_role: string | null; submitted_at: string | null; waiting_days: number; rules: 'approve' | 'hold' | null; rule_reasons?: string[] | null }[];
}

/** The daily team e-mail: every claim waiting for a person, oldest first. No addresses, ID numbers or documents. Exported for the self-test. */
export function renderPendingDigest(d: PendingDigest, site: string): { subject: string; html: string } {
    const n = d.pending.length;
    const line = (c: PendingDigest['pending'][number]) =>
        `${c.provider_name}${c.city ? ` (${c.city})` : ''} · ${c.legal_name || 'no name given'} · ${c.claimant_role ?? 'role not given'} · `
        + `waiting ${c.waiting_days === 0 ? 'since today' : `${c.waiting_days} day${c.waiting_days === 1 ? '' : 's'}`}`
        + (c.rules === 'approve' ? ' · rules: would approve' : c.rules === 'hold' ? ` · rules: held${c.rule_reasons?.length ? ` (${c.rule_reasons.join('; ')})` : ''}` : '');
    const oldest = Math.max(0, ...d.pending.map((c) => c.waiting_days));
    return {
        subject: `MedSociety: ${n} claim${n === 1 ? '' : 's'} waiting for review${oldest >= 2 ? ` (oldest ${oldest} days)` : ''}`,
        html: page([{
            heading: `${n} listing claim${n === 1 ? '' : 's'} waiting for review`,
            paragraphs: [
                'Doctors who claimed their listing are waiting for us. Check the ID, the cédula and call the listing\'s phone, then decide in the Claims queue.',
                ...d.pending.slice(0, 40).map(line),
                ...(n > 40 ? [`…and ${n - 40} more in the queue.`] : []),
                ...(d.needs_info ? [`Also ${d.needs_info} waiting on the claimant (we asked for more).`] : []),
            ],
            button: { label: 'Open the Claims queue', href: `${site}/admin?tab=claims` },
        }]),
    };
}

/** Sends the daily reminder to CLAIM_NOTIFY_TO. Nothing waiting, nothing sent. */
export async function pendingReminder(cfg: Cfg): Promise<{ pending: number; sent: number; failed: number }> {
    const d = await rpc<PendingDigest>(cfg, 'claim_pending_digest', {});
    if (!d?.pending?.length) return { pending: 0, sent: 0, failed: 0 };
    if (!cfg.team.length) throw new Error('CLAIM_NOTIFY_TO is not set');
    const { subject, html } = renderPendingDigest(d, cfg.site);
    let sent = 0, failed = 0;
    for (const to of cfg.team) {
        try { await sendEmail(cfg, to, null, subject, html); sent++; } catch (err) { failed++; console.error('claim-notify pending:', (err as Error).message); }
    }
    return { pending: d.pending.length, sent, failed };
}

// ── Auto-approval (ADR 0024, migration 0081) ────────────────────────────────

export interface AutoOutcome { mode: AutoMode; evaluated: number; approved: number; held: number; notApplied: number; errors: number; documentsRead?: number; /** Not judged in this run: out of time, or another run is reading its documents. */ left?: number }

/**
 * Judges pending claims not yet judged in this mode with the rules in
 * shared/claimRules.ts and records each verdict. In "on" mode the database
 * applies an approval (re-checking state and the daily cap) and queues the
 * approval e-mail, which the drain right after sends. Off: does nothing.
 * Never throws for one bad claim; the next run picks it up again. Starts no
 * new claim after `budgetMs`, so the e-mails behind it still go out in this
 * run; what is left is judged on the next one.
 *
 * With CLAIM_DOC_READ=on the `idcheck` rule applies too. The documents are
 * read only for a claim that passes every other rule; any other claim is held
 * with "Documents were not read", and so is every claim if ANTHROPIC_API_KEY
 * is missing. Each submission's files are sent once at most: claim_auto_read_start
 * notes the start first, and a claim whose earlier read was stopped goes to a person.
 */
export async function autoApprove(cfg: Cfg, budgetMs = 20_000): Promise<AutoOutcome> {
    const until = Date.now() + budgetMs;
    const out: AutoOutcome = { mode: cfg.auto, evaluated: 0, approved: 0, held: 0, notApplied: 0, errors: 0 };
    if (cfg.auto === 'off') return out;
    const rows = await rpc<{ claim_id: string; submitted_at: string | null }[]>(cfg, 'claim_auto_candidates', { p_mode: cfg.auto, p_limit: BATCH });
    for (const row of rows ?? []) {
        if (Date.now() >= until) { out.left = (out.left ?? 0) + 1; continue; }
        try {
            const facts = await rpc<ClaimFacts | null>(cfg, 'claim_auto_facts', { p_claim: row.claim_id });
            if (!facts) continue;
            let v: ClaimEvaluation = evaluateClaim(facts);
            if (cfg.docRead === 'on') {
                let documents = null;
                const turn = v.decision === 'approve' && cfg.anthropicKey
                    ? await rpc<string>(cfg, 'claim_auto_read_start', { p_claim: row.claim_id, p_submitted_at: row.submitted_at, p_mode: cfg.auto })
                    : null;
                // Another run is reading this claim now and will record the verdict.
                if (turn === 'busy') { out.left = (out.left ?? 0) + 1; continue; }
                if (turn === 'go') {
                    const files = await rpc<{ kind: string; path: string }[]>(cfg, 'claim_auto_documents', { p_claim: row.claim_id });
                    documents = await readClaimDocuments({ url: cfg.url, key: cfg.key, anthropicKey: cfg.anthropicKey, model: cfg.docModel }, files ?? []);
                    out.documentsRead = (out.documentsRead ?? 0) + documents.length;
                }
                v = evaluateClaim(facts, { requireDocumentRead: true, documents });
            }
            const r = await rpc<{ status: string }>(cfg, 'claim_auto_record', {
                p_claim: row.claim_id, p_submitted_at: row.submitted_at, p_mode: cfg.auto,
                p_rule_version: v.ruleVersion, p_decision: v.decision,
                p_passed: v.passed, p_reasons: v.reasons, p_evidence: v.evidence, p_cap: cfg.autoCap,
            });
            out.evaluated++;
            if (r?.status === 'approved') out.approved++;
            else if (r?.status === 'not_applied') out.notApplied++;
            else if (v.decision === 'hold') out.held++;
        } catch (err) {
            out.errors++;
            console.error('claim-notify auto:', (err as Error).message);
        }
    }
    return out;
}

// ── Doctor profile links (/add-doctor, migration 0068) ──────────────────────

/** One row of doctor_request_emails_take. */
// ── Document retention (0081 section 6) ─────────────────────────────────────
export type CleanupMode = 'off' | 'dry' | 'on';
/** Anything but exactly "dry" or "on" is off: deleting ID documents is never a default. */
export function cleanupMode(v: string | undefined): CleanupMode {
    const m = (v ?? '').trim().toLowerCase();
    return m === 'on' || m === 'dry' ? m : 'off';
}

export interface CleanupOutcome { mode: CleanupMode; expired: number; deleted: number; failed: number }
const CLEANUP_LIMIT = 200;
const CLEANUP_BATCH = 50;

/**
 * Deletes claim documents whose retention period has ended. The database says
 * which (claim_documents_expired); the files go first, through the Storage
 * API, then the rows (claim_documents_forget, which checks each again). A
 * batch whose files could not be removed keeps its rows and is retried the
 * next day. Logs counts only, never a path: paths carry the user id.
 */
export async function cleanupDocuments(cfg: Cfg): Promise<CleanupOutcome> {
    const out: CleanupOutcome = { mode: cfg.docCleanup, expired: 0, deleted: 0, failed: 0 };
    if (cfg.docCleanup === 'off') return out;
    const rows = await rpc<{ id: string; claim_id: string; path: string }[]>(cfg, 'claim_documents_expired', { p_limit: CLEANUP_LIMIT });
    out.expired = rows?.length ?? 0;
    if (cfg.docCleanup === 'dry' || !out.expired) return out;
    for (let i = 0; i < rows.length; i += CLEANUP_BATCH) {
        const batch = rows.slice(i, i + CLEANUP_BATCH);
        try {
            const r = await fetch(`${cfg.url}/storage/v1/object/claim-documents`, {
                method: 'DELETE',
                headers: { apikey: cfg.key, Authorization: `Bearer ${cfg.key}`, 'content-type': 'application/json' },
                body: JSON.stringify({ prefixes: batch.map((d) => d.path) }),
            });
            // A file already gone is not an error: the response simply leaves it out.
            if (!r.ok) throw new Error(`storage ${r.status}`);
            out.deleted += await rpc<number>(cfg, 'claim_documents_forget', { p_ids: batch.map((d) => d.id) });
        } catch (err) {
            out.failed += batch.length;
            console.error('claim-notify cleanup:', (err as Error).message.slice(0, 120));
        }
    }
    return out;
}

export interface QueuedDoctorEmail {
    id: string;
    request_id: string;
    attempts: number;
    to_email: string;
    doctor_name: string;
    country: string | null;
    provider_id: string;
    claimed: boolean;
}

/**
 * The e-mail a doctor gets once an admin has checked their listing: the link to
 * their profile, how to correct or remove it, and how to claim it. Both
 * languages, Spanish first unless the listing is in the US. Exported for the
 * self-test. The same message for sending by hand is in src/lib/addDoctorRules.ts.
 */
export function renderDoctorEmail(e: QueuedDoctorEmail, site: string): { subject: string; html: string } {
    const name = e.doctor_name.trim();
    const listing = `${site}/providers/${e.provider_id}`;
    const claim = `${site}/claim/${e.provider_id}`;
    const spanishFirst = (e.country || 'MX') !== 'US';
    const es: Block = {
        heading: 'Su perfil en MedSociety',
        paragraphs: [
            `Hola ${name}:`,
            'MedSociety es un directorio para pacientes que buscan atención médica en la frontera entre México y Estados Unidos. Este es su perfil:',
            listing,
            ...(e.claimed ? [] : [`Si quiere administrarlo usted mismo (fotos, horarios, servicios), verifique su identidad una sola vez aquí: ${claim}`]),
            'Si algún dato está mal, o si no desea aparecer, responda a este correo y lo corregimos o lo quitamos.',
        ],
        button: { label: 'Ver mi perfil', href: listing },
    };
    const en: Block = {
        heading: 'Your MedSociety profile',
        paragraphs: [
            `Hi ${name},`,
            'MedSociety is a directory for patients looking for care across the US–Mexico border. This is your profile:',
            listing,
            ...(e.claimed ? [] : [`To manage it yourself (photos, hours, services), verify your identity once here: ${claim}`]),
            'If anything is wrong, or you would rather not be listed, reply to this e-mail and we will fix it or take it down.',
        ],
        button: { label: 'See my profile', href: listing },
    };
    return {
        subject: spanishFirst ? 'Su perfil en MedSociety · Your MedSociety profile' : 'Your MedSociety profile · Su perfil en MedSociety',
        html: page(spanishFirst ? [es, en] : [en, es]),
    };
}

/** Sends queued profile links, up to one batch. Failures stay queued for the next run. */
export async function drainDoctorRequests(cfg: Cfg): Promise<{ sent: number; failed: number }> {
    const rows = await rpc<QueuedDoctorEmail[]>(cfg, 'doctor_request_emails_take', { p_limit: BATCH });
    let sent = 0, failed = 0;
    for (const e of rows ?? []) {
        const { subject, html } = renderDoctorEmail(e, cfg.site);
        try {
            const id = await sendEmail(cfg, e.to_email.toLowerCase(), e.doctor_name, subject, html, 'MedSociety doctor outreach');
            await rpc(cfg, 'doctor_request_emails_done', { p_id: e.id, p_ok: true, p_message_id: id || null });
            sent++;
        } catch (err) {
            failed++;
            await rpc(cfg, 'doctor_request_emails_done', { p_id: e.id, p_ok: false, p_error: (err as Error).message }).catch(() => undefined);
        }
    }
    return { sent, failed };
}

export default async function handler(req: Req, res: Res) {
    const cfg = claimConfig();
    const job = Array.isArray(req.query?.job) ? req.query?.job[0] : req.query?.job;
    if (!cfg.url || !cfg.key || (!cfg.pit && job !== 'cleanup')) {
        console.error('claim-notify: missing VITE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY or GHL_PIT_MEDSOCIETY');
        return res.status(503).json({ error: 'not_configured' });
    }

    if (req.method === 'GET') {
        const secret = process.env.CRON_SECRET;
        if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: 'unauthorized' });
    } else if (req.method === 'POST') {
        if (!(await signedIn(cfg, req.headers.authorization))) return res.status(401).json({ error: 'unauthorized' });
    } else {
        res.setHeader('Allow', 'GET, POST');
        return res.status(405).json({ error: 'method_not_allowed' });
    }

    if (job === 'cleanup') {
        if (req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' });
        try {
            const out = await cleanupDocuments(cfg);
            return res.status(out.failed && !out.deleted ? 502 : 200).json(out);
        } catch (err) {
            console.error('claim-notify cleanup:', (err as Error).message.slice(0, 120));
            return res.status(500).json({ error: 'cleanup_failed' });
        }
    }
    if (job === 'pending') {
        if (req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' });
        try {
            const out = await pendingReminder(cfg);
            return res.status(out.failed && !out.sent ? 502 : 200).json(out);
        } catch (err) {
            console.error('claim-notify pending:', (err as Error).message);
            return res.status(500).json({ error: 'pending_failed' });
        }
    }
    if (job === 'review') {
        if (req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' });
        try {
            return res.status(200).json(await reviewAlert(cfg));
        } catch (err) {
            console.error('claim-notify review:', (err as Error).message);
            return res.status(500).json({ error: 'review_failed' });
        }
    }

    // Judge claims first, so an approval's e-mail goes out in this same call.
    // A failure here (say, 0081 not yet applied) must not stop the e-mails.
    let auto: AutoOutcome | { error: string };
    try {
        auto = await autoApprove(cfg);
    } catch (err) {
        console.error('claim-notify auto:', (err as Error).message);
        auto = { error: 'auto_failed' };
    }

    try {
        const out = await drain(cfg);
        if (out.failed) console.error(`claim-notify: ${out.failed} e-mail(s) failed; they stay queued`);
        // Doctor requests share the drain. A failure there (say, 0068 not yet
        // applied) must not hide that the claim e-mails went out.
        let doctors: { sent: number; failed: number } | { error: string };
        try {
            doctors = await drainDoctorRequests(cfg);
            if (doctors.failed) console.error(`claim-notify: ${doctors.failed} doctor e-mail(s) failed; they stay queued`);
        } catch (err) {
            console.error('claim-notify doctors:', (err as Error).message);
            doctors = { error: 'doctor_drain_failed' };
        }
        return res.status(200).json({ ...out, doctors, auto });
    } catch (err) {
        console.error('claim-notify:', (err as Error).message);
        return res.status(500).json({ error: 'drain_failed' });
    }
}
