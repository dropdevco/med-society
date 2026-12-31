// The e-mail a patient gets when the clinic confirms their appointment (ADR 0025): the one e-mail
// with details in it. The clinic and where it is, the day and time on its clock, the doctor and the
// confirmation number. Never what the appointment is for, nor the department (its name says as much),
// nor the clinic's note: those are behind the sign-in. The e-mail company sees what is here, so it
// goes only to a patient who agreed to the notice that says so (confirmation_language() in 0006);
// anyone else gets the alert that says only that there is news (alert-sender.ts).
import type { AlertApp } from './alerts.js';
import type { appointmentJson } from './appointments.js';
import type { ConsentLanguage } from './consent.js';
import type { RequestContext } from './context.js';
import { withContext } from './db.js';
import type { ListingAbout } from './listings.js';

export interface Confirmation {
    language: ConsentLanguage;
    number: string;
    startsAt: string;
    timeZone: string;
    clinic: ListingAbout;
    doctor: string | null;
    /** It takes the place of an earlier one. */
    moved: boolean;
    /** The clinic left a note on how to prepare. That there is one, not what it says. */
    note: boolean;
}

/** What the e-mail about an appointment just confirmed may say; null when it may say nothing, or where it is can't be read now. */
export async function confirmationOf(app: Pick<AlertApp, 'db' | 'listings'>, ctx: RequestContext, a: ReturnType<typeof appointmentJson>): Promise<Confirmation | null> {
    if (a.status !== 'confirmed' || !a.startsAt || !a.number) return null;
    const language = (await withContext(app.db, ctx, (tx) => tx.query<{ l: ConsentLanguage | null }>('select messaging.confirmation_language($1) as l', [a.id]))).rows[0]?.l;
    if (!language) return null;
    const [clinic, doctor] = await Promise.all([app.listings.about(a.listingId), a.with?.kind === 'doctor' ? app.listings.about(a.with.ref) : null]);
    if (!clinic) return null;
    return { language, number: a.number, startsAt: a.startsAt, timeZone: a.timeZone, clinic, doctor: doctor?.name ?? null, moved: a.moves !== null, note: a.note !== null };
}

const WORDS = {
    en: {
        subject: 'Your appointment is confirmed', moved: 'Your new time is confirmed. It takes the place of the one you had.', number: 'Confirmation number', when: 'When', where: 'Where', with: 'With', map: 'Open in Google Maps',
        clock: { 'America/Denver': 'Juárez time', 'America/Tijuana': 'Tijuana time' }, open: 'See, change or cancel it',
        note: 'The clinic left you a note about getting ready. Sign in to read it.',
        cant: 'If you can’t come, please cancel it so another patient can have the time.',
        privacy: 'For your privacy this e-mail doesn’t say what the appointment is for. Sign in to see it.',
    },
    es: {
        subject: 'Tu cita está confirmada', moved: 'Tu nuevo horario está confirmado. Reemplaza al que tenías.', number: 'Número de confirmación', when: 'Cuándo', where: 'Dónde', with: 'Con', map: 'Abrir en Google Maps',
        clock: { 'America/Denver': 'hora de Juárez', 'America/Tijuana': 'hora de Tijuana' }, open: 'Verla, cambiarla o cancelarla',
        note: 'La clínica te dejó una nota sobre cómo prepararte. Inicia sesión para leerla.',
        cant: 'Si no puedes ir, cancélala para que otro paciente pueda usar ese horario.',
        privacy: 'Por tu privacidad este correo no dice para qué es la cita. Inicia sesión para verlo.',
    },
} as const;

/** Names and addresses are typed by clinics: text, never markup. */
const plain = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The address as its page has it, with the city once; and what finds it on a map. A listing with no street address is found by its name. */
function whereOf({ name, address, city }: ListingAbout) {
    const [street, town] = [address.trim(), city.trim()];
    const same = street.toLowerCase().includes(town.toLowerCase());
    const line = !street ? town : same ? street : `${street}, ${town}`;
    const find = !street || street.toLowerCase() === town.toLowerCase() ? [name.trim(), town].filter(Boolean).join(', ') : line;
    return { line, map: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(find)}` };
}

/** `link`: My appointments, never one appointment. */
export function confirmationEmail(c: Confirmation, link: string): { subject: string; html: string } {
    const w = WORDS[c.language];
    const at = new Date(c.startsAt);
    const locale = c.language === 'es' ? 'es-MX' : 'en-US';
    const day = at.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: c.timeZone });
    const time = at.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', timeZone: c.timeZone });
    const clock = w.clock[c.timeZone as keyof typeof w.clock];
    const { line, map } = whereOf(c.clinic);
    const row = (label: string, html: string) => `<tr><td style="padding:10px 26px 0;font-size:16px;line-height:1.5"><span style="font-size:13px;color:#6d7178">${label}</span><br>${html}</td></tr>`;
    return {
        subject: `${w.subject} · ${c.number}`,
        html: `<!doctype html><html lang="${c.language}"><body style="margin:0;padding:24px;background:#f4f5f3;font-family:Arial,Helvetica,sans-serif;color:#14161a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:14px">
<tr><td style="padding:26px 26px 4px;font-size:20px;line-height:1.3;font-weight:bold">${w.subject}</td></tr>
${c.moved ? `<tr><td style="padding:4px 26px 0;font-size:15px;line-height:1.5;color:#4a4e55">${w.moved}</td></tr>\n` : ''}${row(w.number, `<strong style="font-size:20px;letter-spacing:1px">${c.number}</strong>`)}
${row(w.when, `<strong>${day.charAt(0).toUpperCase()}${day.slice(1)}, ${time}</strong>${clock ? ` (${clock})` : ''}`)}
${row(w.where, `<strong>${plain(c.clinic.name)}</strong>${line ? `<br>${plain(line)}` : ''}<br><a href="${plain(map)}" style="color:#1d6b4f">${w.map}</a>`)}
${c.doctor ? `${row(w.with, plain(c.doctor))}\n` : ''}<tr><td style="padding:22px 26px 6px"><a href="${link}" style="display:inline-block;background:#14161a;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:100px">${w.open}</a></td></tr>
<tr><td style="padding:10px 26px 0;font-size:14px;line-height:1.5;color:#4a4e55">${c.note ? `${w.note}<br>` : ''}${w.cant}</td></tr>
<tr><td style="padding:12px 26px 24px;font-size:12px;line-height:1.5;color:#6d7178">${w.privacy}</td></tr>
</table></body></html>`,
    };
}
