/**
 * Patient review e-mails, sent through GHL.
 *
 * The database queues one row in public.review_emails per e-mail-worthy change
 * (migration 0090), in the same transaction as the change. This function takes
 * the queued rows and sends them:
 *
 *   team_waiting          to REVIEW_NOTIFY_TO: reviews or replies wait for a decision
 *   writer_published      to the patient: their review is on the profile
 *   writer_rejected       to the patient: not published, the fixed reason, a link to edit
 *   writer_reply          to the patient: the doctor replied
 *   owner_new_review      to one owner of the listing: a review was published (both languages)
 *   owner_reply_rejected  to one owner: their reply was not published, the fixed reason
 *   review_request        to a patient whose appointment was 1 to 14 days ago
 *
 * No e-mail carries the review or the reply text, a specialty or a reason for
 * the visit: GHL is where medical details must not go. Stars, the listing name,
 * a fixed reason phrase and a link only. The database does not hand the text to
 * this function at all.
 *
 * Who calls it:
 *   POST  the browser, right after a review or reply changes, with the user's
 *         Supabase access token. It only sends what the database already queued.
 *   GET   ?job=drain, the daily Vercel cron (Authorization: Bearer CRON_SECRET):
 *         queues the review requests (review_requests_enqueue), then sends. If
 *         queueing fails the sending still runs.
 *
 * Off unless REVIEWS=on: until then every GET and POST answers 200 { off: true }
 * before any database call or e-mail, so a merged build sends nothing. The daily
 * cron entry is not in vercel.json while the feature is off; it is added back at
 * switch-on (docs/patient-reviews.md).
 *
 * ── Env (server-side) ───────────────────────────────────────────────────────
 *   REVIEWS                  'on' to run at all (server flag; VITE_REVIEWS is the page's)
 *   VITE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   required
 *   GHL_PIT_MEDSOCIETY       required (see api/_ghlMail.ts); PATIENT_EMAIL_FROM optional sender
 *   REVIEW_NOTIFY_TO         team inboxes, comma-separated; optional, unset means TEAM_NOTIFY_TO
 *                            (then LEAD_NOTIFY_TO), through teamRecipients like every team alert
 *   PUBLIC_SITE_URL          defaults to https://medsociety.one
 *   CRON_SECRET              for the daily run
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ghlMailConfig, ghlSendEmail, teamRecipients, type GhlMailConfig } from './_ghlMail.js';
import { inLang } from './_mail.js';

type Req = IncomingMessage & { body?: unknown; query?: Record<string, string | string[]> };
type Res = ServerResponse & { status: (code: number) => Res; json: (body: unknown) => void };

const BATCH = 20;

export type EmailKind = 'team_waiting' | 'writer_published' | 'writer_rejected' | 'writer_reply'
    | 'owner_new_review' | 'owner_reply_rejected' | 'review_request';

/** One row of review_emails_take. Never the review or reply text. */
export interface QueuedReviewEmail {
    id: string;
    kind: EmailKind;
    attempts: number;
    recipients: string[];
    language: 'en' | 'es' | null;
    provider_name: string | null;
    provider_country: string | null;
    provider_id: string | null;
    rating: number | null;
    reason: string | null;
}

interface Cfg {
    url: string;
    key: string;
    ghl: GhlMailConfig | null;
    team: string[];
    site: string;
}

/** The server flag. Anything but exactly 'on' keeps the function from doing anything. */
export const reviewsOn = (env: Record<string, string | undefined> = process.env): boolean => env.REVIEWS === 'on';

export function config(env: Record<string, string | undefined> = process.env): Cfg {
    return {
        url: (env.VITE_SUPABASE_URL || env.SUPABASE_URL || '').replace(/\/$/, ''),
        key: env.SUPABASE_SERVICE_ROLE_KEY || '',
        ghl: ghlMailConfig(env),
        team: teamRecipients(env, 'REVIEW_NOTIFY_TO'),
        site: (env.PUBLIC_SITE_URL || 'https://medsociety.one').replace(/\/$/, ''),
    };
}

// ── Wording ─────────────────────────────────────────────────────────────────
type Lang = 'en' | 'es';

/** The fixed reasons, as the end of "Reason: ...". Never free text. */
const REASONS: Record<Lang, Record<string, string>> = {
    en: {
        private_info: 'it included private information',
        insult: 'it used insulting or threatening language',
        not_a_visit: 'it did not describe a visit to this doctor or clinic',
        advert: 'it read as an advertisement',
        unreadable: 'it could not be read',
        other_person: 'it seemed to be about a different person or place',
    },
    es: {
        private_info: 'incluía información privada',
        insult: 'usaba un lenguaje ofensivo o amenazante',
        not_a_visit: 'no describía una visita a este médico o clínica',
        advert: 'se leía como publicidad',
        unreadable: 'no se pudo leer',
        other_person: 'parecía tratar de otra persona o de otro lugar',
    },
};
const FALLBACK_REASON: Record<Lang, string> = { en: 'it did not follow our guidelines', es: 'no seguía nuestras normas' };

