/**
 * Checks api/health.ts: the health check, the watcher that tells the team once
 * per outage and again when it is over, and the log-drain counter.
 *
 *   npx tsx scripts/health-selftest.ts
 *
 * No network: `fetch` is a stand-in, the Runtime Cache is a Map, the clock is ours.
 */
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import handler, {
    DB_SLOW_MS, DOWN_AFTER, FRESH, UP_AFTER, BUCKET_MS,
    addToBucket, checkDatabase, checkEmail, checkSite, countFailures, decide, drainSignatureOk, duration,
    errorsCheck, parseDrainBody, publicHealth, receiveDrain, watch,
    type CheckName, type Deps, type Store, type WatchState,
} from '../api/health';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

// ── 1. The decision: one "down", one "recovered" per outage ─────────────────
console.log('\ndecide');
{
    const T = 1_800_000_000_000;
    const run = (s: WatchState | null, p: CheckName[], i: number) => decide(s, p, T + i * 300_000);
    let s: WatchState | null = null;
    const sends: string[] = [];
    const seq: CheckName[][] = [['database'], ['database'], ['database', 'site'], ['errors'], [], [], [], ['database']];
    seq.forEach((p, i) => { const r = run(s, p, i); s = r.next; sends.push(r.send ?? '-'); });
    check(`first failing run sends nothing; the ${DOWN_AFTER}nd sends "down"`, sends[0] === '-' && sends[1] === 'down', sends);
    check('more failing runs, even with other checks failing, send nothing more', sends[2] === '-' && sends[3] === '-', sends);
    check(`one good run is not enough; the ${UP_AFTER}nd sends "recovered"`, sends[4] === '-' && sends[5] === 'recovered', sends);
    check('after recovery: quiet, and a new failure starts counting again', sends[6] === '-' && sends[7] === '-', sends);
    check('exactly one down and one recovered over the whole outage', sends.filter((x) => x === 'down').length === 1 && sends.filter((x) => x === 'recovered').length === 1, sends);

    let b: WatchState | null = null;
    const blip: string[] = [];
    for (const [i, p] of ([['site'], [], ['site'], [], []] as CheckName[][]).entries()) { const r = run(b, p, i); b = r.next; blip.push(r.send ?? '-'); }
    check('a failure that clears up after one run never e-mails', blip.every((x) => x === '-'), blip);

    const r1 = run(null, ['database'], 0);
    const r2 = run(r1.next, ['database'], 1);
    check('"down" remembers when the outage started (first failing run)', r2.next.since === T && r2.next.status === 'down', r2.next);
    const r3 = run(r2.next, ['site'], 2);
    check('the checks seen failing are collected for the "recovered" e-mail', r3.next.seen.join() === 'database,site', r3.next.seen);
}

// ── 2. A failed send is retried, never lost, never doubled ──────────────────
console.log('\nafterSend (through watch)');
const realFetch = globalThis.fetch;
type Mode = { db: 'ok' | 'down' | 'slow' | 'error'; site: 'ok' | 'down'; ghlToken: 200 | 401; ghlSend: 'ok' | 'fail' };
const mode: Mode = { db: 'ok', site: 'ok', ghlToken: 200, ghlSend: 'ok' };
let sentMail: { to: string; subject: string; html: string }[] = [];
let clock = 1_800_000_000_000;
let ghlCalls = 0;
const ANON = 'anon-key-for-test-only';
const PIT = 'pit-token-for-test-only';
const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (url.startsWith('https://site.test/')) {
        if (mode.site === 'down') return new Response('err', { status: 503 });
        return new Response('<!doctype html><div id="root"></div>', { status: 200 });
    }
    if (url.startsWith('https://db.test/rest/v1/directory_snapshot')) {
        const h = new Headers(init?.headers);
        if (h.get('apikey') !== ANON) return new Response('no key', { status: 401 });
        if (mode.db === 'down') { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; }
        if (mode.db === 'error') return new Response('{"code":"57014"}', { status: 500 });
        if (mode.db === 'slow') clock += DB_SLOW_MS + 500;
        return new Response('[{"part":0}]', { status: 200 });
    }
    if (url.startsWith('https://services.leadconnectorhq.com/contacts/?')) { ghlCalls++; return new Response('{}', { status: mode.ghlToken }); }
    if (url.endsWith('/contacts/upsert')) { ghlCalls++; return new Response(JSON.stringify({ contact: { id: `c:${body.email}` } }), { status: 200 }); }
    if (url.endsWith('/conversations/messages')) {
        ghlCalls++;
        if (mode.ghlSend === 'fail') return new Response('boom', { status: 500 });
        sentMail.push({ to: String(body.contactId).replace(/^c:/, ''), subject: body.subject, html: body.html });
        return new Response('{"messageId":"m"}', { status: 200 });
    }
    return new Response('unexpected ' + url, { status: 599 });
}) as typeof fetch;
globalThis.fetch = (async () => { throw new Error('the self-test must not reach the network'); }) as typeof fetch;

