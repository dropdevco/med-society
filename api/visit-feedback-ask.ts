/**
 * POST /api/visit-feedback-ask   { inquiryId }
 *
 * E-mails the patient their "How did your visit go?" link for one question
 * (the form from migration 0074, src/components/provider/VisitFeedback.tsx),
 * in the language they wrote in. Before this the team could only copy the link
 * in Admin → Inquiries and paste it into a message by hand.
 *
 * ── Who may send, and when ───────────────────────────────────────────────────
 * Only an admin (the browser sends its token; the database is asked
 * `is_app_admin()`). Nothing is sent automatically: the admin presses "E-mail
 * the feedback link" and confirms. The caller only names the question; the
 * clinic, the date and the address are read here, so the e-mail says what is
 * saved. It is refused:
 *   403 off          the form is switched off (VITE_VISIT_FEEDBACK is not "on"
 *                    in the function's environment); nothing is read or sent
 *   409 no_date      no appointment date saved (Admin → Trip requests)
 *   409 not_yet      the appointment day has not come yet on the clinic's clock
 *   409 no_show      the team marked the visit on the saved date as a no-show
 *   409 rescheduled  the team marked the visit on the saved date as moved
 *                    (a mark left from an earlier date does not block: 0080
 *                    keeps it when the date changes; same rule as 0090
 *                    `_review_visit_missed`)
 *   409 no_clinic    the question names no clinic, so there is no page to open
 *   409 no_account   the question has no account on it (saved before 0026, or
 *                    the account was deleted: `on delete set null`); the form
 *                    opens only for that account, so the patient could never
 *                    answer it
 *   422 no_email     no confirmed account e-mail and no typed e-mail
 *
 * ── What it says ─────────────────────────────────────────────────────────────
 * The clinic's name and the visit date in the body, never in the subject (a
 * subject shows on a locked phone). Never the patient's question (14 Dec
 * decision: no medical content in e-mail). The link is the clinic's page with
 * `?visit=<question id>&lng=<language>`, the same address "Copy feedback link"
 * gives plus the language; it opens only for the account that sent the
 * question, and analytics drops `visit=` (src/lib/analyticsPrivacy.ts).
 *
 * Sent through GoHighLevel to the confirmed account e-mail, else the e-mail
 * typed on the form (same rule as api/appointment-notify.ts).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ghlMailConfig, ghlSendEmail } from './_ghlMail.js';
import { clinicToday, formatDay, isAdmin, maskEmail, recipientFor } from './appointment-notify.js';
import { hello, renderMail } from './_mail.js';

type Req = IncomingMessage & { body?: unknown };
type Res = ServerResponse & { status: (code: number) => Res; json: (body: unknown) => void };

const SITE = (process.env.PUBLIC_SITE_URL || 'https://medsociety.one').replace(/\/$/, '');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The same switch as the form and the Admin button. Read per request, so the self-test can flip it. */
export const visitFeedbackOn = (): boolean => process.env.VITE_VISIT_FEEDBACK === 'on';

/**
 * The patient's link: the clinic's page with the question's id (as
 * src/utils/visitFeedback.ts `feedbackLink` builds it) and `lng`, so a Spanish
 * e-mail opens a Spanish page. `visit` comes first: the sign-in page's
 * `isFeedbackPath` and the page itself read it from there or after an `&`.
 */
export function askLink(site: string, providerId: string, inquiryId: string, language: 'en' | 'es'): string {
    return `${site.replace(/\/+$/, '')}/providers/${encodeURIComponent(providerId)}?visit=${encodeURIComponent(inquiryId)}&lng=${language}`;
}

/**
 * The team marked the visit on the date saved now as a no-show or as moved. A
 * mark about an earlier date does not count. Same rule as migration 0090
 * `_review_visit_missed` and src/utils/visitFeedbackAsk.ts `visitMissed`
 * (repeated here because api/ cannot import src/; the self-test checks both agree).
 */
export function visitMissed(outcome: string | null | undefined, outcomeOn: string | null | undefined, appointmentOn: string | null | undefined): 'no_show' | 'rescheduled' | null {
    if (!appointmentOn || outcomeOn !== appointmentOn) return null;
    return outcome === 'no_show' || outcome === 'rescheduled' ? outcome : null;
}

export interface Ask { patientName: string; clinic: string; day: string; link: string; language: 'en' | 'es' }

