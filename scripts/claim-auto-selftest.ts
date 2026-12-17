/**
 * Checks for claim auto-approval (ADR 0024): the rules in shared/claimRules.ts,
 * the approval e-mail, and the auto-approve step of api/claim-notify.ts with
 * `fetch` stubbed, so nothing reaches Supabase or GHL. No network.
 *
 * The database side (0081: facts, record, cap, undo) is exercised by
 * supabase/tests/claim-auto/run.sh in a throwaway Postgres.
 *
 *   npx tsx scripts/claim-auto-selftest.ts
 */
import {
    CLAIM_RULE_VERSION, autoMode, dailyCap, domainMatches, emailDomain, evaluateClaim, nameMatches, nameTokens, websiteHost,
    type ClaimFacts,
} from '../shared/claimRules';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

// Synthetic people only.
const strong = (): ClaimFacts => ({
    claim: {
        id: 'c-1', status: 'pending', role: 'doctor', legalName: 'María Fernanda Ejemplo Prueba', cedula: '1234567', npi: null,
        submittedAt: '2026-12-17T10:00:00Z', documents: ['government_id', 'cedula'], previouslyUndone: false,
    },
    account: { email: 'contacto@clinicaejemplo.mx', emailConfirmed: true, createdAt: '2026-12-17T09:50:00Z' },
    listing: { id: 'p-1', status: 'live', country: 'MX', email: 'citas@clinicaejemplo.mx', website: 'https://www.clinicaejemplo.mx/doctores', emailShared: 1, websiteShared: 1 },
    registry: {
        doctorsLinked: 1,
        doctorName: { display: 'Dra. María Ejemplo', given: null, surname1: null, surname2: null },
        cedulasOnFile: ['1234567'], cedulaBelongsToOther: false,
    },
    context: { listingOwners: 0, rivalOpenClaims: 0, claimantOpenClaims: 0, claimantRejectedClaims: 0 },
});
type Patch = { [K in keyof ClaimFacts]?: Partial<ClaimFacts[K]> };
const facts = (p: Patch = {}): ClaimFacts => {
    const b = strong();
    return {
        claim: { ...b.claim, ...p.claim }, account: { ...b.account, ...p.account }, listing: { ...b.listing, ...p.listing },
        registry: { ...b.registry, ...p.registry }, context: { ...b.context, ...p.context },
    };
};
const held = (label: string, p: Patch, rule: string) => {
    const v = evaluateClaim(facts(p));
    check(`hold: ${label}`, v.decision === 'hold' && !v.passed.includes(rule), { decision: v.decision, reasons: v.reasons });
};

// ── Helpers ─────────────────────────────────────────────────────────────────
console.log('helpers');
check('mode: unset is off', autoMode(undefined) === 'off' && autoMode('') === 'off' && autoMode('yes') === 'off');
check('mode: shadow and on', autoMode(' Shadow ') === 'shadow' && autoMode('ON') === 'on');
check('cap: default 10, bounds respected', dailyCap(undefined) === 10 && dailyCap('0') === 0 && dailyCap('25') === 25 && dailyCap('-1') === 10 && dailyCap('999') === 10 && dailyCap('x') === 10);
check('host: scheme, www and path stripped', websiteHost('https://www.Clinica.MX/a?b') === 'clinica.mx');
check('host: no scheme', websiteHost('clinica.mx/contacto') === 'clinica.mx');
check('host: junk is null', websiteHost('not a url') === null && websiteHost('') === null && websiteHost(null) === null);
check('email domain', emailDomain('A@Clinica.MX') === 'clinica.mx' && emailDomain('nope') === null);
check('domain: subdomain website counts', domainMatches('dr@clinica.mx', 'https://citas.clinica.mx').ok);
check('domain: free mail never counts', !domainMatches('dr@gmail.com', 'https://gmail.com').ok);
check('domain: platform page never counts', !domainMatches('dr@doctoralia.com.mx', 'https://www.doctoralia.com.mx/dr-x').ok && !domainMatches('a@x.wixsite.com', 'https://x.wixsite.com').ok);
check('domain: look-alike does not count', !domainMatches('dr@clinica.mx', 'https://otraclinica.mx').ok && !domainMatches('dr@mx', 'https://clinica.mx').ok);
check('name tokens: accents, titles, particles', JSON.stringify(nameTokens('Dra. María de la Luz Peña')) === '["maria","luz","pena"]', nameTokens('Dra. María de la Luz Peña'));
check('name: legal name may be longer', nameMatches('María Fernanda Ejemplo Prueba', { display: 'Dra. María Ejemplo', given: null, surname1: null, surname2: null }).ok);
check('name: word order free', nameMatches('Ejemplo Prueba María', { display: 'María Ejemplo', given: null, surname1: null, surname2: null }).ok);
check('name: a missing word fails', !nameMatches('María Prueba', { display: 'María Ejemplo', given: null, surname1: null, surname2: null }).ok);
check('name: one-word registry name fails', !nameMatches('Ejemplo', { display: 'Dr. Ejemplo', given: null, surname1: null, surname2: null }).ok);
check('name: structured parts win over display', nameMatches('Juan Ejemplo Ruiz', { display: 'Dr. Juanito', given: 'Juan', surname1: 'Ejemplo', surname2: null }).ok);