function memoryStore(): Store & { map: Map<string, unknown> } {
    const map = new Map<string, unknown>();
    return {
        map,
        async get<T>(k: string) { return (map.has(k) ? map.get(k) : null) as T | null; },
        async set(k, v) { map.set(k, JSON.parse(JSON.stringify(v))); },
    };
}
const ENV = {
    PUBLIC_SITE_URL: 'https://site.test', VITE_SUPABASE_URL: 'https://db.test', VITE_SUPABASE_ANON_KEY: ANON,
    GHL_PIT_MEDSOCIETY: PIT, TEAM_NOTIFY_TO: 'team@example.test', CRON_SECRET: 'cron-secret-test', HEALTH_DRAIN_SECRET: 'drain-secret-test',
};
const deps = (store: Store, env: Record<string, string | undefined> = ENV): Deps => ({ env, fetch: fakeFetch, store, now: () => clock });
const tick = () => { clock += 300_000; };

{
    const store = memoryStore();
    const d = deps(store);
    sentMail = [];
    const outs: string[] = [];
    mode.db = 'down';
    for (let i = 0; i < 4; i++) { const o = await watch(d); outs.push(o.sent ?? '-'); tick(); }
    check('database down for 4 runs → exactly one e-mail', sentMail.length === 1 && outs.join() === '-,down,-,-', { outs, n: sentMail.length });
    check('it goes to TEAM_NOTIFY_TO', sentMail[0]?.to === 'team@example.test', sentMail[0]?.to);
    check('its subject names what fails', /database/.test(sentMail[0]?.subject ?? '') && /alert/i.test(sentMail[0]?.subject ?? ''), sentMail[0]?.subject);
    check('it says when it started and that it is the only one', /since/.test(sentMail[0]?.html ?? '') && /only e-mail/.test(sentMail[0]?.html ?? ''));
    check('no key or token in the e-mail', !sentMail.some((m) => m.html.includes(ANON) || m.html.includes(PIT) || m.subject.includes(PIT)));
    mode.db = 'ok';
    for (let i = 0; i < 3; i++) { const o = await watch(d); outs.push(o.sent ?? '-'); tick(); }
    check('back up: one "recovered" e-mail after two good runs', sentMail.length === 2 && /recovered/i.test(sentMail[1]?.subject ?? ''), { outs, subjects: sentMail.map((m) => m.subject) });
    check('"recovered" says how long it lasted and what failed', /back after 2\d min|back after 25 min/.test(sentMail[1]?.subject ?? '') && /database/i.test(sentMail[1]?.html ?? ''), sentMail[1]);
}
{
    const store = memoryStore();
    const d = deps(store);
    sentMail = [];
    mode.db = 'error'; mode.ghlSend = 'fail';
    const a = await watch(d); tick();
    const b = await watch(d); tick();
    check('a "down" that GHL refused is not counted as sent', b.sent === null && b.sendError !== null && !b.state.alerted, b);
    mode.ghlSend = 'ok';
    const c = await watch(d); tick();
    check('…and the next run sends it', c.sent === 'down' && sentMail.length === 1, { c: c.sent, n: sentMail.length, a: a.sent });
    mode.db = 'ok'; mode.ghlSend = 'fail';
    await watch(d); tick();
    const e = await watch(d); tick();
    check('a "recovered" that GHL refused keeps the outage open', e.sent === null && e.state.status === 'down' && e.state.alerted, e.state);
    mode.ghlSend = 'ok';
    const f = await watch(d); tick();
    check('…and the next good run sends it', f.sent === 'recovered' && sentMail.length === 2, { f: f.sent, n: sentMail.length });
}
{
    const store = memoryStore();
    sentMail = [];
    mode.db = 'down';
    const noMail = deps(store, { ...ENV, TEAM_NOTIFY_TO: undefined });
    await watch(noMail); tick();
    const o = await watch(noMail); tick();
    check('no team address: nothing is sent, the run says why, and it stays un-alerted', sentMail.length === 0 && o.sendError === 'e-mail not configured' && !o.state.alerted, o.sendError);
    mode.db = 'ok';
    const store2 = memoryStore();
    mode.db = 'slow';
    await watch(deps(store2)); tick();
    const s = await watch(deps(store2)); tick();
    check(`a database that answers but takes over ${DB_SLOW_MS / 1000} s counts as failing`, s.problems.includes('database') && /took/.test(s.probe.database.detail), s.probe.database);
    mode.db = 'ok';
}

