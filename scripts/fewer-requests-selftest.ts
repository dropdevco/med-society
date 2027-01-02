// Self-test for how often the site asks, on the real pages (/messages/:id and /providers/:id) in a real
// browser with a real sign-in: the menu's count is asked for once however many places show it, and is
// never shown to the next person; the conversation, the inbox and the appointments beside it are asked for
// when the live connection brings news of them, and seldom without one; and a profile brings its team and reviews in one call, and
// still opens when that call fails. Supabase and the messaging API are answered from this file (invented
// people) and nothing else is reached. The demo's sign-in is covered by appointments-pages-selftest.ts.
// Needs Chrome, or Playwright's Chromium (npx playwright install chromium).
//   npx tsx scripts/fewer-requests-selftest.ts
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { createServer } from 'vite';
import en from '../src/i18n/locales/en.json';

const SUPABASE = 'https://selftest.supabase.co';
Object.assign(process.env, { VITE_MESSAGING: 'on', VITE_MESSAGING_DEMO: 'off', VITE_MESSAGING_API_URL: '', VITE_SUPABASE_URL: SUPABASE, VITE_SUPABASE_ANON_KEY: 'selftest', VITE_REVIEWS: 'off' });

const [CLINIC, DOCTOR, DESK, OTHER, ANA] = ['c1000000-0000-4000-8000-000000000011', 'd1000000-0000-4000-8000-000000000011', 'f1000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000001'];
const THREAD = 'a0000000-0000-4000-8000-000000000001';
const at = (minutes: number) => new Date(Date.parse('2027-01-04T16:00:00Z') + minutes * 60_000).toISOString();

const sessionOf = (id: string) => ({
    access_token: `token-${id}`, refresh_token: 'refresh', token_type: 'bearer', expires_in: 360_000, expires_at: Math.floor(Date.now() / 1000) + 360_000,
    user: { id, aud: 'authenticated', role: 'authenticated', email: `${id.slice(-1)}@example.com`, email_confirmed_at: at(0), confirmed_at: at(0), created_at: at(0), app_metadata: {}, user_metadata: {}, identities: [] },
});

// ---------------------------------------------------------------- messaging, as the front desk sees it
const CALM = { unread: 1, toAnswer: 1, preview: 'Test message 1', messages: [] as object[], typing: [] as object[], events: [] as object[], status: 'open', failing: 0, cardsFailing: 0, live: true, silent: false };
const world = { ...CALM };
const CARDS = `/listings/${CLINIC}/appointments`;
const thread = () => ({
    id: THREAD, listingId: CLINIC, patient: { userId: ANA, name: 'Ana Prueba' }, status: world.status, closeReason: world.status === 'closed' ? 'finished' : null, quiet: null, askedOf: [], urgent: false, careDone: false, needsReply: false,
    waitingSince: null, waitingOn: [], careTeam: [], createdAt: at(0), lastMessageAt: at(1), lastPatientMessageAt: at(1), lastClinicMessageAt: null,
    me: { role: 'front_desk', canRead: true, canReply: true, doctorId: null, onCareTeam: false }, unread: 0,
    lastMessage: { seq: 1, side: 'patient', mine: false, at: at(1), preview: world.preview, takenBack: false, teamOnly: false, senderDoctorId: null, senderName: null },
});
const message = {
    id: '9e000000-0000-4000-8000-000000000001', seq: 1, side: 'patient', mine: false, body: 'Test message 1', takenBack: false, takenBackAt: null, teamOnly: false,
    senderDoctorId: null, mentions: [], aboutDoctorId: null, senderName: null, clientId: null, createdAt: at(1), takeBackUntil: null, flaggedAt: null,
};
/** How many are waiting for the second person: nobody's count but theirs. */
const OTHERS = 7;
function messaging(path: string, who: string): unknown {
    if (path === '/me') return { userId: who, source: 'supabase', googleCalendar: false, listings: [CLINIC], doctorAt: [] };
    if (path === '/unread') return who === OTHER
        ? { threads: OTHERS, appointments: { clinic: true, mine: false, toAnswer: 0 } }
        : { threads: world.unread, appointments: { clinic: true, mine: false, toAnswer: world.toAnswer } };
    if (path === '/threads') return { threads: [thread()], nextBefore: null };
    if (path === `/threads/${THREAD}`) return { thread: thread(), messages: [message], events: world.events };
    if (path === `/threads/${THREAD}/messages`) return { thread: thread(), messages: world.messages, events: world.events, typing: world.typing };
    if (path === `/threads/${THREAD}/read`) return { thread: thread() };
    if (path === CARDS) return { requests: [], booked: [], over: [] };
    return null;
}

