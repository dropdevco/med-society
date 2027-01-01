/**
 * Checks for api/appointment-notify.ts: the e-mail that tells a patient the
 * appointment the team saved. Runs the real handler (the entry point Vercel
 * calls) with `fetch` stubbed, so nothing reaches Supabase, GoHighLevel or the
 * network.
 *
 *   npx tsx scripts/appointment-notify-selftest.ts
 */
import handler, { calendarLink, clinicToday, formatDay, gettingHereLink, formatTime, maskEmail, recipientFor, remindersOn, renderAppointmentEmail, telLink, visitFeedbackLink } from '../api/appointment-notify';
import { askLink } from '../api/visit-feedback-ask';
import { ADMIN_REQUESTS_LIMIT, localDay, requestFilters, requestView } from '../src/utils/adminRequestView';

const ENV = {
    VITE_SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-key',
    VITE_SUPABASE_ANON_KEY: 'anon-key',
    GHL_PIT_MEDSOCIETY: 'ghl-pit-token',
    PATIENT_EMAIL_FROM: 'MedSociety Care <care@example.com>',
};
Object.assign(process.env, ENV);

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

// ── stubbed network ─────────────────────────────────────────────────────────
const ID = '7c1e2d3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f';
const PROVIDER = '11111111-2222-4333-8444-555555555555';
const USER = '3f2b8c1e-5a47-4d0b-9c63-1e2d4f6a8b90';
interface Call { url: string; init?: RequestInit }
let calls: Call[] = [];
let admin = true;
let row: Record<string, unknown> | null = null;
let account: Record<string, unknown> = { email: 'account@example.com', email_confirmed_at: '2026-10-01T00:00:00Z' };
let sendStatus = 200;
let upsertStatus = 200;
const tijuanaClinic = () => ({ address: 'Blvd. Agua Caliente 123, Tijuana, B.C.', region: 'sandiego-tijuana' as string | null, phone: '+52 (664) 123-4567' as string | null });
let provider = tijuanaClinic();

const baseRow = () => ({
    patient_name: 'Ana <b>López</b>', contact: 'ana@example.com', contact_kind: 'email', language: 'es', user_id: USER,
    provider_id: PROVIDER, provider_name: 'Clínica Dental Río', appointment_on: '2027-01-06', appointment_time: '10:30:00',
    appointment_note: 'Trae tu identificación & radiografías',
});

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith('/rest/v1/rpc/is_app_admin')) return new Response(JSON.stringify(admin), { status: 200 });
    if (url.includes('/rest/v1/patient_inquiries')) return new Response(JSON.stringify(row ? [row] : []), { status: 200 });
    if (url.includes('/auth/v1/admin/users/')) return new Response(JSON.stringify(account), { status: 200 });
    if (url.includes('/rest/v1/providers')) return new Response(JSON.stringify([provider]), { status: 200 });
    if (url.endsWith('/contacts/upsert')) return new Response(JSON.stringify({ contact: { id: 'contact-1' } }), { status: upsertStatus });
    if (url.endsWith('/conversations/messages')) return new Response(JSON.stringify({ messageId: 'msg-1' }), { status: sendStatus });
    throw new Error(`unexpected fetch ${url}`);
}) as typeof fetch;

const reset = () => { calls = []; admin = true; row = baseRow(); account = { email: 'account@example.com', email_confirmed_at: '2026-10-01T00:00:00Z' }; sendStatus = 200; upsertStatus = 200; provider = tijuanaClinic(); };
const called = (needle: string) => calls.filter((c) => c.url.includes(needle));
const decode = (h: string) => h.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
/** What went out through GoHighLevel: the contact it was for, and the message in their conversation. */
const sentMail = () => {
    const up = called('/contacts/upsert')[0];
    const msg = called('/conversations/messages')[0];
    if (!up || !msg) return null;
    const contact = JSON.parse(String(up.init?.body)) as { email: string; name?: string; locationId: string; tags?: unknown };
    const body = JSON.parse(String(msg.init?.body)) as { type: string; contactId: string; subject: string; html: string; emailFrom?: string };
    return { to: [contact.email], contact, ...body, text: decode(body.html), auth: (msg.init?.headers as Record<string, string>).Authorization };
};

async function post(opts: { token?: string | null; body?: unknown; method?: string } = {}) {
    const headers: Record<string, string> = {};
    if (opts.token !== null) headers.authorization = `Bearer ${opts.token ?? 'admin.jwt.token'}`;
    const req = { method: opts.method ?? 'POST', headers, body: opts.body ?? { inquiryId: ID } };
    let code = 200;
    let json: Record<string, unknown> = {};
    const res = {
        setHeader: () => undefined,
        status(c: number) { code = c; return res; },
        json(b: unknown) { json = b as Record<string, unknown>; },
    };
    await handler(req as never, res as never);
    return { code, json };
}

// console.error is expected on the failure paths; keep the output readable.
const realError = console.error;
console.error = () => undefined;

