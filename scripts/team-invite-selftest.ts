/**
 * Checks for api/team-invite.ts: the invitation e-mail is in both languages,
 * Spanish first unless the clinic is in the US, whatever language the inviter
 * has the site in. Runs the real POST /api/team-invite handler with fetch
 * stubbed (Supabase RPC and GHL), so nothing touches the network and no real
 * key is needed.
 *
 *   npx tsx scripts/team-invite-selftest.ts
 */
process.env.VITE_SUPABASE_URL = 'https://sb.test';
process.env.VITE_SUPABASE_ANON_KEY = 'anon-test';
process.env.GHL_PIT_MEDSOCIETY = 'pit-test';
process.env.PUBLIC_SITE_URL = 'https://medsociety.one';

const { default: handler, renderInvite, renderLinkNotice } = await import('../api/team-invite');
type Row = Parameters<typeof renderInvite>[0];

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

const ROW: Row = {
    invite_id: 'i-1', token: 'tok123', email: 'doc@example.com', role: 'staff', kind: 'practitioner',
    provider_id: '00000000-0000-4000-8000-000000000002', provider_name: 'Dra. Ana López', clinic_name: 'Clínica Sol',
    country: 'MX', inviter_email: 'admin@example.com',
};

// ── Rendering ────────────────────────────────────────────────────────────────
const mx = renderInvite(ROW, 'https://medsociety.one/invite/tok123');
check('MX clinic: subject is Spanish, then English',
    mx.subject === 'Clínica Sol te invita a tu perfil en MedSociety · Clínica Sol invites you to your MedSociety profile', mx.subject);
check('MX clinic: Spanish section comes before the English one', mx.html.indexOf('lang="es"') >= 0 && mx.html.indexOf('lang="es"') < mx.html.indexOf('lang="en"'));
check('both languages carry the button', mx.html.includes('Aceptar invitación') && mx.html.includes('Accept invitation'));
check('both languages carry the 14-day expiry', mx.html.includes('vence en 14 días') && mx.html.includes('expires in 14 days'));
check('both languages name the inviter', mx.html.includes('Invitación enviada por admin@example.com') && mx.html.includes('Sent by admin@example.com'));
check('the link appears once per language', mx.html.split('https://medsociety.one/invite/tok123').length - 1 === 2);

const us = renderInvite({ ...ROW, country: 'US' }, 'https://medsociety.one/invite/tok123');
check('US clinic: English first', us.subject.startsWith('Clínica Sol invites you') && us.html.indexOf('lang="en"') < us.html.indexOf('lang="es"'), us.subject);

const team = renderInvite({ ...ROW, kind: 'team', role: 'owner' }, 'https://medsociety.one/invite/t');
check('team invite (owner): both languages say owner',
    team.html.includes('como propietario') && team.html.includes('as an owner') && team.subject.includes('Invitación para administrar') && team.subject.includes("You're invited to manage"), team.subject);

const hostile = renderInvite({ ...ROW, clinic_name: '<b>X</b>', provider_name: '<img src=x>' }, 'https://medsociety.one/invite/t');
check('names are escaped in both sections', !hostile.html.includes('<b>X</b>') && !hostile.html.includes('<img src=x>'));

const notice = renderLinkNotice({ name: 'Clínica Sol', city: 'Tijuana' }, 'Dra. Ana López', 'https://medsociety.one', 'es');
check('link notice still renders one language', notice.html.includes('lang="es"') && !notice.html.includes('lang="en"') && notice.subject === 'Clínica Sol quiere mostrarte en su perfil');

// ── The shared look (api/_mail.ts), like every other e-mail ─────────────────
const hidden = (html: string) => /<div style="display:none[^>]*>([^<]*)<\/div>/.exec(html)?.[1] ?? '';
check('invite: a whole document, marked with its first language', mx.html.startsWith('<!doctype html><html lang="es">') && us.html.startsWith('<!doctype html><html lang="en">'));
check('invite: preview line in both languages, in the e-mail\'s order',
    hidden(mx.html) === 'Acepta la invitación. El enlace vence en 14 días. · Accept the invitation. The link expires in 14 days.'
    && hidden(us.html).startsWith('Accept the invitation.'), hidden(mx.html));
check('invite: footer says why, in both languages, naming the clinic',
    mx.html.includes('Recibes esto porque alguien del equipo de Clínica Sol te invitó en MedSociety. Si no esperabas este correo, puedes ignorarlo. · You get this because someone on the Clínica Sol team invited you on MedSociety. If you weren\'t expecting this, you can ignore it.'));
