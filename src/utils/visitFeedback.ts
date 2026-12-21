/**
 * "How did your visit go?": the rules and the words of the patient's form
 * (migration 0074, plan: issue #90). Pure, so scripts/visit-feedback-selftest.ts
 * checks it without a browser or a database.
 *
 * The form opens on the clinic's own page, `/providers/<id>?visit=<question id>`,
 * so the patient sees which clinic the question is about. The team copies the
 * link from Admin → Inquiries.
 *
 * The words live here, EN and ES side by side, and not in src/i18n/locales,
 * because every open change to the locale files would conflict with this one.
 * Move them when those land; the self-test checks both languages have every key.
 */

/**
 * The whole feature is on only in builds with VITE_VISIT_FEEDBACK=on, and needs
 * migration 0074 applied first. Off (the default), the clinic page ignores
 * `?visit=`, Admin → Inquiries has no "Copy feedback link", the sign-in page keeps
 * its usual words, and nothing calls the 0074 functions.
 */
export const VISIT_FEEDBACK_ON = import.meta.env?.VITE_VISIT_FEEDBACK === 'on';

export type Went = 'yes' | 'no' | 'rescheduled';
export type Lang = 'en' | 'es';

export const COMMENT_MAX = 1000;
export const VISIT_PARAM = 'visit';

/** What the patient has picked so far. */
export interface Draft {
    went: Went | null;
    rating: number | null;
    recommend: boolean | null;
    comment: string;
}

/** An answer saved earlier (my_visit_feedback). */
export interface Saved {
    went: Went; rating: number | null; would_recommend: boolean | null; comment: string | null; updated_at: string;
}

/** The arguments of submit_visit_feedback(). */
export interface Payload {
    p_inquiry: string; p_went: Went; p_rating: number | null; p_recommend: boolean | null; p_comment: string | null; p_language: Lang;
}

export const EMPTY: Draft = { went: null, rating: null, recommend: null, comment: '' };

export const fromSaved = (s: Saved | null): Draft => s
    ? { went: s.went, rating: s.rating, recommend: s.would_recommend, comment: s.comment ?? '' }
    : EMPTY;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isQuestionId = (v: string | null | undefined): v is string => !!v && UUID.test(v);

/** The link the team sends: the clinic's page with the question's id. */
export function feedbackLink(origin: string, providerId: string, inquiryId: string): string {
    return `${origin.replace(/\/+$/, '')}/providers/${encodeURIComponent(providerId)}?${VISIT_PARAM}=${encodeURIComponent(inquiryId)}`;
}