// ---------------------------------------------------------------- Supabase, for the profiles
const row = {
    id: CLINIC, name: 'Clínica Selftest', kind: 'clinic', status: 'live', tier: 'free', country: 'MX', city: 'Ciudad Juárez', address: 'Calle 1', lat: 31.74, lng: -106.48,
    specialty: ['dentistry'], languages: ['es'], badges: [], insurances: [], galleryUrls: [], rating: null, reviewCount: 0, verified: false, imageUrl: null, googlePlaceId: null,
};
const team = { practitioners: [{ id: DOCTOR, name: 'Dra. Selftest Ruiz', specialty: ['dentistry'], imageUrl: null, city: 'Ciudad Juárez', rating: null, reviewCount: null, badges: null, serviceNames: null }], clinics: [] };
const reviews = [{ author_label: 'Ana P.', rating: 5, published_at: at(0), body: 'Selftest review body', body_es: null, body_en: null, source_lang: 'en' }];
/** What the one call answers: all of it, a slow review read that times out, no such function, a listing not live, or too many reads. */
const db = { page: 'ok' as 'ok' | 'timeout' | 'missing' | 'pending' | 'throttled' };
const refusal = (code: string, status: number) => ({ status, json: { code, message: 'refused', details: null, hint: null } });
function supabase(name: string): { status?: number; json: unknown } {
    if (name === 'provider_page') {
        if (db.page === 'timeout') return refusal('57014', 500);
        if (db.page === 'missing') return refusal('PGRST202', 404);
        if (db.page === 'throttled') return refusal('PT429', 429);
        if (db.page === 'pending') return { json: { provider: { ...row, status: 'pending' }, team: null, reviews: [] } };
        return { json: { provider: row, team, reviews } };
    }
    if (name === 'provider_public') return { json: db.page === 'pending' ? { ...row, status: 'pending' } : row };
    if (name === 'provider_team') return { json: db.page === 'pending' ? null : team };
    if (name === 'provider_reviews') return { json: db.page === 'pending' ? [] : reviews };
    if (name === 'provider_replies_within_day') return refusal('PGRST202', 404);
    if (name === 'listing_has_team') return { json: true };
    return { json: [] };
}

/** Everything asked for, by its name: a messaging path, or a Supabase function or table. */
let asked: string[] = [];
const times = (name: string) => asked.filter((a) => a === name).length;
/** What a profile's own parts ask for; the rest of the site (its menu, say) isn't counted. */
const PROFILE = ['provider_page', 'provider_public', 'provider_team', 'provider_reviews', 'provider_replies_within_day', 'provider_photos', 'listing_has_team', 'hotels_near'];
const profileCalls = () => Object.fromEntries(PROFILE.filter((n) => times(n)).map((n) => [n, times(n)]));

