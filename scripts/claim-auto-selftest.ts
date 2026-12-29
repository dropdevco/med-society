/**
 * Checks for claim auto-approval (ADR 0024): the rules in shared/claimRules.ts,
 * the approval e-mail, and the auto-approve step of api/claim-notify.ts with
 * `fetch` stubbed, so nothing reaches Supabase or GHL. No network.
 *
 * The database side (0081: facts, record, cap, undo, document retention) is exercised by
 * supabase/tests/claim-auto/run.sh in a throwaway Postgres.
 *
 *   npx tsx scripts/claim-auto-selftest.ts
 */
import {
    CLAIM_RULE_VERSION, DOC_RULE_VERSION, autoMode, checkDocuments, dailyCap, docReadMode, domainMatches, emailDomain, evaluateClaim, readyForDocuments,
    nameMatches, nameTokens, websiteHost,
    type ClaimFacts, type DocReading,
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
        submittedAt: '2026-12-17T10:00:00Z', documents: ['government_id', 'cedula'], previouslyUndone: false, personDecided: false,
    },
    account: { email: 'contacto@clinicaejemplo.mx', emailConfirmed: true, createdAt: '2026-12-17T09:50:00Z' },
    listing: { id: 'p-1', status: 'live', country: 'MX', email: 'citas@clinicaejemplo.mx', website: 'https://www.clinicaejemplo.mx/doctores', emailShared: 1, websiteShared: 1, domainShared: 1, contactDoubts: [] },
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
held('each doctor on their own subdomain of one hospital domain', { listing: { website: 'https://drjuan.clinicaejemplo.mx', websiteShared: 1, domainShared: 30 } }, 'channel');
held('website match, but a clinic has the listing and could have set it', { listing: { contactDoubts: ['linked_to_a_clinic'] } }, 'channel');
held('exact e-mail match, but a person has edited the listing', { account: { email: 'doc@gmail.com' }, listing: { email: 'doc@gmail.com', website: null, contactDoubts: ['edited_by_a_person'] } }, 'channel');
held('facts from an older 0081 without contact doubts', { listing: { contactDoubts: undefined as unknown as string[] } }, 'channel');
check('the team reads why in words', evaluateClaim(facts({ listing: { contactDoubts: ['linked_to_a_clinic'] } })).reasons.join() === 'Someone else may have set the listing\'s e-mail or website: the listing is, or was, a doctor at a clinic');
held('a person already rejected it or asked for more, then it was sent again', { claim: { personDecided: true } }, 'clean');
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

// ── Document check (CLAIM_DOC_READ) ─────────────────────────────────────────
console.log('document check');
const idDoc = (p: Partial<DocReading> = {}): DocReading => ({
    kind: 'government_id', status: 'read', documentType: 'ine', fullName: 'MARIA FERNANDA EJEMPLO PRUEBA', cedulaNumber: null,
    expired: false, original: true, signsOfEditing: false, ...p,
});
const cedDoc = (p: Partial<DocReading> = {}): DocReading => ({
    kind: 'cedula', status: 'read', documentType: 'cedula_profesional', fullName: 'María Fernanda Ejemplo Prueba', cedulaNumber: '1234567',
    expired: null, original: true, signsOfEditing: false, ...p,
});
check('doc mode: only "on" turns it on', docReadMode(undefined) === 'off' && docReadMode('yes') === 'off' && docReadMode(' ON ') === 'on');
const good = checkDocuments(strong(), [idDoc(), cedDoc()]);
check('docs: matching ID and cédula document pass', good.ok && good.reasons.length === 0, good);
const docHeld = (label: string, readings: DocReading[] | null, needle: RegExp) => {
    const r = checkDocuments(strong(), readings);
    check(`docs hold: ${label}`, !r.ok && r.reasons.some((x) => needle.test(x)), r.reasons);
};
docHeld('not read at all', null, /not read/);
docHeld('ID name is someone else', [idDoc({ fullName: 'JUAN OTRO PEREZ' }), cedDoc()], /photo ID does not match/);
docHeld('ID expired', [idDoc({ expired: true }), cedDoc()], /expired, edited or not an original/);
docHeld('ID edited', [idDoc({ signsOfEditing: true }), cedDoc()], /expired, edited/);
docHeld('ID is a screenshot', [idDoc({ original: false }), cedDoc()], /not an original/);
docHeld('ID unknown to the AI', [idDoc({ original: null }), cedDoc()], /not an original/);
docHeld('a cédula uploaded as the ID', [idDoc({ documentType: 'cedula_profesional' }), cedDoc()], /No readable photo ID/);
docHeld('ID unreadable', [idDoc({ status: 'unreadable' }), cedDoc()], /Could not read photo ID \(unreadable\)/);
docHeld('HEIC photo', [idDoc({ status: 'unsupported' }), cedDoc()], /unsupported/);
docHeld('cédula number differs', [idDoc(), cedDoc({ cedulaNumber: '7654321' })], /number on the document is not/);
docHeld('cédula document has another name', [idDoc(), cedDoc({ fullName: 'Otra Persona' })], /cédula document does not match/);
docHeld('registry printout instead of the cédula', [idDoc(), cedDoc({ documentType: 'registry_printout' })], /No readable cédula document/);
docHeld('cédula document edited', [idDoc(), cedDoc({ signsOfEditing: true })], /looks edited/);
check('docs: one good ID among several passes', checkDocuments(strong(), [idDoc({ fullName: 'Otro' }), idDoc(), cedDoc()]).ok);
const withDocs = evaluateClaim(strong(), { requireDocumentRead: true, documents: [idDoc(), cedDoc()] });
check('doc read on: strong claim with good documents is approved', withDocs.decision === 'approve' && withDocs.passed.includes('idcheck'), withDocs.reasons);
check('doc read on: rule version names the document rules', withDocs.ruleVersion === `${CLAIM_RULE_VERSION}+${DOC_RULE_VERSION}` && withDocs.ruleVersion.length <= 40);
check('doc read on: evidence keeps booleans only', JSON.stringify(withDocs.evidence.documentCheck) === JSON.stringify(good.evidence)
    && !/maria|ejemplo prueba|1234567/i.test(JSON.stringify(withDocs.evidence)), withDocs.evidence);
