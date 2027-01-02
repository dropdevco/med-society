// Self-test for how often the site asks, on the real pages (/messages/:id and /providers/:id) in a real
// browser with a real sign-in: the menu's count is asked for once however many places show it, and is
// never shown to the next person; the inbox and the appointments beside a conversation are asked for
// seldom, and at once when there is news; and a profile brings its team and reviews in one call, and
// still opens when that call fails. Supabase and the messaging API are answered from this file (invented
// people) and nothing else is reached. The demo's sign-in is covered by appointments-pages-selftest.ts.
// Needs Chrome, or Playwright's Chromium (npx playwright install chromium).
//   npx tsx scripts/fewer-requests-selftest.ts
import assert from 'node:assert/strict';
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
const world = { unread: 1, toAnswer: 1, preview: 'Test message 1', events: [] as object[] };
const thread = () => ({
    id: THREAD, listingId: CLINIC, patient: { userId: ANA, name: 'Ana Prueba' }, status: 'open', closeReason: null, quiet: null, askedOf: [], urgent: false, careDone: false, needsReply: false,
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
    if (path === `/threads/${THREAD}`) return { thread: thread(), messages: [message], events: [] };
    if (path === `/threads/${THREAD}/messages`) return { thread: thread(), messages: [], events: world.events, typing: [] };
    if (path === `/threads/${THREAD}/read`) return { thread: thread() };
    if (path === `/listings/${CLINIC}/appointments`) return { requests: [], booked: [], over: [] };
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
        asked.push(path);
        const json = messaging(path, (route.request().headers().authorization ?? '').replace('Bearer token-', ''));
        await route.fulfill(json ? { json } : { status: 404, json: { error: 'not_found' } }).catch(() => undefined);
    });
    return context;
}

let passed = 0;
const server = await createServer({
    configFile: 'vite.config.ts', cacheDir: fileURLToPath(new URL('./.cache/vite-requests', import.meta.url)), server: { host: 'localhost', port: 5197, hmr: false, watch: null }, logLevel: 'error',
    // Strict mode runs every effect twice, in development only: without it the page asks as the live site does.
    plugins: [{ name: 'as-live', enforce: 'pre', transform: (code, id) => (id.endsWith('/src/main.tsx') ? code.replace('import { StrictMode }', 'import { Fragment as StrictMode }') : null) }],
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
        Object.assign(world, { unread: 1, toAnswer: 1, preview: 'Test message 1', events: [] });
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
        await page.waitForLoadState('networkidle');
        asked = [];
    };
    /** Seconds going by on the page, with its requests answered in between. */
    const pass = async (page: Page, seconds: number) => {
        for (let s = 0; s < seconds; s += 2) { await page.clock.runFor(2000); await page.waitForTimeout(15); }
    };

    await check('the menu\'s count is asked for once on opening the inbox, though the menu and the inbox both show it', true, async (page) => {
        await page.goto(`${site}/messages`);
        await page.locator('.msg-appointments').getByText(en.appointments.toAnswer_one.replace('{{count}}', '1')).waitFor();
        await badge(page).getByText('2').waitFor();
        await page.waitForLoadState('networkidle');
        assert.equal(times('/unread'), 1);
    });
    await check('a quiet minute in an open conversation: 15 polls, the count and the list twice, the appointments once', true, async (page) => {
        await openChat(page);
        await pass(page, 60);
        assert.deepEqual(
            { polls: times(`/threads/${THREAD}/messages`), count: times('/unread'), list: times('/threads'), appointments: times(`/listings/${CLINIC}/appointments`), all: asked.length },
            { polls: 15, count: 2, list: 2, appointments: 1, all: 20 },
        );
    });
    await check('a message in another conversation: the list and the appointments are asked for as soon as the count says so', true, async (page) => {
        await openChat(page);
        // Away from the list's own turn, so only the news can have asked for it.
        await pass(page, 10);
        Object.assign(world, { unread: 2, preview: 'Something newer' });
        asked = [];
        await page.evaluate(() => window.dispatchEvent(new Event('ms-messaging-unread')));
        await page.getByText('Something newer').waitFor();
        assert.deepEqual([times('/unread'), times('/threads'), times(`/listings/${CLINIC}/appointments`)], [1, 1, 1]);
        // Fewer waiting is no news.
        world.unread = 1;
        asked = [];
        await page.evaluate(() => window.dispatchEvent(new Event('ms-messaging-unread')));
        await badge(page).getByText('2').waitFor();
        assert.deepEqual([times('/unread'), times('/threads')], [1, 0]);
    });
    await check('what a colleague does in the open conversation reaches the list with the next poll, and only once', true, async (page) => {
        await openChat(page);
        world.events = [{ id: 5, kind: 'urgent', at: at(2), byMe: false, doctorId: null }];
        world.preview = 'Changed by a colleague';
        await pass(page, 4);
        await page.getByText('Changed by a colleague').waitFor();
        assert.equal(times('/threads'), 1);
        await pass(page, 12);
        assert.equal(times('/threads'), 1, 'the same line comes again with the polls after it');
    });
    await check('another person signs in from another tab: the last one\'s count goes, and theirs is asked for', true, async (page) => {
        await page.goto(`${site}/about`);
        await badge(page).getByText('2').waitFor();
        await page.waitForLoadState('networkidle');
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
