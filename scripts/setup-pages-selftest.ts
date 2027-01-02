// Self-test for the clinic's Hours and Services pages (/appointments/clinic/hours and /services), the real ones in a
// real browser: hours are dragged and typed, for every week or one; saved one thing at a time and taken back; nothing
// typed is lost by a stray click; a doctor has only their own; and on a phone it is one day at a time. The site runs
// here with VITE_NEW_APPOINTMENTS on; the messaging API is answered from this file (invented people), and nothing else
// is reached. What the API itself allows: messaging/api/src/selftest-setup.ts.
// Needs Chrome, or Playwright's Chromium (npx playwright install chromium).
//   npx tsx scripts/setup-pages-selftest.ts
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer } from 'vite';
import type { ClinicSetup, DayOff, PersonService } from '../src/lib/setup';
import en from '../src/i18n/locales/en.json';

Object.assign(process.env, { VITE_MESSAGING: 'on', VITE_MESSAGING_DEMO: 'on', VITE_NEW_APPOINTMENTS: 'on', VITE_MESSAGING_API_URL: '' });
const [CLINIC, LOPEZ, RUIZ, DESK] = ['c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002', 'f1000000-0000-4000-8000-000000000001'];
const [CHECKUP, XRAY, LAB] = [1, 2, 3].map((n) => `5e100000-0000-4000-8000-00000000000${n}`) as [string, string, string];
const words = en.appointments.setup;