export const reasonPhrase = (lang: Lang, code: string | null): string => (code && REASONS[lang][code]) || FALLBACK_REASON[lang];

/** "4 out of 5 stars" with the stars drawn, for a rating of 1 to 5. */
function starsLine(lang: Lang, rating: number | null): string | null {
    if (rating === null || !Number.isInteger(rating) || rating < 1 || rating > 5) return null;
    const bar = '★'.repeat(rating) + '☆'.repeat(5 - rating);
    return lang === 'es' ? `${bar} (${rating} de 5 estrellas)` : `${bar} (${rating} out of 5 stars)`;
}

// ── Rendering ───────────────────────────────────────────────────────────────
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

interface Block { heading: string; paragraphs: string[]; button?: { label: string; href: string } }

function blockHtml(b: Block): string {
    return [
        `<h2 style="margin:0 0 12px;font:700 19px/1.3 system-ui,sans-serif;color:#0b1f33">${esc(b.heading)}</h2>`,
        ...b.paragraphs.map((p) => `<p style="margin:0 0 12px;font:15px/1.55 system-ui,sans-serif;color:#27384a">${esc(p)}</p>`),
        b.button ? `<p style="margin:16px 0 4px"><a href="${esc(b.button.href)}" style="display:inline-block;padding:11px 18px;border-radius:999px;background:#0e7a5f;color:#fff;font:600 15px system-ui,sans-serif;text-decoration:none">${esc(b.button.label)}</a></p>` : '',
    ].join('');
}

function page(blocks: Block[]): string {
    const body = blocks.map(blockHtml).join('<hr style="border:0;border-top:1px solid #dfe5ea;margin:26px 0">');
    return `<div style="max-width:560px;margin:0 auto;padding:24px 20px">${body}`
        + `<p style="margin:28px 0 0;font:12px/1.5 system-ui,sans-serif;color:#6b7b8a">MedSociety · medsociety.one</p></div>`;
}

