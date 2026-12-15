/**
 * Checks for adding a doctor by telling Claude (api/add-doctor-mcp.ts, migration 0071,
 * docs/add-doctor-claude.md). No network, no database: the database is a stand-in that records what
 * it was asked. The SQL itself is exercised by supabase/tests/add-doctor-connector/run.sh (Docker).
 *
 *   npx tsx scripts/add-doctor-connector-selftest.ts
 */
import { readFileSync } from 'node:fs';
import handler, { __test, createServer, type Rpc } from '../api/add-doctor-mcp';
import { CITIES, MAX_SPECIALTIES, SPECIALTIES, emptyDraft, missingFor, submitPayload, type DoctorDraft } from '../src/lib/addDoctorRules';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

const KEY = `msd_${'a1'.repeat(32)}`;
const OTHER_KEY = `msd_${'b2'.repeat(32)}`;
const T0 = Date.UTC(2026, 11, 5, 12, 0, 0);

interface Call { fn: string; args: Record<string, unknown> }
/** A database stand-in: records calls, answers from `answers`, or throws what `fail` says. */
function fakeDb(answers: Record<string, unknown> = {}, fail: Record<string, string> = {}) {
    const calls: Call[] = [];
    const rpc: Rpc = async (fn, args) => {
        calls.push({ fn, args });
        if (fail[fn]) throw new Error(fail[fn]);
        if (fn === 'connector_whoami') return { label: 'Test laptop' };
        if (fn === 'connector_doctor_lookup') return answers[fn] ?? [];
        if (fn === 'connector_doctor_submit') return answers[fn] ?? { status: 'ok', request_id: 'r-1', provider_id: '11111111-1111-4111-8111-111111111111' };
        return null;
    };
    return { calls, rpc };
}

const full = {
    name: 'Dra. Prueba Uno', specialty: ['dentist'], city: 'Ciudad Juárez', email: 'Uno@Example.test', phone: '+52 656 123 4567',
    doctoralia_url: 'https://www.doctoralia.com.mx/prueba-uno/dentista/ciudad-juarez', languages: ['es', 'en'],
};
type Out = { ok: boolean; ready?: boolean; confirm_code?: string; summary?: string; next?: string; matches?: { likely_same_doctor: boolean; note?: string }[]; missing?: { blocking: string[] }; created?: boolean; repeat?: boolean; profile_url?: string; duplicate?: unknown; error?: { code: string; message: string } };

