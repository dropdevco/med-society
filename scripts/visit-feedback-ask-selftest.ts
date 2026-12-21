/**
 * Checks for api/visit-feedback-ask.ts: the e-mail that sends a patient their
 * "How did your visit go?" link. Runs the real handler (the entry point Vercel
 * calls) with `fetch` stubbed, so nothing reaches Supabase, GoHighLevel or the
 * network; then checks the Admin button's rule and that the link opens the form.
 *
 *   npx tsx scripts/visit-feedback-ask-selftest.ts
 */
import handler, { askLink, renderAsk, visitFeedbackOn, visitMissed as visitMissedApi } from '../api/visit-feedback-ask';
import { clinicToday } from '../api/appointment-notify';
import { ASK_ERRORS, askToday, canAskFeedback, visitMissed } from '../src/utils/visitFeedbackAsk';
import { isFeedbackPath, isQuestionId } from '../src/utils/visitFeedback';
import { scrubAddress } from '../src/lib/analyticsPrivacy';

Object.assign(process.env, {
    VITE_SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-key',
    VITE_SUPABASE_ANON_KEY: 'anon-key',
    GHL_PIT_MEDSOCIETY: 'ghl-pit-token',
    PATIENT_EMAIL_FROM: 'MedSociety Care <care@example.com>',
    VITE_VISIT_FEEDBACK: 'on',
});
delete process.env.PUBLIC_SITE_URL;

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

