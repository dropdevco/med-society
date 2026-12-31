// Sending an alert through GoHighLevel (GHL), the same account and calls the site already
// uses for its e-mails. What goes out says only that something is waiting, with a link to
// sign in: never a message, a summary, a name or who wrote (ADR 0017). The one with details is a
// patient's confirmed appointment (confirmation.ts).
//
//   e-mail    a contact is found or made for the address, then an e-mail is sent to it.
//             GHL keeps that contact (the address only, no label of what it is for) and the
//             e-mail, whose link leads to the inbox and carries no id.
//   phone     WhatsApp, which only sends an approved template: until a template id is set
//             (MESSAGING_ALERTS_WHATSAPP_TEMPLATE) phone alerts stay recorded, not sent.
//
// While it is being tried out, every alert goes to a test recipient instead of the
// number or address it was meant for (MESSAGING_ALERTS_TEST_EMAIL / _TEST_PHONE). In demo
// mode that is the only way anything is sent: the demo's own numbers and addresses are
// invented, so a channel with no test recipient is never sent to.
// Alerts meant for a clinic can go to MedSociety's team instead (MESSAGING_ALERTS_TO=team). The
// team can't read the conversation, so its e-mail names the clinic, by a link to its public page,
// and nothing about the patient.
import type { AlertReason, Channel } from './alerts.js';
import { confirmationEmail, type Confirmation } from './confirmation.js';

/** `threadId` is for the record of what was sent; it is never put in what goes out. */
export interface AlertToSend { id: string; channel: Channel; to: string; reason: AlertReason; threadId?: string; /** Set when it goes to MedSociety's team: the clinic it is about. */ teamAbout?: string; /** A confirmed appointment, for its patient: what the e-mail may say of it. */ confirmation?: Confirmation }

/**
 * What became of one alert: sent (to the test recipient or the real one), or a short reason
 * it wasn't. `detail` is GHL's own words when it refused, for whoever is setting sending up:
 * it is shown by the test command and never stored or logged (it can name a phone number).
 */
export type Delivery = { ok: true; test: boolean } | { ok: false; error: string; detail?: string };

export interface AlertSender {
    /** Every alert is going to the test recipient, not where it was meant for. */
    readonly test: boolean;
    /** Where alerts meant for a clinic go instead (MedSociety's team), or null: to the clinic. */
    readonly team?: string | null;
    deliver(alert: AlertToSend): Promise<Delivery>;
}

export interface GhlSenderOptions {
    token: string;
    locationId: string;
    /** Where the links in an alert lead (the site, no trailing slash). */
    siteUrl: string;
    /** The demo (invented contacts) or development (real listings' contacts): send only to the test recipients. */
    demo: boolean;
    testEmail: string | null;
    testPhone: string | null;
    /** MedSociety's team, told in the clinic's place; null: the clinic is told. */
    teamEmail?: string | null;
    /** GHL's id of the approved WhatsApp template; without it phone alerts are not sent. */
    whatsappTemplate: string | null;
    fetch?: typeof fetch;
}

const GHL = 'https://services.leadconnectorhq.com';

const isAppointment = (reason: AlertReason) => reason === 'appointment_patient' || reason === 'appointment_clinic' || reason === 'appointment_doctor';

/** Where an alert leads: the inbox, or the appointments page of whoever it is for. Never one conversation or appointment. */
const pageFor = (reason: AlertReason) => (reason === 'appointment_patient' || reason === 'appointment_doctor' ? '/appointments/clinic' : reason === 'appointment_clinic' ? '/appointments' : '/messages');