async function tool(rpc: Rpc, name: string, args: Record<string, unknown>, now = T0) {
    const r = await createServer(rpc, () => now).handle(KEY, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    const result = (r as { result: { structuredContent?: Out; content: { text: string }[]; isError: boolean } }).result;
    return { out: (result.structuredContent ?? JSON.parse(result.content[0].text)) as Out, isError: result.isError, text: result.content[0].text };
}

console.log('the rules match the page');
check('same cities', JSON.stringify(__test.CITIES) === JSON.stringify(CITIES));
check('same specialties, same order', JSON.stringify(__test.SPECIALTIES) === JSON.stringify(SPECIALTIES) && __test.MAX_SPECIALTIES === MAX_SPECIALTIES);
const drafts: DoctorDraft[] = [
    emptyDraft(), { ...emptyDraft('sandiego-tijuana'), name: 'Dr. X', specialty: ['plastic_surgery'], email: 'a@b.co', phone: '123' },
    { ...emptyDraft(), name: 'Dra. Larga Prueba', specialty: ['dentist'], email: 'doc@clinic', doctoraliaUrl: 'https://evil.example.com/doctoralia.com' },
    { ...emptyDraft(), name: 'Dra. Larga Prueba', specialty: ['dentist'], email: 'doc@clinic.test', phone: '+52 656 123 4567', address: 'Calle 1', languages: ['es', 'en'], doctoraliaUrl: 'https://www.doctoralia.com.mx/z/AbCdEf' },
];
for (const [i, d] of drafts.entries()) {
    check(`missing rules agree (draft ${i + 1})`, JSON.stringify(__test.missingFor(d)) === JSON.stringify(missingFor(d)));
    check(`payload agrees (draft ${i + 1})`, JSON.stringify(__test.submitPayload(d, false)) === JSON.stringify(submitPayload(d, null, false)));
}

console.log('what is missing');
{
    const db = fakeDb();
    const a = await tool(db.rpc, 'check_doctor', {});
    check('nothing known: not ready, no code, no database call', a.out.ready === false && !a.out.confirm_code && db.calls.length === 0, a.out);
    check('it names the e-mail, the specialty and the name', ['e-mail', 'specialty', 'name'].every((w) => a.out.missing!.blocking.some((b) => b.includes(w))), a.out.missing);
    const b = await tool(db.rpc, 'check_doctor', { name: 'Dra. Prueba Uno' });
    check('a name alone looks the doctor up, with the key', db.calls.length === 1 && db.calls[0].fn === 'connector_doctor_lookup' && db.calls[0].args.p_key === KEY && db.calls[0].args.p_name === 'Dra. Prueba Uno', db.calls);
    check('and is still not ready', b.out.ready === false && !b.out.confirm_code);
    const c = await tool(db.rpc, 'check_doctor', { ...full, city: 'Springfield' });
    check('an unknown city asks for its region and country', c.out.ready === false && c.out.missing!.blocking.some((m) => m.includes('region')), c.out.missing);
    const d = await tool(db.rpc, 'check_doctor', { ...full, city: 'Springfield', region: 'sandiego-tijuana', country: 'US' });
    check('given those, it is ready', d.out.ready === true, d.out);
    const e = await tool(db.rpc, 'check_doctor', { ...full, specialty: ['astrology'] });
    check('a specialty that is not ours blocks', e.out.ready === false && e.out.missing!.blocking.some((m) => m.includes('astrology')), e.out.missing);
    const f = await tool(db.rpc, 'check_doctor', { ...full, email: 'doc@clinic' });
    check('a mistyped e-mail blocks', f.out.ready === false && f.out.missing!.blocking.some((m) => m.includes('mistyped')));
    const g = await tool(db.rpc, 'check_doctor', { ...full, doctoralia_url: 'www.google.com' });
    check('a link that is not Doctoralia blocks', g.out.ready === false && g.out.missing!.blocking.some((m) => m.includes('Doctoralia')));
}

console.log('check, then add');
{
    const db = fakeDb();
    const chk = await tool(db.rpc, 'check_doctor', full);
    check('complete details are ready, with a summary and a code', chk.out.ready === true && /^[0-9a-f]{16}$/.test(chk.out.confirm_code ?? '') && chk.out.summary!.includes('Dra. Prueba Uno') && chk.out.summary!.includes('uno@example.test'), chk.out);
    check('the summary says where the doctor is, with the country', chk.out.summary!.includes('Ciudad Juárez (Mexico, El Paso – Ciudad Juárez)'));
    check('checking writes nothing', db.calls.every((c) => c.fn === 'connector_doctor_lookup'));
    const code = chk.out.confirm_code!;

    const noCode = await tool(db.rpc, 'add_doctor', { ...full });
    check('add without a code is refused', noCode.isError && noCode.out.error?.code === 'check_first' && !db.calls.some((c) => c.fn === 'connector_doctor_submit'), noCode.out);
    const changed = await tool(db.rpc, 'add_doctor', { ...full, email: 'otro@example.test', confirm_code: code });
    check('a changed detail needs a new check', changed.isError && changed.out.error?.code === 'check_first');
    const guess = await tool(db.rpc, 'add_doctor', { ...full, confirm_code: '0123456789abcdef' });
    check('a made-up code is refused', guess.isError && guess.out.error?.code === 'check_first');
    const otherKeyCode = __test.codeFor(OTHER_KEY, __test.toDraft(full).draft, Math.floor(T0 / 3_600_000));
    check('a code made with another key is refused', (await tool(db.rpc, 'add_doctor', { ...full, confirm_code: otherKeyCode })).isError);
    const late = await tool(db.rpc, 'add_doctor', { ...full, confirm_code: code }, T0 + 2 * 3_600_000 + 1);
    check('a code more than an hour old is refused', late.isError && late.out.error?.code === 'check_first');
    check('nothing was written by any refusal', !db.calls.some((c) => c.fn === 'connector_doctor_submit'));
    const incomplete = await tool(db.rpc, 'add_doctor', { ...full, email: '', confirm_code: code });
    check('add re-checks what is missing', incomplete.isError && incomplete.out.error?.code === 'missing');

    const ok = await tool(db.rpc, 'add_doctor', { ...full, confirm_code: code }, T0 + 30 * 60_000);
    const sub = db.calls.filter((c) => c.fn === 'connector_doctor_submit');
    check('with the code it adds, once', ok.out.ok === true && ok.out.created === true && sub.length === 1, ok.out);
    const payload = sub[0].args.p as Record<string, unknown>;
    check('as a new doctor, key passed, e-mail lower-cased, no pin, no duplicate override', sub[0].args.p_key === KEY && payload.kind === 'new' && payload.email === 'uno@example.test' && payload.lat === null && payload.lng === null && payload.allow_duplicate === false, payload);
    check('Ciudad Juárez gives its region and country', payload.region === 'elpaso-juarez' && payload.country === 'MX' && payload.city === 'Ciudad Juárez');
    check('it returns the profile link and says nothing was sent', ok.out.profile_url === 'https://www.medsociety.one/providers/11111111-1111-4111-8111-111111111111' && JSON.stringify(ok.out).includes('Nothing has been sent'));
    check('the key is never in what Claude sees', ![chk.text, ok.text, noCode.text].some((t) => t.includes(KEY)));

    const jz = await tool(fakeDb().rpc, 'check_doctor', { ...full, city: 'Juarez' });
    check('“Juarez” is Ciudad Juárez', (jz.out.summary ?? '').includes('Ciudad Juárez'));
    const tj = await tool(fakeDb().rpc, 'check_doctor', { ...full, city: 'tijuana' });
    check('“tijuana” is Tijuana, in the other region', (tj.out.summary ?? '').includes('Tijuana (Mexico, San Diego – Tijuana)'));
}

console.log('already listed');
{
    const listed = [
        { id: '22222222-2222-4222-8222-222222222222', name: 'Dra. Prueba Uno', city: 'Ciudad Juárez', country: 'MX', region: 'elpaso-juarez', specialty: ['dentist'], status: 'live', claimed: false, by_link: false, score: 1.2 },
        { id: '33333333-3333-4333-8333-333333333333', name: 'Dr. Parecido', city: 'Ciudad Juárez', country: 'MX', region: 'elpaso-juarez', specialty: ['dentist'], status: 'live', claimed: false, by_link: false, score: 0.55 },
    ];
    const db = fakeDb({ connector_doctor_lookup: listed });
    const chk = await tool(db.rpc, 'check_doctor', full);
    check('a close match is flagged as likely the same doctor, a weak one is not', chk.out.matches!.length === 2 && chk.out.matches![0].likely_same_doctor && !chk.out.matches![1].likely_same_doctor);
    check('and it says to ask the person', (chk.out.next ?? '').includes('may already be listed'));
    const used = await tool(db.rpc, 'add_doctor', { ...full, confirm_code: chk.out.confirm_code, existing_provider_id: listed[0].id });
    const sub = db.calls.find((c) => c.fn === 'connector_doctor_submit')!;
    check('“same doctor” opens that listing instead of creating one', used.out.ok === true && used.out.created === false && (sub.args.p as { kind: string; provider_id: string }).kind === 'existing' && (sub.args.p as { provider_id: string }).provider_id === listed[0].id, sub.args);
    check('a bad id is refused', (await tool(db.rpc, 'add_doctor', { ...full, confirm_code: chk.out.confirm_code, existing_provider_id: 'not-an-id' })).out.error?.code === 'bad_provider');

    const taken = fakeDb({ connector_doctor_lookup: [{ ...listed[0], status: 'hidden', by_link: true, score: 1 }] });
    const tchk = await tool(taken.rpc, 'check_doctor', full);
    check('a listing that was taken down is not to be created again', (tchk.out.next ?? '').includes('taken down') && tchk.out.matches![0].note !== undefined);

    const dup = fakeDb({ connector_doctor_submit: { status: 'duplicate', provider_id: listed[0].id, name: listed[0].name } });
    const dchk = await tool(dup.rpc, 'check_doctor', full);
    const dres = await tool(dup.rpc, 'add_doctor', { ...full, confirm_code: dchk.out.confirm_code });
    check('a duplicate the database finds stops, with the link to it', dres.out.ok === false && dres.isError && JSON.stringify(dres.out.duplicate).includes(listed[0].id));
    await tool(dup.rpc, 'add_doctor', { ...full, confirm_code: dchk.out.confirm_code, create_anyway: true });
    const last = dup.calls.filter((c) => c.fn === 'connector_doctor_submit').pop()!;
    check('create_anyway is what lets it through', (last.args.p as { allow_duplicate: boolean }).allow_duplicate === true);

    // The same doctor under another spelling scores below "close": it must still be shown, and not be created behind the person's back.
    const variant = fakeDb({ connector_doctor_lookup: [listed[1]] });
    const vchk = await tool(variant.rpc, 'check_doctor', full);
    check('a weak match is not called the same doctor, but the person is still asked', !vchk.out.matches![0].likely_same_doctor && (vchk.out.next ?? '').includes('may already be listed'), vchk.out.next);
    const vadd = await tool(variant.rpc, 'add_doctor', { ...full, confirm_code: vchk.out.confirm_code });
    check('add looks again and stops at a match the person has not ruled out', vadd.out.ok === false && vadd.isError && vadd.out.matches!.length === 1 && !variant.calls.some((c) => c.fn === 'connector_doctor_submit'), vadd.out);
    await tool(variant.rpc, 'add_doctor', { ...full, confirm_code: vchk.out.confirm_code, create_anyway: true });
    check('“a different doctor” (create_anyway) lets it through', variant.calls.some((c) => c.fn === 'connector_doctor_submit'));
    const nobody = fakeDb();
    const nchk = await tool(nobody.rpc, 'check_doctor', full);
    await tool(nobody.rpc, 'add_doctor', { ...full, confirm_code: nchk.out.confirm_code });
    check('with no match, add does not need create_anyway', nobody.calls.some((c) => c.fn === 'connector_doctor_submit'));

    // A taken-down listing is put back by an admin; not even "create anyway" makes it again.
    const gone = await tool(taken.rpc, 'add_doctor', { ...full, confirm_code: tchk.out.confirm_code ?? __test.codeFor(KEY, __test.toDraft(full).draft, Math.floor(T0 / 3_600_000)), create_anyway: true });
    check('a taken-down listing is not created again, even with create_anyway', gone.isError && gone.out.error?.code === 'taken_down' && !taken.calls.some((c) => c.fn === 'connector_doctor_submit'), gone.out);
    check('and no code is given for it', tchk.out.confirm_code === undefined);

    // Opening a listing that exists needs its id and the doctor's e-mail, not a specialty or a city.
    const lean = { name: 'Dra. Prueba Uno', email: 'uno@example.test' };
    const echk = await tool(db.rpc, 'check_doctor', lean);
    check('a doctor who is listed can be opened with just a name and an e-mail', echk.out.ready === false && /^[0-9a-f]{16}$/.test(echk.out.confirm_code ?? '') && (echk.out.next ?? '').includes('existing_provider_id'), echk.out);
    const eadd = await tool(db.rpc, 'add_doctor', { ...lean, confirm_code: echk.out.confirm_code, existing_provider_id: listed[0].id });
    const esub = db.calls.filter((c) => c.fn === 'connector_doctor_submit').pop()!;
    check('it opens that listing', eadd.out.ok === true && eadd.out.created === false && (esub.args.p as { kind: string }).kind === 'existing', eadd.out);
    const anyway = await tool(db.rpc, 'add_doctor', { ...lean, confirm_code: echk.out.confirm_code, create_anyway: true });
    check('but creating a new one with those details still asks for the rest', anyway.isError && anyway.out.error?.code === 'missing', anyway.out);
    const bare = await tool(db.rpc, 'check_doctor', { name: 'Dra. Prueba Uno' });
    check('without the e-mail there is no code, even for a listed doctor', bare.out.confirm_code === undefined);
    const lone = await tool(fakeDb().rpc, 'check_doctor', lean);
    check('and nothing listed, nothing to open: no code until the rest is given', lone.out.confirm_code === undefined && lone.out.ready === false);
}

console.log('keys and failures');
{
    let refused = false;
    try { await createServer(fakeDb({}, { connector_whoami: '400 bad_key' }).rpc).handle(KEY, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }); } catch (e) { refused = (e as { status?: number }).status === 401; }
    check('a bad key fails at start-up, so it fails when the connector is added', refused);
    refused = false;
    try { await tool(fakeDb({}, { connector_doctor_lookup: '400 bad_key' }).rpc, 'check_doctor', full); } catch (e) { refused = (e as { status?: number }).status === 401; }
    check('a key revoked mid-way is refused as a 401, not as an answer', refused);
    const gone = await tool(fakeDb({}, { connector_doctor_lookup: '403 not_admin' }).rpc, 'check_doctor', full);
    check('an admin who is no longer one is told so', gone.isError && gone.out.error?.code === 'not_admin');
    const lim = await tool(fakeDb({}, { connector_doctor_lookup: '429 limit_reached' }).rpc, 'check_doctor', full);
    check('the limit is explained', lim.isError && lim.out.error?.code === 'limit_reached' && lim.out.error.message.includes('30 new listings'));
    const boom = await tool(fakeDb({}, { connector_doctor_lookup: '500 relation "secret_table" does not exist' }).rpc, 'check_doctor', full);
    check('an unexpected database error is not passed on', boom.isError && !boom.text.includes('secret_table'));
    const srv = createServer(fakeDb().rpc);
    const init = await srv.handle(KEY, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) as { result: { protocolVersion: string; instructions: string } };
    check('initialize answers, and tells Claude not to fetch Doctoralia', init.result.protocolVersion === '2025-06-18' && init.result.instructions.includes('Never open or fetch Doctoralia'));
    const list = await srv.handle(KEY, { jsonrpc: '2.0', id: 2, method: 'tools/list' }) as { result: { tools: { name: string; annotations: { readOnlyHint: boolean } }[] } };
    check('two tools; only add_doctor writes', list.result.tools.map((t) => `${t.name}:${t.annotations.readOnlyHint}`).join() === 'check_doctor:true,add_doctor:false');
    check('a notification gets no answer', (await srv.handle(KEY, { jsonrpc: '2.0', method: 'notifications/initialized' })) === null);
    check('an unknown tool is refused', JSON.stringify(await srv.handle(KEY, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'hide_doctor', arguments: {} } })).includes('Unknown tool'));
}