/** The open connections (GET /v1/live), really streamed: the site reads them as it does the API's. */
interface Live { thread: string | null; who: string; say: (line: string) => void; end: () => void }
let live: Live[] = [];
const tell = (news: object) => { for (const c of live) c.say(`data: ${JSON.stringify(news)}\n\n`); };
function connect(req: IncomingMessage, res: ServerResponse): void {
    asked.push('/live');
    if (!world.live) { res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not_found"}'); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    res.write('event: ready\ndata: {}\n\n');
    const c: Live = { thread: new URL(req.url!, 'http://local').searchParams.get('thread'), who: (req.headers.authorization ?? '').replace('Bearer token-', ''), say: (line) => res.write(line), end: () => res.end() };
    live.push(c);
    res.on('close', () => { live = live.filter((x) => x !== c); });
}
async function until(holds: () => boolean, otherwise: string): Promise<void> {
    for (const end = Date.now() + 5_000; Date.now() < end; await new Promise((ok) => setTimeout(ok, 20))) if (holds()) return;
    assert.fail(otherwise);
}

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
async function visit(browser: Browser, site: string, signedIn: boolean): Promise<BrowserContext> {
    const context = await browser.newContext({ viewport: { width: 1100, height: 760 }, locale: 'en-US' });
    if (signedIn) await context.addInitScript((s) => { if (!localStorage.getItem('sb-selftest-auth-token')) localStorage.setItem('sb-selftest-auth-token', s); }, JSON.stringify(sessionOf(DESK)));
    await context.route((url) => url.origin !== site, async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== SUPABASE) return route.abort();
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 200, headers: CORS });
        const name = url.pathname.split('/').pop()!;
        asked.push(name);
        const { status = 200, json } = url.pathname.startsWith('/rest/') ? supabase(name) : { json: {} };
        await route.fulfill({ status, json, headers: CORS }).catch(() => undefined);
    });
    await context.route('**/messaging-api/v1/**', async (route) => {
        const path = new URL(route.request().url()).pathname.replace('/messaging-api/v1', '');
        if (path === '/live') return route.continue();
        asked.push(path);
        if (path.endsWith('/messages') && world.failing > 0) { world.failing -= 1; return route.fulfill({ status: 500, json: { error: 'internal' } }); }
        if (path === CARDS && world.cardsFailing > 0) { world.cardsFailing -= 1; return route.fulfill({ status: 500, json: { error: 'internal' } }); }
        const json = messaging(path, (route.request().headers().authorization ?? '').replace('Bearer token-', ''));
        await route.fulfill(json ? { json } : { status: 404, json: { error: 'not_found' } }).catch(() => undefined);
    });
    return context;
}