/** The words of an alert, in both languages (we don't know which the reader prefers). Never anything from the conversation. */
export function alertEmail(reason: AlertReason, link: string): { subject: string; html: string } {
    const lines: Record<AlertReason, [en: string, es: string]> = {
        patient_wrote: ['A patient is waiting for your reply on MedSociety.', 'Un paciente espera tu respuesta en MedSociety.'],
        clinic_wrote: ['You have a reply waiting on MedSociety.', 'Tienes una respuesta esperando en MedSociety.'],
        mentioned: ['A colleague asked for you in a conversation on MedSociety.', 'Un colega te mencionó en una conversación en MedSociety.'],
        connected: ['You were added to a patient’s care team on MedSociety.', 'Te agregaron al equipo de atención de un paciente en MedSociety.'],
        urgent: ['A patient message was marked urgent on MedSociety. Please look at it now.', 'Un mensaje de un paciente se marcó como urgente en MedSociety. Revísalo ahora.'],
        appointment_patient: ['There is news about an appointment at your clinic on MedSociety.', 'Hay novedades de una cita en tu clínica en MedSociety.'],
        appointment_clinic: ['There is news about an appointment on MedSociety.', 'Hay novedades de una cita en MedSociety.'],
        appointment_doctor: ['There is news about an appointment with you on MedSociety.', 'Hay novedades de una cita contigo en MedSociety.'],
    };
    const [en, es] = lines[reason];
    // Never the date, what it is for or with whom.
    if (isAppointment(reason)) {
        return { subject: 'MedSociety: appointment update · novedades de una cita', html: mailHtml(en, es, link, 'Open MedSociety · Abrir MedSociety',
            'For your privacy this notice never includes the details. Sign in to see them.', 'Por tu privacidad este aviso nunca incluye los detalles. Inicia sesión para verlos.') };
    }
    const subject = reason === 'clinic_wrote' ? 'MedSociety: you have a reply · tienes una respuesta'
        : reason === 'urgent' ? 'MedSociety: urgent message · mensaje urgente'
            : 'MedSociety: a message is waiting · un mensaje te espera';
    return { subject, html: mailHtml(en, es, link, 'Open MedSociety · Abrir MedSociety',
        'For your privacy this notice never includes the message. Sign in to read it.', 'Por tu privacidad este aviso nunca incluye el mensaje. Inicia sesión para leerlo.') };
}

/** The same for MedSociety's team, about a clinic: which clinic (its public page) and nothing about the patient. */
export function teamAlertEmail(reason: AlertReason, clinicLink: string): { subject: string; html: string } {
    const lines: Record<Exclude<AlertReason, 'clinic_wrote' | 'appointment_clinic'>, [en: string, es: string]> = {
        patient_wrote: ['A patient is waiting for this clinic’s reply on MedSociety. Please let the clinic know.', 'Un paciente espera la respuesta de esta clínica en MedSociety. Avísale a la clínica.'],
        mentioned: ['A colleague was asked for in a conversation at this clinic. Please let the clinic know.', 'Pidieron a un colega en una conversación de esta clínica. Avísale a la clínica.'],
        connected: ['A doctor was added to a patient’s care team at this clinic. Please let the clinic know.', 'Agregaron a un médico al equipo de atención de un paciente en esta clínica. Avísale a la clínica.'],
        urgent: ['A patient message at this clinic was marked urgent. Please contact the clinic now.', 'Un mensaje de un paciente de esta clínica se marcó como urgente. Contacta a la clínica ahora.'],
        appointment_patient: ['There is news about an appointment at this clinic on MedSociety. Please let the clinic know.', 'Hay novedades de una cita en esta clínica en MedSociety. Avísale a la clínica.'],
        appointment_doctor: ['An appointment with a doctor at this clinic was booked, moved or cancelled on MedSociety. Please let the doctor know.', 'Se agendó, cambió o canceló una cita con un médico de esta clínica en MedSociety. Avísale al médico.'],
    };
    const [en, es] = lines[reason === 'clinic_wrote' || reason === 'appointment_clinic' ? 'patient_wrote' : reason];
    const subject = reason === 'urgent' ? 'MedSociety team: urgent message at a clinic · mensaje urgente en una clínica'
        : isAppointment(reason) ? 'MedSociety team: a clinic has an appointment update · una clínica tiene novedades de una cita'
            : 'MedSociety team: a clinic has a message waiting · una clínica tiene un mensaje';
    return { subject, html: mailHtml(en, es, clinicLink, 'See the clinic · Ver la clínica',
        'This notice never includes the details or the patient. Only the clinic can see them, signed in to MedSociety.',
        'Este aviso nunca incluye los detalles ni al paciente. Solo la clínica puede verlos, con su cuenta de MedSociety.') };
}