// The paragraph read last before each button, in each language section.
const beforeButton = (html: string, lang: string) => {
    const part = html.split(`<div lang="${lang}">`)[1]?.split('<a href=')[0] ?? '';
    const ps = [...part.matchAll(/<p[^>]*>([^<]*)<\/p>/g)].map((m) => m[1]);
    return ps[ps.length - 1] ?? '';
};
const lastButton = (html: string) => html.lastIndexOf('invitation &rarr;') > html.lastIndexOf('invitación &rarr;') ? html.lastIndexOf('invitation &rarr;') : html.lastIndexOf('invitación &rarr;');
check('invite: the sign-in line is the last thing read before the button, in each language',
    beforeButton(mx.html, 'es').startsWith('Inicia sesión o crea tu cuenta') && beforeButton(mx.html, 'en').startsWith('Sign in or create your account')
    && beforeButton(us.html, 'en').startsWith('Sign in or create your account'),
    [beforeButton(mx.html, 'es'), beforeButton(mx.html, 'en')]);
check('invite: "you can ignore it" is in the footer, after every button, in both languages',
    mx.html.indexOf('Si no esperabas este correo, puedes ignorarlo.') > lastButton(mx.html)
    && mx.html.indexOf("If you weren't expecting this, you can ignore it.") > lastButton(mx.html)
    && mx.html.split('puedes ignorarlo').length === 2 && mx.html.split('you can ignore it').length === 2);
check('invite: the inviter is named in the body, before the sign-in line, in each language',
    mx.html.indexOf('Invitación enviada por admin@example.com') < mx.html.indexOf('Inicia sesión o crea tu cuenta')
    && mx.html.indexOf('Sent by admin@example.com') > mx.html.indexOf('<div lang="en">') && mx.html.indexOf('Sent by admin@example.com') < mx.html.indexOf('Sign in or create your account'));
check('invite: a clinic name is escaped in the preview and footer too', !hostile.html.includes('<b>X</b>') && hostile.html.includes('equipo de &lt;b&gt;X&lt;/b&gt;'));
const noticeEn = renderLinkNotice({ name: 'Clínica Sol', city: null }, 'Dra. Ana López', 'https://medsociety.one', 'en');
check('link notice: a whole document in its one language, with a preview and a reason',
    notice.html.startsWith('<!doctype html><html lang="es">') && hidden(notice.html) === 'Acéptalo o recházalo en tu panel.' && notice.html.includes('Recibes esto porque administras tu perfil en MedSociety.')
    && noticeEn.html.startsWith('<!doctype html><html lang="en">') && hidden(noticeEn.html) === 'Accept or decline it in your dashboard.' && noticeEn.html.includes('You get this because you manage your profile on MedSociety.')
    && !noticeEn.html.includes('Recibes esto'));
check('link notice: the button opens the dashboard in its language', notice.html.includes('https://medsociety.one/dashboard?lng=es') && noticeEn.html.includes('https://medsociety.one/dashboard?lng=en'));

// ── The handler, as the dashboard calls it ───────────────────────────────────
const sent: { subject: string; html: string }[] = [];
let rpcRow: Row = ROW;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url === 'https://sb.test/rest/v1/rpc/team_invite') return json(rpcRow);
    if (url.endsWith('/contacts/upsert')) return json({ contact: { id: 'c-1' } });
    if (url.endsWith('/conversations/messages')) {
        const body = JSON.parse(String(init?.body)) as { subject: string; html: string };
        sent.push(body);
        return json({ messageId: 'm-1' });
    }
    return json({ error: 'unexpected', url }, 500);
}) as typeof fetch;

async function post(body: Record<string, unknown>) {
    let status = 0, out: unknown = null;
    const res = {
        setHeader: () => res,
        status(code: number) { status = code; return res; },
        json(b: unknown) { out = b; },
    };
    const req = { method: 'POST', headers: { authorization: 'Bearer user-token' }, body };
    await handler(req as never, res as never);
    return { status, out: out as { ok?: boolean; emailed?: boolean; link?: string; error?: string } };
}

const CLINIC = '00000000-0000-4000-8000-000000000001';
for (const lang of ['en', 'es'] as const) {
    sent.length = 0;
    rpcRow = ROW;
    const r = await post({ clinicId: CLINIC, providerId: ROW.provider_id, email: 'doc@example.com', role: 'staff', lang });
    check(`handler, inviter on ${lang}: 200, e-mailed, link returned`, r.status === 200 && r.out.emailed === true && r.out.link === 'https://medsociety.one/invite/tok123', r);
    check(`handler, inviter on ${lang}: a MX clinic's invite is Spanish first, with English below`,
        sent.length === 1 && sent[0].subject.startsWith('Clínica Sol te invita') && sent[0].html.includes('Accept invitation')
        && sent[0].html.indexOf('lang="es"') < sent[0].html.indexOf('lang="en"'), sent[0]?.subject);
}
sent.length = 0;
rpcRow = { ...ROW, country: 'US' };
await post({ clinicId: CLINIC, providerId: ROW.provider_id, email: 'doc@example.com', role: 'staff', lang: 'es' });
check('handler, inviter on es: a US clinic\'s invite is English first', sent.length === 1 && sent[0].subject.startsWith('Clínica Sol invites you'), sent[0]?.subject);

const bad = await post({ clinicId: 'nope', email: 'doc@example.com', lang: 'en' });
check('handler: a bad clinic id is still refused before anything is sent', bad.status === 400 && bad.out.error === 'bad_request');

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
