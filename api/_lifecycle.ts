/**
 * The words of the lifecycle e-mails that have no queue of their own: welcome,
 * plan changes, a new patient question for a doctor, a claim that has waited,
 * a listing request that was received. One function per e-mail, each returning
 * `{ subject, html }` in the layout of api/_mail.ts, so the self-test and the
 * preview script can read every one without sending anything.
 *
 * Voice rules (the same as _mail.ts): the person's name, what happened in the
 * first line, one button, nothing medical.
 */
import { hello, inLang, renderMail, renderTeamAlert, type MailPage } from './_mail.js';

const SITE = (process.env.PUBLIC_SITE_URL || 'https://medsociety.one').replace(/\/$/, '');
export type Lang = 'es' | 'en';
type Mail = { subject: string; html: string };
const both = (spanishFirst: boolean, es: MailPage['sections'][number], en: MailPage['sections'][number]) => (spanishFirst ? [es, en] : [en, es]);

/**
 * Welcome, for a doctor whose claim was approved. api/claim-notify.ts sends it in place of the
 * plain approval e-mail when WELCOME_EMAIL=on; preview it first (scripts/email-preview.ts).
 */
export function renderWelcome(o: { name?: string | null; listing: string; providerId: string; site?: string; spanishFirst?: boolean }): Mail {
    const site = o.site ?? SITE;
    const sf = o.spanishFirst ?? true;
    const dash = `${site}/dashboard`;
    const sections = both(sf,
        {
            kicker: 'Bienvenido', heading: `Bienvenido a MedSociety`, greeting: hello(o.name, 'es'), lang: 'es',
            paragraphs: [
                `Aprobamos tu solicitud: ${o.listing} ya es tuyo. Pacientes de Estados Unidos buscan atención médica en la frontera, y ahora tú decides cómo te ven.`,
                'Tres pasos para que tu perfil trabaje por ti (menos de 10 minutos):',
            ],
            facts: [['1 · Fotos', 'Tu consultorio, tu equipo y tu fachada. Los perfiles con fotos reciben más mensajes.'], ['2 · Idiomas', 'Dile al paciente en qué idioma lo atiendes.'], ['3 · Contacto', 'Confirma tu teléfono y WhatsApp para que te lleguen las solicitudes.']],
            after: ['¿Alguien más de tu equipo necesita acceso, como recepción u otro administrador? Invítalo desde la pestaña Equipo de tu panel. No hace falta que envíe su propia solicitud.', '¿Dudas? Responde a este correo; una persona de nuestro equipo te contesta.'],
            button: { label: 'Completar mi perfil', href: inLang(dash, 'es') },
            link: { label: 'Ver cómo se ve mi perfil', href: inLang(`${site}/providers/${o.providerId}`, 'es') },
        },
        {
            kicker: 'Welcome', heading: 'Welcome to MedSociety', greeting: hello(o.name, 'en'), lang: 'en',
            paragraphs: [
                `We approved your claim: ${o.listing} is yours. Patients across the US look for care at the border, and now you decide how they see you.`,
                'Three steps to make your profile work for you (under 10 minutes):',
            ],
            facts: [['1 · Photos', 'Your practice, your team and your front door. Profiles with photos get more messages.'], ['2 · Languages', 'Tell patients which languages you see them in.'], ['3 · Contact', 'Confirm your phone and WhatsApp so requests reach you.']],
            after: ['Does anyone else on your team need access, such as the front desk or another administrator? Invite them from the Team tab of your dashboard. They don\'t need to send a claim of their own.', 'Questions? Reply to this e-mail; a person on our team answers.'],
            button: { label: 'Complete my profile', href: inLang(dash, 'en') },
            link: { label: 'See how my profile looks', href: inLang(`${site}/providers/${o.providerId}`, 'en') },
        });
    return {
        subject: sf ? `Bienvenido a MedSociety · Welcome to MedSociety` : `Welcome to MedSociety · Bienvenido a MedSociety`,
        html: renderMail({ sections, preheader: sf ? 'Tu perfil ya es tuyo. Estos son tus primeros tres pasos.' : 'Your listing is yours. Here are your first three steps.', reason: sf ? 'Recibes esto porque tu solicitud en MedSociety fue aprobada. · You get this because your MedSociety claim was approved.' : 'You get this because your MedSociety claim was approved. · Recibes esto porque tu solicitud en MedSociety fue aprobada.' }),
    };
}