/** True for a sign-in `next` path that came from a feedback link. */
export const isFeedbackPath = (next: string) => /^\/providers\/[^?#]+\?(?:[^#]*&)?visit=/.test(next);

/**
 * "Yes, I went" is refused while the appointment is still ahead (the database
 * refuses it too). Days compared as Tijuana dates, so a same-day answer works.
 */
export function visitAhead(appointmentOn: string | null | undefined, today: string): boolean {
    return !!appointmentOn && appointmentOn > today;
}

/** Today's date in Tijuana, YYYY-MM-DD. */
export const tijuanaToday = (now: number = Date.now()) =>
    new Date(now).toLocaleDateString('en-CA', { timeZone: 'America/Tijuana' });

/** Picking "didn't go" or "rescheduled" drops the rating, which only fits a visit that happened. */
export function pickWent(d: Draft, went: Went): Draft {
    return { ...d, went, rating: went === 'yes' ? d.rating : null };
}

export type Problem = 'pickWent' | 'tooLong' | 'notYet';

/** The call to make, or what to fix first. */
export function toPayload(inquiryId: string, d: Draft, lang: Lang, appointmentOn: string | null, today: string): Payload | { problem: Problem } {
    if (!d.went) return { problem: 'pickWent' };
    if (d.went === 'yes' && visitAhead(appointmentOn, today)) return { problem: 'notYet' };
    const comment = d.comment.trim();
    if (comment.length > COMMENT_MAX) return { problem: 'tooLong' };
    const rating = d.went === 'yes' && d.rating !== null && d.rating >= 1 && d.rating <= 5 ? Math.round(d.rating) : null;
    return { p_inquiry: inquiryId, p_went: d.went, p_rating: rating, p_recommend: d.recommend, p_comment: comment || null, p_language: lang };
}

export type LoadError = 'notMine' | 'notReady' | 'failed';

/** What a failed load or save means for the patient. */
export function errorKind(message: string): LoadError {
    // PostgREST: function not in the schema cache → migration 0074 not applied yet.
    if (/could not find the function|PGRST202|does not exist/i.test(message)) return 'notReady';
    if (/no such question on this account/i.test(message)) return 'notMine';
    return 'failed';
}

const en = {
    title: (clinic: string) => `How did your visit to ${clinic} go?`,
    intro: 'Three quick questions about the question you sent through MedSociety. Your answers go to the MedSociety team only. They are not published on this page.',
    went: 'Did you go to the appointment?',
    wentYes: 'Yes, I went',
    wentNo: 'No, I didn’t go',
    wentRescheduled: 'It was moved to another day',
    rating: 'How was it?',
    ratingOf: (n: number) => `${n} of 5`,
    ratingLow: 'Bad',
    ratingHigh: 'Very good',
    recommend: 'Would you recommend this clinic to a friend?',
    yes: 'Yes',
    no: 'No',
    comment: 'Anything you want to tell us? (optional)',
    commentHint: 'Please leave out medical details. The team reads this to improve the service.',
    count: (n: number) => `${n}/${COMMENT_MAX}`,
    send: 'Send',
    update: 'Save changes',
    sending: 'Sending…',
    saved: 'Thank you. Your answer is saved.',
    savedOn: (d: string) => `Saved ${d}. You can change it or take it back at any time.`,
    edit: 'Change my answer',
    withdraw: 'Take my answer back',
    withdrawn: 'Your answer was deleted. Press Send to put it back.',
    loading: 'Loading your question…',
    signIn: 'Sign in with the account you used to send your question, and we’ll bring you back here.',
    signInButton: 'Sign in',
    signInBody: 'Sign in to tell us how your visit went.',
    notMine: 'We couldn’t find this question on the account you’re signed in with. Sign in with the account that sent it.',
    notReady: 'This form isn’t open yet. Please try again later.',
    failed: 'Something went wrong. Please try again.',
    retry: 'Try again',
    pickWent: 'Tell us whether you went first.',
    tooLong: `Please keep your comment under ${COMMENT_MAX} characters.`,
    notYet: (d: string) => `Your appointment is on ${d}. Tell us how it went after the visit.`,
};

const es: typeof en = {
    title: (clinic: string) => `¿Cómo le fue en su visita a ${clinic}?`,
    intro: 'Tres preguntas rápidas sobre la consulta que envió por MedSociety. Sus respuestas solo las lee el equipo de MedSociety. No se publican en esta página.',
    went: '¿Fue a la cita?',
    wentYes: 'Sí, fui',
    wentNo: 'No, no fui',
    wentRescheduled: 'Se cambió a otro día',
    rating: '¿Qué tal le fue?',
    ratingOf: (n: number) => `${n} de 5`,
    ratingLow: 'Mal',
    ratingHigh: 'Muy bien',
    recommend: '¿Recomendaría esta clínica a un amigo?',
    yes: 'Sí',
    no: 'No',
    comment: '¿Algo más que quiera contarnos? (opcional)',
    commentHint: 'Por favor no incluya datos médicos. El equipo lo lee para mejorar el servicio.',
    count: (n: number) => `${n}/${COMMENT_MAX}`,
    send: 'Enviar',
    update: 'Guardar cambios',
    sending: 'Enviando…',
    saved: 'Gracias. Su respuesta quedó guardada.',
    savedOn: (d: string) => `Guardada el ${d}. Puede cambiarla o retirarla cuando quiera.`,
    edit: 'Cambiar mi respuesta',
    withdraw: 'Retirar mi respuesta',
    withdrawn: 'Su respuesta se borró. Pulse Enviar para recuperarla.',
    loading: 'Cargando su consulta…',
    signIn: 'Inicie sesión con la cuenta con la que envió su consulta y lo traeremos de vuelta aquí.',
    signInButton: 'Iniciar sesión',
    signInBody: 'Inicie sesión para contarnos cómo le fue en su visita.',
    notMine: 'No encontramos esta consulta en la cuenta con la que inició sesión. Inicie sesión con la cuenta que la envió.',
    notReady: 'Este formulario aún no está abierto. Inténtelo más tarde.',
    failed: 'Algo salió mal. Inténtelo de nuevo.',
    retry: 'Intentar de nuevo',
    pickWent: 'Primero díganos si fue a la cita.',
    tooLong: `Por favor escriba menos de ${COMMENT_MAX} caracteres.`,
    notYet: (d: string) => `Su cita es el ${d}. Cuéntenos cómo le fue después de la visita.`,
};

/**
 * One state update for the form, made by a load or save started for `key`
 * (account:question). `live` is the account and question on screen now. A result
 * that comes back after the account or question changed is dropped, so a slow
 * load or save for the previous account never replaces the new one's form.
 */
export function settle<S>(cur: { key: string; s: S } | null, key: string, live: string, f: (s: S) => S, initial: S): { key: string; s: S } | null {
    if (key !== live) return cur;
    return { key, s: f(cur && cur.key === key ? cur.s : initial) };
}

export const COPY: Record<Lang, typeof en> = { en, es };
export const langOf = (lng: string | undefined): Lang => (lng?.toLowerCase().startsWith('es') ? 'es' : 'en');

/** A YYYY-MM-DD date in the patient's language, read as a calendar day (no time zone shift). */
export function dayLabel(day: string, lang: Lang): string {
    const [y, m, d] = day.slice(0, 10).split('-').map(Number);
    if (!y || !m || !d) return day;
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(lang === 'es' ? 'es-MX' : 'en-US', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
}

/**
 * The day a timestamp (like `updated_at`, in UTC) falls on in Tijuana, in the
 * patient's language. An evening save in Tijuana is already the next day in UTC,
 * so reading the first 10 characters would show tomorrow.
 */
export function savedDayLabel(timestamp: string, lang: Lang): string {
    const t = Date.parse(timestamp);
    return Number.isNaN(t) ? timestamp : dayLabel(tijuanaToday(t), lang);
}