// ── 3. The checks ───────────────────────────────────────────────────────────
console.log('\nchecks');
{
    mode.site = 'ok';
    check('site: the app page → ok', (await checkSite('https://site.test', fakeFetch)).ok);
    mode.site = 'down';
    const sd = await checkSite('https://site.test', fakeFetch);
    check('site: 503 → failing, with the status', !sd.ok && /503/.test(sd.detail), sd);
    mode.site = 'ok';
    const notApp = await checkSite('https://other.test', (async () => new Response('<html>parked</html>', { status: 200 })) as typeof fetch);
    check('site: a 200 that is not our page → failing', !notApp.ok, notApp);
    check('database: rows → ok', (await checkDatabase('https://db.test', ANON, fakeFetch)).ok);
    check('database: no settings → failing, says which', /not configured/.test((await checkDatabase('', '', fakeFetch)).detail));
    mode.db = 'error';
    check('database: 500 → failing', !(await checkDatabase('https://db.test', ANON, fakeFetch)).ok);
    mode.db = 'down';
    const dd = await checkDatabase('https://db.test', ANON, fakeFetch);
    check('database: no answer → failing, "no answer within"', !dd.ok && /no answer within/.test(dd.detail), dd);
    mode.db = 'ok';
    check('email: no token → failing', /GHL_PIT_MEDSOCIETY/.test((await checkEmail({ TEAM_NOTIFY_TO: 'a@b.test' }, true, fakeFetch)).detail));
    check('email: no team address → failing', /TEAM_NOTIFY_TO/.test((await checkEmail({ GHL_PIT_MEDSOCIETY: PIT }, true, fakeFetch)).detail));
    mode.ghlToken = 401;
    check('email: GHL rejects the token → failing', /401/.test((await checkEmail(ENV, true, fakeFetch)).detail));
    const before = ghlCalls;
    check('email: the public check does not ask GHL', (await checkEmail(ENV, false, fakeFetch)).ok && ghlCalls === before);
    mode.ghlToken = 200;
    const beforeSend = sentMail.length;
    await checkEmail(ENV, true, fakeFetch);
    check('email: checking sends nothing', sentMail.length === beforeSend);
}