/** To the doctor who pays (or paid): the plan switched on, ended, failed or was refunded. Bilingual. */
export function renderPlanEmail(o: { what: 'activated' | 'cancelled' | 'refunded' | 'lapsed'; plan: 'Featured' | 'Promoted'; listing: string; providerId: string; paidThrough?: string | null; site?: string }): Mail {
    const site = o.site ?? SITE;
    const until = o.paidThrough ? o.paidThrough.slice(0, 10) : null;
    const dash = `${site}/dashboard`;
    const copy = {
        activated: {
            es: { h: `Tu plan ${o.plan} está activo`, p: [`Recibimos tu pago y ${o.listing} ya aparece con el plan ${o.plan}: más visibilidad frente a los pacientes que buscan atención.`], b: 'Ver mi plan' },
            en: { h: `Your ${o.plan} plan is active`, p: [`We received your payment and ${o.listing} now shows with the ${o.plan} plan: more visibility with patients looking for care.`], b: 'See my plan' },
        },
        cancelled: {
            es: { h: 'Tu plan se canceló', p: [`Cancelamos el plan ${o.plan} de ${o.listing}.${until ? ` Sigue activo hasta el ${until}.` : ''} Tu perfil gratuito se queda como está.`, 'Si fue un error, o quieres volver, solo responde este correo.'], b: 'Ir a mi panel' },
            en: { h: 'Your plan was cancelled', p: [`We cancelled the ${o.plan} plan for ${o.listing}.${until ? ` It stays active until ${until}.` : ''} Your free profile stays as it is.`, 'If this was a mistake, or you want to come back, just reply to this e-mail.'], b: 'Go to my dashboard' },
        },
        refunded: {
            es: { h: 'Te reembolsamos tu pago', p: [`Registramos el reembolso de tu plan ${o.plan} para ${o.listing}. El plan ya no está activo; tu perfil gratuito sigue publicado.`], b: 'Ir a mi panel' },
            en: { h: 'Your payment was refunded', p: [`We recorded the refund of your ${o.plan} plan for ${o.listing}. The plan is no longer active; your free profile stays published.`], b: 'Go to my dashboard' },
        },
        lapsed: {
            es: { h: 'No pudimos cobrar tu plan', p: [`El pago del plan ${o.plan} de ${o.listing} no se completó, así que el plan dejó de estar activo.`, 'Para reactivarlo, revisa tu método de pago o responde este correo y te ayudamos.'], b: 'Revisar mi plan' },
            en: { h: 'We could not charge your plan', p: [`The payment for the ${o.plan} plan of ${o.listing} did not go through, so the plan is no longer active.`, 'To turn it back on, check your payment method or reply to this e-mail and we will help.'], b: 'Review my plan' },
        },
    }[o.what];
    return {
        subject: `${copy.es.h} · ${copy.en.h}`,
        html: renderMail({
            reason: 'Recibes esto porque eres el titular del plan de este perfil. · You get this because you hold the plan on this listing.',
            sections: [
                { kicker: 'Tu plan', heading: copy.es.h, paragraphs: copy.es.p, button: { label: copy.es.b, href: inLang(dash, 'es') }, lang: 'es' },
                { kicker: 'Your plan', heading: copy.en.h, paragraphs: copy.en.p, button: { label: copy.en.b, href: inLang(dash, 'en') }, lang: 'en' },
            ],
        }),
    };
}