console.log('over HTTP');
{
    const run = async (method: string, headers: Record<string, string>, body?: unknown) => {
        const res = { statusCode: 0, headers: {} as Record<string, string>, body: '', setHeader(k: string, v: string) { this.headers[k.toLowerCase()] = v; }, end(b?: string) { this.body = b ?? ''; } };
        const req = { method, headers, body, socket: { remoteAddress: '203.0.113.9' } };
        await handler(req as never, res as never);
        return res;
    };
    delete process.env.VITE_SUPABASE_URL; delete process.env.SUPABASE_URL;
    const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} };
    check('no key: 401', (await run('POST', {}, init)).statusCode === 401);
    check('a sign-in token is not a key: 401', (await run('POST', { authorization: 'Bearer eyJhbGciOi.abc.def' }, init)).statusCode === 401);
    check('a key of the wrong shape: 401', (await run('POST', { authorization: 'Bearer msd_123' }, init)).statusCode === 401);
    check('GET is 405', (await run('GET', { authorization: `Bearer ${KEY}` })).statusCode === 405);
    const noDb = await run('POST', { authorization: `Bearer ${KEY}` }, init);
    check('a good-looking key with no database configured fails, it does not pass', noDb.statusCode === 503 || noDb.statusCode === 401, noDb.statusCode);
    check('no CORS header is sent', (await run('OPTIONS', {})).headers['access-control-allow-origin'] === undefined);
}

