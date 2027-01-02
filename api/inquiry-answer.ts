/**
 * POST /api/inquiry-answer   { inquiryId }
 *
 * E-mails the patient that the clinic answered their question, with the answer
 * the team saved in Admin → Inquiries ("Clinic replied", `clinic_reply`, 0072).
 * Admins only: the browser sends its access token and the database is asked
 * `is_app_admin()`. The caller names the question; the answer is read here from
 * the database, so the e-mail says exactly what is saved.
 *
 * The patient's own question is never repeated (14 Dec decision: no medical
 * content in e-mail); only the clinic's answer, which is addressed to them.
 * It goes to the confirmed account e-mail, else the e-mail typed on the form
 * (same rule as the appointment e-mail), through GoHighLevel.
 *
 * After GoHighLevel accepts it, the send is recorded on the question
 * (answer_emailed_at, and an md5 of the answer it carried, migration 0105) so
 * Admin → Inquiries can say "Patient e-mailed the answer on …" after a reload.
 * The e-mail has gone either way, so a failed record still answers ok, with
 * `recorded: false`: an error would invite a second send.
 *
 * The server, not the page, decides whether this answer was already sent: when
 * the recorded md5 matches the saved answer it answers 409 `already_sent` with
 * `sentAt` and sends nothing, unless the request says `again: true`. So an admin
 * whose page was loaded before a colleague's send is asked, not let through.
 * Before 0105 the columns are missing, the read fails, and nothing is on record.
 */
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ghlMailConfig, ghlSendEmail } from './_ghlMail.js';
import { isAdmin, maskEmail, recipientFor } from './appointment-notify.js';
import { hello, inLang, renderMail } from './_mail.js';

type Req = IncomingMessage & { body?: unknown };
type Res = ServerResponse & { status: (code: number) => Res; json: (body: unknown) => void };

const SITE = (process.env.PUBLIC_SITE_URL || 'https://medsociety.one').replace(/\/$/, '');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Answer { patientName: string; clinic: string; providerId: string | null; reply: string; language: 'en' | 'es' }