/** The e-mail, in the patient's language only. Pure, so the self-test can read it. */
export function renderAsk(a: Ask): { subject: string; html: string } {
    const es = a.language === 'es';
    const day = formatDay(a.day, a.language);
    return {
        subject: es ? '¿Cómo te fue en tu cita?' : 'How did your visit go?',
        html: renderMail({
            lang: a.language,
            preheader: es ? 'Tres preguntas cortas. Nos ayudan a elegir bien a las clínicas.' : 'Three short questions. They help us choose clinics well.',
            reason: es ? 'Recibes esto porque nuestro equipo te ayudó a contactar a una clínica en MedSociety.' : 'You get this because our team helped you reach a clinic on MedSociety.',
            sections: [{
                kicker: es ? 'Tu cita' : 'Your visit',
                heading: es ? '¿Cómo te fue?' : 'How did it go?',
                greeting: hello(a.patientName, a.language),
                paragraphs: [es
                    ? `Tu cita en ${a.clinic} era el ${day}. ¿Fuiste? ¿Cómo te atendieron? Contestar toma un minuto.`
                    : `Your appointment at ${a.clinic} was on ${day}. Did you go, and how were you treated? It takes a minute.`],
                after: [
                    es
                        ? 'Entra con la misma cuenta con la que escribiste a la clínica. Solo nuestro equipo lee tu respuesta; puedes cambiarla o borrarla después.'
                        : 'Sign in with the account you used to write to the clinic. Only our team reads your answer, and you can change or remove it later.',
                    es
                        ? 'Si no pudiste ir o cambiaste la fecha, dínoslo también en el formulario.'
                        : "If you couldn't go or the date changed, the form lets you tell us that too.",
                ],
                button: { label: es ? 'Contar cómo me fue' : 'Tell us how it went', href: a.link },
                lang: a.language,
            }],
        }),
    };
}

interface Cfg { url: string; anon: string; service: string }
const cfg = (): Cfg | null => {
    const url = (process.env.VITE_SUPABASE_URL ?? process.env.SUPABASE_URL ?? '').replace(/\/$/, '');
    const service = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
    return url && service ? { url, anon: process.env.VITE_SUPABASE_ANON_KEY ?? process.env.SUPABASE_ANON_KEY ?? service, service } : null;
};
async function serviceGet<T>(c: Cfg, path: string): Promise<T | null> {
    const r = await fetch(`${c.url}${path}`, { headers: { apikey: c.service, Authorization: `Bearer ${c.service}` } });
    return r.ok ? ((await r.json()) as T) : null;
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

interface Row {
    patient_name: string; contact: string | null; contact_kind: string | null; language: string | null;
    user_id: string | null; provider_id: string | null; provider_name: string | null;
    appointment_on: string | null; visit_outcome: string | null; visit_outcome_on: string | null;
}

export default async function handler(req: Req, res: Res) {
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ ok: false, error: 'method_not_allowed' }); }
    const m = /^Bearer\s+(\S+)$/.exec(String(req.headers.authorization ?? '').trim());
    if (!m) return res.status(401).json({ ok: false, error: 'not_signed_in' });
    // Switched off: refused before anything is read or sent.
    if (!visitFeedbackOn()) return res.status(403).json({ ok: false, error: 'off', off: true });
    const c = cfg();
    const ghl = ghlMailConfig();
    if (!c || !ghl) return res.status(500).json({ ok: false, error: 'not_configured' });
    if (!(await isAdmin(c, m[1]))) return res.status(403).json({ ok: false, error: 'admins_only' });

    const id = String((await readBody(req)).inquiryId ?? '');
    if (!UUID.test(id)) return res.status(400).json({ ok: false, error: 'bad_id' });
    const cols = 'patient_name,contact,contact_kind,language,user_id,provider_id,provider_name,appointment_on,visit_outcome,visit_outcome_on';
    const row = (await serviceGet<Row[]>(c, `/rest/v1/patient_inquiries?select=${cols}&id=eq.${id}&limit=1`))?.[0];
    if (!row) return res.status(404).json({ ok: false, error: 'not_found' });
    if (!row.provider_id || !UUID.test(row.provider_id)) return res.status(409).json({ ok: false, error: 'no_clinic' });
    // The form opens only for the account that sent the question (0074: i.user_id = auth.uid()).
    if (!row.user_id || !UUID.test(row.user_id)) return res.status(409).json({ ok: false, error: 'no_account' });
    if (!row.appointment_on) return res.status(409).json({ ok: false, error: 'no_date' });
    const missed = visitMissed(row.visit_outcome, row.visit_outcome_on, row.appointment_on);
    if (missed) return res.status(409).json({ ok: false, error: missed });

    const p = await serviceGet<{ region: string | null }[]>(c, `/rest/v1/providers?select=region&id=eq.${row.provider_id}&limit=1`);
    // Asked on the clinic's clock, so an evening visit in Tijuana counts as today there.
    if (row.appointment_on > clinicToday(p?.[0]?.region ?? null)) return res.status(409).json({ ok: false, error: 'not_yet' });

    const u = await serviceGet<{ email?: string; email_confirmed_at?: string | null }>(c, `/auth/v1/admin/users/${row.user_id}`);
    const account = u?.email && u.email_confirmed_at ? u.email : null;
    const to = recipientFor(row.contact_kind, row.contact, account);
    if (!to) return res.status(422).json({ ok: false, error: 'no_email' });

    const language = row.language === 'en' ? 'en' : 'es';
    const mail = renderAsk({
        patientName: row.patient_name,
        clinic: row.provider_name ?? 'MedSociety',
        day: row.appointment_on,
        link: askLink(SITE, row.provider_id, id, language),
        language,
    });
    try {
        await ghlSendEmail(ghl, { to, name: row.patient_name, subject: mail.subject, html: mail.html, source: 'MedSociety visit feedback' });
    } catch (e) {
        console.error('[visit-feedback-ask] GHL send failed:', String(e).slice(0, 300));
        return res.status(502).json({ ok: false, error: 'send_failed' });
    }
    return res.status(200).json({ ok: true, sentTo: maskEmail(to) });
}