console.log('what the code does not do');
{
    const src = read('api/add-doctor-mcp.ts');
    check('it holds no service-role key', !/service_role|SERVICE_ROLE/.test(src));
    check('it imports nothing from src/', !/from ['"]\.\.\/src/.test(src));
    check('its only network call is the database', (src.match(/\bfetch\(/g) ?? []).length === 1 && src.includes('/rest/v1/rpc/'));
    check('it never sends e-mail', !/claim-notify|ghl|resend|sendMail|nodemailer/i.test(src));
    check('it never logs the key', !/console\.\w+\([^)]*\bkey\b/.test(src));
    const sql = read('supabase/migrations/0071_admin_connector_keys.sql');
    check('only the connector functions are open to anon', [...sql.matchAll(/grant execute on function public\.(\w+)\([^)]*\) to ([a-z, ]+);/g)].every(([, fn, to]) => (fn.startsWith('connector_') ? /anon/.test(to) : !/anon/.test(to))));
    check('the actor helper is closed to everyone', /revoke all on function public\.connector_actor\(text, text\) from public, anon, authenticated;/.test(sql) && !/grant execute on function public\.connector_actor/.test(sql));
    check('only a hash of the key is stored', sql.includes("encode(extensions.digest(v_key, 'sha256'), 'hex')") && !/key\s+text\b/.test(sql.replace(/p_key text|v_key\s+text|key_hash\s+text|key_hint\s+text/g, '')));
    check('the keys and the log are closed to the API', (sql.match(/revoke all on public\.admin_connector_(keys|log) from anon, authenticated;/g) ?? []).length === 2);
    const vercel = JSON.parse(read('vercel.json')) as { rewrites: { source: string; destination: string }[] };
    const at = vercel.rewrites.findIndex((r) => r.source === '/mcp/admin');
    check('/mcp/admin goes to the function, before the catch-all', at >= 0 && vercel.rewrites[at].destination === '/api/add-doctor-mcp' && at < vercel.rewrites.findIndex((r) => r.source.startsWith('/((?!api/)')));
    check('the private server is not advertised', !read('api/agent.ts').includes('mcp/admin') && !read('public/.well-known/mcp/server-card.json').includes('mcp/admin'));
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