function mailHtml(en: string, es: string, link: string, button: string, noteEn: string, noteEs: string): string {
    return `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f5f3;font-family:Arial,Helvetica,sans-serif;color:#14161a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:14px">
<tr><td style="padding:26px 26px 8px;font-size:16px;line-height:1.5"><p style="margin:0 0 6px">${en}</p><p style="margin:0;color:#4a4e55">${es}</p></td></tr>
<tr><td style="padding:14px 26px 8px"><a href="${link}" style="display:inline-block;background:#14161a;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:100px">${button}</a></td></tr>
<tr><td style="padding:10px 26px 24px;font-size:12px;line-height:1.5;color:#6d7178">${noteEn}<br>${noteEs}</td></tr>
</table></body></html>`;
}

export function ghlSender(opts: GhlSenderOptions): AlertSender {
    const doFetch = opts.fetch ?? globalThis.fetch;
    const call = (path: string, version: string, body: unknown) => doFetch(`${GHL}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${opts.token}`, Version: version, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
    });

    /** What GHL said when it refused, in its own words, cut short. */
    const said = (body: unknown): string | undefined => {
        const message = (body as { message?: unknown } | null)?.message;
        const text = Array.isArray(message) ? message.join('; ') : typeof message === 'string' ? message : '';
        return text ? text.slice(0, 300) : undefined;
    };

    /** GHL sends to a contact, so the recipient is found or added first (their address or number only). */
    async function contactFor(key: 'email' | 'phone', value: string): Promise<string | { error: string; detail?: string }> {
        // Only the address or number: nothing that says what kind of notice it is for.
        const res = await call('/contacts/upsert', '2021-07-28', { locationId: opts.locationId, [key]: value, source: 'MedSociety' });
        const body = await res.json().catch(() => null);
        const id = (body as { contact?: { id?: unknown } } | null)?.contact?.id;
        return typeof id === 'string' && id ? id : { error: `ghl_contact_${res.status}`, detail: said(body) };
    }

    const testMode = Boolean(opts.testEmail || opts.testPhone);
    return {
        test: testMode,
        team: opts.teamEmail ?? null,
        async deliver(alert) {
            const testTo = alert.channel === 'email' ? opts.testEmail : opts.testPhone;
            // In test mode nothing reaches a real number or address: a kind with no test recipient is
            // not sent. The same in the demo, whose numbers and addresses are invented.
            if ((opts.demo || testMode) && !testTo) return { ok: false, error: 'no_test_recipient' };
            if (alert.channel === 'phone' && !opts.whatsappTemplate) return { ok: false, error: 'no_whatsapp_template' };
            const to = testTo ?? alert.to;
            try {
                const contact = await contactFor(alert.channel === 'email' ? 'email' : 'phone', to);
                if (typeof contact !== 'string') return { ok: false, ...contact };
                // The link leads to the inbox, not to one conversation: what GHL keeps of the e-mail
                // then holds no id of a conversation or a person.
                const link = `${opts.siteUrl}${pageFor(alert.reason)}`;
                const mail = () => (alert.teamAbout ? teamAlertEmail(alert.reason, `${opts.siteUrl}/providers/${alert.teamAbout}`) : alert.confirmation ? confirmationEmail(alert.confirmation, link) : alertEmail(alert.reason, link));
                const sent = alert.channel === 'email'
                    ? await call('/conversations/messages', '2021-04-15', { type: 'Email', contactId: contact, ...mail() })
                    // WhatsApp sends only an approved template; its words are fixed in GHL, so nothing of ours goes in it.
                    : await call('/conversations/messages', '2021-04-15', { type: 'WhatsApp', contactId: contact, templateId: opts.whatsappTemplate, toNumber: to });
                if (sent.ok) return { ok: true, test: Boolean(testTo) };
                return { ok: false, error: `ghl_send_${sent.status}`, detail: said(await sent.json().catch(() => null)) };
            } catch {
                return { ok: false, error: 'ghl_unreachable' };
            }
        },
    };
}