let passed = 0;
const server = await createServer({
    configFile: 'vite.config.ts', cacheDir: fileURLToPath(new URL('./.cache/vite-requests', import.meta.url)), server: { host: 'localhost', port: 5197, hmr: false, watch: null }, logLevel: 'error',
    // Strict mode runs every effect twice, in development only: without it the page asks as the live site does.
    plugins: [{ name: 'live-updates', configureServer: (s) => { s.middlewares.use('/messaging-api/v1/live', connect); } }, { name: 'as-live', enforce: 'pre', transform: (code, id) => (id.endsWith('/src/main.tsx') ? code.replace('import { StrictMode }', 'import { Fragment as StrictMode }') : null) }],
});
let browser: Browser | undefined;
try {
    await server.listen();
    const site = `http://localhost:${(server.httpServer!.address() as AddressInfo).port}`;
    browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }))
        .catch(() => { throw new Error('no browser to test with: install Chrome, or run npx playwright install chromium'); });
    const check = async (label: string, signedIn: boolean, fn: (page: Page) => Promise<void>) => {
        const context = await visit(browser!, site, signedIn);
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        Object.assign(world, CALM);
        db.page = 'ok';
        asked = [];
        try { await fn(page); passed += 1; console.log(`ok   ${label}`); }
        catch (err) { console.error(`FAIL ${label}\n     ${err instanceof Error ? err.message : err}`); process.exitCode = 1; }
        finally { await context.close(); }
    };
    // The first visit builds the site's packages, which can take a while and reloads the page.
    const warm = await visit(browser, site, true);
    const first = await warm.newPage();
    for (const [path, shows] of [[`/messages/${THREAD}`, '.msg-timeline'], [`/providers/${CLINIC}`, 'h1']] as const) {
        await first.goto(`${site}${path}`, { timeout: 60_000 });
        await first.locator(shows).first().waitFor({ timeout: 60_000 });
    }
    await warm.close();

    const badge = (page: Page) => page.locator('.ms-nav-unread');
    /** The open conversation with its clock in our hands, once everything it asks for on opening has come. */
    const openChat = async (page: Page) => {
        await page.clock.install();
        await page.goto(`${site}/messages/${THREAD}`);
        await page.locator('.msg-timeline').getByText('Test message 1').waitFor();
        await badge(page).getByText('2').waitFor();
        if (world.live) await until(() => live.length === 1 && live[0]!.thread === THREAD, 'not connected');
        await quiet();
        asked = [];
    };
    /** Nothing more is being asked. (The browser's own "network idle" never comes: a connection stays open.) */
    const quiet = async () => { for (let n = -1; n !== asked.length;) { n = asked.length; await new Promise((ok) => setTimeout(ok, 300)); } };
    /** Seconds going by on the page, with its requests answered in between and the API's sign of life every 4. */
    const pass = async (page: Page, seconds: number) => {
        for (let s = 2; s <= seconds; s += 2) {
            if (s % 4 === 0 && !world.silent) for (const c of live) c.say(':\n\n');
            await page.clock.runFor(2000);
            await page.waitForTimeout(15);
        }
        await page.waitForTimeout(50);
    };
    /** What was just told has reached the page, and this long has gone by there. */
    const arrives = async (page: Page, ms: number) => { await page.waitForTimeout(80); await page.clock.runFor(ms); await page.waitForTimeout(80); };

    await check('the menu\'s count is asked for once on opening the inbox, though the menu and the inbox both show it', true, async (page) => {
        await page.goto(`${site}/messages`);
        await page.locator('.msg-appointments').getByText(en.appointments.toAnswer_one.replace('{{count}}', '1')).waitFor();
        await badge(page).getByText('2').waitFor();
        await quiet();
        assert.equal(times('/unread'), 1);
    });
    const polls = () => times(`/threads/${THREAD}/messages`);
    /** What was asked for, by name; nothing else may have been. */
    const askedFor = () => {
        const n = { here: polls(), list: times('/threads'), count: times('/unread'), cards: times(CARDS) };
        assert.equal(n.here + n.list + n.count + n.cards, asked.length, asked.join(' '));
        return n;
    };
    const NOTHING = { here: 0, list: 0, count: 0, cards: 0 };
    const EACH_ONCE = { here: 1, list: 1, count: 1, cards: 1 };

    await check('a quiet minute in an open conversation: nothing is asked; after five, each thing once, for what time alone changes', true, async (page) => {
        await openChat(page);
        assert.deepEqual([live.length, live[0]?.thread], [1, THREAD], 'one connection, naming what is open');
        await pass(page, 60);
        assert.deepEqual(askedFor(), NOTHING);
        await pass(page, 270);
        assert.deepEqual(askedFor(), EACH_ONCE);
        assert.equal(live.length, 1);
    });
    await check('the same minute when the API can\'t keep a connection open: everything twice, no more', true, async (page) => {
        world.live = false;
        await openChat(page);
        await pass(page, 60);
        assert.ok(asked.filter((a) => a === '/live').length <= 6, 'it keeps trying, ever more seldom');
        asked = asked.filter((a) => a !== '/live');
        assert.deepEqual(askedFor(), { here: 2, list: 2, count: 2, cards: 2 });
    });
    await check('a message in the open conversation is on screen at once; told ten times in a row, it is asked for once', true, async (page) => {
        await openChat(page);
        world.messages = [{ ...message, id: '9e000000-0000-4000-8000-000000000002', seq: 2, body: 'Just arrived' }];
        for (let i = 0; i < 10; i += 1) tell({ kind: 'thread', thread: THREAD });
        await arrives(page, 200);
        await page.locator('.msg-timeline').getByText('Just arrived').waitFor();
        assert.deepEqual(askedFor(), { ...NOTHING, here: 1 }, 'the lists wait for what else comes with it');
        await arrives(page, 1_000);
        assert.deepEqual(askedFor(), { ...EACH_ONCE, cards: 0 });
    });
    await check('a message in another conversation: the list and the count, not this conversation nor its appointments', true, async (page) => {
        await openChat(page);
        Object.assign(world, { unread: 2, preview: 'Something newer' });
        tell({ kind: 'thread', thread: 'a0000000-0000-4000-8000-000000000009' });
        await arrives(page, 1_100);
        await page.getByText('Something newer').waitFor();
        await badge(page).getByText('3').waitFor();
        assert.deepEqual(askedFor(), { ...NOTHING, list: 1, count: 1 });
    });
    await check('an appointment of this patient asks for the cards too; another patient\'s does not', true, async (page) => {
        await openChat(page);
        tell({ kind: 'appointment', listing: CLINIC, patient: OTHER });
        await arrives(page, 1_100);
        assert.deepEqual(askedFor(), { ...NOTHING, list: 1, count: 1 });
        tell({ kind: 'appointment', listing: CLINIC, patient: ANA });
        await arrives(page, 1_100);
        assert.deepEqual(askedFor(), { ...NOTHING, list: 2, count: 2, cards: 1 });
    });
    await check('a colleague typing shows, and is asked about only until they stop', true, async (page) => {
        await openChat(page);
        world.typing = [{ name: 'Dra. Selftest' }];
        tell({ kind: 'typing', thread: THREAD });
        await arrives(page, 200);
        await page.locator('.msg-typing').getByText('Dra. Selftest').waitFor();
        await pass(page, 4);
        world.typing = [];
        await pass(page, 4);
        await page.locator('.msg-typing').waitFor({ state: 'detached' });
        const then = askedFor();
        assert.deepEqual(then, { ...NOTHING, here: 3 });
        await pass(page, 20);
        assert.deepEqual(askedFor(), then);
    });
    await check('an answer that is lost is asked for again a few seconds later', true, async (page) => {
        await openChat(page);
        world.messages = [{ ...message, id: '9e000000-0000-4000-8000-000000000003', seq: 2, body: 'Second try' }];
        world.failing = 1;
        tell({ kind: 'thread', thread: THREAD });
        await pass(page, 6);
        await page.locator('.msg-timeline').getByText('Second try').waitFor();
        assert.equal(polls(), 2);
    });
    await check('their message came while the connection was down, and ours was sent before it showed: both are on screen in the end', true, async (page) => {
        world.live = false;
        await openChat(page);
        const theirs = { ...message, id: '9e000000-0000-4000-8000-000000000004', seq: 2, body: 'Written meanwhile' };
        const ours = { ...message, id: '9e000000-0000-4000-8000-000000000005', seq: 3, side: 'clinic', mine: true, body: 'Sent by us' };
        // As the API answers: only what came after `after` (theirs is more than 10 seconds old by then).
        await page.route(`**/messaging-api/v1/threads/${THREAD}/messages*`, (route) => {
            if (route.request().method() === 'POST') return route.fulfill({ json: { message: ours, thread: thread() } });
            const after = Number(new URL(route.request().url()).searchParams.get('after'));
            return route.fulfill({ json: { thread: thread(), messages: [theirs, ours].filter((m) => m.seq > after), events: [], typing: [] } });
        });
        await page.locator(`#msg-${THREAD}`).fill('Sent by us');
        await page.locator('.msg-send').click();
        await page.locator('.msg-timeline').getByText('Sent by us').waitFor();
        assert.equal(await page.locator('.msg-timeline').getByText('Written meanwhile').count(), 0);
        await pass(page, 34);
        await page.locator('.msg-timeline').getByText('Written meanwhile').waitFor({ timeout: 2_000 });
        assert.equal(await page.locator('.msg-timeline').getByText('Sent by us').count(), 1);
    });
    await check('an answer that comes after a newer one changes nothing: a conversation just closed stays closed on screen', true, async (page) => {
        await openChat(page);
        let answer = () => {};
        const held = new Promise<void>((ok) => { answer = ok; });
        let first = true;
        await page.route(`**/messaging-api/v1/threads/${THREAD}/messages*`, async (route) => {
            if (!first) return route.fallback();
            first = false;
            asked.push(`/threads/${THREAD}/messages`);
            const json = messaging(`/threads/${THREAD}/messages`, DESK);
            await held;
            await route.fulfill({ json: JSON.parse(JSON.stringify(json)) as object });
        });
        const before = thread();
        tell({ kind: 'thread', thread: THREAD });
        await arrives(page, 200);
        world.status = 'closed';
        tell({ kind: 'thread', thread: THREAD });
        await arrives(page, 200);
        const closed = page.getByText(en.messaging.close.status.finished).first();
        await closed.waitFor();
        assert.equal(before.status, 'open');
        answer();
        await arrives(page, 200);
        assert.equal(polls(), 2);
        assert.ok(await closed.isVisible(), 'the older answer opened it again');
    });
    await check('the appointments beside it couldn\'t be read: they are asked for again within half a minute', true, async (page) => {
        await openChat(page);
        world.cardsFailing = 1;
        tell({ kind: 'appointment', listing: CLINIC, patient: ANA });
        await arrives(page, 1_100);
        assert.equal(times(CARDS), 1);
        await pass(page, 40);
        assert.equal(times(CARDS), 2);
    });
    /** To another page of the site, without loading it anew. */
    const goTo = (page: Page, path: string) => page.evaluate((to) => { history.pushState({}, '', to); window.dispatchEvent(new PopStateEvent('popstate')); }, path);
    await check('leaving the conversation asks for nothing that was known already; unless the connection had been silent: then it asks for everything', true, async (page) => {
        await openChat(page);
        await pass(page, 20);
        await goTo(page, '/messages');
        await pass(page, 4);
        await until(() => live.length === 1 && live[0]!.thread === null, 'not connected again');
        assert.equal(times('/unread'), 0);
        await goTo(page, `/messages/${THREAD}`);
        await pass(page, 4);
        // The network goes away unnoticed, and something happens meanwhile.
        world.silent = true;
        await pass(page, 14);
        world.unread = 4;
        asked = [];
        await goTo(page, '/messages');
        await pass(page, 4);
        assert.equal(times('/unread'), 1);
        await badge(page).getByText('5').waitFor();
    });
    await check('opening a conversation with a history asks for it once; the inbox and the count again once it is read', true, async (page) => {
        world.events = [{ id: 7, kind: 'closed', reason: 'finished', at: at(1), byMe: false, doctorId: null }, { id: 8, kind: 'reopened', at: at(2), byMe: false, doctorId: null }];
        await page.goto(`${site}/messages/${THREAD}`);
        await page.locator('.msg-timeline').getByText('Test message 1').waitFor();
        await until(() => live.length === 1, 'not connected');
        await page.waitForTimeout(1_500);
        await quiet();
        assert.deepEqual([times('/threads'), times('/unread'), times(`/threads/${THREAD}`), polls()], [2, 2, 1, 1]);
    });
    await check('a hidden tab is not connected and asks nothing; back in view it asks for everything once', true, async (page) => {
        await openChat(page);
        const view = (state: string) => page.evaluate((s) => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, value: s });
            document.dispatchEvent(new Event('visibilitychange'));
        }, state);
        await view('hidden');
        await until(() => live.length === 0, 'the connection was kept');
        await pass(page, 60);
        assert.deepEqual([askedFor(), live.length], [NOTHING, 0]);
        await view('visible');
        await pass(page, 2);
        await until(() => live.length === 1, 'not connected again');
        asked = asked.filter((a) => a !== '/live');
        assert.deepEqual(askedFor(), EACH_ONCE);
    });
    for (const [how, silentFor, pause, after, then] of [
        ['ends and is back at once: what happened in between is told again, so nothing is asked', 0, 0, 4, NOTHING],
        ['ends after seconds without a sign of life: everything is asked for once', 6, 0.99, 8, EACH_ONCE],
        ['falls silent: it is made again, and everything is asked for once', 0, 0.5, 28, EACH_ONCE],
    ] as const) {
        await check(`the connection ${how}`, true, async (page) => {
            await openChat(page);
            await page.evaluate((r) => { Math.random = () => r; }, pause);
            await pass(page, 10);
            const was = live[0]!;
            world.silent = silentFor > 0 || how.startsWith('falls');
            await pass(page, silentFor);
            if (how.startsWith('ends')) { world.silent = false; was.end(); }
            await pass(page, after);
            await until(() => live.length === 1 && live[0] !== was, 'not connected again');
            asked = asked.filter((a) => a !== '/live');
            assert.deepEqual(askedFor(), then);
        });
    }
    await check('another person signs in from another tab: the last one\'s count goes, and theirs is asked for', true, async (page) => {
        await page.goto(`${site}/about`);
        await badge(page).getByText('2').waitFor();
        await quiet();
        assert.deepEqual(live.map((c) => c.who), [DESK]);
        asked = [];
        let answer = () => {};
        const held = new Promise<void>((ok) => { answer = ok; });
        await page.route('**/messaging-api/v1/unread', async (route) => { await held; await route.fallback(); });
        const tab = await page.context().newPage();
        await tab.goto(`${site}/robots.txt`);
        const signIn = (event: string, session: object) => tab.evaluate(([e, s]) => {
            localStorage.setItem('sb-selftest-auth-token', JSON.stringify(s));
            const channel = new BroadcastChannel('sb-selftest-auth-token');
            channel.postMessage({ event: e, session: s });
            channel.close();
        }, [event, session] as const);
        await signIn('SIGNED_IN', sessionOf(OTHER));
        await badge(page).waitFor({ state: 'detached' });
        answer();
        await badge(page).getByText(String(OTHERS)).waitFor();
        assert.equal(times('/unread'), 1);
        await until(() => live.length === 1 && live[0]!.who === OTHER, 'still connected as the person before');
        await signIn('TOKEN_REFRESHED', sessionOf(OTHER));
        await page.waitForTimeout(200);
        assert.equal(times('/unread'), 1, 'the same person\'s sign-in renewed is no news');
    });

    const shown = async (page: Page) => {
        await page.getByText(team.practitioners[0]!.name).first().waitFor();
        await page.getByText(reviews[0]!.body).first().waitFor();
        await page.waitForLoadState('networkidle');
    };
    const REST = { provider_replies_within_day: 1, provider_photos: 1, listing_has_team: 1, hotels_near: 2 };
    await check('a profile: one call for the clinic, its doctors and its reviews, six in all', false, async (page) => {
        await page.goto(`${site}/providers/${CLINIC}`);
        await shown(page);
        assert.deepEqual(profileCalls(), { provider_page: 1, ...REST });
    });
    await check('opened again, from a link in the site: only the clinic\'s own row, and no second try at what the database lacks', false, async (page) => {
        await page.goto(`${site}/providers/${CLINIC}`);
        await shown(page);
        await page.evaluate(() => { history.pushState({}, '', '/about'); dispatchEvent(new PopStateEvent('popstate')); });
        await page.getByText(reviews[0]!.body).first().waitFor({ state: 'detached' });
        asked = [];
        await page.goBack();
        await shown(page);
        assert.deepEqual(profileCalls(), { provider_public: 1, provider_photos: 1, listing_has_team: 1, hotels_near: 2 });
    });
    await check('the same in the pop-up over another page', false, async (page) => {
        await page.goto(`${site}/pricing`);
        await page.waitForLoadState('networkidle');
        asked = [];
        await page.evaluate((to) => {
            const usr = { backgroundLocation: { pathname: '/pricing', search: '', hash: '', state: null, key: 'under' } };
            history.pushState({ usr, key: 'over', idx: 1 }, '', to);
            dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
        }, `/providers/${CLINIC}`);
        await page.getByRole('dialog').getByText(reviews[0]!.body).first().waitFor();
        await shown(page);
        assert.deepEqual(profileCalls(), { provider_page: 1, ...REST });
    });
    for (const how of ['timeout', 'missing'] as const) {
        await check(`the one call fails (${how}): the profile opens all the same, its doctors and reviews asked for apart`, false, async (page) => {
            db.page = how;
            await page.goto(`${site}/providers/${CLINIC}`);
            await shown(page);
            assert.deepEqual(profileCalls(), { provider_page: 1, provider_public: 1, provider_team: 1, provider_reviews: 1, ...REST });
        });
    }
    await check('too many reads: Try again, and no second read on its own', false, async (page) => {
        db.page = 'throttled';
        await page.goto(`${site}/providers/${CLINIC}`);
        const retry = page.getByRole('button', { name: 'Try again' });
        await retry.waitFor();
        assert.deepEqual(profileCalls(), { provider_page: 1 });
        db.page = 'ok';
        await retry.click();
        await shown(page);
    });
    await check('a listing not published yet, seen by who manages it: it opens without doctors or reviews', false, async (page) => {
        db.page = 'pending';
        await page.goto(`${site}/providers/${CLINIC}`);
        await page.getByRole('heading', { name: row.name }).first().waitFor();
        await page.waitForLoadState('networkidle');
        assert.equal(times('provider_page'), 1);
        assert.equal(times('provider_public'), 0);
        assert.equal(await page.getByText(team.practitioners[0]!.name).count(), 0);
    });
} finally {
    await browser?.close();
    await server.close();
}
if (!process.exitCode) console.log(`all ${passed} checks passed`);