/** Subject and HTML for one queued e-mail. Exported for the self-test. */
export function renderEmail(e: QueuedReviewEmail, site: string): { subject: string; html: string } {
    const listing = (e.provider_name ?? '').trim() || (e.language === 'es' ? 'tu médico o clínica' : 'your doctor or clinic');
    const id = e.provider_id ?? '';
    const lang: Lang = e.language === 'es' ? 'es' : 'en';
    // Patient e-mails are in one language; the owner's carry both, so each block's button names its own.
    const profile = inLang(`${site}/providers/${id}`, lang);
    const writeUrl = inLang(`${site}/providers/${id}/review`, lang);
    const myReviews = inLang(`${site}/my-reviews`, lang);
    const ownerUrl = (l: Lang) => inLang(`${site}/dashboard?tab=reviews`, l);
    const stars = starsLine(lang, e.rating);

    switch (e.kind) {
        case 'team_waiting':
            return {
                subject: 'Reviews waiting for a decision',
                html: page([{
                    heading: 'Reviews are waiting for a decision',
                    paragraphs: ['A patient review or a reply from a doctor is waiting for a decision in the admin.', 'A person checks each one before it shows. A low rating is never a reason not to publish.'],
                    button: { label: 'Open Reviews', href: `${site}/admin?tab=reviews` },
                }]),
            };
        case 'writer_published':
            return lang === 'es' ? {
                subject: `Tu reseña de ${listing} ya está publicada`,
                html: page([{
                    heading: 'Tu reseña ya está publicada',
                    paragraphs: [
                        'Gracias por contar tu experiencia.',
                        `Tu reseña de ${listing} ya aparece en el perfil.${stars ? ` ${stars}` : ''}`,
                        `Puedes editarla o borrarla cuando quieras desde Mis reseñas: ${myReviews}. Si la editas, una persona la revisa de nuevo antes de mostrarla.`,
                    ],
                    button: { label: 'Ver el perfil', href: profile },
                }]),
            } : {
                subject: `Your review of ${listing} is published`,
                html: page([{
                    heading: 'Your review is published',
                    paragraphs: [
                        'Thank you for sharing your experience.',
                        `Your review of ${listing} now shows on the profile.${stars ? ` ${stars}` : ''}`,
                        `You can edit or delete it any time from My reviews: ${myReviews}. If you edit it, a person checks it again before it shows.`,
                    ],
                    button: { label: 'See the profile', href: profile },
                }]),
            };
        case 'writer_rejected':
            return lang === 'es' ? {
                subject: `Tu reseña de ${listing} no se publicó`,
                html: page([{
                    heading: 'Tu reseña no se publicó',
                    paragraphs: [
                        `Una persona de nuestro equipo revisó tu reseña de ${listing} y no pudimos publicarla.`,
                        `Motivo: ${reasonPhrase('es', e.reason)}.`,
                        'Puedes cambiarla y enviarla otra vez. La cantidad de estrellas nunca es un motivo.',
                    ],
                    button: { label: 'Editar mi reseña', href: writeUrl },
                }]),
            } : {
                subject: `Your review of ${listing} was not published`,
                html: page([{
                    heading: 'Your review was not published',
                    paragraphs: [
                        `A person on our team checked your review of ${listing} and we could not publish it.`,
                        `Reason: ${reasonPhrase('en', e.reason)}.`,
                        'You can change it and send it again. The number of stars is never a reason.',
                    ],
                    button: { label: 'Edit my review', href: writeUrl },
                }]),
            };
        case 'writer_reply':
            return lang === 'es' ? {
                subject: `${listing} respondió a tu reseña`,
                html: page([{
                    heading: 'Respondieron a tu reseña',
                    paragraphs: [`El médico o la clínica respondió a tu reseña de ${listing}. Puedes leer la respuesta en Mis reseñas.`],
                    button: { label: 'Leer la respuesta', href: myReviews },
                }]),
            } : {
                subject: `${listing} replied to your review`,
                html: page([{
                    heading: 'Your review got a reply',
                    paragraphs: [`The doctor or clinic replied to your review of ${listing}. You can read the reply in My reviews.`],
                    button: { label: 'Read the reply', href: myReviews },
                }]),
            };
        case 'review_request':
            return lang === 'es' ? {
                subject: `¿Cómo te fue en ${listing}?`,
                html: page([{
                    heading: `¿Cómo te fue en ${listing}?`,
                    paragraphs: [
                        `Hace unos días preguntaste por una cita con ${listing} en MedSociety. Si fuiste, tu reseña ayuda a otros pacientes. Toma unos dos minutos.`,
                        'Por favor no incluyas datos privados de salud. Una persona revisa cada reseña antes de mostrarla.',
                        'Si no fuiste, puedes ignorar este correo.',
                    ],
                    button: { label: 'Escribir una reseña', href: writeUrl },
                }]),
            } : {
                subject: `How was your visit to ${listing}?`,
                html: page([{
                    heading: `How was your visit to ${listing}?`,
                    paragraphs: [
                        `A few days ago you asked about an appointment with ${listing} on MedSociety. If you went, your review helps other patients. It takes about two minutes.`,
                        'Please leave out private health details. A person checks every review before it shows.',
                        'If you did not go, you can ignore this e-mail.',
                    ],
                    button: { label: 'Write a review', href: writeUrl },
                }]),
            };
        case 'owner_new_review': {
            const low = e.rating !== null && e.rating <= 3;
            const spanishFirst = (e.provider_country || 'MX') !== 'US';
            const es: Block = {
                heading: 'Hay una reseña nueva',
                paragraphs: [
                    `Un paciente dejó una reseña de ${listing}.${stars ? ` ${starsLine('es', e.rating)}` : ''} Ya aparece en su perfil.`,
                    'Puede responder desde su panel. Una persona revisa cada respuesta antes de mostrarla. Las reseñas no se quitan por la cantidad de estrellas.',
                    ...(low ? ['No todas las reseñas son favorables. Una respuesta amable y breve ayuda a los futuros pacientes.'] : []),
                ],
                button: { label: 'Ver mis reseñas', href: ownerUrl('es') },
            };
            const en: Block = {
                heading: 'You have a new review',
                paragraphs: [
                    `A patient left a review of ${listing}.${stars ? ` ${starsLine('en', e.rating)}` : ''} It now shows on your profile.`,
                    'You can reply from your dashboard. A person checks each reply before it shows. Reviews are not removed because of the number of stars.',
                    ...(low ? ['Not every review is a happy one. A kind, short reply helps future patients.'] : []),
                ],
                button: { label: 'See my reviews', href: ownerUrl('en') },
            };
            return {
                subject: spanishFirst ? `Nueva reseña en ${listing} · New review on ${listing}` : `New review on ${listing} · Nueva reseña en ${listing}`,
                html: page(spanishFirst ? [es, en] : [en, es]),
            };
        }
        case 'owner_reply_rejected': {
            const spanishFirst = (e.provider_country || 'MX') !== 'US';
            const es: Block = {
                heading: 'Su respuesta no se publicó',
                paragraphs: [
                    `Una persona de nuestro equipo revisó su respuesta a una reseña de ${listing} y no pudimos publicarla.`,
                    `Motivo: ${reasonPhrase('es', e.reason)}.`,
                    'Puede escribir otra respuesta desde su panel.',
                ],
                button: { label: 'Ir a mis reseñas', href: ownerUrl('es') },
            };
            const en: Block = {
                heading: 'Your reply was not published',
                paragraphs: [
                    `A person on our team checked your reply to a review of ${listing} and we could not publish it.`,
                    `Reason: ${reasonPhrase('en', e.reason)}.`,
                    'You can write another reply from your dashboard.',
                ],
                button: { label: 'Go to my reviews', href: ownerUrl('en') },
            };
            return {
                subject: spanishFirst ? `Su respuesta en ${listing} no se publicó · Your reply on ${listing} was not published` : `Your reply on ${listing} was not published · Su respuesta en ${listing} no se publicó`,
                html: page(spanishFirst ? [es, en] : [en, es]),
            };
        }
    }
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

/**
 * Sends everything queued, up to one batch. Never throws for a send failure;
 * the row stays queued for the next run. Owner and writer rows have one
 * recipient, so a retry never mails someone twice. A team row with several
 * inboxes counts as sent when any one got it (a retry would repeat the others).
 */
export async function drain(cfg: Cfg): Promise<{ sent: number; failed: number; skipped: number }> {
    const rows = await rpc<QueuedReviewEmail[]>(cfg, 'review_emails_take', { p_limit: BATCH });
    let sent = 0, failed = 0, skipped = 0;
    for (const e of rows ?? []) {
        const recipients = e.kind === 'team_waiting' ? cfg.team : (e.recipients ?? []).map((a) => a.toLowerCase());
        if (!cfg.ghl || recipients.length === 0) {
            skipped++;
            const why = !cfg.ghl ? 'GHL_PIT_MEDSOCIETY is not set' : e.kind === 'team_waiting' ? 'no team address (REVIEW_NOTIFY_TO or TEAM_NOTIFY_TO)' : 'no recipient';
            await rpc(cfg, 'review_emails_done', { p_id: e.id, p_ok: false, p_error: why }).catch(() => undefined);
            continue;
        }
        const { subject, html } = renderEmail(e, cfg.site);
        const ids: string[] = [];
        const errors: string[] = [];
        for (const to of recipients) {
            try {
                ids.push(await ghlSendEmail(cfg.ghl, { to, name: null, subject, html, source: 'MedSociety reviews' }));
            } catch (err) {
                errors.push((err as Error).message);
            }
        }
        if (ids.length > 0) {
            if (errors.length) console.error(`review-notify: ${errors.length} of ${recipients.length} recipient(s) failed for ${e.kind}`);
            await rpc(cfg, 'review_emails_done', { p_id: e.id, p_ok: true, p_message_id: ids.filter(Boolean).join(',') || null }).catch(() => undefined);
            sent++;
        } else {
            failed++;
            await rpc(cfg, 'review_emails_done', { p_id: e.id, p_ok: false, p_error: errors[0] ?? 'send failed' }).catch(() => undefined);
        }
    }
    return { sent, failed, skipped };
}

export default async function handler(req: Req, res: Res) {
    // Switched off: answer before reading any setting, calling the database or sending anything.
    if (!reviewsOn()) {
        if (req.method === 'GET' || req.method === 'POST') return res.status(200).json({ off: true });
        res.setHeader('Allow', 'GET, POST');
        return res.status(405).json({ error: 'method_not_allowed' });
    }

    const cfg = config();
    if (!cfg.url || !cfg.key || !cfg.ghl) {
        console.error('review-notify: missing VITE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY or GHL_PIT_MEDSOCIETY');
        return res.status(503).json({ error: 'not_configured' });
    }

    const cron = req.method === 'GET';
    if (cron) {
        const secret = process.env.CRON_SECRET;
        if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: 'unauthorized' });
    } else if (req.method === 'POST') {
        if (!(await signedIn(cfg, req.headers.authorization))) return res.status(401).json({ error: 'unauthorized' });
    } else {
        res.setHeader('Allow', 'GET, POST');
        return res.status(405).json({ error: 'method_not_allowed' });
    }

    // Only the cron queues the review requests; a failure there must not stop the sending.
    let requests: { queued: number } | { error: string } | undefined;
    if (cron) {
        try {
            requests = { queued: Number(await rpc<number>(cfg, 'review_requests_enqueue', {})) || 0 };
        } catch (err) {
            console.error('review-notify enqueue:', (err as Error).message);
            requests = { error: 'enqueue_failed' };
        }
    }

    try {
        const out = await drain(cfg);
        if (out.failed) console.error(`review-notify: ${out.failed} e-mail(s) failed; they stay queued`);
        return res.status(200).json(requests ? { ...out, requests } : out);
    } catch (err) {
        console.error('review-notify:', (err as Error).message);
        return res.status(500).json({ error: 'drain_failed', ...(requests ? { requests } : {}) });
    }
}