/** To a doctor with a claimed listing when a patient writes to it. Never the question itself. */
export function renderNewQuestion(o: { name?: string | null; listing: string; lang?: Lang; site?: string }): Mail {
    const site = o.site ?? SITE;
    return {
        subject: `Un paciente escribió a ${o.listing} · A patient wrote to ${o.listing}`,
        html: renderMail({
            preheader: 'Nuestro equipo te contactará para coordinar. · Our team will contact you to coordinate.',
            reason: 'Recibes esto porque administras este perfil en MedSociety. · You get this because you manage this listing on MedSociety.',
            sections: [
                { kicker: 'Nuevo mensaje', heading: 'Un paciente quiere contactarte', greeting: hello(o.name, 'es'), lang: 'es',
                  paragraphs: [`Un paciente envió un mensaje a ${o.listing} desde MedSociety. Por privacidad no incluimos su mensaje aquí: nuestro equipo te llamará para pasártelo y coordinar la cita.`, 'Si tienes recepción, avísales que esperen nuestra llamada.'],
                  button: { label: 'Ir a mi panel', href: inLang(`${site}/dashboard`, 'es') } },
                { kicker: 'New message', heading: 'A patient wants to reach you', greeting: hello(o.name, 'en'), lang: 'en',
                  paragraphs: [`A patient sent a message to ${o.listing} on MedSociety. For privacy we do not include it here: our team will call you to pass it on and arrange the visit.`, 'If you have a front desk, let them know to expect our call.'],
                  button: { label: 'Go to my dashboard', href: inLang(`${site}/dashboard`, 'en') } },
            ],
        }),
    };
}

/** To the team, daily, when claims have waited more than two days. */
export function renderClaimsWaiting(o: { waiting: { listing: string; days: number; claimant: string }[]; site?: string }): Mail {
    const site = o.site ?? SITE;
    const n = o.waiting.length;
    return {
        subject: `${n} claim${n === 1 ? '' : 's'} waiting more than 2 days`,
        html: renderTeamAlert({
            heading: `${n} claim${n === 1 ? ' has' : 's have'} waited more than 2 days`,
            preheader: 'Doctors were told to expect 1–3 business days.',
            lines: ['Doctors were told a person reviews their claim in 1–3 business days. These are past that.'],
            facts: o.waiting.slice(0, 15).map((w) => [`${w.days} days`, `${w.listing} · ${w.claimant}`] as [string, string]),
            button: { label: 'Open the Claims queue', href: `${site}/admin?tab=claims` },
        }),
    };
}

/** To the person who asked for a listing to be added: received, and what happens next. */
export function renderListingRequestReceived(o: { name?: string | null; listing: string; lang: Lang; site?: string }): Mail {
    const site = o.site ?? SITE;
    const es = o.lang === 'es';
    return {
        subject: es ? 'Recibimos tu solicitud de perfil' : 'We received your listing request',
        html: renderMail({
            lang: o.lang,
            preheader: es ? 'Lo revisamos y te avisamos en 1 a 3 días hábiles.' : 'We review it and let you know within 1–3 business days.',
            reason: es ? 'Recibes esto porque pediste agregar un perfil en MedSociety.' : 'You get this because you asked to add a listing on MedSociety.',
            sections: [{
                kicker: es ? 'Tu solicitud' : 'Your request', lang: o.lang,
                heading: es ? 'Recibimos tu solicitud' : 'We received your request',
                greeting: hello(o.name, o.lang),
                paragraphs: [es
                    ? `Recibimos tu solicitud para agregar ${o.listing}. Una persona de nuestro equipo verifica los datos y te avisa por este medio si se publica o si necesitamos algo más. Normalmente toma de 1 a 3 días hábiles.`
                    : `We received your request to add ${o.listing}. A person on our team checks the details and tells you here if it goes live or if we need something more. This usually takes 1–3 business days.`],
                button: { label: es ? 'Ver el directorio' : 'Browse the directory', href: inLang(site, o.lang) },
            }],
        }),
    };
}

/** To the team: queued e-mail is failing, so doctors are not hearing from us. */
export function renderEmailHealth(o: { problem: string; detail: string; site?: string }): Mail {
    return {
        subject: `E-mail problem: ${o.problem}`,
        html: renderTeamAlert({
            heading: 'E-mail is failing',
            preheader: o.problem,
            lines: [o.problem, 'Nothing is lost: queued e-mails wait and are retried. But people are not hearing from us until this is fixed.'],
            facts: [['Detail', o.detail.slice(0, 300)]],
        }),
    };
}