// ── The rule ────────────────────────────────────────────────────────────────
console.log('rules');
const ok = evaluateClaim(strong());
check('strong claim (website domain) is approved', ok.decision === 'approve' && ok.reasons.length === 0, ok.reasons);
check('records the rule version', ok.ruleVersion === CLAIM_RULE_VERSION);
check('every rule is listed as passed', ['pending', 'doctor', 'mexico', 'registry', 'cedula', 'name', 'channel', 'documents', 'clean'].every((r) => ok.passed.includes(r)), ok.passed);
check('evidence names the channel', ok.evidence.channel === 'website_domain' && ok.evidence.emailDomain === 'clinicaejemplo.mx');
check('evidence carries no cédula, e-mail address or name', !JSON.stringify(ok.evidence).match(/1234567|contacto@|citas@|maría|ejemplo prueba/i), ok.evidence);
const exact = evaluateClaim(facts({ account: { email: 'Doc.Ejemplo@gmail.com' }, listing: { email: 'doc.ejemplo@gmail.com ', website: null } }));
check('exact listing e-mail match approves, even on free mail', exact.decision === 'approve' && exact.evidence.channel === 'listing_email', exact.reasons);

held('owner role', { claim: { role: 'owner' } }, 'doctor');
held('staff role', { claim: { role: 'manager' } }, 'doctor');
held('US listing', { listing: { country: 'US' } }, 'mexico');
held('not linked to a registry doctor', { registry: { doctorsLinked: 0, doctorName: null, cedulasOnFile: [] } }, 'registry');
held('linked to two registry doctors', { registry: { doctorsLinked: 2 } }, 'registry');
held('cédula not on file', { claim: { cedula: '7654321' } }, 'cedula');
held('cédula also on another doctor', { registry: { cedulaBelongsToOther: true } }, 'cedula');
held('no cédula', { claim: { cedula: null } }, 'cedula');
held('name does not match', { claim: { legalName: 'Pedro Otro Nombre' } }, 'name');
held('free-mail account, listing has only a website', { account: { email: 'maria@gmail.com' } }, 'channel');
held('e-mail not confirmed', { account: { emailConfirmed: false } }, 'channel');
held('listing e-mail shared by many listings (agency inbox)', { account: { email: 'agencia@gmail.com' }, listing: { email: 'agencia@gmail.com', website: null, emailShared: 12 } }, 'channel');
held('website shared by many listings (hospital domain)', { listing: { websiteShared: 40 } }, 'channel');
held('no ID document', { claim: { documents: ['cedula'] } }, 'documents');
held('listing already owned', { context: { listingOwners: 1 } }, 'clean');
held('rival claim', { context: { rivalOpenClaims: 1 } }, 'clean');
held('account has other open claims', { context: { claimantOpenClaims: 2 } }, 'clean');
held('account had a rejection', { context: { claimantRejectedClaims: 1 } }, 'clean');
held('undone before', { claim: { previouslyUndone: true } }, 'clean');
held('claim not pending', { claim: { status: 'needs_info' } }, 'pending');
held('listing not live', { listing: { status: 'hidden' } }, 'pending');
const many = evaluateClaim(facts({ claim: { role: 'owner' }, listing: { country: 'US' }, context: { listingOwners: 1 } }));
check('several failures give one reason each', many.reasons.length >= 3, many.reasons);
const young = evaluateClaim(facts({ account: { createdAt: new Date().toISOString() } }));
check('a brand-new account is not held for its age alone (accepted risk, ADR 0024)', young.decision === 'approve');

