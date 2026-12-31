// Self-test for things only a browser shows, on the real pages: a link to a message still ends
// at that message once the patient's appointments load after it, and unsaved appointment settings
// aren't lost by a link in the site or the Back button; and someone who agreed to an earlier privacy
// notice is shown what changed and asked to agree again. The site runs here with the messaging demo
// on; the messaging API is answered from this file (invented people) and nothing else is reached.
// Needs Chrome, or Playwright's Chromium (npx playwright install chromium).
//   npx tsx scripts/appointments-pages-selftest.ts
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer } from 'vite';
import en from '../src/i18n/locales/en.json';
import es from '../src/i18n/locales/es.json';
import { NOTICE } from '../src/lib/messagingNotice';

Object.assign(process.env, { VITE_MESSAGING: 'on', VITE_MESSAGING_DEMO: 'on', VITE_MESSAGING_API_URL: '' });
const [CLINIC, DOCTOR, DESK, ANA, THREAD] = ['c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001'];
const TYPE = 'ce000000-0000-4000-8000-000000000001';
const at = (minutes: number) => new Date(Date.parse('2027-01-04T16:00:00Z') + minutes * 60_000).toISOString();
const messageId = (n: number) => `9e000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const thread = {
    id: THREAD, listingId: CLINIC, patient: { userId: ANA, name: 'Ana Prueba' }, status: 'open', closeReason: null, quiet: null, askedOf: [], urgent: false, careDone: false, needsReply: false,
    waitingSince: null, waitingOn: [], careTeam: [], createdAt: at(0), lastMessageAt: at(40), lastPatientMessageAt: at(40), lastClinicMessageAt: null,
    me: { role: 'front_desk', canRead: true, canReply: true, doctorId: null, onCareTeam: false }, unread: 0,
    lastMessage: { seq: 40, side: 'patient', mine: false, at: at(40), preview: 'Test message 40', takenBack: false, teamOnly: false, senderDoctorId: null, senderName: null },
};
const messages = Array.from({ length: 40 }, (_, i) => ({
    id: messageId(i + 1), seq: i + 1, side: 'patient', mine: false, body: `Test message ${i + 1}`, takenBack: false, takenBackAt: null, teamOnly: false,
    senderDoctorId: null, mentions: [], aboutDoctorId: null, senderName: null, clientId: null, createdAt: at(i + 1), takeBackUntil: null, flaggedAt: null,
}));
const doctor = { ref: DOCTOR, kind: 'doctor', name: 'Dr. Demo López' };
const appointments = {
    canSet: true, accepting: true, timeZone: 'America/Denver', people: [doctor], bookedTo: null, requests: [], over: [], googleCalendar: 'none',
    booked: [{
        id: 'af000000-0000-4000-8000-000000000002', listingId: CLINIC, status: 'confirmed', typeId: TYPE, type: { kind: 'checkup', name: null }, minutes: 30, note: null, with: doctor, times: ['2027-03-19T16:00:00.000Z'],
        startsAt: '2027-03-19T16:00:00.000Z', timeZone: 'America/Denver', cancelledBy: null, moves: null, moveAsked: false, threadId: THREAD, createdAt: at(60), updatedAt: at(60), patient: thread.patient,
    }],
};
const hours = { mon: [['09:00', '14:00']], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] };
const settings = {
    version: 1, accepting: true, noticeDays: 1, monthsAhead: 12, closures: [], openings: [], listingId: CLINIC, timeZone: 'America/Denver', listingHours: hours, doctors: [{ ref: DOCTOR, name: doctor.name }],
    calendars: [{ ref: CLINIC, kind: 'clinic', name: null, hours, capacity: 1 }, { ...doctor, hours: null, capacity: 1 }],
    types: [{ id: TYPE, kind: 'checkup', name: null, minutes: 30, gapMinutes: 0, needsAppointment: true, note: null, calendars: [DOCTOR] }],
};
/** The appointments beside a conversation wait here until a check lets them through. */
let cards: Promise<void> = Promise.resolve();
/** The patient, for the checks of the privacy notice: which one she last agreed to, and what the page sent to agree. */
const patient = { on: false, agreedTo: '2026-12-08' as string | null, sent: [] as unknown[] };
const consent = () => ({ noticeVersion: NOTICE.version, state: patient.agreedTo === NOTICE.version ? 'agreed' : patient.agreedTo ? 'outdated' : 'none', since: null, agreedTo: patient.agreedTo });
async function answer(path: string, body: unknown): Promise<unknown> {
    if (path === '/consent') {
        if (body) { patient.sent.push(body); patient.agreedTo = (body as { version: string }).version; }
        return consent();
    }
    if (patient.on) {
        if (path === '/me') return { userId: ANA, source: 'demo', googleCalendar: true, listings: [], doctorAt: [], demo: { name: 'Ana Prueba', role: 'Patient' } };
        if (path === '/unread') return { threads: 0, appointments: { clinic: false, mine: true, toAnswer: 0 } };
        if (path === '/me/appointments') return { appointments: [] };
        if (path === '/me/erasure') return { erasure: null };
    }
    if (path === '/me') return { userId: DESK, source: 'demo', googleCalendar: true, listings: [CLINIC], doctorAt: [], demo: { name: 'Front desk', role: 'Front desk' } };
    if (path === '/unread') return { threads: 0, appointments: { clinic: true, mine: false, toAnswer: 0 } };
    if (path === '/demo/people') return { people: [{ token: `demo:${DESK}`, userId: DESK, name: 'Front desk', role: 'Front desk' }] };
    if (path === '/threads') return { threads: [thread], hasMore: false };
    if (path === `/threads/${THREAD}`) return { thread, messages, events: [], hasMore: false };
    if (path === `/threads/${THREAD}/messages`) return { thread, messages: [], events: [], typing: [] };
    if (path === `/threads/${THREAD}/read`) return { thread };
    if (path === `/listings/${CLINIC}/appointments`) { await cards; return appointments; }
    if (path === `/listings/${CLINIC}/booking/settings`) return settings;
    if (path === `/listings/${CLINIC}/google-calendar`) return { listingId: CLINIC, invented: false, mine: false, matches: {}, chosen: [], own: {}, status: 'off', calendars: null };
    return null;
}

let passed = 0;
const server = await createServer({ configFile: 'vite.config.ts', cacheDir: fileURLToPath(new URL('./.cache/vite-pages', import.meta.url)), server: { host: 'localhost', port: 5196, hmr: false, watch: null }, logLevel: 'error' });
let browser: Browser | undefined;
try {
    await server.listen();
    const site = `http://localhost:${(server.httpServer!.address() as AddressInfo).port}`;
    browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }))
        .catch(() => { throw new Error('no browser to test with: install Chrome, or run npx playwright install chromium'); });
    const context = await browser.newContext({ viewport: { width: 1100, height: 760 }, locale: 'en-US' });
    await context.addInitScript((who) => localStorage.setItem('ms-messaging-demo-person', who), `demo:${DESK}`);
    await context.route((url) => url.origin !== site, (route) => route.abort());
    await context.route('**/messaging-api/v1/**', async (route) => {
        const json = await answer(new URL(route.request().url()).pathname.replace('/messaging-api/v1', ''), route.request().postDataJSON());
        await route.fulfill(json ? { json } : { status: 404, json: { error: 'not_found' } }).catch(() => undefined);
    });
    const check = async (label: string, fn: (page: Page) => Promise<void>) => {
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        try { await fn(page); passed += 1; console.log(`ok   ${label}`); }
        catch (err) { console.error(`FAIL ${label}\n     ${err instanceof Error ? err.message : err}`); process.exitCode = 1; }
        finally { await page.close(); }
    };
    // The first visit builds the site's packages, which can take a while and reloads the page.
    const first = await context.newPage();
    await first.goto(`${site}/appointments/clinic/settings`, { timeout: 60_000 });
    await first.locator('.ap-savebar').waitFor({ timeout: 60_000 });
    await first.close();

    /** Whether that message is on screen in the conversation, and whether the end is. */
    const seen = (page: Page, id: string) => page.evaluate((anchor) => {
        const list = document.querySelector('.msg-timeline')!;
        const [box, m] = [list.getBoundingClientRect(), document.getElementById(anchor)!.getBoundingClientRect()];
        return { message: m.top >= box.top - 1 && m.bottom <= box.bottom + 1, end: list.scrollTop + list.clientHeight >= list.scrollHeight - 24 /* its padding */ };
    }, `msg-m-${id}`);
    /** Opens the conversation and has its appointment arrive after its messages; `between`: what the person does meanwhile. */
    const openChat = async (page: Page, hash: string, between: () => Promise<void> = async () => undefined) => {
        let arrive = () => {};
        cards = new Promise((ok) => { arrive = ok; });
        try {
            await page.goto(`${site}/messages/${THREAD}${hash}`);
            await page.locator(`#msg-m-${messageId(40)}`).waitFor();
            await between();
        } finally { arrive(); }
        await page.locator('.msg-timeline').getByText(en.appointments.kind.checkup).first().waitFor({ state: 'attached' });
        await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
    };
    await check('a link to a message ends at it, though the patient\'s appointment arrives after', async (page) => {
        await openChat(page, `#msg-m-${messageId(3)}`);
        assert.deepEqual(await seen(page, messageId(3)), { message: true, end: false });
    });
    await check('whoever scrolled on from it isn\'t taken back, nor to the end', async (page) => {
        await openChat(page, `#msg-m-${messageId(3)}`, async () => {
            await page.locator('.msg-timeline').hover();
            await page.mouse.wheel(0, 500);
            await page.waitForFunction((anchor) => document.getElementById(anchor)!.getBoundingClientRect().bottom < 0, `msg-m-${messageId(3)}`);
        });
        assert.deepEqual(await seen(page, messageId(3)), { message: false, end: false });
    });
    await check('without a link it opens at the end, the appointment included', async (page) => {
        await openChat(page, '');
        assert.equal((await seen(page, messageId(3))).end, true);
    });

    const words = en.appointments.settings;
    const dialog = (page: Page) => page.locator('dialog.ms-confirm');
    const tab = (page: Page) => page.locator('.ap-bar nav a', { hasText: en.appointments.clinic.tab });
    const path = (page: Page) => new URL(page.url()).pathname;
    /** The settings, reached from the clinic's list so there is somewhere to go back to; `change`: with something unsaved. */
    const openSettings = async (page: Page, change: boolean) => {
        await page.goto(`${site}/appointments/clinic`);
        await page.locator('.ap-bar nav a', { hasText: words.tab }).click();
        const taking = page.getByLabel(words.accepting);
        await taking.waitFor();
        if (change) await taking.uncheck();
        return taking;
    };
    await check('unsaved settings: a tab or a link in the site\'s menu asks first; "no" keeps the page and what was typed', async (page) => {
        const taking = await openSettings(page, true);
        for (const link of [tab(page), page.locator('a[href="/"]').first()]) {
            await link.click();
            await dialog(page).getByText(words.leave).waitFor();
            await dialog(page).locator('.ms-confirm-no').click();
            await dialog(page).waitFor({ state: 'detached' });
            assert.deepEqual([path(page), await taking.isChecked()], ['/appointments/clinic/settings', false]);
        }
        await page.locator('.ap-bar nav a[aria-current="page"]').click();
        assert.equal(await dialog(page).count(), 0, 'the tab one is on goes nowhere');
        await tab(page).click();
        await dialog(page).getByRole('button', { name: words.discard }).click();
        await page.waitForURL(`${site}/appointments/clinic`);
        await taking.waitFor({ state: 'detached' });
    });
    await check('unsaved settings: the Back button asks too, and goes back only on a yes', async (page) => {
        const taking = await openSettings(page, true);
        for (let times = 0; times < 2; times += 1) {
            await page.evaluate(() => window.history.back());
            await dialog(page).waitFor();
            await page.waitForURL(`${site}/appointments/clinic/settings`);
            await dialog(page).locator('.ms-confirm-no').click();
            await dialog(page).waitFor({ state: 'detached' });
            assert.equal(await taking.isChecked(), false);
        }
        await page.evaluate(() => window.history.back());
        await dialog(page).getByRole('button', { name: words.discard }).click();
        await page.waitForURL(`${site}/appointments/clinic`);
        await taking.waitFor({ state: 'detached' });
    });
    await check('with nothing unsaved, both go straight there', async (page) => {
        const taking = await openSettings(page, false);
        await tab(page).click();
        await taking.waitFor({ state: 'detached' });
        assert.deepEqual([path(page), await dialog(page).count()], ['/appointments/clinic', 0]);
        await page.evaluate(() => window.history.back());
        await taking.waitFor();
        await page.evaluate(() => window.history.back());
        await taking.waitFor({ state: 'detached' });
        assert.deepEqual([path(page), await dialog(page).count()], ['/appointments/clinic', 0]);
    });

    const asked = en.messaging.consent;
    const agreement = (page: Page) => page.locator('dialog.ms-consent');
    for (const [where, address] of [['Messages', '/messages'], ['My appointments', '/appointments']] as const) await check(`the privacy notice changed: ${where} says so, shows what changed, and asks her to agree again`, async (page) => {
        Object.assign(patient, { on: true, agreedTo: '2026-12-08', sent: [] });
        try {
            await page.goto(`${site}${address}`);
            const note = page.locator('.msg-consent-update');
            await note.getByText(asked.ui.updatedTitle).waitFor();
            await note.getByRole('button', { name: asked.ui.review }).click();
            const box = agreement(page);
            await box.getByText(asked.ui.updatedIntro).waitFor();
            assert.deepEqual(await box.locator('li').allTextContents(), asked.updates['2026-12-30']);
            const [tick, agree] = [box.getByRole('checkbox'), box.locator('.ms-confirm-yes')];
            assert.deepEqual([await tick.isChecked(), await agree.isDisabled(), await box.locator('a').getAttribute('href')], [false, true, '/messages/privacy']);
            // Not now: nothing is recorded, and it goes on saying so.
            await box.locator('.ms-confirm-no').click();
            await box.waitFor({ state: 'detached' });
            assert.deepEqual([patient.sent.length, await note.count()], [0, 1]);
            await note.getByRole('button').click();
            await tick.check();
            await agree.click();
            await note.waitFor({ state: 'detached' });
            assert.deepEqual(patient.sent, [{ version: NOTICE.version, language: 'en' }]);
        } finally { patient.on = false; }
    });
    await check('the privacy notice: nothing to review for someone who agreed to this one, nor for someone who never agreed; its page says what changed', async (page) => {
        try {
            for (const agreedTo of [NOTICE.version, null]) {
                Object.assign(patient, { on: true, agreedTo });
                await page.goto(`${site}/messages`);
                await page.locator('.msg-consent-line:not(.msg-rights)').waitFor();
                assert.equal(await page.locator('.msg-consent-update').count(), 0, String(agreedTo));
            }
            await page.evaluate(() => localStorage.setItem('medsociety-language', 'es'));
            await page.goto(`${site}/messages/privacy`);
            await page.getByRole('heading', { name: es.messaging.consent.ui.whatChanged }).waitFor();
            assert.deepEqual(await page.locator('.msg-notice-changes li').allTextContents(), es.messaging.consent.updates['2026-12-30']);
        } finally { patient.on = false; await page.evaluate(() => localStorage.setItem('medsociety-language', 'en')); }
    });
} finally {
    await browser?.close();
    await server.close();
}
if (!process.exitCode) console.log(`all ${passed} checks passed`);