// ---------------------------------------------------------------- the API, as setup.ts answers
type Mine = Pick<PersonService, 'does' | 'week' | 'dates'>;
type Who = 'desk' | 'lopez' | 'solo';
const many = Array.from({ length: 98 }, (_, i) => `d2000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
let who: Who = 'desk';
let state: { services: Omit<ClinicSetup['services'][number], 'stamp' | 'people'>[]; hours: Record<string, Record<string, Mine>>; off: (DayOff & { of: string | null })[]; people: string[]; taking: boolean; rev: number };
let sent: { path: string; body: Record<string, unknown> }[] = [];
/** Answered instead of saving: somebody else changed it, or the connection is gone. */
let next: { status: number; error: string } | null = null;
let outside = 0;
/** The next time the clinic's setup is read, its answer waits for this. */
let slow: Promise<void> | null = null;
let booked = 0;
const week = (from: number, to: number, days = [1, 2, 3, 4, 5]): Mine['week'] => days.map((d) => [d, from, to]);
function start(as: Who, people = [LOPEZ, RUIZ]) {
    who = as;
    sent = [];
    next = null;
    outside = 0;
    booked = 0;
    const service = { name: null, gapMinutes: 0, needsAppointment: true, note: null };
    state = {
        services: [{ ...service, id: CHECKUP, kind: 'checkup', minutes: 30, position: 0 }, { ...service, id: XRAY, kind: 'xray', minutes: 15, position: 1 }, { ...service, id: LAB, kind: 'lab', minutes: 15, position: 2, needsAppointment: false }],
        hours: as === 'solo' ? { [CLINIC]: { [CHECKUP]: { does: true, week: week(540, 1020), dates: [] } } }
            : { [LOPEZ]: { [CHECKUP]: { does: true, week: week(540, 1020), dates: [] } }, [RUIZ]: { [CHECKUP]: { does: true, week: week(600, 900), dates: [] }, [XRAY]: { does: true, week: week(600, 900), dates: [] } } },
        off: [], people: as === 'solo' ? [CLINIC] : people, taking: true, rev: 1,
    };
}
const stamp = (...of: unknown[]) => `${JSON.stringify(of).length}`.padStart(8, '0') + `${[...JSON.stringify(of)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(16)}`.padStart(24, '0');
const doneBy = (service: string) => state.people.filter((p) => state.hours[p]?.[service]?.does);
function clinic(): ClinicSetup {
    const mineOnly = who === 'lopez';
    const people = mineOnly ? [LOPEZ] : state.people;
    return {
        listingId: CLINIC, timeZone: 'America/Denver', today: '2027-01-06', taking: state.taking, noticeDays: 1, monthsAhead: 12, all: !mineOnly,
        people: people.map((id) => ({ id, kind: 'doctor', name: null })),
        services: state.services.map((s) => ({ ...s, people: doneBy(s.id).length, stamp: stamp(s, doneBy(s.id)) })),
        does: state.services.flatMap((s) => people.filter((p) => state.hours[p]?.[s.id]?.does).map((p) => ({ service: s.id, calendar: p, week: state.hours[p]![s.id]!.week }))),
    };
}
function person(calendar: string) {
    const daysOff = state.off.filter((f) => f.of === null || f.of === calendar).map((f) => ({ id: f.id, everyone: f.everyone, services: f.services, from: f.from, to: f.to }));
    return {
        calendar, daysOff,
        services: state.services.map((s) => { const h = state.hours[calendar]?.[s.id] ?? { does: false, week: [], dates: [] }; return { id: s.id, ...h, stamp: stamp(h, daysOff.filter((f) => f.from === f.to && f.services?.length === 1 && f.services[0] === s.id).map((f) => f.from)) }; }),
    };
}
function answer(path: string, body: Record<string, unknown> | null): { status?: number; json: unknown } {
    if (path === '/me') return { json: { userId: DESK, source: 'demo', googleCalendar: false, listings: who === 'desk' ? [CLINIC] : [], doctorAt: who === 'lopez' ? [{ clinicId: CLINIC, doctorId: LOPEZ }] : who === 'solo' ? [{ clinicId: CLINIC, doctorId: CLINIC }] : [], demo: { name: 'Somebody', role: 'Staff' } } };
    if (path === '/unread') return { json: { threads: 0, appointments: { clinic: true, mine: false, toAnswer: 0 } } };
    if (path === '/demo/people') return { json: { listings: { [CLINIC]: 'Clínica Demo', [LOPEZ]: 'Dr. Demo López', [RUIZ]: 'Dra. Demo Ruiz', ...Object.fromEntries(many.map((id, i) => [id, `Dr. Prueba ${i + 1}`])) }, people: [{ token: `demo:${DESK}`, userId: DESK, name: 'Somebody', role: 'Staff' }] } };
    const at = `/listings/${CLINIC}/setup`;
    if (!path.startsWith(at)) return { status: 404, json: { error: 'not_found' } };
    const [, what = '', id = '', then = '', last = ''] = path.slice(at.length).split('/');
    if (!body) return { json: what === 'people' ? person(id) : clinic() };
    if (what === 'booked') return { json: { booked } };
    sent.push({ path: path.slice(at.length), body });
    if (next) { const { status, error } = next; next = null; return { status, json: { error } }; }
    state.rev += 1;
    if (what === 'online') { state.taking = body.taking as boolean; return { json: clinic() }; }
    if (what === 'services') {
        if (then === 'remove') state.services = state.services.filter((s) => s.id !== id);
        else {
            const { people, ...s } = body as unknown as Omit<ClinicSetup['services'][number], 'people' | 'stamp'> & { people: string[] };
            const old = state.services.findIndex((x) => x.id === s.id);
            if (old < 0) state.services.push({ ...s, position: state.services.length }); else state.services[old] = { ...s, position: state.services[old]!.position };
            for (const p of state.people) { if (!people.includes(p)) delete state.hours[p]?.[s.id]; else ((state.hours[p] ??= {})[s.id] ??= { does: true, week: [], dates: [] }); }
        }
        return { json: clinic() };
    }
    if (then === 'hours') {
        const { service, hours, stamp: seen } = body as { service: string; stamp: string; hours: { week: Mine['week']; dates: Mine['dates']; closed: string[] } | null };
        if (seen !== person(id).services.find((s) => s.id === service)?.stamp) return { status: 409, json: { error: 'settings_changed' } };
        state.off = state.off.filter((f) => !(f.of === id && f.from === f.to && f.services?.length === 1 && f.services[0] === service));
        if (!hours) delete state.hours[id]![service];
        else {
            (state.hours[id] ??= {})[service] = { does: true, week: hours.week, dates: hours.dates };
            state.off.push(...hours.closed.map((d, i) => ({ id: `${state.rev}${i}`, of: id, everyone: false, services: [service], from: d, to: d })));
        }
        return { json: { person: person(id), outside } };
    }
    if (last === 'remove') { state.off = state.off.filter((f) => f.id !== body.id); return { json: { person: person(id) } }; }
    const f = body as { calendar: string | null; services: string[] | null; from: string; to: string };
    state.off.push({ id: String(state.rev), of: f.calendar, everyone: f.calendar === null, services: f.services, from: f.from, to: f.to });
    return { json: { person: person(id), id: String(state.rev) } };
}

// ---------------------------------------------------------------- the pages
let passed = 0;
const server = await createServer({ configFile: 'vite.config.ts', cacheDir: fileURLToPath(new URL('./.cache/vite-setup', import.meta.url)), server: { host: 'localhost', port: 5195, hmr: false, watch: null }, logLevel: 'error' });
let browser: Browser | undefined;
try {
    await server.listen();
    const site = `http://localhost:${(server.httpServer!.address() as AddressInfo).port}`;
    browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }))
        .catch(() => { throw new Error('no browser to test with: install Chrome, or run npx playwright install chromium'); });
    const open = async (phone: boolean, lang = 'en') => {
        const context = await browser!.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1400, height: 1000 }, hasTouch: phone, locale: 'en-US' });
        context.setDefaultTimeout(8_000);
        await context.addInitScript(([person, l]: string[]) => { localStorage.setItem('ms-messaging-demo-person', person!); localStorage.setItem('medsociety-language', l!); }, [`demo:${DESK}`, lang]);
        await context.route((url) => url.origin !== site, (route) => route.abort());
        await context.route('**/messaging-api/v1/**', async (route) => {
            const { status = 200, json } = answer(new URL(route.request().url()).pathname.replace('/messaging-api/v1', ''), route.request().postDataJSON() as Record<string, unknown> | null);
            if (slow && route.request().method() === 'GET' && route.request().url().split('?')[0]!.endsWith('/setup')) { const wait = slow; slow = null; await wait; }
            await route.fulfill({ status, json }).catch(() => undefined);
        });
        return context;
    };
    const [desktop, phone, spanish] = [await open(false), await open(true), await open(false, 'es')];
    const check = async (label: string, fn: (page: Page) => Promise<void>, context = desktop) => {
        const page = await context.newPage();
        const broke: string[] = [];
        page.on('pageerror', (e) => broke.push(e.message));
        try { await fn(page); assert.deepEqual(broke, [], 'an error on the page'); passed += 1; console.log(`ok   ${label}`); }
        catch (err) { console.error(`FAIL ${label}\n     ${err instanceof Error ? err.message : String(err)}`); process.exitCode = 1; }
        finally { await page.close(); }
    };
    start('desk');
    // The first visit builds the site's packages, which can take a while and reloads the page.
    const first = await desktop.newPage();
    await first.goto(`${site}/appointments/clinic/hours`, { timeout: 60_000 });
    await first.locator('.su-block').first().waitFor({ timeout: 60_000 });
    await first.close();

    const hoursPage = async (page: Page, search = `?who=${LOPEZ}`) => { await page.goto(`${site}/appointments/clinic/hours${search}`); await page.locator('.su-head').waitFor(); await page.locator('.su-block, .su-empty').first().waitFor(); };
    const block = (page: Page, day: string | number, i = 0) => page.locator(`[data-day="${day}"] .su-block > button`).nth(i);
    const card = (page: Page) => page.locator('dialog.su-sheet');
    const toast = (page: Page) => page.locator('.su-said');
    const said = (page: Page, text: string) => toast(page).getByText(text).waitFor();
    const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
    const ends = (page: Page, edge: string, day: number) => page.locator(`[data-day="${day}"] .su-edge.${edge}`).first();
    /** Drags from where something is, by half hours (26 pixels each). */
    const pull = async (page: Page, x: number, y: number, halves: number, letGo = true) => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y + halves * 13, { steps: 4 }); await page.mouse.move(x, y + halves * 26, { steps: 4 }); if (letGo) await page.mouse.up(); };
    const middle = async (l: ReturnType<Page['locator']>) => { const b = (await l.boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2] as const; };
    const day = (n: number, all: Mine['week']) => all.filter(([d]) => d === n).map(([, a, b]) => [a, b]);
    const nowFor = (service = CHECKUP, calendar = LOPEZ) => state.hours[calendar]![service]!;

    await check('dragging an edge saves that day alone at once, says so, and Undo puts it back', async (page) => {
        start('desk');
        await hoursPage(page);
        outside = 2;
        await pull(page, ...await middle(ends(page, 'is-end', 1)), 2);
        await said(page, '2 patients are already booked outside that, and stay booked.');
        assert.deepEqual([day(1, nowFor().week), day(2, nowFor().week), sent.length], [[[540, 1080]], [[540, 1020]], 1]);
        assert.match((await toast(page).textContent())!.replace(/\u00a0/g, ' '), /^Saved\. Check-up, every Monday: 9 AM to 6 PM\./);
        outside = 0;
        await button(page, words.undo).click();
        await said(page, words.undone);
        assert.deepEqual(nowFor().week, week(540, 1020));
    });
    await check('the time shows while dragging, the middle moves it, and an empty space adds more hours', async (page) => {
        start('desk');
        await hoursPage(page);
        const [x, y] = await middle(block(page, 2));
        await pull(page, x, y, 2, false);
        assert.equal((await page.locator('.su-block em').textContent())!.replace(/\u00a0/g, ' '), '10 AM to 6 PM');
        assert.equal(sent.length, 0, 'nothing is saved before it is let go');
        await page.mouse.up();
        await said(page, 'Saved.');
        assert.deepEqual(day(2, nowFor().week), [[600, 1080]]);
        const lane = (await page.locator('[data-day="6"] .su-lane').boundingBox())!;
        await pull(page, lane.x + lane.width / 2, lane.y + 26 * 6, 4);
        await page.waitForFunction(() => document.querySelectorAll('[data-day="6"] .su-block').length === 1);
        await page.waitForTimeout(100);
        assert.deepEqual(day(6, nowFor().week), [[540, 660]]);
        assert.equal(await card(page).count(), 0, 'letting go isn\'t a click');
    });
    await check('a click opens the times beside that day; typed times change the calendar, and only Save saves them', async (page) => {
        start('desk');
        await hoursPage(page);
        await block(page, 3).click();
        await card(page).getByText('Every Wednesday').waitFor();
        const column = (await page.locator('[data-day="3"]').boundingBox())!;
        const box = (await card(page).boundingBox())!;
        assert.ok(box.x >= column.x + column.width && box.x < column.x + column.width + 30, 'beside the day');
        const fields = card(page).locator('input[type=text]');
        await fields.nth(0).fill('8:30');
        await fields.nth(1).fill('noon');
        await page.waitForFunction(() => document.querySelector('[data-day="3"] .su-block strong')!.textContent === '8:30–12');
        assert.equal(sent.length, 0);
        await button(page, words.save).click();
        await said(page, 'Saved.');
        assert.deepEqual(day(3, nowFor().week), [[510, 720]]);
        assert.equal(await card(page).count(), 0);
    });
    await check('with a day open, a drag changes what is typed there and isn\'t also a click; an unsteady click still opens', async (page) => {
        start('desk');
        await hoursPage(page);
        const [x, y] = await middle(block(page, 1));
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y + 5, { steps: 3 });
        await page.mouse.up();
        await card(page).waitFor();
        const lane = (await page.locator('[data-day="1"] .su-lane').boundingBox())!;
        await pull(page, lane.x + lane.width / 2, lane.y + 3, 2);
        await page.waitForTimeout(150);
        assert.deepEqual([await card(page).locator('input[type=text]').count(), sent.length], [4, 0]);
        await button(page, words.save).click();
        await said(page, 'Saved.');
        assert.deepEqual(day(1, nowFor().week), [[360, 420], [540, 1020]]);
    });
    await check('a time that makes no sense is pointed out after leaving it, and can\'t be saved', async (page) => {
        start('desk');
        await hoursPage(page);
        await block(page, 1).click();
        const from = card(page).locator('input[type=text]').first();
        await from.fill('half past');
        assert.equal(await card(page).locator('[aria-invalid=true]').count(), 0, 'not while typing');
        await button(page, words.save).click();
        await card(page).getByText(words.bad.notTime).waitFor();
        await from.fill('6 pm');
        await from.press('Enter');
        await card(page).getByText(/That reads as 6.PM to 5.PM/).waitFor();
        assert.equal(sent.length, 0);
        await from.fill('10');
        await from.press('Enter');
        await button(page, words.save).click();
        await said(page, 'Saved.');
        assert.deepEqual(day(1, nowFor().week), [[600, 1020]]);
    });
    await check('a gap, and every day of a service from Manage', async (page) => {
        start('desk');
        await hoursPage(page);
        await button(page, words.manageLabel).click();
        await card(page).getByRole('button', { name: /Check-up/ }).click();
        await button(page, words.addGap).click();
        await card(page).getByLabel('Saturday').check();
        await card(page).getByLabel('Tuesday', { exact: true }).uncheck();
        await button(page, words.save).click();
        await said(page, 'Saved. Check-up has the new hours.');
        assert.deepEqual([1, 2, 3, 6].map((d) => day(d, nowFor().week)), [[[540, 720], [780, 1020]], [], [[540, 1020]], [[540, 1020]]]);
    });
    await check('nothing typed is lost by a stray click, Escape, another doctor or a link; Cancel puts the calendar back', async (page) => {
        start('desk');
        await hoursPage(page);
        await block(page, 1).click();
        await card(page).locator('input[type=text]').first().fill('11');
        await page.keyboard.press('Escape');
        await card(page).getByText(words.nag).waitFor();
        await block(page, 5).click();
        await button(page, words.oneWeek).click();
        assert.match(await card(page).locator('input[type=text]').first().inputValue(), /^11.AM$/);
        for (const go of [() => page.locator('aside li button', { hasText: 'Ruiz' }).click(), () => page.locator('.ap-bar a', { hasText: words.servicesTab }).click()]) {
            await go();
            await page.locator('dialog.ms-confirm').waitFor();
            await page.keyboard.press('Escape');
            await page.locator('dialog.ms-confirm').waitFor({ state: 'detached' });
            assert.match(await card(page).locator('input[type=text]').first().inputValue(), /^11.AM$/);
        }
        await button(page, words.cancel).click();
        assert.equal(await block(page, 1).locator('strong').textContent(), '9–5');
        assert.equal(sent.length, 0);
        await page.locator('aside li button', { hasText: 'Ruiz' }).click();
        await page.getByRole('heading', { name: 'Dra. Demo Ruiz' }).waitFor();
    });
    await check('one week only: that date, and not the others; closed, and back to the hours of every week', async (page) => {
        start('desk');
        await hoursPage(page);
        await button(page, words.oneWeek).click();
        assert.equal(await page.locator('[data-day="2027-01-05"] .su-lane.is-shut').count(), 1, 'a day that has passed can\'t be changed');
        await button(page, words.weekAfter).click();
        await pull(page, ...await middle(page.locator('[data-day="2027-01-12"] .su-edge.is-top')), 2);
        await said(page, 'Tuesday, Jan 12');
        assert.deepEqual([nowFor().dates, nowFor().week], [[['2027-01-12', 600, 1020]], week(540, 1020)]);
        await block(page, '2027-01-13').click();
        await card(page).getByRole('button', { name: /^Remove/ }).click();
        await button(page, words.save).click();
        await page.waitForFunction(() => document.querySelectorAll('[data-day="2027-01-13"] .su-block').length === 0);
        await said(page, 'Jan 13: Closed');
        assert.deepEqual(state.off.map((f) => [f.from, f.to, f.services]), [['2027-01-13', '2027-01-13', [CHECKUP]]]);
        await block(page, '2027-01-12').click();
        await button(page, words.backToUsual).click();
        await button(page, words.save).click();
        await said(page, 'Jan 12: 9');
        assert.deepEqual([nowFor().dates, state.off.length], [[], 1]);
    });
    await check('somebody else changed it meanwhile: said, and what is there now is shown', async (page) => {
        start('desk');
        await hoursPage(page);
        nowFor().week = week(480, 600);
        await pull(page, ...await middle(ends(page, 'is-end', 1)), 2);
        await said(page, words.changedSince);
        await page.waitForFunction(() => document.querySelector('[data-day="1"] .su-block strong')!.textContent === '8–10');
        assert.deepEqual(nowFor().week, week(480, 600));
    });
    await check('a save that doesn\'t get through says so, and keeps what was typed', async (page) => {
        start('desk');
        await hoursPage(page);
        await block(page, 1).click();
        await card(page).locator('input[type=text]').first().fill('11 am');
        next = { status: 500, error: 'server' };
        await button(page, words.save).click();
        await card(page).getByText(en.appointments.error.generic).waitFor();
        assert.match(await card(page).locator('input[type=text]').first().inputValue(), /^11/);
        await button(page, words.save).click();
        await said(page, 'Saved.');
        assert.deepEqual(day(1, nowFor().week), [[660, 1020]]);
        next = { status: 500, error: 'server' };
        await button(page, words.undo).click();
        await said(page, en.appointments.error.generic);
        assert.deepEqual(day(1, nowFor().week), [[660, 1020]], 'nor is an Undo that fails taken for done');
    });
    await check('adding a service: one the clinic has, and a new one, which nobody has until its hours are saved', async (page) => {
        start('desk');
        await hoursPage(page);
        const add = async () => { await button(page, words.manageLabel).click(); await button(page, words.addService).click(); };
        await add();
        assert.equal(await card(page).getByText('Lab tests').count(), 0, 'nobody is booked for what patients walk in for');
        await card(page).getByRole('button', { name: /X-ray/ }).click();
        await card(page).getByText(words.tickDays).waitFor();
        await card(page).getByLabel('Friday').check();
        await button(page, words.save).click();
        await said(page, 'X-ray has the new hours');
        assert.deepEqual([nowFor(XRAY).week.length, await page.locator('[data-day="1"] .su-lane').count()], [1, 2]);
        sent = [];
        await add();
        await card(page).locator('.ap-find input').fill('Crioterapia');
        await button(page, 'Create “Crioterapia”').click();
        await button(page, '45 min').click();
        await button(page, words.next).click();
        await card(page).getByRole('heading', { name: 'Crioterapia' }).waitFor();
        assert.equal(sent.length, 0);
        await button(page, words.cancel).click();
        assert.equal(state.services.length, 3, 'cancelled: the clinic doesn\'t have it');
        await add();
        await card(page).locator('.ap-find input').fill('CONSULTA');
        await button(page, 'Create “CONSULTA”').click();
        await button(page, words.next).click();
        await card(page).getByLabel('Monday').check();
        await button(page, words.save).click();
        await said(page, 'Consultation has the new hours');
        const made = state.services[3]!;
        assert.deepEqual([made.kind, made.name, sent.map((s) => s.path.split('/')[1]), nowFor(made.id).week.length, state.hours[RUIZ]![made.id]], ['consultation', null, ['services', 'people'], 1, undefined], 'a common name in either language is kept as its kind');
    });
    await check('no longer offering a service, and taking that back', async (page) => {
        start('desk');
        await hoursPage(page, `?who=${RUIZ}`);
        await button(page, words.manageLabel).click();
        await card(page).getByRole('button', { name: /X-ray/ }).click();
        await button(page, 'Stop offering X-ray').click();
        await said(page, 'X-ray is off Dra. Demo Ruiz\'s list');
        assert.deepEqual([state.hours[RUIZ]![XRAY], await page.locator('[data-day="1"] .su-lane').count()], [undefined, 1]);
        await button(page, words.undo).click();
        await said(page, words.undone);
        assert.deepEqual(state.hours[RUIZ]![XRAY]!.week, week(600, 900));
    });
    await check('days off: how many are booked is said first; for some services or the whole clinic; removed and undone', async (page) => {
        start('desk');
        await hoursPage(page, `?who=${RUIZ}`);
        await button(page, words.manageLabel).click();
        await button(page, words.addDayOff).click();
        booked = 3;
        await button(page, 'Thursday, January 14, 2027').or(button(page, 'Thursday, January 14')).click();
        await card(page).getByText('3 patients are booked then').waitFor();
        await button(page, 'Saturday, January 16').click();
        await card(page).getByText('Jan 14 to Jan 16').waitFor();
        await button(page, 'X-ray').click();
        await button(page, words.addIt).click();
        await said(page, words.offAdded);
        assert.deepEqual(sent.at(-1)!.body, { calendar: RUIZ, services: [CHECKUP], from: '2027-01-14', to: '2027-01-16' });
        await button(page, 'Remove Jan 14 to Jan 16').click();
        await said(page, words.offRemoved);
        assert.equal(state.off.length, 0);
        await button(page, words.addDayOff).click();
        await button(page, 'Friday, January 15').click();
        await button(page, words.wholeClinic).click();
        await button(page, words.addIt).click();
        await said(page, words.offAdded);
        assert.deepEqual(sent.at(-1)!.body, { calendar: null, services: null, from: '2027-01-15', to: '2027-01-15' });
        await page.keyboard.press('Escape');
        await button(page, words.oneWeek).click();
        await button(page, words.weekAfter).click();
        assert.equal(await page.locator('[data-day="2027-01-15"]').textContent(), words.dayOff);
    });
    await check('a doctor has their own hours only: no list of doctors, no Services, and no day off for everyone', async (page) => {
        start('lopez');
        await hoursPage(page, `?who=${RUIZ}`);
        await page.getByRole('heading', { name: words.mineTitle }).waitFor();
        assert.deepEqual([await page.locator('aside').count(), await page.locator('.ap-bar a', { hasText: words.servicesTab }).count()], [0, 0]);
        await pull(page, ...await middle(ends(page, 'is-top', 5)), 1);
        await said(page, 'Saved.');
        assert.ok(sent.every((s) => s.path.startsWith(`/people/${LOPEZ}/`)));
        await button(page, words.manageLabel).click();
        await button(page, words.addDayOff).click();
        assert.equal(await card(page).getByText(words.wholeClinic).count(), 0);
    });
    await check('a practice of one: its services and hours in one place, as its own', async (page) => {
        start('solo');
        await hoursPage(page, '');
        await page.getByRole('heading', { name: words.soloTitle }).waitFor();
        await pull(page, ...await middle(ends(page, 'is-end', 2)), -2);
        await said(page, 'Saved.');
        assert.deepEqual(day(2, nowFor(CHECKUP, CLINIC).week), [[540, 960]]);
    });
    await check('100 doctors: found by name, and the week of the one chosen', async (page) => {
        start('desk', [LOPEZ, RUIZ, ...many]);
        await hoursPage(page);
        assert.equal(await page.locator('aside li').count(), 100);
        await page.locator('aside input').fill('prueba 77');
        await page.locator('aside li button').click();
        await page.getByText('Patients can\'t book anything with Dr. Prueba 77 yet').waitFor();
        await page.goto(`${site}/appointments/clinic/services`);
        await page.locator('.su-services button').first().click();
        const dialog = card(page);
        assert.deepEqual(await dialog.locator('.su-people label strong').allTextContents().then((t) => [t.length, t[0], t[1]]), [100, 'Dr. Demo López', 'Dra. Demo Ruiz'], 'who offers it comes first');
        await dialog.locator('.su-people label').nth(50).click();
        await button(page, words.sort.field).click();
        await button(page, `Add everyone in ${words.noSpecialty}`).click();
        await button(page, words.save).click();
        await said(page, words.savedService);
        assert.equal((sent.at(-1)!.body.people as string[]).length, 100);
    });
    await check('services: found by service or doctor; changed; told whose hours go; removed only after asking', async (page) => {
        start('desk');
        await page.goto(`${site}/appointments/clinic/services`);
        const rows = page.locator('.su-services li');
        await rows.first().waitFor();
        assert.deepEqual([await rows.count(), await rows.nth(2).textContent()], [3, `Lab tests${words.noAppointment}${words.justWalkIn}${words.edit}`]);
        await page.locator('.ap-find input').fill('lopez');
        assert.equal(await rows.count(), 1);
        await page.locator('.ap-find input').fill('');
        await rows.nth(1).locator('button').click();
        await card(page).getByLabel(words.name, { exact: true }).fill('Placa dental');
        await button(page, '45 min').click();
        await card(page).locator('.su-people label', { hasText: 'Ruiz' }).click();
        await card(page).getByText('Saving removes Dra. Demo Ruiz\'s hours for this service.').waitFor();
        await page.keyboard.press('Escape');
        await page.locator('dialog.ms-confirm').waitFor();
        await page.keyboard.press('Escape');
        await card(page).locator('.su-people label', { hasText: 'Ruiz' }).click();
        await button(page, words.save).click();
        await said(page, words.savedService);
        assert.deepEqual({ ...sent.at(-1)!.body, stamp: null }, { stamp: null, id: XRAY, kind: 'other', name: 'Placa dental', minutes: 45, gapMinutes: 0, needsAppointment: true, note: null, people: [RUIZ] });
        await rows.nth(1).locator('button').click();
        await card(page).getByText(words.removeService).click();
        await page.locator('dialog.ms-confirm .ms-confirm-yes').click();
        await said(page, 'Placa dental is no longer offered');
        assert.equal(await rows.count(), 2);
        await page.locator('.su-online button').click();
        await button(page, words.no).click();
        await button(page, words.save).click();
        await page.getByText(words.onlineOff).waitFor();
        assert.equal(state.taking, false);
    });
    await check('over Manage too, a change can be taken back, and one that fails says so', async (page) => {
        start('desk');
        state.off.push({ id: '7', of: RUIZ, everyone: false, services: null, from: '2027-01-20', to: '2027-01-20' });
        await hoursPage(page, `?who=${RUIZ}`);
        await button(page, words.manageLabel).click();
        const drop = button(page, 'Remove Wed, Jan 20');
        next = { status: 500, error: 'server' };
        await drop.click();
        await page.locator('.su-said, dialog.su-sheet').getByText(en.appointments.error.generic).waitFor();
        assert.equal(state.off.length, 1);
        await drop.click();
        await said(page, words.offRemoved);
        assert.equal(state.off.length, 0);
        await button(page, words.undo).click();
        await said(page, words.undone);
        assert.deepEqual(state.off.map((f) => [f.of, f.from, f.to]), [[RUIZ, '2027-01-20', '2027-01-20']]);
    });
    await check('nothing half filled in goes with a click outside it, Escape, Back or a link: a day off, a new service, one being changed, online booking', async (page) => {
        start('desk');
        const outside = () => page.mouse.click(5, 500);
        const asked = async () => { await page.locator('dialog.ms-confirm').waitFor(); await page.keyboard.press('Escape'); await page.locator('dialog.ms-confirm').waitFor({ state: 'detached' }); };
        await hoursPage(page);
        await button(page, words.manageLabel).click();
        await button(page, words.addService).click();
        await button(page, words.create).click();
        await card(page).getByLabel(words.name).fill('Crioterapia');
        for (const go of [outside, () => page.keyboard.press('Escape')]) { await go(); await page.waitForTimeout(100); assert.equal(await card(page).getByLabel(words.name).inputValue(), 'Crioterapia'); }
        await card(page).getByText(words.nagBack).waitFor();
        await button(page, words.next).click();
        await button(page, words.cancel).click();
        await button(page, words.manageLabel).click();
        await button(page, words.addDayOff).click();
        await button(page, 'Friday, January 15').click();
        await outside();
        await card(page).getByText(words.nagBack).waitFor();
        await page.goto(`${site}/appointments/clinic`);
        await page.locator('.ap-bar a', { hasText: words.servicesTab }).click();
        await page.locator('.su-services button').first().click();
        await card(page).getByLabel(words.note).fill('Sin comer');
        for (const go of [outside, () => card(page).getByRole('link', { name: words.hoursTab }).click(), () => page.evaluate(() => history.back())]) { await go(); await asked(); assert.equal(await card(page).getByLabel(words.note).inputValue(), 'Sin comer'); }
        await button(page, words.cancel).click();
        await page.locator('.su-online button').click();
        await button(page, words.no).click();
        await outside();
        await asked();
        assert.equal(await button(page, words.no).getAttribute('aria-pressed'), 'true');
        assert.equal(sent.length, 0);
    });
    await check('an answer that comes late doesn\'t put back what was there before', async (page) => {
        start('desk');
        await hoursPage(page, `?who=${RUIZ}`);
        const offers = page.locator('aside li button', { hasText: 'Ruiz' }).locator('small');
        let arrive = () => {};
        slow = new Promise((ok) => { arrive = ok; });
        await button(page, words.manageLabel).click();
        await card(page).getByRole('button', { name: /X-ray/ }).click();
        await button(page, 'Stop offering X-ray').click();
        await button(page, words.undo).click();
        await said(page, words.undone);
        const late = page.waitForResponse((r) => r.url().endsWith('/setup'));
        arrive();
        await late;
        await page.waitForTimeout(150);
        assert.equal(await offers.textContent(), 'Check-up, X-ray');
    });
    await check('in Spanish: days and times as they are written there, with one full stop', async (page) => {
        start('desk');
        await hoursPage(page);
        await pull(page, ...await middle(ends(page, 'is-end', 1)), 2);
        await said(page, 'Guardado.');
        assert.match((await toast(page).textContent())!.replace(/\u00a0/g, ' '), /^Guardado\. Chequeo, cada lunes: 9 a\.m\. a 6 p\.m\.[^.]/);
    }, spanish);
    await check('on a phone: one day at a time, times typed in a sheet, and no sideways scrolling', async (page) => {
        start('desk');
        await hoursPage(page);
        assert.equal(await page.locator('.su-day').count(), 1);
        await page.locator('.su-chips button').nth(4).tap();
        await block(page, 5).tap();
        const sheet = (await card(page).boundingBox())!;
        assert.deepEqual([Math.round(sheet.x), Math.round(sheet.width), Math.round(sheet.y + sheet.height)], [0, 390, 844]);
        await card(page).locator('input[type=text]').nth(1).fill('3 pm');
        await button(page, words.save).tap();
        await said(page, 'Saved.');
        assert.deepEqual(day(5, nowFor().week), [[540, 900]]);
        for (const path of ['hours', 'services']) { await page.goto(`${site}/appointments/clinic/${path}`); await page.locator('.su-head').waitFor(); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, path); }
    }, phone);
} finally {
    await browser?.close();
    await server.close();
}
if (!process.exitCode) console.log(`all ${passed} checks passed`);