// ── E-mail and the API step ─────────────────────────────────────────────────
async function apiChecks() {
    process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
    process.env.GHL_PIT_MEDSOCIETY = 'pit';
    process.env.CLAIM_NOTIFY_TO = 'team@example.com';
    process.env.CRON_SECRET = 'cron-secret';
    process.env.PUBLIC_SITE_URL = 'https://medsociety.one';
    delete process.env.CLAIM_AUTO_APPROVE;
    const api = await import('../api/claim-notify');

    console.log('approval e-mail');
    const base = {
        id: 'e-1', kind: 'claimant_approved' as const, claim_id: 'c-1', attempts: 1, claimant_email: 'contacto@clinicaejemplo.mx',
        legal_name: 'María Ejemplo', claimant_role: 'doctor', review_note: null,
        provider_id: 'p-1', provider_name: 'Consultorio Dra. Ejemplo', provider_city: 'Tijuana', provider_country: 'MX',
    };
    const mx = api.renderEmail(base, 'https://medsociety.one');
    check('subject congratulates, Spanish first', mx.subject.startsWith('¡Felicidades!') && mx.subject.includes('Congratulations'), mx.subject);
    check('Spanish block before English', mx.html.indexOf('Tus primeros pasos') < mx.html.indexOf('Your first steps') && mx.html.indexOf('Tus primeros pasos') > 0);
    check('links to the listing and the dashboard', mx.html.includes('https://medsociety.one/providers/p-1') && mx.html.includes('href="https://medsociety.one/dashboard"'));
    check('first steps: photos, hours/services, plans', ['?tab=photos', '?tab=profile', '?tab=plan'].every((t) => mx.html.includes(`https://medsociety.one/dashboard${t}`)));
    check('both languages name all four steps', ['Sube fotos', 'Pon tus horarios', 'Agrega tus servicios', 'Conoce los planes', 'Add photos', 'Set your hours', 'List your services', 'Look at the plans'].every((t) => mx.html.includes(t)));
    check('says what to do if not requested', mx.html.includes('No hiciste esta solicitud') && mx.html.includes('Did not request this'));
    check('greets by name', mx.html.includes('Hola María Ejemplo:') && mx.html.includes('Hi María Ejemplo,'));
    check('no e-mail address, cédula or document in the body', !/contacto@|1234567|government_id|INE|claim-documents/.test(mx.html));
    const us = api.renderEmail({ ...base, provider_country: 'US' }, 'https://medsociety.one');
    check('US listing: English first', us.subject.startsWith('Congratulations') && us.html.indexOf('Your first steps') < us.html.indexOf('Tus primeros pasos'));
    const hostile = api.renderEmail({ ...base, provider_name: '<script>x</script>', legal_name: '<img src=x>' }, 'https://medsociety.one');
    check('listing and claimant names are escaped', !hostile.html.includes('<script>') && !hostile.html.includes('<img src=x') && hostile.html.includes('&lt;script&gt;'));
    const team = api.renderEmail({ ...base, kind: 'team_auto_approved' }, 'https://medsociety.one');
    check('team notice: says it was automatic and links to the queue', team.subject.startsWith('Claim auto-approved') && team.html.includes('/admin?tab=claims') && team.html.includes('ADR 0024'));

    console.log('daily pending reminder');
    const digest = api.renderPendingDigest({ needs_info: 2, pending: [
        { claim_id: 'c-1', provider_name: 'Dr. <b>Uno</b>', city: 'Juárez', country: 'MX', legal_name: 'Uno Ejemplo', claimant_role: 'doctor', submitted_at: null, waiting_days: 4, rules: 'hold' },
        { claim_id: 'c-2', provider_name: 'Dra. Dos', city: 'Tijuana', country: 'MX', legal_name: null, claimant_role: 'doctor', submitted_at: null, waiting_days: 0, rules: null },
    ] }, 'https://medsociety.one');
    check('reminder: subject counts claims and the oldest wait', digest.subject === 'MedSociety: 2 claims waiting for review (oldest 4 days)', digest.subject);
    check('reminder: one line per claim, with wait and rule verdict', digest.html.includes('waiting 4 days · rules: held') && digest.html.includes('waiting since today'));
    check('reminder: mentions claims waiting on the claimant', digest.html.includes('Also 2 waiting on the claimant'));
    check('reminder: links to the queue, escapes names', digest.html.includes('/admin?tab=claims') && !digest.html.includes('<b>Uno</b>'));

    // ── Stubbed network ─────────────────────────────────────────────────────
    console.log('auto-approve step');
    const calls: { url: string; body: Record<string, unknown> | null }[] = [];
    let candidates: { claim_id: string; submitted_at: string }[] = [];
    const factsById: Record<string, ClaimFacts | 'boom'> = {};
    let recordStatus = 'approved';
    let queue: unknown[] = [];
    let pendingDigest: unknown = { needs_info: 0, pending: [] };
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
        calls.push({ url, body });
        const reply = (status: number, json: unknown) => new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
        if (url.endsWith('/rpc/claim_auto_candidates')) return reply(200, candidates);
        if (url.endsWith('/rpc/claim_auto_facts')) {
            const f = factsById[String(body?.p_claim)];
            return f === 'boom' ? reply(500, { message: 'db down' }) : reply(200, f ?? null);
        }
        if (url.endsWith('/rpc/claim_pending_digest')) return reply(200, pendingDigest);
        if (url.endsWith('/rpc/claim_auto_record')) return reply(200, { status: body?.p_decision === 'approve' ? recordStatus : 'recorded' });
        if (url.endsWith('/rpc/claim_emails_take')) { const q = queue; queue = []; return reply(200, q); }
        if (url.endsWith('/rpc/claim_emails_done')) return new Response(null, { status: 204 });
        if (url.endsWith('/rpc/doctor_request_emails_take')) return reply(200, []);
        if (url.endsWith('/contacts/upsert')) return reply(200, { contact: { id: `ct-${String(body?.email)}` } });
        if (url.endsWith('/conversations/messages')) return reply(200, { messageId: 'm-1' });
        return reply(404, {});
    }) as typeof fetch;
    const rpcCalls = (fn: string) => calls.filter((c) => c.url.endsWith(`/rpc/${fn}`));

    const off = await api.autoApprove(api.config());
    check('off (the default): no database call at all', off.mode === 'off' && calls.length === 0, { off, calls: calls.length });

    candidates = [{ claim_id: 'c-1', submitted_at: '2026-12-17T10:00:00Z' }, { claim_id: 'c-2', submitted_at: '2026-12-17T11:00:00Z' }, { claim_id: 'c-3', submitted_at: '2026-12-17T12:00:00Z' }];
    factsById['c-1'] = strong();
    factsById['c-2'] = facts({ claim: { id: 'c-2', role: 'owner' } });
    factsById['c-3'] = 'boom';
    process.env.CLAIM_AUTO_APPROVE = 'shadow';
    const sh = await api.autoApprove(api.config());
    check('shadow: asks for candidates in shadow mode', rpcCalls('claim_auto_candidates')[0]?.body?.p_mode === 'shadow');
    check('shadow: records every verdict in shadow mode', rpcCalls('claim_auto_record').length === 2 && rpcCalls('claim_auto_record').every((c) => c.body?.p_mode === 'shadow'));
    check('shadow: a broken claim is counted, not thrown', sh.errors === 1 && sh.evaluated === 2, sh);
    const rec1 = rpcCalls('claim_auto_record').find((c) => c.body?.p_claim === 'c-1')?.body;
    check('record carries version, decision, evidence, submission time and cap', rec1?.p_rule_version === CLAIM_RULE_VERSION && rec1?.p_decision === 'approve'
        && rec1?.p_submitted_at === '2026-12-17T10:00:00Z' && rec1?.p_cap === 10 && (rec1?.p_evidence as { channel?: string })?.channel === 'website_domain', rec1);
    check('held claim records its reasons', ((rpcCalls('claim_auto_record').find((c) => c.body?.p_claim === 'c-2')?.body?.p_reasons as string[]) ?? []).some((r) => r.includes('not the doctor')));

    calls.length = 0;
    process.env.CLAIM_AUTO_APPROVE = 'on';
    process.env.CLAIM_AUTO_DAILY_CAP = '3';
    candidates = [{ claim_id: 'c-1', submitted_at: '2026-12-17T10:00:00Z' }];
    const on = await api.autoApprove(api.config());
    check('on: approval counted, cap passed through', on.approved === 1 && rpcCalls('claim_auto_record')[0]?.body?.p_cap === 3, on);
    calls.length = 0;
    recordStatus = 'not_applied';
    const capped = await api.autoApprove(api.config());
    check('on: a cap or race refusal is counted as not applied', capped.notApplied === 1 && capped.approved === 0, capped);

    // job=pending: nothing waiting sends nothing; something waiting goes to the team.
    calls.length = 0;
    let pcode = 0; let pout: Record<string, unknown> | null = null;
    const pres = { setHeader: () => undefined, status(c: number) { pcode = c; return pres; }, json(b: unknown) { pout = b as Record<string, unknown>; } };
    await api.default({ method: 'GET', headers: { authorization: 'Bearer cron-secret' }, query: { job: 'pending' } } as never, pres as never);
    check('pending job: nothing waiting, nothing sent', pcode === 200 && pout?.sent === 0 && !calls.some((c) => c.url.endsWith('/conversations/messages')), pout);
    pendingDigest = { needs_info: 0, pending: [{ claim_id: 'c-1', provider_name: 'Dr. Uno', city: 'Juárez', country: 'MX', legal_name: 'Uno', claimant_role: 'doctor', submitted_at: null, waiting_days: 1, rules: null }] };
    calls.length = 0;
    await api.default({ method: 'GET', headers: { authorization: 'Bearer cron-secret' }, query: { job: 'pending' } } as never, pres as never);
    check('pending job: sent to the team only', pcode === 200 && pout?.sent === 1
        && JSON.stringify(calls.filter((c) => c.url.endsWith('/contacts/upsert')).map((c) => c.body?.email)) === '["team@example.com"]', pout);
    check('pending job: does not judge or drain', !calls.some((c) => /claim_auto_|claim_emails_take/.test(c.url)));
    await api.default({ method: 'GET', headers: {}, query: { job: 'pending' } } as never, pres as never);
    check('pending job: cron secret required', pcode === 401);
    process.env.CLAIM_NOTIFY_TO = '';
    await api.default({ method: 'GET', headers: { authorization: 'Bearer cron-secret' }, query: { job: 'pending' } } as never, pres as never);
    check('pending job: no team address is an error, not silence', pcode === 500, pout);
    process.env.CLAIM_NOTIFY_TO = 'team@example.com';

    // The whole handler: judge first, then send what got queued.
    calls.length = 0;
    recordStatus = 'approved';
    queue = [{ ...base, id: 'e-9' }, { ...base, id: 'e-10', kind: 'team_auto_approved' }];
    let code = 0; let out: Record<string, unknown> | null = null;
    const res = { setHeader: () => undefined, status(c: number) { code = c; return res; }, json(b: unknown) { out = b as Record<string, unknown>; } };
    await api.default({ method: 'GET', headers: { authorization: 'Bearer cron-secret' }, query: { job: 'drain' } } as never, res as never);
    const firstRecord = calls.findIndex((c) => c.url.endsWith('/rpc/claim_auto_record'));
    const firstTake = calls.findIndex((c) => c.url.endsWith('/rpc/claim_emails_take'));
    check('handler: judges before draining', code === 200 && firstRecord >= 0 && firstRecord < firstTake, { code, firstRecord, firstTake });
    check('handler: reports the auto outcome', (out?.auto as { approved?: number })?.approved === 1, out);
    const sentTo = calls.filter((c) => c.url.endsWith('/contacts/upsert')).map((c) => c.body?.email);
    check('handler: approval to the claimant, notice to the team', sentTo.includes('contacto@clinicaejemplo.mx') && sentTo.includes('team@example.com'), sentTo);

    // 0081 not applied: the auto step fails, e-mails still go.
    calls.length = 0;
    candidates = [];
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
        if (url.endsWith('/rpc/claim_auto_candidates')) return new Response('{"message":"function not found"}', { status: 404 });
        if (url.endsWith('/rpc/claim_emails_take') || url.endsWith('/rpc/doctor_request_emails_take')) return new Response('[]', { status: 200 });
        return new Response('{}', { status: 404 });
    }) as typeof fetch;
    await api.default({ method: 'GET', headers: { authorization: 'Bearer cron-secret' }, query: { job: 'drain' } } as never, res as never);
    check('handler: a missing 0081 does not stop the e-mails', code === 200 && (out?.auto as { error?: string })?.error === 'auto_failed' && calls.some((c) => c.url.endsWith('/rpc/claim_emails_take')), out);
}

apiChecks().then(() => {
    console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
    process.exit(failures ? 1 : 0);
}, (e) => { console.error(e); process.exit(1); });