async function main() {
    console.log('pure helpers');
    check('date does not shift a day (es)', formatDay('2027-01-06', 'es') === 'miércoles, 6 de enero de 2027', formatDay('2027-01-06', 'es'));
    check('date does not shift a day (en)', formatDay('2027-01-06', 'en') === 'Wednesday, January 6, 2027', formatDay('2027-01-06', 'en'));
    check('bad date is shown as typed, not as "Invalid Date"', formatDay('soon', 'en') === 'soon');
    check('time en is 12-hour', formatTime('10:30:00', 'en') === '10:30 AM' && formatTime('00:15', 'en') === '12:15 AM' && formatTime('13:00', 'en') === '1:00 PM');
    check('time es is 24-hour', formatTime('13:00:00', 'es') === '13:00');
    check('recipient: the confirmed account e-mail first, even when they typed another', recipientFor('email', 'a@x.com', 'b@x.com') === 'b@x.com');
    check('recipient: no confirmed account e-mail → the one they typed', recipientFor('email', 'a@x.com', null) === 'a@x.com');
    check('recipient: phone contact → account e-mail', recipientFor('phone', '+52 664 123 4567', 'b@x.com') === 'b@x.com');
    check('recipient: none when neither is an e-mail', recipientFor('phone', '+52 664', null) === null);
    check('mask keeps the domain only', maskEmail('patient@example.com') === 'pa•••@example.com');
    const noTime = renderAppointmentEmail({ patientName: 'Sam', clinic: 'C', providerId: null, address: null, day: '2027-02-01', time: null, note: null, language: 'en' });
    check('no time, no address, no note: those lines are left out', !/Address|Note|local time/.test(noTime.text) && /Monday, February 1, 2027/.test(noTime.text), noTime.text);

    console.log('phone and calendar');
    check('tel link keeps the + and only digits', telLink('+52 (664) 123-4567') === 'tel:+526641234567' && telLink('915-555-0100') === 'tel:9155550100', [telLink('+52 (664) 123-4567'), telLink('915-555-0100')]);
    check('tel link: none for something that is not a number', telLink('ask at desk') === null && telLink('123') === null);
    const ext = ['664 123 4567 ext. 12', '664 123 4567 x12', '+52 664 123 4567, 12', '664 123 4567; ext 12', '664 123 4567 #12', '664 123 4567 Ext 12'].map(telLink);
    check('tel link: an extension is left off, not glued onto the number', ext[2] === 'tel:+526641234567' && ext.filter((_, i) => i !== 2).every((l) => l === 'tel:6641234567'), ext);
    check('tel link: a number that does not come first gets no link', telLink('Tel: 664 123 4567') === null, telLink('Tel: 664 123 4567'));
    check('tel link: none for more than 15 digits', telLink('1234567890123456') === null);
    const base = { patientName: 'Sam', clinic: 'Clínica Río', providerId: null, address: 'Blvd. Agua Caliente 123, Tijuana', day: '2027-01-06', time: '10:30:00', note: null, language: 'es' as const, region: 'sandiego-tijuana' };
    const extMail = renderAppointmentEmail({ ...base, phone: '664 123 4567 ext. 12' });
    check('e-mail: the extension stays in the shown text, the link dials the number only', extMail.html.includes('href="tel:6641234567"') && extMail.html.includes('664 123 4567 ext. 12') && !extMail.text.includes('664123456712'), extMail.html);
    const cal = new URL(calendarLink(base) ?? 'about:blank');
    check('calendar (Tijuana, 10:30): one hour, in Tijuana time, with title and address', cal.searchParams.get('dates') === '20270106T103000/20270106T113000' && cal.searchParams.get('ctz') === 'America/Tijuana' && cal.searchParams.get('text') === 'Cita en Clínica Río' && cal.searchParams.get('location') === base.address && cal.searchParams.get('action') === 'TEMPLATE', cal.href);
    const juarez = new URL(calendarLink({ ...base, region: 'elpaso-juarez', language: 'en' }) ?? 'about:blank');
    check('calendar (Juárez): Mountain time with US daylight saving, English title', juarez.searchParams.get('ctz') === 'America/Denver' && juarez.searchParams.get('text') === 'Appointment at Clínica Río', juarez.href);
    const late = new URL(calendarLink({ ...base, time: '23:30' }) ?? 'about:blank');
    check('calendar: an 11:30 PM visit ends the next day', late.searchParams.get('dates') === '20270106T233000/20270107T003000', late.searchParams.get('dates'));
    const allDay = new URL(calendarLink({ ...base, time: null, region: null }) ?? 'about:blank');
    check('calendar: no time → an all-day event, no time zone needed', allDay.searchParams.get('dates') === '20270106/20270107' && !allDay.searchParams.has('ctz'), allDay.href);
    check('calendar: a time but unknown region → no link (it could be an hour off)', calendarLink({ ...base, region: null }) === null && calendarLink({ ...base, region: 'mars' }) === null);
    check('calendar: a bad date → no link', calendarLink({ ...base, day: 'soon' }) === null);
    const plain = renderAppointmentEmail({ ...base, phone: '  ', region: null });
    check('blank phone and no calendar link: neither line is shown', !/Teléfono|Calendar/.test(plain.text), plain.text);

    console.log('handler');
    reset();
    let r = await post({ method: 'GET' });
    check('GET → 405', r.code === 405);
    reset();
    r = await post({ token: null });
    check('no token → 401, nothing read', r.code === 401 && calls.length === 0, r);
    reset(); admin = false;
    r = await post();
    check('signed in but not admin → 403, nothing read or sent', r.code === 403 && called('patient_inquiries').length === 0 && !sentMail(), r);
    reset();
    r = await post({ body: { inquiryId: 'x; drop table' } });
    check('bad id → 400', r.code === 400 && !sentMail(), r);
    reset(); row = null;
    r = await post();
    check('unknown question → 404', r.code === 404 && !sentMail(), r);
    reset(); row = { ...baseRow(), appointment_on: null };
    r = await post();
    check('no saved date (e.g. just cleared) → 409, nothing sent', r.code === 409 && r.json.error === 'no_date' && !sentMail(), r);

    reset();
    r = await post();
    let m = sentMail();
    check('happy path (es) → 200 with masked address', r.code === 200 && r.json.sentTo === 'ac•••@example.com', r);
    check('sent to the confirmed account e-mail, not the one typed on the form', m?.to[0] === 'account@example.com' && m.contact.email !== 'ana@example.com', m && { to: m.to });
    check('it goes out through GoHighLevel: contact upserted, then an Email message in that contact’s conversation', m?.type === 'Email' && m.contactId === 'contact-1' && m.contact.name === 'Ana <b>López</b>' && m.contact.locationId.length > 5, m && { type: m.type, contactId: m.contactId });
    check('the GHL token is used and the contact carries no tags', m?.auth === 'Bearer ghl-pit-token' && m.contact.tags === undefined);
    check('from the patient-facing address', m?.emailFrom === 'MedSociety Care <care@example.com>', m?.emailFrom);
    check('nothing goes to Resend', calls.every((c) => !c.url.includes('resend')));
    check('Spanish subject names clinic and date', m?.subject === 'Tu cita en Clínica Dental Río: miércoles, 6 de enero de 2027', m?.subject);
    check('Spanish body: 24-hour time, address, map link, note', Boolean(m && /10:30 h/.test(m.text) && /Blvd\. Agua Caliente 123/.test(m.text) && /google\.com\/maps\/search\/\?api=1&query=Blvd\.%20Agua/.test(m.text) && /radiografías/.test(m.text)), m?.text);
    check('profile link uses providers.id and opens in Spanish', Boolean(m?.html.includes(`<a href="https://medsociety.one/providers/${PROVIDER}?lng=es">`)), m?.html);
    check('patient name and note are escaped in HTML', Boolean(m && m.html.includes('Ana &lt;b&gt;López&lt;/b&gt;') && !m.html.includes('<b>López') && m.html.includes('&amp; radiografías')));
    check('no English in the Spanish e-mail', Boolean(m && !/appointment|Clinic|Address/.test(m.text)), m?.text);
    check('the account e-mail is looked up (service role), to check it is confirmed', called('/auth/v1/admin/users/').length === 1);

    check('Tijuana clinic: the time is named as Tijuana / San Diego time', Boolean(m && /\(hora de Tijuana \/ San Diego\)/.test(m.text) && /hora de Tijuana \/ San Diego/.test(m.html)), m?.text);
    check('Spanish body: the clinic phone as a tap-to-call link', Boolean(m && /Teléfono de la clínica<\/td>.*>\+52 \(664\) 123-4567<\/a>/.test(m.text) && m.html.includes('href="tel:+526641234567"')), m?.text);
    check('Spanish body: "Agregar a Google Calendar" in Tijuana time', Boolean(m && m.html.includes('>Agregar a Google Calendar</a>') && m.html.includes('calendar.google.com/calendar/render?action=TEMPLATE&amp;text=Cita+en+Cl') && m.html.includes('ctz=America%2FTijuana')), m?.html);
    check('provider region is read from the database', called('/rest/v1/providers?select=address,region,phone&').length === 1, called('/rest/v1/providers').map((c) => c.url));

    reset(); row = { ...baseRow(), provider_name: 'Clínica Juárez' }; provider = { address: 'Av. Tecnológico 1770, Cd. Juárez, Chih.', region: 'elpaso-juarez', phone: null };
    r = await post();
    m = sentMail();
    check('Juárez clinic (es): time is named as Ciudad Juárez / El Paso time, never Tijuana', r.code === 200 && Boolean(m && /\(hora de Ciudad Juárez \/ El Paso\)/.test(m.text) && !/Tijuana/.test(m.text) && !/Tijuana/.test(m.html)), m?.text);

    reset(); row = { ...baseRow(), language: 'en' }; provider = { address: '1700 N Stanton St, El Paso, TX', region: 'elpaso-juarez', phone: '915-555-0100' };
    r = await post();
    m = sentMail();
    check('El Paso clinic (en): time is named as Ciudad Juárez / El Paso time', r.code === 200 && Boolean(m && /local time \(Ciudad Juárez \/ El Paso\)/.test(m.text) && !/Tijuana/.test(m.text)), m?.text);
    check('English body: "Clinic\'s phone" and "Add to Google Calendar", in Mountain time, no Spanish', Boolean(m && /Clinic's phone<\/td>.*>915-555-0100<\/a>/.test(m.text) && m.html.includes('href="tel:9155550100"') && m.html.includes('>Add to Google Calendar</a>') && m.html.includes('ctz=America%2FDenver') && !/Teléfono|Agregar|Cita en/.test(m.text)), m?.text);

    reset(); provider = { address: 'Calle 5 #12', region: null, phone: null };
    r = await post();
    m = sentMail();
    check('unknown region: "the clinic\'s time" with no city', r.code === 200 && Boolean(m && /La hora es la de la clínica\./.test(m.text) && !/Tijuana|Juárez|El Paso/.test(m.text)), m?.text);
    check('unknown region with a time: no calendar link; no phone on the listing: no phone line', Boolean(m && !/Google Calendar|Teléfono/.test(m.text) && !m.html.includes('calendar.google.com') && !m.html.includes('tel:')), m?.text);

    reset(); row = { ...baseRow(), provider_id: null };
    r = await post();
    m = sentMail();
    check('no provider: no city named, providers not read', r.code === 200 && called('/rest/v1/providers').length === 0 && Boolean(m && /La hora es la de la clínica\./.test(m.text) && !/Tijuana/.test(m.text)), m?.text);

    reset(); row = { ...baseRow(), language: 'en', contact: '+52 664 123 4567', contact_kind: 'phone' };
    r = await post();
    m = sentMail();
    check('phone contact → confirmed account e-mail, in English', r.code === 200 && m?.to[0] === 'account@example.com' && /^Your appointment at /.test(m.subject) && /10:30 AM/.test(m.text), m && { to: m.to, subject: m.subject });

    reset(); row = { ...baseRow(), contact: '+52 664 123 4567', contact_kind: 'phone' }; account = { email: 'account@example.com', email_confirmed_at: null };
    r = await post();
    check('phone contact and unconfirmed account → 422 no_email, nothing sent', r.code === 422 && r.json.error === 'no_email' && !sentMail(), r);

    reset(); account = { email: 'account@example.com', email_confirmed_at: null };
    r = await post();
    m = sentMail();
    check('an unconfirmed account e-mail is not used: the typed e-mail is the fallback', r.code === 200 && m?.to[0] === 'ana@example.com', m && { to: m.to });

    reset(); row = { ...baseRow(), user_id: null };
    r = await post();
    m = sentMail();
    check('no account at all: the typed e-mail', r.code === 200 && m?.to[0] === 'ana@example.com' && called('/auth/v1/admin/users/').length === 0, m && { to: m.to });

    reset(); delete process.env.PATIENT_EMAIL_FROM;
    r = await post();
    m = sentMail();
    check('no PATIENT_EMAIL_FROM: GHL’s default sender (no emailFrom sent)', r.code === 200 && m !== null && m.emailFrom === undefined, m?.emailFrom);
    process.env.PATIENT_EMAIL_FROM = ENV.PATIENT_EMAIL_FROM;

    reset(); sendStatus = 500;
    r = await post();
    check('GHL refuses the message → 502 send_failed (admin is told, not "sent")', r.code === 502 && r.json.error === 'send_failed' && !JSON.stringify(r).includes('ghl-pit-token'), r);

    reset(); upsertStatus = 401;
    r = await post();
    check('GHL refuses the contact (bad token) → 502 send_failed, no message attempted', r.code === 502 && r.json.error === 'send_failed' && called('/conversations/messages').length === 0, r);

    reset(); delete process.env.GHL_PIT_MEDSOCIETY;
    r = await post();
    check('no GHL token → 500 not_configured, before any read', r.code === 500 && r.json.error === 'not_configured' && calls.length === 0, r);
    process.env.GHL_PIT_MEDSOCIETY = ENV.GHL_PIT_MEDSOCIETY;

    console.log('travel guide link');
    check('guide link for Tijuana and Juárez carries the language, none for an unknown region', gettingHereLink('sandiego-tijuana', 'es') === 'https://medsociety.one/getting-here?region=sandiego-tijuana&lng=es' && gettingHereLink('elpaso-juarez', 'en') === 'https://medsociety.one/getting-here?region=elpaso-juarez&lng=en' && gettingHereLink(null, 'es') === null && gettingHereLink('mars', 'es') === null && gettingHereLink('constructor', 'en') === null);
    reset();
    r = await post();
    m = sentMail();
    check('confirmation (es, Tijuana) links the Tijuana guide with lng=es', r.code === 200 && Boolean(m && m.html.includes('Cómo llegar, por dónde cruzar y qué llevar: <a href="https://medsociety.one/getting-here?region=sandiego-tijuana&amp;lng=es">')), m?.html);
    reset(); row = { ...baseRow(), language: 'en' };
    r = await post();
    m = sentMail();
    check('confirmation (en) links the guide with lng=en', r.code === 200 && Boolean(m && m.html.includes('getting-here?region=sandiego-tijuana&amp;lng=en') && !m.html.includes('lng=es')), m?.text);
    check('confirmation (en) links the clinic page with lng=en, in the HTML and the text', Boolean(m && m.html.includes(`<a href="https://medsociety.one/providers/${PROVIDER}?lng=en">`) && m.text.includes(`https://medsociety.one/providers/${PROVIDER}?lng=en`)), m?.text);
    reset(); provider = { address: 'Calle 5 #12', region: null, phone: null };
    r = await post();
    m = sentMail();
    check('unknown region: no guide link', r.code === 200 && Boolean(m && !m.html.includes('getting-here') && !/Cómo llegar/.test(m.text)), m?.text);

    console.log('the "How did your visit go?" link (VITE_VISIT_FEEDBACK)');
    {
        const FEEDBACK_ES = `https://medsociety.one/providers/${PROVIDER}?visit=${ID}&lng=es`;
        delete process.env.VITE_VISIT_FEEDBACK;
        reset();
        r = await post();
        m = sentMail();
        check('switch unset: no feedback link, no feedback line', r.code === 200 && Boolean(m && !m.html.includes('?visit=') && !/cuéntanos cómo te fue/.test(m.text)), m?.text);
        process.env.VITE_VISIT_FEEDBACK = 'true';
        reset();
        r = await post();
        check('switch "true" is not "on": no link', r.code === 200 && Boolean(sentMail() && !sentMail()!.html.includes('?visit=')));
        process.env.VITE_VISIT_FEEDBACK = 'on';
        reset();
        r = await post();
        m = sentMail();
        check('on, confirmation (es): the question\'s feedback link with lng=es, after the change-or-cancel line', r.code === 200 && Boolean(m && m.html.includes(`<a href="${FEEDBACK_ES.replace(/&/g, '&amp;')}">`) && m.text.indexOf('Después de tu cita, cuéntanos cómo te fue') > m.text.indexOf('Si algo no está bien')), m?.text);
        check('on (es): no English feedback words', Boolean(m && !/tell us how it went|sign in/i.test(m.text)), m?.text);
        check('the link is the one the feedback e-mail sends (api/visit-feedback-ask.ts askLink)', visitFeedbackLink('https://medsociety.one', PROVIDER, ID, USER, 'en') === askLink('https://medsociety.one', PROVIDER, ID, 'en') && visitFeedbackLink('https://medsociety.one/', PROVIDER, ID, USER, 'es') === FEEDBACK_ES);
        reset(); row = { ...baseRow(), language: 'en' };
        r = await post();
        m = sentMail();
        check('on, confirmation (en): English line, lng=en', r.code === 200 && Boolean(m && /After your visit, tell us how it went/.test(m.text) && m.html.includes(`?visit=${ID}&amp;lng=en`) && !m.html.includes('lng=es"') && !/cuéntanos/.test(m.text)), m?.text);
        reset(); row = { ...baseRow(), user_id: null };
        r = await post();
        m = sentMail();
        check('on, question sent without an account: still sent, but no feedback link (the form would not open)', r.code === 200 && Boolean(m && !m.html.includes('?visit=') && !/cuéntanos cómo te fue/.test(m.text)), m?.text);
        reset(); row = { ...baseRow(), provider_id: null };
        r = await post();
        m = sentMail();
        check('on, no provider: no feedback link', r.code === 200 && Boolean(m && !m.html.includes('?visit=')), m?.text);
        check('no link for a malformed id', visitFeedbackLink('https://x', 'nope', ID, USER, 'es') === null && visitFeedbackLink('https://x', PROVIDER, ID, 'nope', 'es') === null);
        process.env.APPOINTMENT_REMINDERS = 'on';
        reset(); row = { ...baseRow(), appointment_on: '2099-03-02' };
        r = await post({ body: { inquiryId: ID, kind: 'reminder' } });
        m = sentMail();
        check('on, reminder (es): carries the same feedback link', r.code === 200 && Boolean(m && /^Recordatorio/.test(m.subject) && m.html.includes(`?visit=${ID}&amp;lng=es`)), m?.text);
        delete process.env.APPOINTMENT_REMINDERS;
        delete process.env.VITE_VISIT_FEEDBACK;
    }

    console.log('reminder: switched off unless APPOINTMENT_REMINDERS=on');
    delete process.env.APPOINTMENT_REMINDERS;
    check('reminders are off by default', remindersOn() === false);
    reset(); row = { ...baseRow(), appointment_on: '2099-03-02' };
    r = await post({ body: { inquiryId: ID, kind: 'reminder' } });
    check('flag unset: reminder → 403 reminders_off with off:true', r.code === 403 && r.json.error === 'reminders_off' && r.json.off === true, r);
    check('flag unset: nothing read from the request, nothing sent through GHL', called('patient_inquiries').length === 0 && called('/auth/v1/').length === 0 && called('/rest/v1/providers').length === 0 && called('leadconnectorhq').length === 0 && !sentMail(), calls.map((x) => x.url));
    check('flag unset: no write of any kind (only the admin check was asked)', calls.every((x) => x.url.endsWith('/rest/v1/rpc/is_app_admin')), calls.map((x) => x.url));
    for (const v of ['true', 'ON', '1', 'yes', ' on']) {
        process.env.APPOINTMENT_REMINDERS = v;
        reset(); row = { ...baseRow(), appointment_on: '2099-03-02' };
        r = await post({ body: { inquiryId: ID, kind: 'reminder' } });
        check(`flag "${v}" is not "on": still refused, nothing sent`, r.code === 403 && r.json.error === 'reminders_off' && !sentMail(), r);
    }
    delete process.env.APPOINTMENT_REMINDERS;
    reset(); admin = false;
    r = await post({ body: { inquiryId: ID, kind: 'reminder' } });
    check('flag unset, non-admin: still 403 admins_only (the admin check comes first)', r.code === 403 && r.json.error === 'admins_only', r);
    reset(); row = { ...baseRow(), appointment_on: '2099-03-02' };
    r = await post();
    m = sentMail();
    check('flag unset: the confirmation e-mail is sent as before', r.code === 200 && Boolean(m && /^Tu cita en Clínica Dental Río: /.test(m.subject)), r);
    reset(); row = { ...baseRow(), appointment_on: '2099-03-02' };
    r = await post({ body: { inquiryId: ID, kind: 'something-else' } });
    check('flag unset: an unknown kind is the confirmation, not refused', r.code === 200 && Boolean(sentMail()), r);

    console.log('reminder (APPOINTMENT_REMINDERS=on)');
    process.env.APPOINTMENT_REMINDERS = 'on';
    check('reminders are on only with "on"', remindersOn() === true);
    check('clinic today is read on the clinic clock: 07:30 UTC on 2 Mar is still 1 Mar in Tijuana', clinicToday('sandiego-tijuana', new Date('2027-03-02T07:30:00Z')) === '2027-03-01' && clinicToday(null, new Date('2027-03-02T09:00:00Z')) === '2027-03-02', clinicToday('sandiego-tijuana', new Date('2027-03-02T07:30:00Z')));
    const ahead = '2099-03-02';
    reset(); row = { ...baseRow(), appointment_on: ahead };
    r = await post({ body: { inquiryId: ID, kind: 'reminder' } });
    m = sentMail();
    check('reminder (es) → 200, to the confirmed account e-mail', r.code === 200 && r.json.sentTo === 'ac•••@example.com' && m?.to[0] === 'account@example.com', r);
    check('reminder (es): subject says Recordatorio with day and time', m?.subject === 'Recordatorio: tu cita, lunes, 2 de marzo de 2099, 10:30 h', m?.subject);
    check('reminder (es): the subject leaves out the clinic (it shows on a locked phone); the body still names it', Boolean(m && !/Clínica|Dental|Río/.test(m.subject) && /Clínica Dental Río/.test(m.text)), m?.subject);
    check('reminder (es): reminder wording, same details, guide link, change-or-cancel line, no English', Boolean(m && /Te recordamos tu cita\./.test(m.text) && !/confirmó/.test(m.text) && /Blvd\. Agua Caliente 123/.test(m.text) && /radiografías/.test(m.text) && m.html.includes('getting-here?region=sandiego-tijuana') && /Si ya no puedes ir/.test(m.text) && !/appointment|reminder|Clinic/i.test(m.text.replace(/getting-here\?region=[a-z-]+/g, ''))), m?.text);
    reset(); row = { ...baseRow(), appointment_on: ahead, language: 'en' };
    r = await post({ body: { inquiryId: ID, kind: 'reminder' } });
    m = sentMail();
    check('reminder (en): subject and wording in English, no Spanish', r.code === 200 && m?.subject === 'Reminder: your appointment, Monday, March 2, 2099 at 10:30 AM' && !/Clínica|Dental|Río/.test(m.subject) && Boolean(m && /A reminder of your appointment\./.test(m.text) && /How to get there, where to cross and what to bring:/.test(m.text) && /If you can no longer go/.test(m.text) && !/Recordatorio|Te recordamos|Cómo llegar/.test(m.text)), m && { subject: m.subject, text: m.text });
    reset(); row = { ...baseRow(), appointment_on: '2026-01-05' };
    r = await post({ body: { inquiryId: ID, kind: 'reminder' } });
    check('reminder for a day already past → 409 past_date, nothing sent', r.code === 409 && r.json.error === 'past_date' && !sentMail(), r);
    reset(); row = { ...baseRow(), appointment_on: '2026-01-05' };
    r = await post();
    check('the confirmation itself is not refused for a past day (it was never limited)', r.code === 200 && Boolean(sentMail()), r);
    reset(); row = { ...baseRow(), appointment_on: clinicToday('sandiego-tijuana') };
    r = await post({ body: { inquiryId: ID, kind: 'reminder' } });
    check('reminder on the day itself (clinic clock) is still allowed', r.code === 200 && Boolean(sentMail()), r);
    reset(); row = { ...baseRow(), appointment_on: null };
    r = await post({ body: { inquiryId: ID, kind: 'reminder' } });
    check('reminder with no saved date → 409 no_date', r.code === 409 && r.json.error === 'no_date' && !sentMail(), r);
    reset(); admin = false;
    r = await post({ body: { inquiryId: ID, kind: 'reminder' } });
    check('reminder by a non-admin → 403, nothing read', r.code === 403 && called('patient_inquiries').length === 0, r);
    reset(); row = { ...baseRow(), appointment_on: ahead, status: 'closed' };
    r = await post({ body: { inquiryId: ID, kind: 'reminder' } });
    check('reminder for a closed request → 409 closed, nothing sent', r.code === 409 && r.json.error === 'closed' && !sentMail(), r);
    check('the request status is read along with the date', called('patient_inquiries').some((x) => /select=[^&]*\bstatus\b/.test(x.url)));
    reset(); row = { ...baseRow(), appointment_on: ahead, status: 'closed' };
    r = await post();
    check('a closed request can still get the confirmation (only reminders are refused)', r.code === 200 && Boolean(sentMail()), r);
    reset(); row = { ...baseRow(), appointment_on: ahead };
    r = await post({ body: { inquiryId: ID, kind: 'something-else' } });
    m = sentMail();
    check('an unknown kind is the ordinary confirmation, not a reminder', r.code === 200 && Boolean(m && /^Tu cita en /.test(m.subject) && /confirmó/.test(m.text)), m?.subject);

    {
        const rendered = renderAppointmentEmail({ ...{ patientName: 'Ana', clinic: 'Clínica de Oncología Norte', providerId: null, address: null, day: '2099-03-02', time: null, note: null, language: 'en' } }, undefined, 'reminder');
        check('reminder without a time: subject is day only, still no clinic', rendered.subject === 'Reminder: your appointment, Monday, March 2, 2099' && !/Oncolog/.test(rendered.subject), rendered.subject);
    }
    delete process.env.APPOINTMENT_REMINDERS;

    console.log('admin: "Visits today or tomorrow" (src/utils/adminRequestView.ts)');
    check('reminders off: the Show list has no "Visits today or tomorrow"', JSON.stringify(requestFilters(false).map((o) => o.value)) === '["open","all"]', requestFilters(false));
    check('reminders on: "Visits today or tomorrow" sits between the other two', JSON.stringify(requestFilters(true).map((o) => o.value)) === '["open","soon","all"]' && requestFilters(true)[1].label === 'Visits today or tomorrow', requestFilters(true));
    {
        // 2027-03-13 at 23:30 local: the night before US clocks go forward.
        const night = new Date(2027, 2, 13, 23, 30);
        check('tomorrow counts a calendar day, not 24 h (no skipped day across a clock change)', localDay(0, night) === '2027-03-13' && localDay(1, night) === '2027-03-14' && localDay(1, new Date(2027, 11, 31, 12)) === '2028-01-01', [localDay(0, night), localDay(1, night)]);
        const req = (appointment_on: string | null, status = 'new') => ({ status, appointment_on });
        const now = new Date(2027, 2, 1, 9);
        const few = [req('2027-03-01'), req('2027-03-02'), req('2027-03-03'), req('2027-03-02', 'closed'), req(null), req('2027-02-28')];
        const soon = requestView(few, 'soon', now);
        check('soon: today and tomorrow only, closed left out; a short list is complete', soon.shown.length === 2 && soon.shown.every((x) => x.status !== 'closed' && (x.appointment_on === '2027-03-01' || x.appointment_on === '2027-03-02')) && !soon.maybeIncomplete, soon);
        check('open: no date yet and not closed', requestView(few, 'open', now).shown.length === 1 && requestView(few, 'all', now).shown.length === few.length);
        check('the admin list loads the RPC maximum (500, migration 0065), not 150', ADMIN_REQUESTS_LIMIT === 500, ADMIN_REQUESTS_LIMIT);
        // 150 newer requests ahead of the one with a visit tomorrow: it is still loaded and shown.
        const busy = [...Array.from({ length: 150 }, () => req(null)), req('2027-03-02')];
        check('a request older than 150 newer ones still shows in "Visits today or tomorrow"', requestView(busy, 'soon', now).shown.length === 1 && !requestView(busy, 'soon', now).maybeIncomplete);
        const full = Array.from({ length: ADMIN_REQUESTS_LIMIT }, () => req(null));
        check('a list that comes back full is flagged as maybe incomplete', requestView(full, 'soon', now).maybeIncomplete && requestView(full.slice(1), 'soon', now).maybeIncomplete === false);
    }

    console.log('the guide page opens in the e-mail\'s language (src/i18n/index.ts)');
    {
        // A phone set to English, nothing chosen on the site yet, opening the Spanish e-mail's link.
        const store = new Map<string, string>();
        const g = globalThis as Record<string, unknown>;
        g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
        // history.replaceState stub: like a browser, it changes the address without a reload.
        const loc = { search: '?region=sandiego-tijuana&lng=es', hash: '#airports', pathname: '/getting-here' };
        const routerState = { usr: null, key: 'abc', idx: 0 };
        let replacedWithState: unknown = 'not called';
        const history = {
            state: routerState as unknown,
            replaceState(state: unknown, _title: string, url: string) {
                replacedWithState = state;
                history.state = state;
                const u = new URL(url, 'https://medsociety.one');
                loc.pathname = u.pathname; loc.search = u.search; loc.hash = u.hash;
            },
        };
        g.window = { location: loc, history, localStorage: g.localStorage };
        Object.defineProperty(globalThis, 'navigator', { value: { language: 'en-US', languages: ['en-US', 'en'], userAgent: 'selftest' }, configurable: true });
        const i18n = (await import('../src/i18n/index')).default;
        const detectNow = () => { const d = i18n.services.languageDetector.detect(); return Array.isArray(d) ? d[0] : d; };
        check('?lng=es on an English phone opens the page in Spanish', i18n.resolvedLanguage === 'es', { language: i18n.language, resolved: i18n.resolvedLanguage });
        check('once read, lng is taken out of the address; region, path, hash and router state stay', loc.search === '?region=sandiego-tijuana' && loc.pathname === '/getting-here' && loc.hash === '#airports' && replacedWithState === routerState, { ...loc, replacedWithState });
        check('a reload with no toggle press stays Spanish (the choice was saved before lng was removed)', store.get('medsociety-language') === 'es' && detectNow() === 'es', { saved: store.get('medsociety-language'), detected: detectNow() });
        // The patient presses the English toggle, then the tab reloads.
        await i18n.changeLanguage('en');
        check('?lng=es, switch to English, reload: the page stays English', detectNow() === 'en' && store.get('medsociety-language') === 'en', { detected: detectNow(), saved: store.get('medsociety-language'), search: loc.search });
        loc.search = '?region=sandiego-tijuana&lng=es';
        check('a new e-mail link with ?lng=es still opens in Spanish', detectNow() === 'es', detectNow());
        loc.search = '?region=sandiego-tijuana&lng=en';
        check('?lng=en opens it in English', detectNow() === 'en', detectNow());
        // A language the site does not have falls through to the saved choice, never to the unknown one.
        const best = (d: unknown) => i18n.services.languageUtils.getBestMatchFromCodes(d as string[]);
        store.set('medsociety-language', 'es');
        loc.search = '?lng=fr';
        check('?lng=fr (not offered): the saved choice wins', best(i18n.services.languageDetector.detect()) === 'es', i18n.services.languageDetector.detect());
        loc.search = '?lng=es-MX';
        check('?lng=es-MX opens it in Spanish', best(i18n.services.languageDetector.detect()) === 'es', i18n.services.languageDetector.detect());
        // Without lng the address is left alone (no replaceState at all); with only lng, no stray "?".
        const { dropLngFromAddress } = await import('../src/i18n/index');
        replacedWithState = 'not called';
        loc.search = '?region=elpaso-juarez'; loc.hash = '';
        dropLngFromAddress({ location: loc, history } as unknown as Window);
        check('no lng: the address is not touched', replacedWithState === 'not called' && loc.search === '?region=elpaso-juarez', loc);
        loc.search = '?lng=es'; loc.pathname = '/';
        dropLngFromAddress({ location: loc, history } as unknown as Window);
        check('only lng: removed with no "?" left behind', loc.search === '' && loc.pathname === '/', loc);
        loc.search = '?near_lng=-117.03&lng=en&q=dentist';
        dropLngFromAddress({ location: loc, history } as unknown as Window);
        check('near_lng (a map coordinate) is kept; only lng goes', loc.search === '?near_lng=-117.03&q=dentist', loc.search);
    }

    console.error = realError;
    console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
    process.exit(failures ? 1 : 0);
}

void main();