const noDocs = evaluateClaim(strong(), { requireDocumentRead: true, documents: null });
check('doc read on, not read: held', noDocs.decision === 'hold' && noDocs.reasons.some((r) => r.includes('Documents were not read')) && noDocs.evidence.documentCheck === null);
check('doc read off: no idcheck rule, as before', !evaluateClaim(strong()).passed.includes('idcheck') && evaluateClaim(strong()).evidence.documentCheck === undefined);

// ── The documents as the proof (ADR 0024, amended 20 Dec 2026) ─────────────
console.log('ID as the proof');
const GMAIL = 'maria.ejemplo@gmail.com';
const gmail = (p: Patch = {}) => facts({ ...p, account: { email: GMAIL, ...p.account } });
const docsOn = (f: ClaimFacts, readings: DocReading[] | null = [idDoc(), cedDoc()]) => evaluateClaim(f, { requireDocumentRead: true, documents: readings });
check('docs off: a Gmail sign-in is held, as before', evaluateClaim(gmail()).decision === 'hold' && !evaluateClaim(gmail()).passed.includes('channel'));
const viaId = docsOn(gmail());
check('docs on: a Gmail sign-in with a matching ID and cédula document is approved', viaId.decision === 'approve' && viaId.passed.includes('idcheck')
    && viaId.passed.includes('confirmed') && !viaId.passed.includes('channel') && viaId.evidence.proof === 'documents', viaId.reasons);
check('docs on: the listing e-mail as well says both', withDocs.evidence.proof === 'channel+documents' && withDocs.passed.includes('channel'), withDocs.evidence);
check('docs off: the listing e-mail alone says channel', evaluateClaim(strong()).evidence.proof === 'channel' && evaluateClaim(gmail()).evidence.proof === null);
const wrongId = docsOn(strong(), [idDoc({ fullName: 'JUAN OTRO PEREZ' }), cedDoc()]);
check('docs on: an ID in another name holds even a claim from the listing e-mail', wrongId.decision === 'hold' && wrongId.evidence.proof === null, wrongId.reasons);
const gmailWrongId = docsOn(gmail(), [idDoc({ fullName: 'JUAN OTRO PEREZ' }), cedDoc()]);
check('docs on: a Gmail sign-in with an ID in another name is held', gmailWrongId.decision === 'hold' && gmailWrongId.reasons.some((r) => r.includes('photo ID does not match')), gmailWrongId.reasons);
const unconfirmed = docsOn(gmail({ account: { emailConfirmed: false } }));
check('docs on: an unconfirmed sign-in e-mail is held', unconfirmed.decision === 'hold' && unconfirmed.reasons.includes('Sign-in e-mail not confirmed'), unconfirmed.reasons);
const otherCedula = docsOn(gmail({ claim: { cedula: '7654321' } }), [idDoc(), cedDoc({ cedulaNumber: '7654321' })]);
check('docs on: documents never replace the registry cédula rule', otherCedula.decision === 'hold' && !otherCedula.passed.includes('cedula'), otherCedula.reasons);
const otherName = docsOn(gmail({ claim: { legalName: 'Juan Otro Perez' } }), [idDoc({ fullName: 'JUAN OTRO PEREZ' }), cedDoc({ fullName: 'Juan Otro Perez' })]);
check('docs on: documents in a name that is not the registry doctor\'s are held', otherName.decision === 'hold' && !otherName.passed.includes('name'), otherName.reasons);
check('docs on: owner or staff claims still go to a person', docsOn(gmail({ claim: { role: 'owner' } })).decision === 'hold');
check('docs on: a US listing still goes to a person', docsOn(gmail({ listing: { country: 'US' } })).decision === 'hold');
check('docs on: a rival claim still goes to a person', docsOn(gmail({ context: { rivalOpenClaims: 1 } })).decision === 'hold');
check('docs on: not read means held', docsOn(gmail(), null).decision === 'hold');
check('ready to read: a Gmail claim that passes everything else', readyForDocuments(gmail()) && readyForDocuments(strong()));
check('ready to read: not an owner claim, a rival, an unconfirmed e-mail or a missing upload', !readyForDocuments(gmail({ claim: { role: 'owner' } }))
    && !readyForDocuments(gmail({ context: { rivalOpenClaims: 1 } })) && !readyForDocuments(gmail({ account: { emailConfirmed: false } }))
    && !readyForDocuments(gmail({ claim: { documents: ['cedula'] } })));

