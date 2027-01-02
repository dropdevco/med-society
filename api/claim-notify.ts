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
 * And from public.listing_reviews (migration 0099): when an admin publishes or
 * declines a new listing in /admin → New listings, the person who sent it is told.
 *
 * Every claimant e-mail is in both languages, Spanish first for a Mexican
 * listing. No e-mail ever carries the claimant's documents or ID numbers.
 *
 * Before draining, it can judge pending claims with the auto-approval rules
 * (shared/claimRules.ts, migration 0081, ADR 0024): CLAIM_AUTO_APPROVE=shadow
 * records what the rules would do; =on approves the claims that pass, queues
 * the approval e-mail and a team_auto_approved notice to the team.
 * Unset, it does nothing.
 *
 * Who calls it:
 *   POST  the browser, right after a claim is submitted or decided, with the
 *         user's Supabase access token. It only sends what the database already
 *         queued, so a caller cannot make it mail anything else.
 *   GET   ?job=drain, the daily Vercel cron (Authorization: Bearer CRON_SECRET),
 *         for anything the POST missed.
 *   GET   ?job=waiting, the daily Vercel cron, to the team (CLAIM_NOTIFY_TO or
 *         TEAM_NOTIFY_TO): every claim still waiting for a person, oldest first,
 *         with what the rules said (claim_pending_digest, 0081; until that is
 *         applied, only claims older than two days), and queued e-mails that
 *         ran out of tries. Nothing to say, nothing sent.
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
 *   TEAM_NOTIFY_TO           team inboxes, comma-separated, for every alert (api/_ghlMail.ts).
 *                            Each becomes a GHL contact.
 *   CLAIM_NOTIFY_TO          optional: a different list for new-claim alerts only
 *   CLAIM_EMAIL_FROM         optional sender for these e-mails; EMAIL_FROM, then GHL's default
 *   REVIEW_ALERT_TO          who gets the scorer alert, comma-separated (falls
 *                            back to CLAIM_NOTIFY_TO, then TEAM_NOTIFY_TO)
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
import { autoMode, dailyCap, docReadMode, evaluateClaim, readyForDocuments, type AutoMode, type ClaimEvaluation, type ClaimFacts } from '../shared/claimRules.js';
import { DEFAULT_DOC_MODEL, readClaimDocuments } from './_claimDocs.js';
import { ghlTokenRejected, rateLimited, senderFor, teamRecipients } from './_ghlMail.js';
import { renderClaimsWaiting, renderEmailHealth, renderWelcome } from './_lifecycle.js';
import { hello, inLang, renderMail, type MailPage, type MailSection } from './_mail.js';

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
    return {
        url: (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').replace(/\/$/, ''),
        key: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
        pit: process.env.GHL_PIT_MEDSOCIETY || '',
        location: process.env.GHL_LOCATION_MEDSOCIETY || DEFAULT_LOCATION,
        team: teamRecipients(process.env, 'CLAIM_NOTIFY_TO'),
        review: teamRecipients(process.env, 'REVIEW_ALERT_TO', 'CLAIM_NOTIFY_TO'),
        band: parseBand(process.env.REVIEW_ALERT_BAND),
        from: senderFor(process.env, 'CLAIM_EMAIL_FROM'),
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
// The look is api/_mail.ts; this file holds the words.

/** `after`: paragraphs that follow the quote, so text that introduces the quote ("The reason:") sits right above it. */
type Block = MailSection;
const page = (blocks: Block[], extra: Partial<MailPage> = {}) => renderMail({ sections: blocks, ...extra });
/** A team alert is English (Admin is English): without this it is marked Spanish and its footer says so. */
const teamPage = (blocks: Block[]) => page(blocks.map((b, i) => ({ ...(i === 0 ? { kicker: 'Team' } : {}), lang: 'en' as const, ...b })), { lang: 'en', reason: 'You get this because you are on the MedSociety team list.' });

/**
 * "¡Bienvenido" to a doctor, "¡Bienvenida" to a doctora. Anyone else (a clinic, a manager, a
 * listing with no title) gets the form with no gender, rather than a guess from a name.
 */
export function welcomeEs(listing: string, role: string | null): string {
    const title = role === 'doctor' ? /^(dra|dr)\.?\s/i.exec(listing.trim())?.[1].toLowerCase() : undefined;
    return title === 'dra' ? '¡Bienvenida a MedSociety' : title === 'dr' ? '¡Bienvenido a MedSociety' : '¡Te damos la bienvenida a MedSociety';
}

/** Subject and HTML for one queued e-mail. Exported for the self-test. */
export function renderEmail(e: QueuedEmail, site: string): { subject: string; html: string } {
    const listing = e.provider_name;
    const name = (e.legal_name || '').trim();
    const claimUrl = (l: 'es' | 'en') => inLang(`${site}/claim/${e.provider_id}`, l);
    const spanishFirst = (e.provider_country || 'MX') !== 'US';
    const pick = (es: Block, en: Block) => (spanishFirst ? [es, en] : [en, es]);
    const subj = (es: string, en: string) => (spanishFirst ? `${es} · ${en}` : `${en} · ${es}`);
    const hiEs = hello(name, 'es');
    const hiEn = hello(name, 'en');
    const why = spanishFirst
        ? 'Recibes esto porque solicitaste administrar un perfil en MedSociety. · You get this because you asked to manage a listing on MedSociety.'
        : 'You get this because you asked to manage a listing on MedSociety. · Recibes esto porque solicitaste administrar un perfil en MedSociety.';

    switch (e.kind) {
        case 'claimant_received':
            return {
                subject: subj(`Recibimos tu solicitud para ${listing}`, `We received your claim for ${listing}`),
                html: page(pick(
                    { kicker: 'Tu solicitud', heading: 'Recibimos tu solicitud', greeting: hiEs, paragraphs: [
                        `Recibimos tu solicitud para administrar ${listing} en MedSociety. Antes de aprobarla, una persona de nuestro equipo revisa tu identificación, verifica tu cédula o licencia en el registro oficial, y llama o manda mensaje a la clínica al teléfono que ya aparece en el perfil. Avísale a tu recepción que esperen nuestra llamada.`,
                    ], facts: [['Perfil', listing], ['Tiempo habitual', '1 a 3 días hábiles']], after: [
                        'Nada cambia en el perfil hasta que se apruebe. ¿No hiciste esta solicitud? Responde a este correo y la detenemos.',
                    ], button: { label: 'Ver el estado de mi solicitud', href: claimUrl('es') }, lang: 'es' },
                    { kicker: 'Your claim', heading: 'We received your claim', greeting: hiEn, paragraphs: [
                        `We received your request to manage ${listing} on MedSociety. Before approving it, a person on our team reviews your ID, checks your cédula or licence at the official registry, and calls or messages the clinic at the phone already on the listing. Please let your front desk know to expect us.`,
                    ], facts: [['Listing', listing], ['Usual time', '1–3 business days']], after: [
                        'Nothing changes on the listing until it is approved. Did not request this? Reply to this e-mail and we will stop it.',
                    ], button: { label: 'Check my claim', href: claimUrl('en') }, lang: 'en' },
                ), { preheader: spanishFirst ? 'Una persona de nuestro equipo la revisa; normalmente toma de 1 a 3 días hábiles.' : 'A person on our team reviews it; this usually takes 1–3 business days.', reason: why }),
            };
        case 'claimant_needs_info':
            return {
                subject: subj(`Necesitamos algo más para verificar ${listing}`, `We need a little more to verify ${listing}`),
                html: page(pick(
                    { kicker: 'Tu solicitud', heading: 'Necesitamos algo más', greeting: hiEs, paragraphs: [`Revisamos tu solicitud para ${listing}. Antes de aprobarla, nuestro equipo te pide lo siguiente:`],
                      quote: e.review_note || undefined, after: ['Cuando lo tengas, respóndelo desde tu solicitud y seguimos con la revisión.'], button: { label: 'Responder y subir documentos', href: claimUrl('es') }, lang: 'es' },
                    { kicker: 'Your claim', heading: 'We need a little more', greeting: hiEn, paragraphs: [`We reviewed your claim for ${listing}. Before we can approve it, our team asks for the following:`],
                      quote: e.review_note || undefined, after: ['Once you have it, answer from your claim and we will pick the review back up.'], button: { label: 'Answer and upload documents', href: claimUrl('en') }, lang: 'en' },
                ), { preheader: spanishFirst ? 'Falta un dato para terminar la verificación.' : 'One thing is missing to finish verifying you.', reason: why }),
            };
        case 'claimant_approved':
            // Approval is the moment to welcome them: one e-mail, not two. Held behind a switch until
            // the team has seen it and said yes (WELCOME_EMAIL=on); until then the plain approval goes out.
            if (process.env.WELCOME_EMAIL === 'on') {
                return renderWelcome({ name, listing, providerId: e.provider_id, site, spanishFirst });
            }
            // A Mexican listing gets Spanish only (Carlos, 21 Dec 2026): most providers are Mexican. A US
            // one keeps both. It opens as a welcome, and says "your profile", never "<listing> is yours":
            // the listing is often the doctor.
            {
                const es: Block = { kicker: 'Solicitud aprobada', heading: `${welcomeEs(listing, e.claimant_role)}!`, greeting: hiEs, paragraphs: [
                    `¡Qué gusto tenerte con nosotros! Aprobamos tu solicitud y ya administras tu perfil: ${listing}. A partir de ahora, tú decides cómo te ven los pacientes que buscan atención al otro lado de la frontera.`,
                    'Para empezar, tres pasos en tu panel:',
                    '1. Agrega fotos de tu consultorio y tu equipo.\n2. Indica los idiomas que hablas.\n3. Confirma tu teléfono y tu WhatsApp para que los pacientes te encuentren.',
                    // One claim per listing (docs/claim-verification.md): everyone else joins by invite.
                    '¿Alguien más de tu equipo necesita acceso, como recepción u otro administrador? Invítalo desde la pestaña Equipo de tu panel. No hace falta que envíe su propia solicitud.',
                ], after: ['¿No hiciste esta solicitud? Responde a este correo y lo revisamos de inmediato.'], button: { label: 'Ir a mi panel', href: inLang(`${site}/dashboard`, 'es') }, link: { label: 'Ver cómo se ve mi perfil', href: inLang(`${site}/providers/${e.provider_id}`, 'es') }, lang: 'es' };
                const subjectEs = `${welcomeEs(listing, e.claimant_role)}, ${listing}!`;
                if (spanishFirst) {
                    return { subject: subjectEs, html: page([es], { preheader: 'Aprobamos tu solicitud. Tu perfil ya es tuyo; así empiezas.', reason: 'Recibes esto porque solicitaste administrar un perfil en MedSociety.' }) };
                }
                const en: Block = { kicker: 'Claim approved', heading: 'Welcome to MedSociety!', greeting: hiEn, paragraphs: [
                    `We are so glad to have you! We approved your claim and you now manage your profile: ${listing}. From now on, you decide how patients looking for care across the border see you.`,
                    'To get started, three steps in your dashboard:',
                    '1. Add photos of your practice and team.\n2. Add the languages you speak.\n3. Confirm your phone and WhatsApp so patients can reach you.',
                    'Does anyone else on your team need access, such as the front desk or another administrator? Invite them from the Team tab of your dashboard. They don\'t need to send a claim of their own.',
                ], after: ['Did not request this? Reply to this e-mail and we will look into it right away.'], button: { label: 'Go to my dashboard', href: inLang(`${site}/dashboard`, 'en') }, link: { label: 'See how my profile looks', href: inLang(`${site}/providers/${e.provider_id}`, 'en') }, lang: 'en' };
                return {
                    subject: `Welcome to MedSociety, ${listing}! · ${subjectEs}`,
                    html: page([en, es], { preheader: 'We approved your claim. Your profile is yours; here is how to start.', reason: why }),
                };
            }
        case 'team_auto_approved':
            return {
                subject: `New doctor approved: ${listing}`,
                html: teamPage([{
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
                html: teamPage([{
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
                    { kicker: 'Tu solicitud', heading: 'No pudimos aprobar tu solicitud', greeting: hiEs, paragraphs: [`Revisamos tu solicitud para ${listing} y no pudimos aprobarla.${note ? ' El motivo:' : ''}`],
                      quote: note,
                      after: ['Puedes enviar una nueva solicitud para este perfil 30 días después de esta decisión. Si crees que es un error, responde a este correo y lo revisamos contigo.'], lang: 'es' },
                    { kicker: 'Your claim', heading: 'We could not approve your claim', greeting: hiEn, paragraphs: [`We reviewed your claim for ${listing} and could not approve it.${note ? ' The reason:' : ''}`],
                      quote: note,
                      after: ['You can submit a new claim for this listing 30 days after this decision. If you think this is a mistake, reply to this e-mail and we will look at it with you.'], lang: 'en' },
                ), { reason: why }),
            };
        }
        case 'team_new_claim':
            return {
                subject: `Claim to review: ${listing}`,
                html: page([{
                    kicker: 'Team', heading: 'A listing claim is waiting for review', lang: 'en',
                    paragraphs: ['Documents and the automatic checks are in the admin queue only. Do not forward ID documents by e-mail. The claimant was told to expect a call to the clinic.'],
                    facts: [
                        ['Listing', `${listing}${e.provider_city ? ` (${e.provider_city}${e.provider_country ? `, ${e.provider_country}` : ''})` : ''}`],
                        ['Claimant', `${name || 'no name given'} · ${e.claimant_role ?? 'role not given'}`],
                        ['Account', e.claimant_email ?? 'unknown account'],
                    ],
                    button: { label: 'Open the Claims queue', href: `${site}/admin?tab=claims` },
                }], { lang: 'en', reason: 'You get this because you are on the MedSociety team list.' }),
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
    return { subject: `MedSociety: ${items.length} AI match${items.length === 1 ? '' : 'es'} near the 80 bar`, html: teamPage(blocks) };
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

/**
 * Daily watch for the team (job=waiting): every claim waiting for a person, and queued e-mails that ran
 * out of tries (so people are not hearing from us). Silent when there is nothing to say. The full list
 * comes from claim_pending_digest (0081); if that cannot be read, claims older than two days are listed instead.
 */
export async function watchAlert(cfg: Cfg, now = new Date()): Promise<{ waiting: number; parked: number; sent: number; failed: number }> {
    const get = async <T>(path: string): Promise<T[]> => {
        const r = await fetch(`${cfg.url}/rest/v1/${path}`, { headers: { apikey: cfg.key, Authorization: `Bearer ${cfg.key}` } });
        return r.ok ? ((await r.json()) as T[]) : [];
    };
    const to = cfg.team;
    let waiting = 0, sent = 0, failed = 0;
    const alert = async (m: { subject: string; html: string }) => {
        if (!to.length) return;
        try { await sendEmail(cfg, to[0], null, m.subject, m.html, 'MedSociety team alert'); sent++; } catch (e) { failed++; console.error('claim-notify waiting:', (e as Error).message); }
    };

    const digest = await rpc<PendingDigest | null>(cfg, 'claim_pending_digest', {}).catch(() => null);
    if (digest?.pending) {
        waiting = digest.pending.length;
        const r = await sendPendingDigest(cfg, digest);
        sent += r.sent; failed += r.failed;
    } else {
        const cutoff = new Date(now.getTime() - 2 * 24 * 3600_000).toISOString();
        const claims = await get<{ created_at: string; evidence: string | null; providers: { name: string } | null }>(
            `provider_claims?select=created_at,evidence,providers(name)&status=eq.pending&created_at=lt.${cutoff}&order=created_at.asc&limit=50`);
        waiting = claims.length;
        if (claims.length) await alert(renderClaimsWaiting({ site: cfg.site, waiting: claims.map((c) => ({ listing: c.providers?.name ?? 'listing', days: Math.floor((now.getTime() - Date.parse(c.created_at)) / 86400_000), claimant: 'see the queue' })) }));
    }

    const parked = await get<{ id: string; last_error: string | null }>(`claim_emails?select=id,last_error&sent_at=is.null&attempts=gte.5&limit=100`);
    if (parked.length) await alert(renderEmailHealth({ problem: `${parked.length} queued e-mail${parked.length === 1 ? '' : 's'} gave up after 5 tries`, detail: parked[0].last_error ?? 'no error recorded' }));
    // Something to say and nobody to tell is an error, not silence.
    if (!to.length && (waiting || parked.length)) throw new Error('TEAM_NOTIFY_TO is not set');
    return { waiting, parked: parked.length, sent, failed };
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
    let sent = 0, failed = 0, skipped = 0, limited = false;
    for (const e of rows ?? []) {
        if (limited) {
            // GoHighLevel said 429 (about ten a minute to one contact): give the try back, the next run sends it.
            await rpc(cfg, 'claim_emails_release', { p_id: e.id }).catch(() => undefined);
            continue;
        }
        const { subject, html } = renderEmail(e, cfg.site);
        const toTeam = e.kind.startsWith('team_');
        const recipients = toTeam ? cfg.team : (e.claimant_email ? [e.claimant_email.toLowerCase()] : []);
        if (recipients.length === 0) {
            skipped++;
            if (toTeam) {
                // Not the e-mail's fault: give back the try this take used (migration 0083), so it
                // is not parked at five while nobody has set the team address.
                console.error('claim-notify: TEAM_NOTIFY_TO is not set; a team alert is waiting');
                await rpc(cfg, 'claim_emails_release', { p_id: e.id }).catch(() => undefined);
            } else {
                await rpc(cfg, 'claim_emails_done', { p_id: e.id, p_ok: false, p_error: 'claimant has no e-mail' }).catch(() => undefined);
            }
            continue;
        }
        try {
            const ids: string[] = [];
            for (const to of recipients) ids.push(await sendEmail(cfg, to, toTeam ? null : e.legal_name, subject, html));
            await rpc(cfg, 'claim_emails_done', { p_id: e.id, p_ok: true, p_message_id: ids.filter(Boolean).join(',') || null });
            sent++;
        } catch (err) {
            if (rateLimited(err)) {
                limited = true;
                await rpc(cfg, 'claim_emails_release', { p_id: e.id }).catch(() => undefined);
                continue;
            }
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
        html: teamPage([{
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

/** Sends the daily list to the team's addresses. Nothing waiting, nothing sent. Never throws. */
async function sendPendingDigest(cfg: Cfg, d: PendingDigest): Promise<{ sent: number; failed: number }> {
    let sent = 0, failed = 0;
    if (!d.pending.length) return { sent, failed };
    const { subject, html } = renderPendingDigest(d, cfg.site);
    for (const to of cfg.team) {
        try { await sendEmail(cfg, to, null, subject, html, 'MedSociety team alert'); sent++; } catch (err) { failed++; console.error('claim-notify waiting:', (err as Error).message); }
    }
    return { sent, failed };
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
 * With CLAIM_DOC_READ=on the documents are the proof (ADR 0024, amended 20 Dec
 * 2026): the `idcheck` rule replaces `channel`, so a doctor who signs in with
 * Gmail can be approved when the photo ID and cédula document match. They are
 * read only for a claim that passes every other rule (readyForDocuments); any
 * other claim is held with "Documents were not read", and so is every claim if
 * ANTHROPIC_API_KEY is missing. Each submission's files are sent once at most: claim_auto_read_start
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
                const turn = readyForDocuments(facts) && cfg.anthropicKey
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
        kicker: 'Tu perfil', heading: 'Su perfil en MedSociety', greeting: `Hola ${name},`, lang: 'es',
        paragraphs: [
            'MedSociety es un directorio para pacientes que buscan atención médica en la frontera entre México y Estados Unidos. Ya tiene un perfil con nosotros, sin costo, y así lo ven los pacientes:',
        ],
        link: { label: listing, href: inLang(listing, 'es') },
        after: [
            ...(e.claimed ? [] : [`Si quiere administrarlo usted mismo (fotos, horarios, servicios), verifique su identidad una sola vez: ${claim}`]),
            'Si algún dato está mal, o si no desea aparecer, responda a este correo y lo corregimos o lo quitamos.',
        ],
        button: { label: 'Ver mi perfil', href: inLang(listing, 'es') },
    };
    const en: Block = {
        kicker: 'Your profile', heading: 'Your MedSociety profile', greeting: `Hi ${name},`, lang: 'en',
        paragraphs: [
            'MedSociety is a directory for patients looking for care across the US–Mexico border. You already have a free profile with us, and this is how patients see it:',
        ],
        link: { label: listing, href: inLang(listing, 'en') },
        after: [
            ...(e.claimed ? [] : [`To manage it yourself (photos, hours, services), verify your identity once here: ${claim}`]),
            'If anything is wrong, or you would rather not be listed, reply to this e-mail and we will fix it or take it down.',
        ],
        button: { label: 'See my profile', href: inLang(listing, 'en') },
    };
    return {
        subject: spanishFirst ? 'Su perfil en MedSociety · Your MedSociety profile' : 'Your MedSociety profile · Su perfil en MedSociety',
        html: page(spanishFirst ? [es, en] : [en, es], { reason: 'Recibes esto porque un administrador de MedSociety creó o revisó tu perfil. · You get this because a MedSociety admin created or checked your listing.' }),
    };
}

/** Sends queued profile links, up to one batch. Failures stay queued for the next run. */
export async function drainDoctorRequests(cfg: Cfg): Promise<{ sent: number; failed: number }> {
    const rows = await rpc<QueuedDoctorEmail[]>(cfg, 'doctor_request_emails_take', { p_limit: BATCH });
    let sent = 0, failed = 0, limited = false;
    for (const e of rows ?? []) {
        if (limited) {
            await rpc(cfg, 'doctor_request_emails_release', { p_id: e.id }).catch(() => undefined);
            continue;
        }
        const { subject, html } = renderDoctorEmail(e, cfg.site);
        try {
            const id = await sendEmail(cfg, e.to_email.toLowerCase(), e.doctor_name, subject, html, 'MedSociety doctor outreach');
            await rpc(cfg, 'doctor_request_emails_done', { p_id: e.id, p_ok: true, p_message_id: id || null });
            sent++;
        } catch (err) {
            if (rateLimited(err)) {
                limited = true;
                await rpc(cfg, 'doctor_request_emails_release', { p_id: e.id }).catch(() => undefined);
                continue;
            }
            failed++;
            await rpc(cfg, 'doctor_request_emails_done', { p_id: e.id, p_ok: false, p_error: (err as Error).message }).catch(() => undefined);
        }
    }
    return { sent, failed };
}

/** One row of listing_review_emails_take (0099). */
export interface QueuedListingEmail {
    id: string;
    attempts: number;
    to_email: string;
    decision: 'published' | 'declined';
    reason: string | null;
    provider_id: string;
    provider_name: string;
    country: string | null;
}

/**
 * What the sender of a new listing gets once an admin decides. Spanish only for a
 * Mexican listing, as the approval e-mail is (Carlos, 21 Dec 2026); a US one keeps
 * both. Declining quotes the admin's reason. Exported for the self-test.
 */
export function renderListingReview(e: QueuedListingEmail, site: string): { subject: string; html: string } {
    const listing = e.provider_name.trim();
    const mx = (e.country || 'MX') !== 'US';
    const published = e.decision === 'published';
    const es: Block = published
        ? { kicker: 'Tu perfil', heading: '¡Tu perfil ya está publicado!', greeting: 'Hola,', lang: 'es',
            paragraphs: [
                `Revisamos ${listing} y ya aparece en MedSociety, donde los pacientes que buscan atención al otro lado de la frontera pueden encontrarlo.`,
                'Para completarlo, desde tu panel:',
                '1. Agrega fotos de tu consultorio y tu equipo.\n2. Indica los idiomas que hablas.\n3. Confirma tu teléfono y tu WhatsApp.',
            ],
            button: { label: 'Ir a mi panel', href: inLang(`${site}/dashboard`, 'es') }, link: { label: 'Ver cómo se ve mi perfil', href: inLang(`${site}/providers/${e.provider_id}`, 'es') } }
        : { kicker: 'Tu perfil', heading: 'No publicamos tu perfil', greeting: 'Hola,', lang: 'es',
            paragraphs: [`Revisamos ${listing} y por ahora no lo publicamos. El motivo:`], quote: e.reason || undefined,
            after: ['Si puedes corregirlo, o crees que es un error, responde a este correo y lo revisamos contigo.'] };
    const en: Block = published
        ? { kicker: 'Your profile', heading: 'Your profile is now public', greeting: 'Hi,', lang: 'en',
            paragraphs: [
                `We reviewed ${listing} and it now shows on MedSociety, where patients looking for care across the border can find it.`,
                'To complete it, from your dashboard:',
                '1. Add photos of your office and team.\n2. Say which languages you speak.\n3. Confirm your phone and WhatsApp.',
            ],
            button: { label: 'Go to my dashboard', href: inLang(`${site}/dashboard`, 'en') }, link: { label: 'See my profile', href: inLang(`${site}/providers/${e.provider_id}`, 'en') } }
        : { kicker: 'Your profile', heading: 'We did not publish your profile', greeting: 'Hi,', lang: 'en',
            paragraphs: [`We reviewed ${listing} and have not published it for now. The reason:`], quote: e.reason || undefined,
            after: ['If you can fix it, or think this is a mistake, reply to this e-mail and we will look at it with you.'] };
    const subjectEs = published ? `${listing} ya está en MedSociety` : `No publicamos ${listing}`;
    const subjectEn = published ? `${listing} is now on MedSociety` : `We did not publish ${listing}`;
    const whyEs = 'Recibes esto porque registraste un perfil en MedSociety.';
    return {
        subject: mx ? subjectEs : `${subjectEn} · ${subjectEs}`,
        html: page(mx ? [es] : [en, es], { reason: mx ? whyEs : `You get this because you added a listing on MedSociety. · ${whyEs}`, ...(mx ? { lang: 'es' as const } : {}) }),
    };
}

/** Sends queued decisions on new listings, up to one batch. Failures stay queued for the next run. */
export async function drainListingReviews(cfg: Cfg): Promise<{ sent: number; failed: number }> {
    const rows = await rpc<QueuedListingEmail[]>(cfg, 'listing_review_emails_take', { p_limit: BATCH });
    let sent = 0, failed = 0, limited = false;
    for (const e of rows ?? []) {
        if (limited) {
            await rpc(cfg, 'listing_review_emails_release', { p_id: e.id }).catch(() => undefined);
            continue;
        }
        const { subject, html } = renderListingReview(e, cfg.site);
        try {
            const id = await sendEmail(cfg, e.to_email.toLowerCase(), null, subject, html, 'MedSociety new listing');
            await rpc(cfg, 'listing_review_emails_done', { p_id: e.id, p_ok: true, p_message_id: id || null });
            sent++;
        } catch (err) {
            if (rateLimited(err)) {
                limited = true;
                await rpc(cfg, 'listing_review_emails_release', { p_id: e.id }).catch(() => undefined);
                continue;
            }
            failed++;
            await rpc(cfg, 'listing_review_emails_done', { p_id: e.id, p_ok: false, p_error: (err as Error).message }).catch(() => undefined);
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
    if (job === 'review') {
        if (req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' });
        try {
            return res.status(200).json(await reviewAlert(cfg));
        } catch (err) {
            console.error('claim-notify review:', (err as Error).message);
            return res.status(500).json({ error: 'review_failed' });
        }
    }

    if (job === 'waiting') {
        if (req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' });
        try {
            const out = await watchAlert(cfg);
            return res.status(out.failed && !out.sent ? 502 : 200).json(out);
        } catch (err) {
            console.error('claim-notify waiting:', (err as Error).message);
            return res.status(500).json({ error: 'waiting_failed' });
        }
    }

    // A rejected token fails every e-mail and each failure uses up one of its
    // five tries. Ask first; if GHL says 401, leave the queue as it is. The rules
    // wait too: nobody is approved while neither they nor the team can be told.
    if (cfg.pit && await ghlTokenRejected({ pit: cfg.pit, location: cfg.location, from: cfg.from })) {
        console.error('claim-notify: GHL rejected the token (401); nothing was taken from the queue');
        return res.status(503).json({ error: 'ghl_token_rejected' });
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
        // The same for decisions on new listings (0099).
        let listings: { sent: number; failed: number } | { error: string };
        try {
            listings = await drainListingReviews(cfg);
            if (listings.failed) console.error(`claim-notify: ${listings.failed} listing e-mail(s) failed; they stay queued`);
        } catch (err) {
            console.error('claim-notify listings:', (err as Error).message);
            listings = { error: 'listing_drain_failed' };
        }
        return res.status(200).json({ ...out, doctors, listings, auto });
    } catch (err) {
        console.error('claim-notify:', (err as Error).message);
        return res.status(500).json({ error: 'drain_failed' });
    }
}