// ── 4. Runtime errors from the log drain ────────────────────────────────────
console.log('\nlog drain');
{
    const entries = [
        { requestId: 'r1', source: 'lambda', level: 'error', path: '/api/inquiry', environment: 'production' },
        { requestId: 'r1', source: 'lambda', level: 'error', path: '/api/inquiry', environment: 'production' },
        { requestId: 'r2', source: 'lambda', level: 'info', statusCode: 500, path: '/api/agent', environment: 'production' },
        { requestId: 'r3', source: 'lambda', level: 'info', proxy: { statusCode: 504, path: '/api/find/x?y=1' }, environment: 'production' },
        { requestId: 'r4', source: 'lambda', level: 'error', path: '/api/health', environment: 'production' },
        { requestId: 'r5', source: 'lambda', level: 'error', path: '/api/agent', environment: 'preview' },
        { requestId: 'r6', source: 'build', level: 'error', environment: 'production' },
        { requestId: 'r7', source: 'lambda', level: 'info', statusCode: 404, path: '/api/agent', environment: 'production' },
        { requestId: 'r8', source: 'lambda', level: 'error', path: '/api/agent', environment: 'production', projectId: 'prj_other' },
    ];
    const c = countFailures(entries as never, 'prj_ours');
    check('counts errors and 5xx once per request', c.count === 3, c);
    check('leaves out its own requests, previews, builds, 404s and other projects', !('/api/health' in c.paths) && c.paths['/api/agent'] === 1, c.paths);
    check('groups by path without the query', c.paths['/api/find/x'] === 1, c.paths);
    check('parses a JSON array', parseDrainBody(JSON.stringify(entries)).length === entries.length);
    check('parses NDJSON, skipping bad lines', parseDrainBody(entries.slice(0, 3).map((e) => JSON.stringify(e)).join('\n') + '\nnot json').length === 3);
    const raw = Buffer.from(JSON.stringify(entries));
    const sig = createHmac('sha1', 'drain-secret-test').update(raw).digest('hex');
    check('signature: right HMAC → accepted', drainSignatureOk(raw, 'drain-secret-test', sig));
    check('signature: wrong, missing, or no secret → refused', !drainSignatureOk(raw, 'drain-secret-test', sig.replace(/.$/, '0')) && !drainSignatureOk(raw, 'drain-secret-test', undefined) && !drainSignatureOk(raw, '', sig));
    check('buckets add up', addToBucket({ count: 2, paths: { '/a': 2 } }, { count: 1, paths: { '/a': 1, '/b': 0 } }).count === 3);
    const now = 1_800_000_000_000;
    check('not connected (no drain yet) → not a problem', errorsCheck([{ count: 99, paths: {} }], 10, null, now).ok);
    check('connected, under the limit → ok', errorsCheck([{ count: 4, paths: {} }, { count: 5, paths: {} }], 10, now - 60_000, now).ok);
    check('connected, at the limit → failing', !errorsCheck([{ count: 4, paths: {} }, null, { count: 6, paths: {} }], 10, now - 60_000, now).ok);
    check('a drain silent for over an hour counts as not connected', errorsCheck([{ count: 50, paths: {} }], 10, now - 2 * 3_600_000, now).detail.startsWith('not connected'));

    const store = memoryStore();
    const d = deps(store);
    const bad = await receiveDrain(d, raw, { 'x-vercel-signature': 'nope' } as IncomingMessage['headers']);
    check('receiver: bad signature → 403, nothing stored', bad.status === 403 && store.map.size === 0, bad);
    const noSecret = await receiveDrain(deps(store, { ...ENV, HEALTH_DRAIN_SECRET: undefined }), raw, { 'x-vercel-signature': sig } as IncomingMessage['headers']);
    check('receiver: no HEALTH_DRAIN_SECRET → refused (503)', noSecret.status === 503, noSecret);
    sentMail = [];
    const many = Array.from({ length: 12 }, (_, i) => ({ requestId: `x${i}`, source: 'lambda', level: 'error', path: '/api/inquiry', environment: 'production' }));
    const rawMany = Buffer.from(JSON.stringify(many));
    const ok = await receiveDrain(d, rawMany, { 'x-vercel-signature': createHmac('sha1', 'drain-secret-test').update(rawMany).digest('hex') } as IncomingMessage['headers']);
    check('receiver: good signature → counted', ok.status === 200 && (ok.body as { failed: number }).failed === 12, ok);
    const w1 = await watch(d); clock += 60_000;
    const w2 = await watch(d);
    check('12 failed requests in 15 minutes → "errors" failing, one e-mail naming the path', w1.problems.join() === 'errors' && w2.sent === 'down' && sentMail.length === 1 && /\/api\/inquiry \(12\)/.test(sentMail[0].html), { p: w1.problems, s: w2.sent, n: sentMail.length });
    clock += 3 * BUCKET_MS + 60_000;
    await receiveDrain(d, Buffer.from('[]'), { 'x-vercel-signature': createHmac('sha1', 'drain-secret-test').update('[]').digest('hex') } as IncomingMessage['headers']);
    await watch(d); clock += 300_000;
    const w4 = await watch(d);
    check('15 minutes later, with the drain still connected: "recovered"', w4.sent === 'recovered' && sentMail.length === 2, { s: w4.sent, n: sentMail.length });
}