const ID = '7c1e2d3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f';
const PROVIDER = '11111111-2222-4333-8444-555555555555';
const USER = '3f2b8c1e-5a47-4d0b-9c63-1e2d4f6a8b90';
const TODAY = clinicToday('sandiego-tijuana');
const dayOffset = (n: number) => new Date(Date.parse(`${TODAY}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

let calls: { url: string; init?: RequestInit }[] = [];
let admin = true;
let row: Record<string, unknown> | null = null;
let account: Record<string, unknown> = {};
let sendStatus = 200;
const baseRow = () => ({
    patient_name: '<b>Ana</b> López', contact: 'ana@example.com', contact_kind: 'email', language: 'es', user_id: USER,
    provider_id: PROVIDER, provider_name: 'Clínica Dental Río', appointment_on: dayOffset(-1), visit_outcome: null,
    message: 'MEDICAL QUESTION TEXT',
});

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith('/rest/v1/rpc/is_app_admin')) return new Response(JSON.stringify(admin), { status: 200 });
    if (url.includes('/rest/v1/patient_inquiries')) return new Response(JSON.stringify(row ? [row] : []), { status: 200 });
    if (url.includes('/auth/v1/admin/users/')) return new Response(JSON.stringify(account), { status: 200 });
    if (url.includes('/rest/v1/providers')) return new Response(JSON.stringify([{ region: 'sandiego-tijuana' }]), { status: 200 });
    if (url.endsWith('/contacts/upsert')) return new Response(JSON.stringify({ contact: { id: 'contact-1' } }), { status: 200 });
    if (url.endsWith('/conversations/messages')) return new Response(JSON.stringify({ messageId: 'msg-1' }), { status: sendStatus });
    throw new Error(`unexpected fetch ${url}`);
}) as typeof fetch;

const reset = () => {
    calls = []; admin = true; row = baseRow(); sendStatus = 200; process.env.VITE_VISIT_FEEDBACK = 'on';
    account = { email: 'account@example.com', email_confirmed_at: '2026-10-01T00:00:00Z' };
};
const called = (needle: string) => calls.filter((c) => c.url.includes(needle));
const sentMail = () => {
    const up = called('/contacts/upsert')[0];
    const msg = called('/conversations/messages')[0];
    if (!up || !msg) return null;
    const contact = JSON.parse(String(up.init?.body)) as { email: string };
    const body = JSON.parse(String(msg.init?.body)) as { subject: string; html: string };
    return { to: contact.email, ...body };
};

async function post(opts: { token?: string | null; body?: unknown; method?: string } = {}) {
    const headers: Record<string, string> = {};
    if (opts.token !== null) headers.authorization = `Bearer ${opts.token ?? 'admin.jwt.token'}`;
    const req = { method: opts.method ?? 'POST', headers, body: opts.body ?? { inquiryId: ID } };
    let code = 200;
    let json: Record<string, unknown> = {};
    const res = { setHeader: () => undefined, status(c: number) { code = c; return res; }, json(b: unknown) { json = b as Record<string, unknown>; } };
    await handler(req as never, res as never);
    return { code, json };
}

console.error = () => undefined; // expected on the send-failure path

async function main() {
    console.log('handler: refusals');
    reset();
    let r = await post({ method: 'GET' });
    check('GET → 405', r.code === 405);
    reset();
    r = await post({ token: null });
    check('no token → 401, nothing read', r.code === 401 && calls.length === 0, r);
    reset(); process.env.VITE_VISIT_FEEDBACK = '';
    r = await post();
    check('switched off → 403 off, nothing read or sent', r.code === 403 && r.json.error === 'off' && calls.length === 0 && !visitFeedbackOn(), r);
    reset(); admin = false;
    r = await post();
    check('signed in but not admin → 403, question not read', r.code === 403 && called('patient_inquiries').length === 0, r);
    reset();
    r = await post({ body: { inquiryId: 'x; drop table' } });
    check('bad id → 400', r.code === 400 && called('patient_inquiries').length === 0, r);
    reset(); row = null;
    r = await post();
    check('unknown question → 404', r.code === 404 && !sentMail(), r);
    reset(); row = { ...baseRow(), provider_id: null };
    r = await post();
    check('no clinic → 409 no_clinic', r.code === 409 && r.json.error === 'no_clinic' && !sentMail(), r);
    reset(); row = { ...baseRow(), appointment_on: null };
    r = await post();
    check('no appointment date → 409 no_date', r.code === 409 && r.json.error === 'no_date' && !sentMail(), r);
    reset(); row = { ...baseRow(), appointment_on: dayOffset(1) };
    r = await post();
    check('visit tomorrow → 409 not_yet, nothing sent', r.code === 409 && r.json.error === 'not_yet' && !sentMail(), r);
    reset(); row = { ...baseRow(), visit_outcome: 'no_show', visit_outcome_on: dayOffset(-1) };
    r = await post();
    check('marked no-show for the saved date → 409 no_show, nothing sent', r.code === 409 && r.json.error === 'no_show' && !sentMail(), r);
    reset(); row = { ...baseRow(), visit_outcome: 'rescheduled', visit_outcome_on: dayOffset(-1) };
    r = await post();
    check('marked rescheduled for the saved date → 409 rescheduled, nothing sent', r.code === 409 && r.json.error === 'rescheduled' && !sentMail(), r);
    check('the question’s mark date is read', called('patient_inquiries').every((c) => /visit_outcome_on/.test(c.url)));
    reset(); row = { ...baseRow(), contact: '+52 664 123 4567', contact_kind: 'phone' }; account = { email: 'account@example.com', email_confirmed_at: null };
    r = await post();
    check('phone only and unconfirmed account → 422 no_email', r.code === 422 && r.json.error === 'no_email' && !sentMail(), r);
    reset(); sendStatus = 500;
    r = await post();
    check('GoHighLevel refuses → 502 send_failed', r.code === 502 && r.json.error === 'send_failed', r);
    // Saved before 0026, or the account was deleted since (on delete set null): the form (0074) opens only for i.user_id = auth.uid().
    reset(); row = { ...baseRow(), user_id: null };
    r = await post();
    check('no account on the question → 409 no_account, nothing sent, no account lookup', r.code === 409 && r.json.error === 'no_account' && !sentMail() && called('/auth/v1/admin/users/').length === 0, r);

    console.log('handler: sends');
    reset(); row = { ...baseRow(), appointment_on: TODAY };
    r = await post();
    check('visit today (clinic clock) → sent', r.code === 200 && !!sentMail(), r);
    // 0080 keeps the old mark when the date moves: Dec 1 marked no-show, then Dec 10 saved and the patient went.
    reset(); row = { ...baseRow(), visit_outcome: 'no_show', visit_outcome_on: dayOffset(-10) };
    r = await post();
    check('no-show left from an earlier date, new date passed → sent', r.code === 200 && !!sentMail(), r);
    reset(); row = { ...baseRow(), visit_outcome: 'rescheduled', visit_outcome_on: dayOffset(-10) };
    r = await post();
    check('rescheduled from an earlier date, new date passed → sent', r.code === 200 && !!sentMail(), r);
    reset(); row = { ...baseRow(), visit_outcome: 'attended' };
    r = await post();
    let m = sentMail();
    check('happy path (es) → 200 with masked address', r.code === 200 && r.json.sentTo === 'ac•••@example.com', r);
    check('to the confirmed account e-mail, not the typed one', m?.to === 'account@example.com', m?.to);
    check('Spanish subject names no clinic', m?.subject === '¿Cómo te fue en tu cita?', m?.subject);
    const link = `https://medsociety.one/providers/${PROVIDER}?visit=${ID}&amp;lng=es`;
    check('button opens the clinic page with ?visit= and lng=es', Boolean(m?.html.includes(`href="${link}"`)), m?.html.match(/href="[^"]*providers[^"]*"/)?.[0]);
    check('body names the clinic and the visit day', Boolean(m?.html.includes('Clínica Dental Río') && m.html.includes(new Intl.DateTimeFormat('es-MX', { day: 'numeric', timeZone: 'UTC' }).format(new Date(`${dayOffset(-1)}T12:00:00Z`)))), m?.html.slice(0, 200));
    check('patient name escaped', Boolean(m?.html.includes('&lt;b&gt;Ana&lt;/b&gt;') && !m.html.includes('<b>Ana')), m?.html.match(/Hola[^<]*/)?.[0]);
    check('the patient’s question never appears', Boolean(m && !m.html.includes('MEDICAL QUESTION')));
    check('the question text is not even read', called('patient_inquiries').every((c) => !/message/.test(c.url)));
    check('no English in the Spanish e-mail', Boolean(m && !/How did|Your visit|Tell us/.test(m.html)));

    reset(); row = { ...baseRow(), language: 'en' };
    r = await post();
    m = sentMail();
    check('English: subject, button and lng=en', r.code === 200 && m?.subject === 'How did your visit go?' && m.html.includes('Tell us how it went') && m.html.includes('&amp;lng=en"') && !/Cómo te fue|Contar/.test(m.html), m?.subject);

    console.log('the link and the Admin button');
    const l = askLink('https://medsociety.one/', PROVIDER, ID, 'es');
    const u = new URL(l);
    check('link: the page reads the question id from ?visit=', isQuestionId(u.searchParams.get('visit')) && u.searchParams.get('lng') === 'es', l);
    check('link: sign-in sends the patient back to the form', isFeedbackPath(u.pathname + u.search));
    check('link: analytics drops visit= and keeps nothing that ties patient to clinic', !scrubAddress(l).includes(ID), scrubAddress(l));
    const es = renderAsk({ patientName: 'Sam', clinic: 'C', day: '2027-01-06', link: l, language: 'es' });
    check('date written as a calendar day in Spanish', es.html.includes('miércoles, 6 de enero de 2027'));
    // Noon UTC is the same calendar day in Tijuana and Denver.
    const at = (day: string, hhmm = '12:00') => Date.parse(`${day}T${hhmm}:00Z`);
    const q = { provider_id: PROVIDER, appointment_on: '2027-01-06', visit_outcome: null as string | null, visit_outcome_on: null as string | null };
    check('button: shown on the visit day and after', canAskFeedback(q, at('2027-01-06', '20:00')) && canAskFeedback(q, at('2027-01-09')));
    check('button: hidden before the visit, with no date, no clinic', !canAskFeedback(q, at('2027-01-05')) && !canAskFeedback({ ...q, appointment_on: null }, at('2027-01-09')) && !canAskFeedback({ ...q, provider_id: null }, at('2027-01-09')));
    check('button: hidden for a no-show or "rescheduled" marked for the saved date', !canAskFeedback({ ...q, visit_outcome: 'no_show', visit_outcome_on: '2027-01-06' }, at('2027-01-09')) && !canAskFeedback({ ...q, visit_outcome: 'rescheduled', visit_outcome_on: '2027-01-06' }, at('2027-01-09')));
    check('button: shown when the no-show or "rescheduled" mark is about an earlier date', canAskFeedback({ ...q, visit_outcome: 'no_show', visit_outcome_on: '2026-12-01' }, at('2027-01-09')) && canAskFeedback({ ...q, visit_outcome: 'rescheduled', visit_outcome_on: '2026-12-01' }, at('2027-01-09')));
    check('button: an "attended" mark does not hide it', canAskFeedback({ ...q, visit_outcome: 'attended', visit_outcome_on: '2027-01-06' }, at('2027-01-09')));
    // 07:30 UTC on Jan 6 is 00:30 Jan 6 in Denver but 23:30 Jan 5 in Tijuana: the server says not_yet for a Tijuana clinic.
    const edge = at('2027-01-06', '07:30');
    check('button: hidden in the hour Denver is a day ahead of Tijuana (server would say not_yet)', clinicToday('sandiego-tijuana', new Date(edge)) === '2027-01-05' && !canAskFeedback(q, edge), askToday(edge));
    let clockOk = true;
    for (let t = at('2026-12-31', '00:00'); t < at('2027-07-02', '00:00'); t += 15 * 60_000) {
        const a = askToday(t);
        if (a !== clinicToday('sandiego-tijuana', new Date(t)) || a > clinicToday('elpaso-juarez', new Date(t)) || a !== clinicToday(null, new Date(t))) { clockOk = false; break; }
    }
    check('button clock = server clock for Tijuana and unknown regions, never ahead of El Paso (every 15 min, winter and summer)', clockOk);
    const marks = [null, 'attended', 'no_show', 'rescheduled'];
    const days = [null, '2027-01-06', '2026-12-01'];
    check('Admin and server agree on which marks block', marks.every((o) => days.every((on) => days.every((ap) => visitMissedApi(o, on, ap) === visitMissed(o, on, ap)))));
    const codes = ['off', 'no_date', 'not_yet', 'no_show', 'rescheduled', 'no_clinic', 'no_account', 'no_email', 'admins_only', 'not_signed_in', 'not_found', 'not_configured', 'send_failed'];
    check('every refusal the server gives has words for the admin', codes.every((c) => ASK_ERRORS[c]), codes.filter((c) => !ASK_ERRORS[c]));

    console.log(failures ? `\n${failures} check(s) failed` : '\nall passing');
    process.exit(failures ? 1 : 0);
}
void main();