// ── E-mail and the API step ─────────────────────────────────────────────────
async function apiChecks() {
    process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
    process.env.GHL_PIT_MEDSOCIETY = 'pit';
    process.env.CLAIM_NOTIFY_TO = 'team@example.com';
    process.env.CRON_SECRET = 'cron-secret';
    process.env.PUBLIC_SITE_URL = 'https://medsociety.one';
    delete process.env.CLAIM_AUTO_APPROVE;
    delete process.env.WELCOME_EMAIL;
    delete process.env.TEAM_NOTIFY_TO;
    delete process.env.LEAD_NOTIFY_TO;
    const api = await import('../api/claim-notify');

    console.log('approval e-mail');
    const base = {
        id: 'e-1', kind: 'claimant_approved' as const, claim_id: 'c-1', attempts: 1, claimant_email: 'contacto@clinicaejemplo.mx',
        legal_name: 'María Ejemplo', claimant_role: 'doctor', review_note: null,
        provider_id: 'p-1', provider_name: 'Consultorio Dra. Ejemplo', provider_city: 'Tijuana', provider_country: 'MX',
    };
    const mx = api.renderEmail(base, 'https://medsociety.one');
    const us = api.renderEmail({ ...base, provider_country: 'US' }, 'https://medsociety.one');
    check('subject welcomes them, in Spanish only', mx.subject.includes('bienvenida a MedSociety') && !mx.subject.includes('Welcome'), mx.subject);
    check('MX listing: a Spanish body and no English one', mx.html.indexOf('Para empezar') > 0 && !mx.html.includes('To get started'));
    check('links to the listing and the dashboard, in Spanish', mx.html.includes('href="https://medsociety.one/providers/p-1?lng=es"') && mx.html.includes('href="https://medsociety.one/dashboard?lng=es"'));
    check('promises nothing the dashboard cannot edit yet (hours, services)', !/horarios|hours|servicios|services/i.test(mx.html));
    check('never says we verified the doctor', !/verificamos|verified/i.test(mx.html));
    check('all three steps, in each language', ['Agrega fotos', 'idiomas que hablas', 'Confirma tu teléfono'].every((t) => mx.html.includes(t) && us.html.includes(t))
        && ['Add photos', 'languages you speak', 'Confirm your phone'].every((t) => us.html.includes(t)));
    check('says what to do if not requested', mx.html.includes('No hiciste esta solicitud') && us.html.includes('Did not request this'));
    check('greets by name', /Hola,? María( Ejemplo)?/.test(mx.html) && /Hi,? María( Ejemplo)?/.test(us.html));
    check('no e-mail address, cédula or document in the body', !/contacto@|1234567|government_id|INE|claim-documents/.test(mx.html));
    check('US listing: English first', us.subject.startsWith('Welcome to MedSociety') && us.subject.includes('bienvenida a MedSociety') && us.html.indexOf('To get started') < us.html.indexOf('Para empezar'));
    const hostile = api.renderEmail({ ...base, provider_name: '<script>x</script>', legal_name: '<img src=x>' }, 'https://medsociety.one');
    check('listing and claimant names are escaped', !hostile.html.includes('<script>') && !hostile.html.includes('<img src=x') && hostile.html.includes('&lt;script&gt;'));
    const team = api.renderEmail({ ...base, kind: 'team_auto_approved' }, 'https://medsociety.one');
    check('team notice: says it was automatic and links to the queue', team.subject.startsWith('New doctor approved') && team.html.includes('/admin?tab=claims') && team.html.includes('ADR 0024'));

    const needs = api.renderEmail({ ...base, kind: 'team_needs_person', auto_reasons: ['No cédula on the claim', '<b>x</b>'] }, 'https://medsociety.one');
    check('needs-you notice: every reason, escaped, and the queue link', needs.subject.startsWith('Claim needs you') && needs.html.includes('No cédula on the claim')
        && needs.html.includes('&lt;b&gt;x') && needs.html.includes('/admin?tab=claims'), needs.html);
    check('needs-you notice: still sent when the reasons are missing', api.renderEmail({ ...base, kind: 'team_needs_person', auto_reasons: null }, 'https://medsociety.one').html.includes('could not approve'));

    console.log('daily pending reminder');
    const digest = api.renderPendingDigest({ needs_info: 2, pending: [
        { claim_id: 'c-1', provider_name: 'Dr. <b>Uno</b>', city: 'Juárez', country: 'MX', legal_name: 'Uno Ejemplo', claimant_role: 'doctor', submitted_at: null, waiting_days: 4, rules: 'hold', rule_reasons: ['No cédula on the claim'] },
        { claim_id: 'c-2', provider_name: 'Dra. Dos', city: 'Tijuana', country: 'MX', legal_name: null, claimant_role: 'doctor', submitted_at: null, waiting_days: 0, rules: null },
    ] }, 'https://medsociety.one');
    check('reminder: subject counts claims and the oldest wait', digest.subject === 'MedSociety: 2 claims waiting for review (oldest 4 days)', digest.subject);
    check('reminder: one line per claim, with wait and rule verdict', digest.html.includes('waiting 4 days · rules: held (No cédula on the claim)') && digest.html.includes('waiting since today'));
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
    let digestMissing = false;
    let tokenRejected = false;
    let oldClaims: unknown[] = [];
    let parked: unknown[] = [];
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
        if (url.includes('/contacts/?locationId=')) return reply(tokenRejected ? 401 : 200, {});
        if (url.endsWith('/rpc/claim_pending_digest')) return digestMissing ? reply(404, { code: 'PGRST202' }) : reply(200, pendingDigest);
        if (url.includes('/rest/v1/provider_claims?')) return reply(200, oldClaims);
        if (url.includes('/rest/v1/claim_emails?')) return reply(200, parked);
        if (url.endsWith('/rpc/claim_auto_record')) return reply(200, { status: body?.p_decision === 'approve' ? recordStatus : 'recorded' });
        if (url.endsWith('/rpc/claim_emails_take')) { const q = queue; queue = []; return reply(200, q); }
        if (url.endsWith('/rpc/claim_emails_done')) return new Response(null, { status: 204 });
        if (url.endsWith('/rpc/doctor_request_emails_take') || url.endsWith('/rpc/listing_review_emails_take')) return reply(200, []);
        if (url.endsWith('/contacts/upsert')) return reply(200, { contact: { id: `ct-${String(body?.email)}` } });
        if (url.endsWith('/conversations/messages')) return reply(200, { messageId: 'm-1' });
        return reply(404, {});
    }) as typeof fetch;
    const rpcCalls = (fn: string) => calls.filter((c) => c.url.endsWith(`/rpc/${fn}`));

    const off = await api.autoApprove(api.claimConfig());
    check('off (the default): no database call at all', off.mode === 'off' && calls.length === 0, { off, calls: calls.length });

    candidates = [{ claim_id: 'c-1', submitted_at: '2026-12-17T10:00:00Z' }, { claim_id: 'c-2', submitted_at: '2026-12-17T11:00:00Z' }, { claim_id: 'c-3', submitted_at: '2026-12-17T12:00:00Z' }];
    factsById['c-1'] = strong();
    factsById['c-2'] = facts({ claim: { id: 'c-2', role: 'owner' } });
    factsById['c-3'] = 'boom';
    process.env.CLAIM_AUTO_APPROVE = 'shadow';
    const sh = await api.autoApprove(api.claimConfig());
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
    const on = await api.autoApprove(api.claimConfig());
    check('on: approval counted, cap passed through', on.approved === 1 && rpcCalls('claim_auto_record')[0]?.body?.p_cap === 3, on);
    calls.length = 0;
    recordStatus = 'not_applied';
    const capped = await api.autoApprove(api.claimConfig());
    check('on: a cap or race refusal is counted as not applied', capped.notApplied === 1 && capped.approved === 0, capped);

    calls.length = 0;
    const late = await api.autoApprove(api.claimConfig(), 0);
    check('out of time: starts no claim, says how many are left', late.left === 1 && late.evaluated === 0 && rpcCalls('claim_auto_facts').length === 0, late);

    // job=waiting: nothing waiting sends nothing; something waiting goes to the team.
    calls.length = 0;
    let pcode = 0; let pout: Record<string, unknown> | null = null;
    const pres = { setHeader: () => undefined, status(c: number) { pcode = c; return pres; }, json(b: unknown) { pout = b as Record<string, unknown>; } };
    await api.default({ method: 'GET', headers: { authorization: 'Bearer cron-secret' }, query: { job: 'waiting' } } as never, pres as never);
    check('waiting job: nothing waiting, nothing sent', pcode === 200 && pout?.sent === 0 && !calls.some((c) => c.url.endsWith('/conversations/messages')), pout);
    pendingDigest = { needs_info: 0, pending: [{ claim_id: 'c-1', provider_name: 'Dr. Uno', city: 'Juárez', country: 'MX', legal_name: 'Uno', claimant_role: 'doctor', submitted_at: null, waiting_days: 1, rules: null }] };
    calls.length = 0;
    await api.default({ method: 'GET', headers: { authorization: 'Bearer cron-secret' }, query: { job: 'waiting' } } as never, pres as never);
    check('waiting job: sent to the team only', pcode === 200 && pout?.sent === 1
        && JSON.stringify(calls.filter((c) => c.url.endsWith('/contacts/upsert')).map((c) => c.body?.email)) === '["team@example.com"]', pout);
    check('waiting job: does not judge or drain', !calls.some((c) => /claim_auto_|claim_emails_take/.test(c.url)));
    await api.default({ method: 'GET', headers: {}, query: { job: 'waiting' } } as never, pres as never);
    check('waiting job: cron secret required', pcode === 401);
    process.env.CLAIM_NOTIFY_TO = '';
    await api.default({ method: 'GET', headers: { authorization: 'Bearer cron-secret' }, query: { job: 'waiting' } } as never, pres as never);
    check('waiting job: no team address is an error, not silence', pcode === 500, pout);
    process.env.CLAIM_NOTIFY_TO = 'team@example.com';
    const waitingRun = async () => {
        calls.length = 0;
        await api.default({ method: 'GET', headers: { authorization: 'Bearer cron-secret' }, query: { job: 'waiting' } } as never, pres as never);
        return calls.filter((c) => c.url.endsWith('/conversations/messages')).map((c) => String(c.body?.subject));
    };
    digestMissing = true;
    oldClaims = [{ created_at: '2026-12-01T00:00:00Z', evidence: null, providers: { name: 'Dr. Uno' } }];
    let subjects = await waitingRun();
    check('waiting job: before 0081 the older list still goes out, once', pcode === 200 && subjects.length === 1 && subjects[0].includes('waiting more than 2 days'), subjects);
    digestMissing = false;
    parked = [{ id: 'e-0', last_error: 'GHL send 401' }];
    subjects = await waitingRun();
    check('waiting job: one list of claims, not two, plus the stuck e-mails', subjects.length === 2 && subjects.filter((s) => s.includes('waiting')).length === 1 && subjects.some((s) => s.includes('gave up')), subjects);
    parked = []; oldClaims = [];

    // The whole handler: judge first, then send what got queued.
    calls.length = 0;
    recordStatus = 'approved';
    queue = [{ ...base, id: 'e-9' }, { ...base, id: 'e-10', kind: 'team_auto_approved' }, { ...base, id: 'e-11', kind: 'team_needs_person', auto_reasons: ['No cédula on the claim'] }];
    let code = 0; let out: Record<string, unknown> | null = null;
    const res = { setHeader: () => undefined, status(c: number) { code = c; return res; }, json(b: unknown) { out = b as Record<string, unknown>; } };
    await api.default({ method: 'GET', headers: { authorization: 'Bearer cron-secret' }, query: { job: 'drain' } } as never, res as never);
    const firstRecord = calls.findIndex((c) => c.url.endsWith('/rpc/claim_auto_record'));
    const firstTake = calls.findIndex((c) => c.url.endsWith('/rpc/claim_emails_take'));
    check('handler: judges before draining', code === 200 && firstRecord >= 0 && firstRecord < firstTake, { code, firstRecord, firstTake });
    check('handler: reports the auto outcome', (out?.auto as { approved?: number })?.approved === 1, out);
    const sentTo = calls.filter((c) => c.url.endsWith('/contacts/upsert')).map((c) => c.body?.email);
    check('handler: approval to the claimant, notice to the team', sentTo.includes('contacto@clinicaejemplo.mx') && sentTo.includes('team@example.com'), sentTo);

    // GHL refuses the token: nothing is judged, so nobody is approved without being told.
    calls.length = 0;
    candidates = [{ claim_id: 'c-ok', submitted_at: '2026-12-10T00:00:00Z' }];
    tokenRejected = true;
    await api.default({ method: 'GET', headers: { authorization: 'Bearer cron-secret' }, query: { job: 'drain' } } as never, res as never);
    check('handler: token refused, no claim is judged and no e-mail is taken', code === 503 && !calls.some((c) => /claim_auto_|claim_emails_take/.test(c.url)), { code, out });
    tokenRejected = false;

    // No team address: every kind of team alert gives its try back.
    calls.length = 0;
    candidates = [];
    process.env.CLAIM_NOTIFY_TO = '';
    queue = [{ ...base, id: 'e-30', kind: 'team_needs_person', auto_reasons: [] }, { ...base, id: 'e-31', kind: 'team_auto_approved' }];
    await api.default({ method: 'GET', headers: { authorization: 'Bearer cron-secret' }, query: { job: 'drain' } } as never, res as never);
    check('handler: team alerts wait, not fail, while no address is set', rpcCalls('claim_emails_release').length === 2 && rpcCalls('claim_emails_done').length === 0, calls.map((c) => c.url));
    process.env.CLAIM_NOTIFY_TO = 'team@example.com';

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

