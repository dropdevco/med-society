// Self-test for things only a browser shows, on the real pages: a link to a message still ends
// at that message once the patient's appointments load after it, and unsaved appointment settings
// aren't lost by a link in the site or the Back button; the clinic's list loads by day, and an answer
// half written stays while it does; a doctor changes their own hours in My hours, and the clinic sees
// that they did; and someone who agreed to an earlier privacy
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

Object.assign(process.env, { VITE_MESSAGING: 'on', VITE_MESSAGING_DEMO: 'on', VITE_NEW_APPOINTMENTS: '', VITE_MESSAGING_API_URL: '' });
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
    canSet: true, accepting: true, timeZone: 'America/Denver', people: [doctor], booked: 1, requests: [] as object[], over: [], googleCalendar: 'none',
};
const booked = [{
        id: 'af000000-0000-4000-8000-000000000002', listingId: CLINIC, status: 'confirmed', typeId: TYPE, type: { kind: 'checkup', name: null }, minutes: 30, note: null, with: doctor, times: ['2027-03-19T16:00:00.000Z'],
        startsAt: '2027-03-19T16:00:00.000Z', timeZone: 'America/Denver', cancelledBy: null, moves: null, moveAsked: false, threadId: THREAD, createdAt: at(60), updatedAt: at(60), patient: thread.patient,
}];
const hours = { mon: [['09:00', '14:00']], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] };
const settings = {
    version: 1, accepting: true, noticeDays: 1, monthsAhead: 12, closures: [], openings: [], listingId: CLINIC, timeZone: 'America/Denver', listingHours: hours, doctors: [{ ref: DOCTOR, name: doctor.name }],
    calendars: [{ ref: CLINIC, kind: 'clinic', name: null, hours, capacity: 1 }, { ...doctor, hours: null, capacity: 1 }],
    types: [{ id: TYPE, kind: 'checkup', name: null, minutes: 30, gapMinutes: 0, needsAppointment: true, note: null, calendars: [DOCTOR] }],
};
/** What a patient can come for without an appointment: laboratory tests, with one of its two rooms only early on Mondays. */
const ROOM = 'ca000000-0000-4000-8000-000000000001';
const booking = {
    listingId: CLINIC, accepting: true, timeZone: 'America/Denver', from: '2027-01-02', to: '2027-12-31', closures: [], openings: [] as object[], own: false, deleting: false,
    calendars: [{ ref: ROOM, kind: 'department', name: 'Room one', hours: hours as typeof hours | null }, { ref: ROOM.replace(/1$/, '2'), kind: 'department', name: 'Room two', hours }],
    types: [{ id: TYPE, kind: 'lab', name: null, minutes: 15, needsAppointment: false, note: null, calendars: [ROOM, ROOM.replace(/1$/, '2')], hours: { [ROOM]: { mon: [['08:00', '09:00']] } } as object | undefined }],
};
/** The appointments beside a conversation wait here until a check lets them through. */
let cards: Promise<void> = Promise.resolve();
/** The patient, for the checks of the privacy notice: which one she last agreed to, and what the page sent to agree. */
const patient = { on: false, agreedTo: '2026-12-08' as string | null, sent: [] as unknown[], booked: [] as object[] };
const consent = () => ({ noticeVersion: NOTICE.version, state: patient.agreedTo === NOTICE.version ? 'agreed' : patient.agreedTo ? 'outdated' : 'none', since: null, agreedTo: patient.agreedTo });
/** A busy clinic, for the checks of its list: two doctors, a request nobody chose a doctor for, and 90 booked, three a day. `asked`: what the page asked for. */
const DOCTOR2 = 'd1000000-0000-4000-8000-000000000002';
const busy = { on: false, asked: [] as { path: string; query: URLSearchParams; search: string | null }[] };
const doctor2 = { ...doctor, ref: DOCTOR2, name: 'Dra. Demo Ruiz' };
const many = Array.from({ length: 90 }, (_, i) => {
    const startsAt = new Date(Date.parse('2027-03-01T16:00:00Z') + Math.floor(i / 3) * 86_400_000 + (i % 3) * 3_600_000).toISOString();
    return { ...booked[0]!, id: `af000000-0000-4000-8000-${String(1000 + i).padStart(12, '0')}`, startsAt, times: [startsAt], with: i % 2 ? doctor2 : doctor, patient: { userId: ANA, name: `Paciente ${i + 1}` } };
});
const asking = { ...booked[0]!, id: 'af000000-0000-4000-8000-000000000900', status: 'requested', startsAt: null, with: null, threadId: null, times: ['2027-03-02T17:00:00.000Z', '2027-03-03T17:00:00.000Z'], patient: { userId: ANA, name: 'Ana Prueba' }, createdAt: at(0) };
function busyAnswer(path: string, query: URLSearchParams, search: string | null): unknown {
    busy.asked.push({ path, query, search });
    const theirs = many.filter((v) => !query.get('calendar') || v.with.ref === query.get('calendar'));
    if (path === '') return { ...appointments, people: [doctor, doctor2], booked: 50, requests: [asking] };
    if (path === '/booked') { const n = Math.ceil(Number(query.get('count')) / 3) * 3; return { booked: theirs.slice(0, n), later: theirs.length > n }; }
    if (path === '/month') {
        const day = query.get('day')!;
        const days = [...new Set(theirs.map((v) => v.startsAt.slice(0, 10)))];
        return {
            month: query.get('month'), day, calendar: query.get('calendar') || null, more: false, next: days.find((d) => d > day) ?? null, booked: theirs.filter((v) => v.startsAt.startsWith(day)),
            days: days.filter((d) => d.startsWith(query.get('month')!)).map((d) => ({ day: d, n: theirs.filter((v) => v.startsAt.startsWith(d)).length })),
        };
    }
    if (path === '/find') return { more: false, requests: [], booked: [], over: [{ ...booked[0]!, id: 'af000000-0000-4000-8000-000000000901', startsAt: '2024-05-06T16:00:00.000Z', number: 'K7M4-Q2XR', patient: { userId: ANA, name: 'María Ñúñez' } }] };
    if (path === '/request') return { request: { ...asking, choices: [doctor, doctor2], free: Object.fromEntries(asking.times.map((t) => [t, [DOCTOR, DOCTOR2]])), googleBusy: {}, dayHas: { [asking.times[0]!]: { [DOCTOR]: 2 } } } };
    if (path === '/day') return { day: query.get('day'), timeZone: 'America/Denver', hours: null, busy: [], free: null, googleUnread: false };
    return null;
}
/** A doctor at two clinics, for the checks of My hours. `at`: what each clinic has of theirs; `sent`: what the page saved. */
const CLINIC2 = 'c1000000-0000-4000-8000-000000000002';
const everyoneOff = { ref: null, from: '2027-02-01', to: '2027-02-01' };
const theirsAt = (clinicId: string) => ({
    clinicId, ref: DOCTOR, stamp: 's1', timeZone: 'America/Denver', ready: true, does: [TYPE], hours: { mon: [['09:00', '14:00']] } as Record<string, string[][]> | null, clinicHours: hours,
    types: [{ id: TYPE, kind: 'checkup', name: null, minutes: 30, needsAppointment: true, hours: null, onlyTheirs: false }] as { id: string; hours: unknown }[],
    closures: [everyoneOff] as object[], openings: [] as object[], changes: [] as object[], bookedOutside: 0,
});
const mine = { on: false, team: false, /** Two doctors' listings at the first clinic, both theirs. */ twice: false, at: {} as Record<string, ReturnType<typeof theirsAt>>, sent: [] as { clinic: string; body: Record<string, unknown> }[], outside: 0 };
function hoursAnswer(clinic: string, body: unknown): unknown {
    const now = mine.at[clinic]!;
    if (!body) return now;
    const b = body as { stamp: string; does: string[]; hours: typeof now.hours; typeHours: Record<string, unknown>; closures: object[]; openings: object[] };
    mine.sent.push({ clinic, body: { ...b } });
    if (b.stamp !== now.stamp) return { error: 'settings_changed' };
    return Object.assign(now, { stamp: `${now.stamp}+`, does: b.does, hours: b.hours, types: now.types.map((x) => ({ ...x, hours: b.typeHours[x.id] ?? null })), closures: [everyoneOff, ...b.closures], openings: b.openings, changes: [{ ref: DOCTOR, what: ['hours'], byDoctor: true, at: new Date().toISOString() }], bookedOutside: mine.outside });
}
async function answer(path: string, body: unknown, query: URLSearchParams, search: string | null): Promise<unknown> {
    const at = `/listings/${CLINIC}/appointments`;
    if (busy.on && path.startsWith(at)) return busyAnswer(path.slice(at.length), query, search);

    if (path === '/consent') {
        if (body) { patient.sent.push(body); patient.agreedTo = (body as { version: string }).version; }
        return consent();
    }
    if (patient.on) {
        if (path === '/me') return { userId: ANA, source: 'demo', googleCalendar: true, listings: [], doctorAt: [], demo: { name: 'Ana Prueba', role: 'Patient' } };
        if (path === '/unread') return { threads: 0, appointments: { clinic: false, mine: true, toAnswer: 0 } };
        if (path === `/listings/${CLINIC}/booking`) return booking;
        if (path === '/me/appointments') return { appointments: patient.booked };
        if (path === '/me/erasure') return { erasure: null };
    }
    if (mine.on) {
        if (path === '/me') return { userId: 'e1000000-0000-4000-8000-000000000001', source: 'demo', googleCalendar: true, listings: mine.team ? [CLINIC] : [], doctorAt: [...Object.keys(mine.at).map((clinicId) => ({ clinicId, doctorId: DOCTOR })), ...(mine.twice ? [{ clinicId: CLINIC, doctorId: DOCTOR2 }] : [])], demo: { name: doctor.name, role: 'Doctor' } };
        if (path === `/doctors/${DOCTOR}/hours`) return hoursAnswer(query.get('clinic')!, body);
        if (path === `/doctors/${DOCTOR2}/hours`) return { ...theirsAt(CLINIC), ref: DOCTOR2 };
        if (path === `/listings/${CLINIC}/booking/settings`) return mine.team ? settings : { error: 'not_yours' };
    }
    if (path === '/me') return { userId: DESK, source: 'demo', googleCalendar: true, listings: [CLINIC], doctorAt: [], demo: { name: 'Front desk', role: 'Front desk' } };
    if (path === '/unread') return { threads: 0, appointments: { clinic: true, mine: false, toAnswer: 0 } };
    if (path === '/demo/people') return { listings: { [CLINIC]: 'Clínica Demo', [CLINIC2]: 'Clínica Demo Dos', [DOCTOR]: doctor.name, [DOCTOR2]: doctor2.name }, people: [{ token: `demo:${DESK}`, userId: DESK, name: 'Front desk', role: 'Front desk' }] };
    if (path === '/threads') return { threads: [thread], hasMore: false };
    if (path === `/threads/${THREAD}`) return { thread, messages, events: [], hasMore: false };
    if (path === `/threads/${THREAD}/messages`) return { thread, messages: [], events: [], typing: [] };
    if (path === `/threads/${THREAD}/read`) return { thread };
    if (path === at) { await cards; return query.has('patient') ? { requests: [], booked, over: [] } : appointments; }
    if (path === `${at}/booked`) return { booked, later: false };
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
        const url = new URL(route.request().url());
        const json = await answer(url.pathname.replace('/messaging-api/v1', ''), route.request().postDataJSON(), url.searchParams, route.request().headers()['x-search'] ?? null);
        const refused = (json as { error?: string } | null)?.error;
        await route.fulfill(json ? { json, status: refused === 'settings_changed' ? 409 : refused ? 403 : 200 } : { status: 404, json: { error: 'not_found' } }).catch(() => undefined);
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

    const list = en.appointments.clinic;
    /** The busy clinic's page, with its request opened and the second time and doctor chosen: an answer half written. */
    const openBusy = async (page: Page, view: 'list' | 'calendar') => {
        Object.assign(busy, { on: true, asked: [] });
        await page.addInitScript((v) => localStorage.setItem('ms-appointments-view', v), view);
        await page.goto(`${site}/appointments/clinic`);
        await page.locator('.ap-ask .ap-line').waitFor();
        assert.ok(!busy.asked.some((a) => a.path === '/request'), 'who can take it is only asked for once it is opened');
        await page.locator('.ap-ask .ap-line').click();
        await page.getByText(list.dayHas_other.replace('{{who}}', doctor.name).replace('{{count}}', '2')).waitFor();
        await page.locator('.ap-choice').nth(1).click();
        return async () => {
            assert.deepEqual(await page.locator('.ap-choice input').evaluateAll((all) => all.map((x) => (x as HTMLInputElement).checked)), [false, true]);
            assert.equal(new Set(busy.asked.filter((a) => a.path === '/request').map((a) => a.query.get('id'))).size, 1);
        };
    };
    const choose = async (page: Page, name: string) => {
        await page.getByLabel(list.withWhom, { exact: true }).last().click();
        await page.getByRole('option', { name }).click();
    };
    const lines = (page: Page) => page.locator('.ap-shelf .ap-fold .ap-line').count();
    await check('the clinic\'s list: the first days, more when asked, one doctor\'s; an answer half written stays as it was', async (page) => {
        try {
            const kept = await openBusy(page, 'list');
            await page.getByText('Paciente 30', { exact: true }).waitFor();
            assert.equal(await lines(page), 30);
            for (const n of [60, 90]) {
                await page.getByRole('button', { name: list.showLater }).click();
                await page.getByText(`Paciente ${n}`, { exact: true }).waitFor();
                assert.equal(await lines(page), n);
            }
            assert.equal(await page.getByRole('button', { name: list.showLater }).count(), 0, 'that is all of them');
            await choose(page, doctor2.name);
            await page.getByText('Paciente 1', { exact: true }).waitFor({ state: 'detached' });
            await page.getByText('Paciente 2', { exact: true }).waitFor();
            const last = busy.asked.filter((a) => a.path === '/booked').at(-1)!;
            assert.deepEqual([last.query.get('calendar'), last.query.get('count')], [DOCTOR2, '30'], 'hers, from the start');
            await kept();
        } finally { busy.on = false; }
    });
    await check('the clinic\'s calendar: how many each day, one day\'s own, the next that has any', async (page) => {
        try {
            const kept = await openBusy(page, 'calendar');
            await page.getByRole('button', { name: /March 1/ }).last().click();
            await page.locator('.ap-when').getByText('Paciente 3', { exact: true }).waitFor();
            const day = (n: number) => page.locator('.ap-when .ms-cal-day').nth(n - 1).locator('small').textContent();
            assert.deepEqual([await lines(page), await day(1), await day(30), await day(31)], [3, '3', '3', '']);
            await page.locator('.ap-when .ms-cal-day').nth(30).click();
            await page.locator('.ap-when').getByText(list.dayEmpty).waitFor();
            await choose(page, doctor2.name);
            await page.waitForFunction(() => document.querySelector('.ap-when .ms-cal-day small')?.textContent === '1');
            await kept();
        } finally { busy.on = false; }
    });
    await check('the clinic\'s search: finds one from years ago, sends the name in a header and never in an address', async (page) => {
        try {
            const kept = await openBusy(page, 'list');
            const box = page.getByLabel(en.appointments.find.patient);
            await box.fill('maria nunez');
            await page.locator('.ap-over').getByText('María Ñúñez').waitFor();
            assert.deepEqual([await lines(page), await page.locator('.ap-ask').isVisible()], [0, false], 'only what matches');
            const found = busy.asked.filter((a) => a.path === '/find');
            assert.deepEqual(found.map((a) => [decodeURIComponent(a.search!), /maria/i.test(a.query.toString())]), [['maria nunez', false]], 'asked once, after the typing');
            // By its number, however it is typed: it isn't dropped again for not being in the name.
            for (const typed of ['k7m4q2xr', 'K7M4-Q2']) {
                await box.fill('');
                await page.getByText('Paciente 1', { exact: true }).waitFor();
                await box.fill(typed);
                await page.locator('.ap-over').getByText('K7M4-Q2XR').waitFor();
                assert.equal(await lines(page), 0, typed);
            }
            await box.fill('');
            await page.getByText('Paciente 1', { exact: true }).waitFor();
            await kept();
        } finally { busy.on = false; }
    });

    await check('My appointments: a confirmed one shows its number, a request has none, and an older server that doesn\'t say is fine', async (page) => {
        const one = { ...booked[0]!, patient: undefined };
        Object.assign(patient, { on: true, agreedTo: NOTICE.version, booked: [{ ...one, number: 'K7M4-Q2XR' }, { ...one, id: asking.id, status: 'requested', startsAt: null, number: null }] });
        try {
            await page.goto(`${site}/appointments`);
            await page.locator('.ap-number').getByText('K7M4-Q2XR').waitFor();
            assert.deepEqual(await page.locator('.ap-number').allTextContents(), [`${en.appointments.number} K7M4-Q2XR`]);
            patient.booked = [one];
            await page.reload();
            await page.locator('.ap-card').waitFor();
            assert.equal(await page.locator('.ap-number').count(), 0);
        } finally { Object.assign(patient, { on: false, booked: [] }); }
    });

    const own = en.appointments.hours;
    /** My hours, as a doctor at these clinics. */
    const openHours = async (page: Page, clinics = [CLINIC], change: Partial<ReturnType<typeof theirsAt>> = {}) => {
        Object.assign(mine, { on: true, team: false, sent: [], outside: 0, at: Object.fromEntries(clinics.map((id) => [id, { ...theirsAt(id), ...change }])) });
        await page.goto(`${site}/appointments/hours`);
        await page.getByRole('heading', { name: own.title }).waitFor();
    };
    const dayOf = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true });
    const saveIt = (page: Page) => page.locator('.ap-savebar').getByRole('button', { name: words.save, exact: true });
    await check('without VITE_NEW_APPOINTMENTS, the tabs are the released ones and the new pages aren\'t there', async (page) => {
        await page.goto(`${site}/appointments/clinic`);
        await tab(page).waitFor();
        assert.deepEqual(await page.locator('.ap-bar nav a').allTextContents(), [en.appointments.clinic.tab, words.tab]);
        for (const path of ['hours', 'services']) {
            await page.goto(`${site}/appointments/clinic/${path}`);
            await page.getByRole('heading', { name: en.pageNotFound.title }).waitFor();
            assert.equal(await page.locator('.su-page, .ap-bar').count(), 0);
        }
    });
    await check('My hours: a doctor changes their week; only what is theirs is sent, and it says what is booked outside it', async (page) => {
        try {
            await openHours(page);
            await dayOf(page, 'Tuesday').check();
            const off = page.locator('.ap-rows li', { hasText: en.appointments.settings.everyone });
            assert.deepEqual([await off.count(), await off.getByRole('button').count()], [1, 0], 'the whole clinic\'s day off is there to read, not to remove');
            mine.outside = 2;
            await saveIt(page).click();
            await page.getByText(own.bookedOutside_other.replace('{{count}}', '2')).waitFor();
            await page.locator('.ap-changes').getByText('You changed the usual week').waitFor();
            const [{ clinic, body }] = mine.sent as [typeof mine.sent[number]];
            assert.deepEqual([mine.sent.length, clinic, body.stamp, body.closures, body.openings, Object.keys(body).sort()], [1, CLINIC, 's1', [], [], ['closures', 'does', 'hours', 'openings', 'stamp', 'typeHours']]);
            assert.equal(await page.getByRole('heading', { name: own.kinds.title }).count(), 0, 'one kind of appointment: their week says it all');
            assert.deepEqual([(body.hours as typeof hours).mon, (body.hours as typeof hours).tue.length], [[['09:00', '14:00']], 1]);
            assert.equal(await saveIt(page).isDisabled(), true, 'nothing left to save');
        } finally { mine.on = false; }
    });
    await check('hours for each kind: a doctor keeps check-ups to the mornings in three taps, and the clinic sees and changes the same', async (page) => {
        const XRAY = 'ce000000-0000-4000-8000-000000000004';
        const row = (name: string) => page.locator('.ap-kinds ~ .ap-lines > li').filter({ has: page.getByText(name, { exact: true }) });
        try {
            const xray = { id: XRAY, kind: 'xray', name: null, minutes: 20, needsAppointment: true, hours: null, onlyTheirs: false };
            await openHours(page, [CLINIC], { hours: { mon: [['09:00', '18:00']] }, does: [TYPE, XRAY], types: [...theirsAt(CLINIC).types, xray] });
            const checkup = row(en.appointments.kind.checkup);
            await checkup.getByText(own.kinds.any).waitFor();
            await checkup.locator('.ap-line').click();
            await checkup.locator('.ap-choice', { hasText: own.kinds.certain }).click();
            await checkup.getByRole('button', { name: own.kinds.morning }).click();
            assert.match(await checkup.locator('.ap-line small').innerText(), /^Mon 9:00.AM – 1:00.PM$/);
            // A day outside their week is said, and not claimed on the line.
            await checkup.getByRole('checkbox', { name: 'Tuesday' }).check();
            await checkup.getByText(own.kinds.outside).waitFor();
            assert.ok(!(await checkup.locator('.ap-line small').innerText()).includes('Tue'));
            await checkup.getByRole('checkbox', { name: 'Tuesday' }).uncheck();
            // No day at all is asked about, and nothing is sent.
            await checkup.getByRole('checkbox', { name: 'Monday' }).uncheck();
            await saveIt(page).click();
            await checkup.getByText(en.appointments.settings.err.hours).waitFor();
            assert.equal(mine.sent.length, 0);
            await checkup.getByRole('checkbox', { name: 'Monday' }).check();
            await saveIt(page).click();
            await page.locator('.ap-changes').waitFor();
            const sent = mine.sent[0]!.body.typeHours as Record<string, typeof hours>;
            assert.deepEqual([Object.keys(sent), sent[TYPE]!.mon, sent[TYPE]!.tue], [[TYPE], [['09:00', '13:00']], []]);
        } finally { mine.on = false; }
        const was = structuredClone(settings);
        try {
            settings.types.push({ ...settings.types[0]!, id: XRAY, kind: 'xray' });
            Object.assign(settings.calendars[1]!, { typeHours: { [TYPE]: { mon: [['09:00', '12:00']] } } });
            await page.goto(`${site}/appointments/clinic/settings`);
            const person = page.locator('.ap-lines > li').filter({ has: page.getByText(doctor.name, { exact: true }) });
            await person.locator('.ap-line').first().click();
            assert.ok((await person.locator('.ap-line').first().innerText()).includes(own.kinds.limited_one.replace('{{count}}', '1')));
            assert.match(await row(en.appointments.kind.checkup).locator('.ap-line small').innerText(), /^Mon 9:00.AM – 12:00.PM$/);
            assert.equal(await row(en.appointments.kind.xray).locator('.ap-line small').innerText(), own.kinds.any);
        } finally { Object.assign(settings, was); }
    });
    await check('what patients can come for says when each doctor does it, and leads to those hours', async (page) => {
        const XRAY = 'ce000000-0000-4000-8000-000000000004';
        const was = structuredClone(settings);
        const s = en.appointments.settings;
        try {
            settings.types.push({ ...settings.types[0]!, id: XRAY, kind: 'xray', calendars: [DOCTOR, CLINIC] });
            Object.assign(settings.calendars[1]!, { typeHours: { [TYPE]: { mon: [['09:00', '12:00']] } } });
            await page.goto(`${site}/appointments/clinic/settings`);
            const item = (name: string) => page.locator('.ap-set', { has: page.getByRole('heading', { name: s.types, exact: true }) }).locator('.ap-lines > li').filter({ has: page.locator('.ap-line strong', { hasText: name }) });
            const when = async (name: string) => (await item(name).locator('.ap-who-when').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').split(` ${s.changeHours}`)[0]);
            await item(en.appointments.kind.checkup).locator('.ap-line').click();
            assert.deepEqual(await when(en.appointments.kind.checkup), ['Mon 9:00 AM – 12:00 PM'], 'only who does it');
            const link = (name: string, who: string) => item(name).getByRole('button', { name: `${s.changeHours}: ${who}` });
            await link(en.appointments.kind.checkup, doctor.name).click();
            // The doctor's row, open at check-ups, in sight and ready for the keyboard.
            const there = page.locator(`[id="hours-${DOCTOR}-${TYPE}"]`);
            assert.deepEqual([await there.locator('.ap-line').getAttribute('aria-expanded'), await there.locator('.ap-line').evaluate((el) => el === document.activeElement)], ['true', true]);
            const top = await there.evaluate(async (el) => { let y = NaN; while (y !== el.getBoundingClientRect().top) { y = el.getBoundingClientRect().top; await new Promise((r) => setTimeout(r, 150)); } return y; });
            assert.ok(top > 60 && top < 400, `at ${top}`);
            assert.ok((await there.locator('.ap-line small').innerText()).startsWith(`${doctor.name} · `), 'whose hours they are, with the doctor\'s own line out of sight');
            await there.locator('.ap-choice', { hasText: own.kinds.any }).click();
            assert.deepEqual(await when(en.appointments.kind.checkup), ['Mon 9:00 AM – 2:00 PM'], 'a change shows there before it is saved');
            await item(en.appointments.kind.xray).locator('.ap-line').click();
            assert.deepEqual(await when(en.appointments.kind.xray), ['Mon 9:00 AM – 2:00 PM', 'Mon 9:00 AM – 2:00 PM']);
            // The clinic does only X-rays: its usual week is what there is to change.
            await item(en.appointments.kind.xray).locator('.ap-who-when button').first().click();
            const row = page.locator(`[id="hours-${CLINIC}"]`);
            assert.deepEqual([await row.locator('.ap-line').first().getAttribute('aria-expanded'), await row.locator('.ap-kinds').count(), await there.count()], ['true', 0, 0]);
            await item(en.appointments.kind.xray).locator('.ap-check input').first().uncheck();
            assert.equal((await when(en.appointments.kind.xray)).length, 1, 'not for who doesn\'t do it');
        } finally { Object.assign(settings, was); }
    });
    await check('hours for each kind: a patient reads when to come for what needs no appointment, from an older server too', async (page) => {
        patient.on = true;
        await page.addInitScript((who) => localStorage.setItem('ms-messaging-demo-person', who), `demo:${ANA}`);
        const lines = async () => {
            await page.goto(`${site}/appointments/book/${CLINIC}`);
            await page.locator('.ap-walkin small').first().waitFor();
            return (await page.locator('.ap-walkin small').allInnerTexts()).map((x) => x.replace(/\s/g, ' '));
        };
        try {
            assert.deepEqual(await lines(), ['Room one: Mon 8:00 AM – 9:00 AM', 'Room two: Mon 9:00 AM – 2:00 PM']);
            // Hours that no longer meet the usual week: whoever that is isn't there to come to, and there is nothing to ask the clinic.
            const never = { mon: [], tue: [] };
            booking.types[0]!.hours = { [ROOM]: never };
            assert.deepEqual(await lines(), ['Room two: Mon 9:00 AM – 2:00 PM']);
            booking.openings.push({ ref: ROOM, day: '2027-03-06', spans: [['09:00', '10:00']] });
            const open = await lines();
            assert.ok(open.length === 2 && open[0]!.startsWith('Room one: ') && open[0]!.includes('Mar 6') && !open[0]!.includes(en.appointments.book.askHours), `an extra day is for everything: ${open[0]}`);
            booking.openings.pop();
            booking.types[0]!.hours = Object.fromEntries(booking.calendars.map((c) => [c.ref, never]));
            assert.deepEqual(await lines(), [en.appointments.book.notNow]);
            booking.types[0]!.hours = undefined;
            assert.deepEqual(await lines(), ['Room one: Mon 9:00 AM – 2:00 PM', 'Room two: Mon 9:00 AM – 2:00 PM']);
            // Hours nobody has stated are still worth asking for.
            booking.calendars[0]!.hours = null;
            assert.deepEqual(await lines(), [`Room one: ${en.appointments.book.askHours}`, 'Room two: Mon 9:00 AM – 2:00 PM']);
        } finally { patient.on = false; booking.calendars[0]!.hours = hours; }
    });
    await check('My hours: changing clinic with something unsaved asks first, and each clinic keeps its own', async (page) => {
        try {
            await openHours(page, [CLINIC, CLINIC2]);
            mine.at[CLINIC2]!.hours = null;
            await dayOf(page, 'Tuesday').check();
            const other = async () => { await page.getByLabel(list.which, { exact: true }).last().click(); await page.getByRole('option', { name: 'Clínica Demo Dos' }).click(); };
            await other();
            await dialog(page).locator('.ms-confirm-no').click();
            await dialog(page).waitFor({ state: 'detached' });
            assert.equal(await dayOf(page, 'Tuesday').isChecked(), true);
            await other();
            await dialog(page).getByRole('button', { name: words.discard }).click();
            await page.waitForURL((url) => url.search.includes(CLINIC2));
            await page.waitForFunction(() => document.querySelector<HTMLInputElement>('.ap-choice input')?.checked);
            await page.locator('.ap-choice', { hasText: own.ownHours }).click();
            await saveIt(page).click();
            await page.locator('.ap-changes').waitFor();
            assert.deepEqual(mine.sent.map((s) => s.clinic), [CLINIC2]);
        } finally { mine.on = false; }
    });
    await check('My hours: a doctor ticks what they do there, and what nobody else does stays ticked', async (page) => {
        const [XRAY, LAB] = ['ce000000-0000-4000-8000-000000000004', 'ce000000-0000-4000-8000-000000000005'];
        const service = (kind: string, id: string, more: object) => ({ id, kind, name: null, minutes: 20, needsAppointment: true, hours: null, onlyTheirs: false, ...more });
        const box = (kind: keyof typeof en.appointments.kind) => page.locator('.ap-set', { has: page.getByRole('heading', { name: own.does.title }) }).getByRole('checkbox', { name: en.appointments.kind[kind], exact: true });
        try {
            await openHours(page, [CLINIC], { does: [], types: [service('checkup', TYPE, {}), service('xray', XRAY, {}), service('lab', LAB, { needsAppointment: false })] });
            await page.getByText(own.notBookable).waitFor();
            assert.equal(await page.getByRole('heading', { name: own.kinds.title }).count(), 0);
            await box('checkup').check();
            await box('lab').check();
            assert.equal(await page.getByText(own.notBookable).count(), 0);
            // Two things: each can have its own hours, before anything is saved.
            await page.getByRole('heading', { name: own.kinds.title }).waitFor();
            assert.equal(await page.locator('.ap-kinds ~ .ap-lines > li').count(), 2, 'only what they do');
            await saveIt(page).click();
            await page.locator('.ap-changes').waitFor();
            assert.deepEqual(mine.sent.map((s) => s.body.does), [[TYPE, LAB]]);
            assert.equal(await saveIt(page).isDisabled(), true);
            await openHours(page, [CLINIC], { does: [TYPE, XRAY], types: [service('checkup', TYPE, { onlyTheirs: true }), service('xray', XRAY, {})], changes: [{ ref: DOCTOR, what: ['does'], byDoctor: true, at: new Date().toISOString() }] });
            await page.locator('.ap-changes').getByText('You changed the services').waitFor();
            assert.deepEqual([await box('checkup').isDisabled(), await box('checkup').isChecked(), await box('xray').isDisabled()], [true, true, false]);
            await page.getByText(own.does.only).waitFor();
            await box('xray').uncheck();
            await saveIt(page).click();
            await page.waitForFunction(() => !document.querySelector('.ap-savebar .ms-mytrips-ghost'));
            assert.deepEqual(mine.sent.map((s) => s.body.does), [[TYPE]]);
        } finally { mine.on = false; }
    });
    await check('My hours: its own tab keeps what is unsaved, for somebody with two listings at one clinic too', async (page) => {
        mine.twice = true;
        try {
            await openHours(page);
            await page.getByLabel(list.which, { exact: true }).last().click();
            await page.getByRole('option', { name: `Clínica Demo · ${doctor2.name}` }).click();
            await page.waitForURL((url) => url.search.includes(DOCTOR2));
            await dayOf(page, 'Tuesday').check();
            await page.locator('.ap-bar').getByRole('link', { name: own.title }).click();
            await page.waitForTimeout(400);
            assert.deepEqual([new URL(page.url()).search.includes(DOCTOR2), await dayOf(page, 'Tuesday').isChecked(), await dialog(page).count()], [true, true, 0]);
        } finally { Object.assign(mine, { on: false, twice: false }); }
    });
    await check('My hours: changed meanwhile, nothing is overwritten and the latest is one tap away', async (page) => {
        try {
            await openHours(page);
            await dayOf(page, 'Tuesday').check();
            Object.assign(mine.at[CLINIC]!, { stamp: 's2', hours: { fri: [['09:00', '12:00']] } });
            await saveIt(page).click();
            await page.getByText(own.changedSince).waitFor();
            await page.getByRole('button', { name: words.loadLatest }).click();
            await page.waitForFunction(() => !document.querySelector('.ap-savebar span')?.textContent);
            assert.deepEqual([await dayOf(page, 'Friday').isChecked(), await dayOf(page, 'Tuesday').isChecked(), await dayOf(page, 'Monday').isChecked()], [true, false, false]);
            await dayOf(page, 'Tuesday').check();
            await saveIt(page).click();
            await page.locator('.ap-changes').waitFor();
            assert.deepEqual(mine.sent.map((s) => s.body.stamp), ['s1', 's2']);
        } finally { mine.on = false; }
    });
    await check('My hours: says so when the clinic hasn\'t set its appointments up, and when patients can\'t book with them there', async (page) => {
        try {
            await openHours(page, [CLINIC], { ready: false });
            await page.getByText(own.notReady).waitFor();
            assert.equal(await page.locator('.ap-savebar').count(), 0);
            await openHours(page, [CLINIC], { does: [] });
            await page.getByText(own.notBookable).waitFor();
            assert.equal(await dayOf(page, 'Monday').isEditable(), true, 'they can be set ahead');
        } finally { mine.on = false; }
    });
    await check('the clinic\'s settings send a doctor to My hours, and tell the clinic when a doctor changed theirs', async (page) => {
        try {
            await openHours(page);
            await page.goto(`${site}/appointments/clinic/settings`);
            await page.getByText(words.doctorOnly).waitFor();
            await page.locator('a.ms-mytrips-primary', { hasText: own.title }).click();
            await dayOf(page, 'Monday').waitFor();
        } finally { mine.on = false; }
        const row = page.locator('.ap-lines li').filter({ has: page.getByText(doctor.name, { exact: true }) });
        const news = async (byDoctor: boolean | null, days = 0) => {
            const changes = byDoctor === null ? undefined : [{ ref: DOCTOR, what: ['hours', 'off'], byDoctor, at: new Date(Date.now() - days * 86_400_000).toISOString() }];
            Object.assign(settings, { changes });
            await page.goto(`${site}/appointments/clinic/settings`);
            await row.locator('.ap-line').waitFor();
            const line = await row.locator('.ap-line').innerText();
            await row.locator('.ap-line').click();
            await row.locator('.ap-choices').waitFor();
            return [line.includes('Changed by the doctor'), await row.locator('.ap-changes li').allTextContents().then((all) => all.map((x) => x.split(' · ')[0]))];
        };
        try {
            assert.deepEqual(await news(true), [true, ['The doctor changed the usual week and days off']]);
            assert.deepEqual(await news(true, 40), [false, ['The doctor changed the usual week and days off']], 'old news, only once opened');
            assert.deepEqual(await news(false), [false, ['The clinic\'s team changed the usual week and days off']]);
            assert.deepEqual(await news(null), [false, []], 'an older server doesn\'t say');
        } finally { Object.assign(settings, { changes: undefined }); }
    });
    await check('on a phone, a doctor on the clinic\'s team has all four tabs in sight, in both languages', async (page) => {
        await page.setViewportSize({ width: 360, height: 740 });
        try {
            for (const lang of ['en', 'es']) {
                await openHours(page);
                mine.team = true;
                await page.evaluate((l) => localStorage.setItem('medsociety-language', l), lang);
                await page.reload();
                await page.locator('.ap-bar nav a').nth(3).waitFor();
                const right = await page.locator('.ap-bar nav a').evaluateAll((all) => all.map((a) => a.getBoundingClientRect().right));
                assert.deepEqual([right.length, right.every((x) => x <= 360), await page.evaluate(() => document.documentElement.scrollWidth)], [4, true, 360], lang);
            }
        } finally { mine.on = false; await page.evaluate(() => localStorage.setItem('medsociety-language', 'en')); }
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
            assert.deepEqual(await box.locator('li').allTextContents(), Object.values(asked.updates).flat());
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
            assert.deepEqual(await page.locator('.msg-notice-changes li').allTextContents(), es.messaging.consent.updates[NOTICE.version]);
        } finally { patient.on = false; await page.evaluate(() => localStorage.setItem('medsociety-language', 'en')); }
    });
} finally {
    await browser?.close();
    await server.close();
}
if (!process.exitCode) console.log(`all ${passed} checks passed`);
