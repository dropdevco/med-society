/**
 * "Your question to this clinic": where a patient's last question to a listing
 * stands, for the message box on its profile (InquiryForm, messaging off).
 *
 * Reads only what my_patient_inquiries() (migrations 0063, 0065) returns for the
 * signed-in account: status, when it was sent and the appointment date. Never the
 * message, the contact the patient typed, or the clinic's answer. The steps are
 * the ones the team records in Admin → Inquiries (0072): new → contacted →
 * replied → closed, plus the appointment date from Trip requests (0065).
 *
 * Strings live here in both languages, like the other load and status notes
 * in src/utils, so the note ships EN and ES together.
 */

export interface InquiryRow {
    id: string;
    provider_id: string | null;
    status: string;
    created_at: string;
    appointment_on?: string | null;
    appointment_time?: string | null;
}

export type Stage = 'waiting' | 'contacted' | 'answered' | 'appointment' | 'closed';
export type Lang = 'en' | 'es';

/** Past this, a question still waiting points the patient to Contact. Matches Admin's "waiting over 24 hours". */
export const LATE_MS = 24 * 60 * 60 * 1000;
/** Older questions are history, not "your question"; the box then just asks afresh. */
export const RECENT_MS = 60 * 24 * 60 * 60 * 1000;

export interface InquiryNote {
    id: string;
    stage: Stage;
    /** Sent more than a day ago and the clinic has not answered or given a date. */
    late: boolean;
    /** The note's sentences, in order, in the page's language. */
    lines: string[];
    /** Show the link to the Contact page. */
    contact: boolean;
}

const time = (s: string) => {
    const n = Date.parse(s);
    return Number.isNaN(n) ? null : n;
};

/** The listing's most recent question, sent in the last 60 days, or null. */
export function latestFor(rows: readonly InquiryRow[], providerId: string, now: number): InquiryRow | null {
    let best: InquiryRow | null = null;
    let bestAt = -Infinity;
    for (const r of rows) {
        if (r.provider_id !== providerId) continue;
        const at = time(r.created_at);
        if (at === null || at > now + 60_000 || now - at > RECENT_MS) continue;
        if (at > bestAt) [best, bestAt] = [r, at];
    }
    return best;
}

export function stageOf(r: InquiryRow): Stage {
    if (r.status === 'closed') return 'closed';
    // A date the clinic gave is the furthest a question gets; it wins over "answered".
    if (r.appointment_on) return 'appointment';
    if (r.status === 'replied') return 'answered';
    if (r.status === 'contacted') return 'contacted';
    return 'waiting';
}

const LOCALE: Record<Lang, string> = { en: 'en-US', es: 'es-MX' };

/** "Dec 18" / "18 dic", read as a calendar date (no time zone shift for a date-only value). */
function day(iso: string, lang: Lang, dateOnly: boolean): string {
    const d = dateOnly ? new Date(`${iso.slice(0, 10)}T12:00:00Z`) : new Date(iso);
    return new Intl.DateTimeFormat(LOCALE[lang], { month: 'short', day: 'numeric', ...(dateOnly ? { timeZone: 'UTC' } : {}) }).format(d);
}

const T = {
    en: {
        sent: (d: string) => `You sent this clinic a question on ${d}.`,
        waiting: 'Our team will pass it on to the clinic. No need to send it again.',
        contacted: 'Our team has passed it on to the clinic and is waiting for their answer. No need to send it again.',
        answered: "The clinic has answered. Our team will get back to you at the e-mail or phone you gave.",
        appointment: (d: string, t: string) => `The clinic gave you an appointment on ${d}${t ? ` at ${t}` : ''}.`,
        closed: 'This question is closed. You can write a new one below.',
        late: "It's been more than a day. If you haven't heard from us, write to us and we'll follow up.",
        contactLink: 'Contact us',
        title: 'Your question to this clinic',
    },
    es: {
        sent: (d: string) => `Enviaste una pregunta a esta clínica el ${d}.`,
        waiting: 'Nuestro equipo se la hará llegar a la clínica. No hace falta enviarla de nuevo.',
        contacted: 'Nuestro equipo ya se la hizo llegar a la clínica y espera su respuesta. No hace falta enviarla de nuevo.',
        answered: 'La clínica ya respondió. Nuestro equipo te contactará al correo o teléfono que nos diste.',
        appointment: (d: string, t: string) => `La clínica te dio una cita el ${d}${t ? ` a las ${t}` : ''}.`,
        closed: 'Esta pregunta está cerrada. Puedes escribir una nueva abajo.',
        late: 'Ya pasó más de un día. Si no has sabido de nosotros, escríbenos y le daremos seguimiento.',
        contactLink: 'Contáctanos',
        title: 'Tu pregunta a esta clínica',
    },
} as const;

export const noteText = (lang: Lang) => ({ title: T[lang].title, contactLink: T[lang].contactLink });

export const langOf = (language: string | undefined): Lang => (language?.startsWith('es') ? 'es' : 'en');

/** The note for this listing, or null when the account has no recent question to it. */
export function inquiryNote(rows: readonly InquiryRow[], providerId: string, now: number, lang: Lang): InquiryNote | null {
    const r = latestFor(rows, providerId, now);
    if (!r) return null;
    const s = T[lang];
    const stage = stageOf(r);
    const late = (stage === 'waiting' || stage === 'contacted') && now - (time(r.created_at) ?? now) > LATE_MS;
    const lines = [s.sent(day(r.created_at, lang, false))];
    if (stage === 'appointment') lines.push(s.appointment(day(r.appointment_on!, lang, true), (r.appointment_time ?? '').slice(0, 5)));
    else lines.push(s[stage]);
    if (late) lines.push(s.late);
    return { id: r.id, stage, late, lines, contact: late };
}