/** The e-mail, in the patient's language only. Pure, so the self-test can read it. */
export function renderAnswer(a: Answer, site = SITE): { subject: string; html: string } {
    const es = a.language === 'es';
    const profile = inLang(a.providerId ? `${site}/providers/${a.providerId}` : site, a.language);
    return {
        subject: es ? `${a.clinic} respondió a tu mensaje` : `${a.clinic} answered your message`,
        html: renderMail({
            lang: a.language,
            preheader: es ? 'Esto fue lo que dijo la clínica.' : 'Here is what the clinic said.',
            reason: es ? 'Recibes esto porque enviaste una pregunta a una clínica en MedSociety.' : 'You get this because you sent a question to a clinic on MedSociety.',
            sections: [{
                kicker: es ? 'Tu mensaje' : 'Your message',
                heading: es ? `${a.clinic} te respondió` : `${a.clinic} replied`,
                greeting: hello(a.patientName, a.language),
                paragraphs: [es ? 'Nuestro equipo habló con la clínica. Esto fue lo que respondieron:' : 'Our team spoke with the clinic. Here is what they said:'],
                quote: a.reply,
                after: [es
                    ? '¿Quieres dar el siguiente paso? Responde a este correo y te ayudamos a coordinar tu cita.'
                    : 'Ready for the next step? Reply to this e-mail and we will help you arrange your appointment.'],
                button: { label: es ? 'Ver el perfil de la clínica' : 'See the clinic profile', href: profile },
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
const md5 = (text: string) => createHash('md5').update(text, 'utf8').digest('hex');

/**
 * When the answer saved now was already e-mailed (0105), the time it was; otherwise null.
 * Null as well before 0105 is applied (PostgREST refuses the unknown columns) or when
 * the read fails: a send that is not on record cannot be warned about.
 */
export async function alreadySentAt(c: Cfg, id: string, storedReply: string): Promise<string | null> {
    try {
        const rows = await serviceGet<{ answer_emailed_at: string | null; answer_emailed_md5: string | null }[]>(
            c, `/rest/v1/patient_inquiries?select=answer_emailed_at,answer_emailed_md5&id=eq.${id}&limit=1`);
        const r = rows?.[0];
        return r?.answer_emailed_at && r.answer_emailed_md5 === md5(storedReply) ? r.answer_emailed_at : null;
    } catch {
        return null;
    }
}

/**
 * Stamps the send on the question. The hash is of clinic_reply exactly as stored,
 * which is what admin_inquiry_queue (0105) compares with md5(clinic_reply).
 * Never throws; false when the row could not be updated (for example, before 0105).
 */
export async function recordSent(c: Cfg, id: string, storedReply: string): Promise<boolean> {
    try {
        const r = await fetch(`${c.url}/rest/v1/patient_inquiries?id=eq.${id}`, {
            method: 'PATCH',
            headers: { apikey: c.service, Authorization: `Bearer ${c.service}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
            body: JSON.stringify({ answer_emailed_at: new Date().toISOString(), answer_emailed_md5: md5(storedReply) }),
            signal: AbortSignal.timeout(4000),
        });
        if (!r.ok) console.error('[inquiry-answer] sent, but not recorded:', r.status, (await r.text().catch(() => '')).slice(0, 200));
        return r.ok;
    } catch (e) {
        console.error('[inquiry-answer] sent, but not recorded:', String(e).slice(0, 200));
        return false;
    }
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
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ ok: false, error: 'method_not_allowed' }); }
    const m = /^Bearer\s+(\S+)$/.exec(String(req.headers.authorization ?? '').trim());
    if (!m) return res.status(401).json({ ok: false, error: 'not_signed_in' });
    const c = cfg();
    const ghl = ghlMailConfig();
    if (!c || !ghl) return res.status(500).json({ ok: false, error: 'not_configured' });
    if (!(await isAdmin(c, m[1]))) return res.status(403).json({ ok: false, error: 'admins_only' });

    const body = await readBody(req);
    const id = String(body.inquiryId ?? '');
    if (!UUID.test(id)) return res.status(400).json({ ok: false, error: 'bad_id' });
    const rows = await serviceGet<{ patient_name: string; contact: string | null; contact_kind: string | null; language: string | null; user_id: string | null; provider_id: string | null; provider_name: string | null; clinic_reply: string | null }[]>(
        c, `/rest/v1/patient_inquiries?select=patient_name,contact,contact_kind,language,user_id,provider_id,provider_name,clinic_reply&id=eq.${id}&limit=1`);
    const row = rows?.[0];
    if (!row) return res.status(404).json({ ok: false, error: 'not_found' });
    if (!row.clinic_reply?.trim()) return res.status(409).json({ ok: false, error: 'no_reply' });
    if (body.again !== true) {
        const sentAt = await alreadySentAt(c, id, row.clinic_reply);
        if (sentAt) return res.status(409).json({ ok: false, error: 'already_sent', sentAt });
    }

    let account: string | null = null;
    if (row.user_id && UUID.test(row.user_id)) {
        const u = await serviceGet<{ email?: string; email_confirmed_at?: string | null }>(c, `/auth/v1/admin/users/${row.user_id}`);
        account = u?.email && u.email_confirmed_at ? u.email : null;
    }
    const to = recipientFor(row.contact_kind, row.contact, account);
    if (!to) return res.status(422).json({ ok: false, error: 'no_email' });

    const mail = renderAnswer({ patientName: row.patient_name, clinic: row.provider_name ?? 'MedSociety', providerId: row.provider_id, reply: row.clinic_reply.trim(), language: row.language === 'en' ? 'en' : 'es' });
    try {
        await ghlSendEmail(ghl, { to, name: row.patient_name, subject: mail.subject, html: mail.html, source: 'MedSociety clinic answer' });
    } catch (e) {
        console.error('[inquiry-answer] GHL send failed:', String(e).slice(0, 300));
        return res.status(502).json({ ok: false, error: 'send_failed' });
    }
    return res.status(200).json({ ok: true, sentTo: maskEmail(to), recorded: await recordSent(c, id, row.clinic_reply) });
}