// ── 5. The public answer says nothing more than ok/fail ─────────────────────
console.log('\npublic /api/health');
{
    const store = memoryStore();
    mode.db = 'ok';
    const up = await publicHealth(deps(store));
    check('all good → 200 with ok/fail only', up.status === 200 && Object.keys(up.body).sort().join() === 'checkedAt,database,email,ok', up);
    mode.db = 'down';
    const down = await publicHealth(deps(store));
    check('database down → 503, "database": "fail"', down.status === 503 && down.body.database === 'fail', down);
    check('no detail, key or address in the public answer', !JSON.stringify(down.body).match(/anon|pit|team@|timeout|within/i), down.body);
    mode.db = 'ok';

    // The handler itself: the watch job needs the cron secret.
    const res = () => {
        const r: { code: number; body: unknown; headers: Record<string, string>; status: (c: number) => typeof r; json: (b: unknown) => void; setHeader: (k: string, v: string) => void } = {
            code: 0, body: null, headers: {},
            status(c) { r.code = c; return r; }, json(b) { r.body = b; }, setHeader(k, v) { r.headers[k] = v; },
        };
        return r;
    };
    const prevSecret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = 'cron-secret-test';
    const r1 = res();
    await handler({ url: '/api/health?job=watch', method: 'GET', headers: {} } as never, r1 as never);
    const r2 = res();
    await handler({ url: '/api/health?job=watch', method: 'GET', headers: { authorization: 'Bearer wrong' } } as never, r2 as never);
    check('watch without the cron secret → 401', r1.code === 401 && r2.code === 401, [r1.code, r2.code]);
    const r3 = res();
    await handler({ url: '/api/health?job=drain', method: 'GET', headers: {} } as never, r3 as never);
    check('drain only takes POST', r3.code === 405, r3.code);
    if (prevSecret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = prevSecret;
}

// ── 6. Wiring ───────────────────────────────────────────────────────────────
console.log('\nwiring');
{
    const vj = JSON.parse(readFileSync('vercel.json', 'utf8')) as { crons: { path: string; schedule: string }[] };
    const cron = vj.crons.find((c) => c.path === '/api/health?job=watch');
    check('vercel.json runs the watcher every 5 minutes', cron?.schedule === '*/5 * * * *', cron);
    const src = readFileSync('api/health.ts', 'utf8');
    check('the watcher never reads with the service-role key', !/SERVICE_ROLE/.test(src.replace(/^\s*\*.*$/gm, '')));
    check('state lives outside the database (Runtime Cache)', /getCache\(\)/.test(src));
    check('duration reads well', duration(25 * 60_000) === '25 min' && duration(4 * 3_600_000 + 5 * 60_000) === '4 h 5 min' && duration(3_600_000) === '1 h');
    check('FRESH is a quiet state', FRESH.status === 'ok' && !FRESH.alerted);
}

globalThis.fetch = realFetch;
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall health checks passing');
process.exit(failures ? 1 : 0);