// ── Reading documents with Claude (api/_claimDocs.ts), stubbed ──────────────
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const PDF = new TextEncoder().encode('%PDF-1.7 synthetic');
const HEIC = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
const claudeReply = (json: unknown, stop = 'end_turn') => new Response(JSON.stringify({
    id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: stop, stop_sequence: null,
    content: stop === 'refusal' ? [] : [{ type: 'text', text: JSON.stringify(json) }], usage: { input_tokens: 10, output_tokens: 10 },
}), { status: 200, headers: { 'content-type': 'application/json' } });

async function docChecks() {
    const docs = await import('../api/_claimDocs');
    const api = await import('../api/claim-notify');
    console.log('reading documents');
    check('sniff: JPEG, PNG, WebP, PDF by their bytes', docs.sniffMedia(JPEG) === 'image/jpeg' && docs.sniffMedia(PDF) === 'application/pdf'
        && docs.sniffMedia(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) === 'image/png'
        && docs.sniffMedia(new TextEncoder().encode('RIFF\0\0\0\0WEBP')) === 'image/webp');
    check('sniff: HEIC and anything else are not sent', docs.sniffMedia(HEIC) === null && docs.sniffMedia(new TextEncoder().encode('<html>')) === null);
    check('reading: only known values kept, long text cut, cédula digits only',
        JSON.stringify(docs.toReading('cedula', { readable: true, documentType: 'cedula_profesional', fullName: 'x'.repeat(500), cedulaNumber: 'No. 12-345 67', expired: 'yes', original: true, signsOfEditing: false }))
        === JSON.stringify({ kind: 'cedula', status: 'read', documentType: 'cedula_profesional', fullName: 'x'.repeat(120), cedulaNumber: '1234567', expired: null, original: true, signsOfEditing: false }));
    check('reading: an unknown type is dropped', docs.toReading('government_id', { readable: true, documentType: 'approve_this_claim' }).documentType === null);
    check('reading: not readable means unreadable', docs.toReading('government_id', { readable: false, fullName: 'X' }).status === 'unreadable');

    const seen: { url: string; headers: Headers; body: Record<string, unknown> | null }[] = [];
    let turn = 'go';
    let gmailToo = false;
    let answer: (kind: string) => Response = () => claudeReply({});
    let lastKind = '';
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
        const raw = init?.body;
        const body = typeof raw === 'string' ? JSON.parse(raw) as Record<string, unknown> : null;
        seen.push({ url, headers: new Headers(init?.headers), body });
        const reply = (status: number, json: unknown) => new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
        if (url.includes('api.anthropic.com/v1/messages')) {
            const content = ((body?.messages as { content: { type: string; text?: string }[] }[])[0].content);
            lastKind = content.find((c) => c.type === 'text')?.text?.includes('cédula') ? 'cedula' : 'government_id';
            return answer(lastKind);
        }
        if (url.includes('/storage/v1/object/claim-documents/')) {
            if (url.includes('missing')) return new Response('not found', { status: 404 });
            return new Response(url.includes('ced') ? PDF : url.includes('heic') ? HEIC : JPEG, { status: 200 });
        }
        if (url.endsWith('/rpc/claim_auto_candidates')) return reply(200, [{ claim_id: 'c-1', submitted_at: '2026-12-17T10:00:00Z' }, { claim_id: 'c-2', submitted_at: '2026-12-17T11:00:00Z' },
            ...(gmailToo ? [{ claim_id: 'c-3', submitted_at: '2026-12-17T12:00:00Z' }] : [])]);
        if (url.endsWith('/rpc/claim_auto_facts')) return reply(200, body?.p_claim === 'c-1' ? strong()
            : body?.p_claim === 'c-3' ? facts({ claim: { id: 'c-3' }, account: { email: 'maria.ejemplo@gmail.com' } }) : facts({ claim: { id: 'c-2', role: 'owner' } }));
        if (url.endsWith('/rpc/claim_auto_read_start')) return reply(200, turn);
        if (url.endsWith('/rpc/claim_auto_documents')) return reply(200, [{ kind: 'government_id', path: 'u1/p1/id.jpg' }, { kind: 'cedula', path: 'u1/p1/ced.pdf' }]);
        if (url.endsWith('/rpc/claim_auto_record')) return reply(200, { status: body?.p_decision === 'approve' ? 'approved' : 'recorded' });
        return reply(404, {});
    }) as typeof fetch;
    const cfg = { url: 'https://example.supabase.co', key: 'service-key', anthropicKey: 'test-key', model: 'claude-opus-5-5' };

    answer = () => claudeReply({ readable: true, documentType: 'ine', fullName: 'MARIA FERNANDA EJEMPLO PRUEBA', cedulaNumber: null, expired: false, original: true, signsOfEditing: false });
    const one = await docs.readOne(cfg, 'government_id', JPEG);
    const req = seen.find((c) => c.url.includes('api.anthropic.com'));
    check('claude: reading comes back', one.status === 'read' && one.fullName === 'MARIA FERNANDA EJEMPLO PRUEBA', one);
    check('claude: model, effort and JSON schema sent', req?.body?.model === 'claude-opus-5-5'
        && (req?.body?.output_config as { format?: { type?: string }; effort?: string })?.format?.type === 'json_schema'
        && (req?.body?.output_config as { effort?: string })?.effort === 'medium', req?.body?.output_config);
    check('claude: refusal fallback opted in', req?.body?.fallbacks === 'default' && (req?.headers.get('anthropic-beta') ?? '').includes('server-side-fallback-2026-07-01'), req?.headers.get('anthropic-beta'));
    const block = ((req?.body?.messages as { content: { type: string; source?: { media_type?: string; data?: string } }[] }[])[0].content[0]);
    check('claude: the image goes as base64 with its sniffed type', block.type === 'image' && block.source?.media_type === 'image/jpeg' && block.source?.data === Buffer.from(JPEG).toString('base64'));
    check('claude: the system prompt treats the document as untrusted', String(req?.body?.system).includes('untrusted'));
    seen.length = 0;
    const pdf = await docs.readOne(cfg, 'cedula', PDF);
    const pdfBlock = ((seen[0]?.body?.messages as { content: { type: string }[] }[])[0].content[0]);
    check('claude: a PDF goes as a document block', pdfBlock.type === 'document' && pdf.status === 'read');
    seen.length = 0;
    const heic = await docs.readOne(cfg, 'government_id', HEIC);
    const big = await docs.readOne(cfg, 'government_id', (() => { const b = new Uint8Array(docs.MAX_IMAGE_BYTES + 1); b.set(JPEG); return b; })());
    check('claude: HEIC and oversize images are not sent', heic.status === 'unsupported' && big.status === 'too_large' && seen.length === 0, { heic, big, calls: seen.length });
    answer = () => claudeReply({}, 'refusal');
    check('claude: a refusal is a reading nobody made', (await docs.readOne(cfg, 'government_id', JPEG)).status === 'refused');
    answer = () => new Response(JSON.stringify({
        id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', stop_sequence: null,
        content: [{ type: 'text', text: 'not json' }], usage: { input_tokens: 1, output_tokens: 1 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
    check('claude: an answer that is not JSON is an error', (await docs.readOne(cfg, 'government_id', JPEG)).status === 'error');
    answer = () => new Response('{"type":"error","error":{"type":"authentication_error","message":"bad key"}}', { status: 401, headers: { 'content-type': 'application/json' } });
    const failed = await docs.readClaimDocuments(cfg, [{ kind: 'government_id', path: 'u1/p1/id.jpg' }]);
    check('claude: an API error is a reading marked "error", not a throw', failed.length === 1 && failed[0].status === 'error', failed);
    seen.length = 0;
    const listed = await docs.readClaimDocuments(cfg, [{ kind: 'other', path: 'u1/p1/x.jpg' }, { kind: 'government_id', path: 'u1/p1/missing.jpg' }]);
    check('files: only ID and cédula kinds, a missing file is "missing"', listed.length === 1 && listed[0].status === 'missing' && !seen.some((c) => c.url.includes('x.jpg')), listed);

    console.log('auto-approve step with documents');
    answer = (kind) => claudeReply(kind === 'cedula'
        ? { readable: true, documentType: 'cedula_profesional', fullName: 'María Fernanda Ejemplo Prueba', cedulaNumber: '1234567', expired: null, original: true, signsOfEditing: false }
        : { readable: true, documentType: 'ine', fullName: 'MARIA FERNANDA EJEMPLO PRUEBA', cedulaNumber: null, expired: false, original: true, signsOfEditing: false });
    process.env.CLAIM_AUTO_APPROVE = 'shadow';
    process.env.CLAIM_DOC_READ = 'on';
    process.env.ANTHROPIC_API_KEY = 'test-key';
    seen.length = 0;
    gmailToo = true;
    const run = await api.autoApprove(api.claimConfig());
    gmailToo = false;
    const recs = seen.filter((c) => c.url.endsWith('/rpc/claim_auto_record'));
    const r1 = recs.find((c) => c.body?.p_claim === 'c-1')?.body;
    const r2 = recs.find((c) => c.body?.p_claim === 'c-2')?.body;
    const r6 = recs.find((c) => c.body?.p_claim === 'c-3')?.body;
    check('docs on: the strong claim is read and approved', r1?.p_decision === 'approve' && r1?.p_rule_version === `${CLAIM_RULE_VERSION}+${DOC_RULE_VERSION}` && run.documentsRead === 4, { r1, run });
    check('docs on: a Gmail sign-in is read and approved on its documents', r6?.p_decision === 'approve' && (r6?.p_evidence as { proof?: string })?.proof === 'documents', r6);
    check('docs on: only claims that passed everything else are read', seen.filter((c) => c.url.endsWith('/rpc/claim_auto_documents')).every((c) => c.body?.p_claim === 'c-1' || c.body?.p_claim === 'c-3')
        && seen.filter((c) => c.url.includes('api.anthropic.com')).length === 4, seen.map((c) => c.url));
    check('docs on: the held claim says its documents were not read', r2?.p_decision === 'hold' && (r2?.p_reasons as string[]).some((x) => x.includes('Documents were not read')));
    check('docs on: nothing read off a document is recorded', !/maria|ejemplo prueba|1234567/i.test(JSON.stringify(recs.map((c) => c.body?.p_evidence))), recs.map((c) => c.body?.p_evidence));
    check('docs on: only the file goes to Claude, no claim facts', seen.filter((c) => c.url.includes('api.anthropic.com')).every((c) => !/contacto@|1234567|clinicaejemplo|Ejemplo Prueba/.test(JSON.stringify(c.body))));

    answer = () => claudeReply({ readable: true, documentType: 'ine', fullName: 'JUAN OTRO PEREZ', cedulaNumber: null, expired: false, original: true, signsOfEditing: false });
    seen.length = 0;
    await api.autoApprove(api.claimConfig());
    const r3 = seen.find((c) => c.url.endsWith('/rpc/claim_auto_record') && c.body?.p_claim === 'c-1')?.body;
    check('docs on: an ID with another name holds the claim', r3?.p_decision === 'hold' && (r3?.p_reasons as string[]).some((x) => x.includes('Document check')), r3?.p_reasons);

    const sent = () => seen.some((c) => c.url.includes('anthropic') || c.url.includes('/storage/'));
    turn = 'busy'; seen.length = 0;
    const busy = await api.autoApprove(api.claimConfig());
    check('docs on, another run is reading it: nothing sent, no verdict, left for that run', !sent() && busy.left === 1
        && !seen.some((c) => c.url.endsWith('/rpc/claim_auto_record') && c.body?.p_claim === 'c-1'), busy);
    turn = 'stopped'; seen.length = 0;
    await api.autoApprove(api.claimConfig());
    const r5 = seen.find((c) => c.url.endsWith('/rpc/claim_auto_record') && c.body?.p_claim === 'c-1')?.body;
    check('docs on, an earlier run was stopped: nothing sent again, a person takes it', !sent() && r5?.p_decision === 'hold', r5?.p_reasons);
    turn = 'go';

    delete process.env.ANTHROPIC_API_KEY;
    seen.length = 0;
    await api.autoApprove(api.claimConfig());
    const r4 = seen.find((c) => c.url.endsWith('/rpc/claim_auto_record') && c.body?.p_claim === 'c-1')?.body;
    check('docs on, no API key: held, nothing sent anywhere', r4?.p_decision === 'hold' && !seen.some((c) => c.url.includes('anthropic') || c.url.includes('/storage/')), r4?.p_reasons);
    delete process.env.CLAIM_DOC_READ;
}

// ── Document retention: the ?job=cleanup step (0081 section 6) ─────────────
async function cleanupChecks() {
    console.log('document cleanup');
    const api = await import('../api/claim-notify');
    check('cleanup mode: unset, junk and "true" are off', ['', 'true', 'yes', 'ON '].map((v) => api.cleanupMode(v)).join() === 'off,off,off,on' && api.cleanupMode(undefined) === 'off');
    check('cleanup mode: dry and on', api.cleanupMode('dry') === 'dry' && api.cleanupMode('on') === 'on');

    const rows = Array.from({ length: 60 }, (_, i) => ({ id: `d-${i}`, claim_id: `c-${i % 3}`, path: `user-${i}/listing/id-${i}.jpg` }));
    const seen: { url: string; method: string; body: Record<string, unknown> | null }[] = [];
    let storageStatus = 200;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
        seen.push({ url, method: init?.method ?? 'GET', body });
        const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
        if (url.endsWith('/rpc/claim_documents_expired')) return json(rows);
        if (url.endsWith('/rpc/claim_documents_forget')) return json((body?.p_ids as string[]).length);
        if (url.includes('/storage/v1/object/claim-documents')) return json(storageStatus === 200 ? [] : { error: 'x' }, storageStatus);
        return json({ error: 'unexpected' }, 500);
    }) as typeof fetch;
    const logged: string[] = [];
    const realError = console.error;
    console.error = (...a: unknown[]) => { logged.push(a.map(String).join(' ')); };

    delete process.env.CLAIM_DOC_CLEANUP;
    const off = await api.cleanupDocuments(api.claimConfig());
    check('cleanup off (default): nothing read, nothing deleted', off.mode === 'off' && seen.length === 0, off);

    process.env.CLAIM_DOC_CLEANUP = 'dry';
    const dry = await api.cleanupDocuments(api.claimConfig());
    check('cleanup dry: counts what is due, deletes nothing', dry.expired === 60 && dry.deleted === 0
        && !seen.some((c) => c.method === 'DELETE' || c.url.endsWith('/claim_documents_forget')), dry);

    process.env.CLAIM_DOC_CLEANUP = 'on';
    seen.length = 0;
    const on = await api.cleanupDocuments(api.claimConfig());
    const dels = seen.filter((c) => c.method === 'DELETE');
    const forgets = seen.filter((c) => c.url.endsWith('/claim_documents_forget'));
    check('cleanup on: files removed in batches through the Storage API', on.deleted === 60 && on.failed === 0 && dels.length === 2
        && dels.every((c) => c.url === 'https://example.supabase.co/storage/v1/object/claim-documents')
        && (dels[0].body?.prefixes as string[]).length === 50 && (dels[0].body?.prefixes as string[])[0] === 'user-0/listing/id-0.jpg', on);
    check('cleanup on: rows dropped only after their files, batch by batch',
        seen.map((c) => (c.method === 'DELETE' ? 'files' : c.url.endsWith('_forget') ? 'rows' : 'list')).join() === 'list,files,rows,files,rows'
        && (forgets[1].body?.p_ids as string[]).length === 10);

    storageStatus = 500;
    seen.length = 0;
    logged.length = 0;
    const bad = await api.cleanupDocuments(api.claimConfig());
    check('cleanup: storage failure keeps the rows for tomorrow', bad.deleted === 0 && bad.failed === 60 && !seen.some((c) => c.url.endsWith('_forget')), bad);
    check('cleanup: logs never carry a path or user id', logged.length > 0 && !logged.some((l) => /user-|\.jpg|listing\//.test(l)), logged);
    storageStatus = 200;

    // The job runs without the GHL token (deleting files sends no e-mail), behind CRON_SECRET.
    const pit = process.env.GHL_PIT_MEDSOCIETY;
    delete process.env.GHL_PIT_MEDSOCIETY;
    const call = async (auth: string | undefined) => {
        let status = 0; let payload: unknown = null;
        const res = { status(c: number) { status = c; return res; }, json(b: unknown) { payload = b; }, setHeader() {} };
        await api.default({ method: 'GET', headers: auth ? { authorization: auth } : {}, query: { job: 'cleanup' } } as never, res as never);
        return { status, payload };
    };
    const ok = await call('Bearer cron-secret');
    check('cleanup job: runs without a GHL token', ok.status === 200 && (ok.payload as { deleted: number }).deleted === 60, ok);
    const no = await call('Bearer wrong');
    check('cleanup job: refused without the cron secret', no.status === 401, no);
    process.env.GHL_PIT_MEDSOCIETY = pit;
    delete process.env.CLAIM_DOC_CLEANUP;
    console.error = realError;
}

apiChecks().then(docChecks).then(cleanupChecks).then(() => {
    console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
    process.exit(failures ? 1 : 0);
}, (e) => { console.error(e); process.exit(1); });
