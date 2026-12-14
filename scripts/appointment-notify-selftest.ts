/**
 * Checks for api/appointment-notify.ts: the e-mail that tells a patient the
 * appointment the team saved. Runs the real handler (the entry point Vercel
 * calls) with `fetch` stubbed, so nothing reaches Supabase, Resend or the
 * network.
 *
 *   npx tsx scripts/appointment-notify-selftest.ts
 */
import handler, { formatDay, formatTime, maskEmail, recipientFor, renderAppointmentEmail } from '../api/appointment-notify';

const ENV = {
    VITE_SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-key',
    VITE_SUPABASE_ANON_KEY: 'anon-key',
    RESEND_API_KEY: 'resend-key',
    LEAD_NOTIFY_FROM: 'MedSociety <hi@example.com>',
    LEAD_NOTIFY_TO: 'team@example.com, other@example.com',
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
let resendStatus = 200;
const tijuanaClinic = () => ({ address: 'Blvd. Agua Caliente 123, Tijuana, B.C.', region: 'sandiego-tijuana' as string | null });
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
    if (url.includes('api.resend.com')) return new Response('{}', { status: resendStatus });
    throw new Error(`unexpected fetch ${url}`);
}) as typeof fetch;

const reset = () => { calls = []; admin = true; row = baseRow(); account = { email: 'account@example.com', email_confirmed_at: '2026-10-01T00:00:00Z' }; resendStatus = 200; provider = tijuanaClinic(); };
const called = (needle: string) => calls.filter((c) => c.url.includes(needle));
const sentMail = () => {
    const c = called('api.resend.com')[0];
    return c ? (JSON.parse(String(c.init?.body)) as { to: string[]; subject: string; html: string; text: string; reply_to?: string }) : null;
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
    check('recipient: the e-mail they gave first', recipientFor('email', 'a@x.com', 'b@x.com') === 'a@x.com');
    check('recipient: phone contact falls back to account', recipientFor('phone', '+52 664 123 4567', 'b@x.com') === 'b@x.com');
    check('recipient: none when neither is an e-mail', recipientFor('phone', '+52 664', null) === null);
    check('mask keeps the domain only', maskEmail('patient@example.com') === 'pa•••@example.com');
    const noTime = renderAppointmentEmail({ patientName: 'Sam', clinic: 'C', providerId: null, address: null, day: '2027-02-01', time: null, note: null, language: 'en' });
    check('no time, no address, no note: those lines are left out', !/Address|Note|local time/.test(noTime.text) && /Monday, February 1, 2027/.test(noTime.text), noTime.text);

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
    check('happy path (es) → 200 with masked address', r.code === 200 && r.json.sentTo === 'an•••@example.com', r);
    check('sent to the e-mail the patient gave, replies to the team', m?.to[0] === 'ana@example.com' && m?.reply_to === 'team@example.com', m && { to: m.to, reply_to: m.reply_to });
    check('Spanish subject names clinic and date', m?.subject === 'Tu cita en Clínica Dental Río: miércoles, 6 de enero de 2027', m?.subject);
    check('Spanish body: 24-hour time, address, map link, note', Boolean(m && /10:30 h/.test(m.text) && /Blvd\. Agua Caliente 123/.test(m.text) && /google\.com\/maps\/search\/\?api=1&query=Blvd\.%20Agua/.test(m.text) && /radiografías/.test(m.text)), m?.text);
    check('profile link uses providers.id', Boolean(m?.html.includes(`https://medsociety.one/providers/${PROVIDER}`)));
    check('patient name and note are escaped in HTML', Boolean(m && m.html.includes('Ana &lt;b&gt;López&lt;/b&gt;') && !m.html.includes('<b>López') && m.html.includes('&amp; radiografías')));
    check('no English in the Spanish e-mail', Boolean(m && !/appointment|Clinic|Address/.test(m.text)), m?.text);
    check('account e-mail not looked up when they gave one', called('/auth/v1/admin/users/').length === 0);

    check('Tijuana clinic: the time is named as Tijuana / San Diego time', Boolean(m && /\(hora de Tijuana \/ San Diego\)/.test(m.text) && /hora de Tijuana \/ San Diego/.test(m.html)), m?.text);
    check('provider region is read from the database', called('/rest/v1/providers?select=address,region&').length === 1, called('/rest/v1/providers').map((c) => c.url));

    reset(); row = { ...baseRow(), provider_name: 'Clínica Juárez' }; provider = { address: 'Av. Tecnológico 1770, Cd. Juárez, Chih.', region: 'elpaso-juarez' };
    r = await post();
    m = sentMail();
    check('Juárez clinic (es): time is named as Ciudad Juárez / El Paso time, never Tijuana', r.code === 200 && Boolean(m && /\(hora de Ciudad Juárez \/ El Paso\)/.test(m.text) && !/Tijuana/.test(m.text) && !/Tijuana/.test(m.html)), m?.text);

    reset(); row = { ...baseRow(), language: 'en' }; provider = { address: '1700 N Stanton St, El Paso, TX', region: 'elpaso-juarez' };
    r = await post();
    m = sentMail();
    check('El Paso clinic (en): time is named as Ciudad Juárez / El Paso time', r.code === 200 && Boolean(m && /local time \(Ciudad Juárez \/ El Paso\)/.test(m.text) && !/Tijuana/.test(m.text)), m?.text);

    reset(); provider = { address: 'Calle 5 #12', region: null };
    r = await post();
    m = sentMail();
    check('unknown region: "the clinic\'s time" with no city', r.code === 200 && Boolean(m && /La hora es la de la clínica\./.test(m.text) && !/Tijuana|Juárez|El Paso/.test(m.text)), m?.text);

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

    reset(); resendStatus = 500;
    r = await post();
    check('Resend refuses → 502 send_failed (admin is told, not "sent")', r.code === 502 && r.json.error === 'send_failed', r);

    reset(); delete process.env.RESEND_API_KEY;
    r = await post();
    check('Resend not configured → 500 not_configured, before any read', r.code === 500 && r.json.error === 'not_configured' && calls.length === 0, r);
    process.env.RESEND_API_KEY = ENV.RESEND_API_KEY;

    console.error = realError;
    console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
    process.exit(failures ? 1 : 0);
}

void main();
