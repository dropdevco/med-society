// Self-test for the clinic's calendar and history (/appointments/clinic and /appointments/clinic/history with
// VITE_NEW_APPOINTMENTS on), the real pages in a real browser: an open time asks only who it is for; no patient is
// looked up before Search; two with one name are told apart; nothing chosen or typed goes without a word; requests are
// answered with whoever is free; moving, cancelling, no shows and booking again; a doctor sees only their own; 100
// doctors; a phone; and what somebody else changes shows by itself. The messaging API is answered from this file
// (invented people) and nothing else is reached. What the API itself allows: messaging/api/src/selftest-calendar.ts.
// Needs Chrome, or Playwright's Chromium (npx playwright install chromium).
//   npx tsx scripts/calendar-pages-selftest.ts
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer } from 'vite';
import type { ClinicSetup } from '../src/lib/setup';
import type { CalendarDays, CalendarVisit, History, Known, KnownPage, MonthBooked, MonthTimes, NextOpen, PastVisit, Requests, Visit, VisitRequest, WeekLeft, WhoCan } from '../src/lib/visits';
import en from '../src/i18n/locales/en.json';
import es from '../src/i18n/locales/es.json';

Object.assign(process.env, { VITE_MESSAGING: 'on', VITE_MESSAGING_DEMO: 'on', VITE_NEW_APPOINTMENTS: 'on', VITE_MESSAGING_API_URL: '' });
const [CLINIC, LOPEZ, RUIZ, DESK] = ['c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002', 'f1000000-0000-4000-8000-000000000001'];
const [CHECKUP, XRAY] = [1, 2].map((n) => `5e100000-0000-4000-8000-00000000000${n}`) as [string, string];
const words = en.appointments.calendar;
/** Wednesday, January 6, 9:10 on the clinic's clock. */
const NOW = new Date('2027-01-06T16:10:00Z');
const TODAY = '2027-01-06';

// ---------------------------------------------------------------- the API, as visits.ts answers
type Kept = CalendarVisit & { patientId: string; cancelledBy: 'patient' | 'clinic' | null; letGo: boolean; gapMinutes?: number };
type Who = 'desk' | 'lopez';
const many = Array.from({ length: 98 }, (_, i) => `d2000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
const person = (n: number, name: string, phone: string | null, born: string | null, over: Partial<Known> = {}): Known => ({ id: `9a${n}`, account: null, name, phone, email: null, born, connected: false, last: null, next: null, alike: false, ...over });
const PATIENTS = [
    person(1, 'Ana Prueba', '915 555 0101', '1984-03-12'), person(2, 'Luis Ejemplo', '915 555 0102', '1979-08-30'), person(3, 'Rosa Inventada', '915 555 0103', '1990-05-02', { alike: true }),
    person(4, 'Rosa Inventada', '915 555 0104', null, { alike: true }), person(5, 'Pedro Muestra', '656 555 0105', '1972-01-19'), ...Array.from({ length: 8 }, (_, i) => person(20 + i, `Carla Simulada ${i + 1}`, `656 555 02${10 + i}`, '1980-01-01')),
];
let who: Who;
let people: string[];
let visits: Kept[];
let requests: VisitRequest[];
let sent: { path: string; body: Record<string, unknown> }[];
let read: string[];
let searched: string[];
/** Answered instead of what was asked next: somebody was quicker, or the connection is gone. */
let next: { status: number; error: string } | null;
let google: [string, string, number, number][];
/** One who doesn't work there any more. */
const LEFT = 'd1000000-0000-4000-8000-000000000003';
/** Booked already by an earlier try, whose answer was lost. */
let booked: Kept | null;
/** Answers to this are held back until it is let go. */
let slow: { path: string; until: Promise<void> } | null;
const hold = (path: string) => { let go = () => {}; slow = { path, until: new Promise<void>((ok) => { go = ok; }) }; return () => { slow = null; go(); }; };
let news: (body: string) => void;
let live: Promise<string>;
const kindOf = (service: string): Pick<CalendarVisit, 'service' | 'kind' | 'name' | 'minutes'> => ({ service, kind: service === XRAY ? 'xray' : 'checkup', name: null, minutes: 30 });
const visit = (id: string, patient: number, service: string, calendar: string, day: string, minute: number, status: Kept['status'] = 'confirmed', by: Kept['cancelledBy'] = null): Kept =>
    ({ id, ...kindOf(service), calendar, day, minute, status, patient: PATIENTS.find((p) => p.id === `9a${patient}`)!.name, patientId: `9a${patient}`, cancelledBy: by, letGo: false });
const ask = (id: string, patient: number, askedAt: string, choices: [string | null, string, number][], moves: VisitRequest['moves'] = null): VisitRequest =>
    ({ id, ...kindOf(CHECKUP), askedAt, timeZone: 'America/Denver', patient: PATIENTS[patient - 1]!.name, phone: PATIENTS[patient - 1]!.phone, choices: choices.map(([calendar, day, minute], i) => ({ position: i + 1, calendar, day, minute, passed: day < TODAY })), moves, mayDecline: true });
function start(as: Who = 'desk', team = [LOPEZ, RUIZ]) {
    who = as;
    people = as === 'lopez' ? [LOPEZ] : team;
    visits = [visit('v1', 1, CHECKUP, LOPEZ, '2027-01-07', 600), visit('v2', 5, XRAY, RUIZ, '2027-01-07', 660), visit('v3', 3, CHECKUP, LOPEZ, '2027-01-05', 540), visit('v4', 2, CHECKUP, LOPEZ, '2027-01-04', 540, 'cancelled', 'patient'), visit('v5', 20, CHECKUP, RUIZ, '2026-12-29', 600, 'no_show')];
    requests = [ask('r1', 1, '2027-01-06T15:50:00Z', [[null, '2027-01-08', 600], [null, '2027-01-11', 660]], { id: 'v1', day: '2027-01-07', minute: 600 }), ask('r2', 2, '2027-01-04T16:00:00Z', [[LOPEZ, '2027-01-07', 540], [LOPEZ, '2027-01-08', 540]])];
    sent = [];
    read = [];
    searched = [];
    next = null;
    google = [];
    booked = null;
    slow = null;
    live = new Promise((ok) => { news = ok; });
}
const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
const does = (calendar: string) => (calendar === RUIZ ? [CHECKUP, XRAY] : [CHECKUP]);
/** López is in from 8 to 12, everybody else from 9 to 3, Monday to Friday. */
const hoursOn = (calendar: string, day: string): [number, number] | null => ([0, 6].includes(new Date(day).getUTCDay()) ? null : calendar === LOPEZ ? [480, 720] : [540, 900]);
const taken = (calendar: string, day: string, m: number) => visits.some((v) => v.calendar === calendar && v.day === day && v.status === 'confirmed' && v.minute < m + 30 && m < v.minute + v.minutes);
function openOn(calendar: string, day: string): number[] {
    const h = hoursOn(calendar, day);
    if (!h || day < TODAY) return [];
    return Array.from({ length: (h[1] - h[0]) / 30 }, (_, i) => h[0] + i * 30).filter((m) => !taken(calendar, day, m) && (day > TODAY || m > 550));
}
const seen = (calendar: string | null) => calendar === null || people.includes(calendar);
/** The front desk sees everyone's, also of whoever has left. */
const theirs = (v: Kept) => who === 'desk' || people.includes(v.calendar);
/** A doctor only what is theirs alone, as decline_visit() has it. */
const mayDecline = (r: VisitRequest) => who === 'desk' || r.choices.every((c) => c.calendar !== null && people.includes(c.calendar));
const free = (c: VisitRequest['choices'][number]) => (c.calendar ? [c.calendar] : people).filter((p) => openOn(p, c.day).includes(c.minute));
const ahead = (patientId: string, except?: string) => visits.filter((v) => v.patientId === patientId && v.id !== except && v.status === 'confirmed' && v.day >= TODAY).sort((a, b) => a.day.localeCompare(b.day))[0] ?? null;
const shownAs = ({ id, calendar, service, kind, name, minutes, day, minute, status, patient }: Kept): CalendarVisit => ({ id, calendar, service, kind, name, minutes, day, minute, status, patient });
function whole(v: Kept): Visit {
    const p = PATIENTS.find((x) => x.id === v.patientId);
    return {
        ...shownAs(v), patientId: v.patientId, number: `D2M4-K7${v.id.toUpperCase().padStart(2, 'Q').slice(-2)}`, note: null, cancelledBy: v.cancelledBy, cancelledAt: v.status === 'cancelled' ? '2027-01-03T18:00:00Z' : null, letGo: v.letGo, begun: v.day < TODAY, gapMinutes: v.gapMinutes ?? 0,
        phone: p?.phone ?? null, email: null, born: p?.born ?? null, connected: false, thread: v.patientId === '9a1' ? 'a0000000-0000-4000-8000-000000000001' : null, offered: people.some((p) => does(p).includes(v.service)),
        next: (() => { const n = ahead(v.patientId, v.id); return n && shownAs(n); })(), others: visits.filter((o) => o.patientId === v.patientId && o.id !== v.id && o.day < TODAY).map(shownAs),
    };
}
function history(tab: string, q: URLSearchParams, text: string): History {
    const at = (v: Kept): PastVisit => { const n = ahead(v.patientId, v.id); return { ...shownAs(v), phone: whole(v).phone, cancelledBy: v.cancelledBy, letGo: v.letGo, sortedDay: v.status === 'cancelled' ? '2027-01-03' : v.day, next: n && { calendar: n.calendar, service: n.service, kind: n.kind, name: n.name, day: n.day, minute: n.minute } }; };
    const all = visits.filter(theirs).map(at).sort((a, b) => b.sortedDay.localeCompare(a.sortedDay));
    const again = all.filter((v) => v.status !== 'confirmed' && !v.next && !v.letGo);
    const list = (tab === 'again' ? again : all.filter((v) => (tab === 'done' ? v.status === 'confirmed' && v.day < TODAY : v.status === tab)))
        .filter((v) => (!q.get('calendar') || v.calendar === q.get('calendar')) && (!q.get('service') || v.service === q.get('service')) && (!text || v.patient!.toLowerCase().includes(text) || v.phone!.includes(text)));
    const from = Number(q.get('before') ?? 0);
    return { tab: tab as History['tab'], visits: list.slice(from, from + 20), before: list.length > from + 20 ? String(from + 20) : null, again: again.length };
}
const setup = (): ClinicSetup => ({
    listingId: CLINIC, timeZone: 'America/Denver', today: TODAY, taking: true, noticeDays: 0, monthsAhead: 12, all: who === 'desk',
    people: people.map((id) => ({ id, kind: 'doctor', name: null })),
    services: [CHECKUP, XRAY].map((id, i) => ({ id, kind: kindOf(id).kind, name: null, minutes: 30, gapMinutes: 0, needsAppointment: true, note: null, position: i, people: people.filter((p) => does(p).includes(id)).length, stamp: '0'.repeat(32) })),
    does: people.flatMap((p) => does(p).map((service) => ({ service, calendar: p, week: [] }))),
});
function answer(path: string, q: URLSearchParams, body: Record<string, unknown> | null, text: string): { status?: number; json: unknown } {
    if (path === '/me') return { json: { userId: DESK, source: 'demo', googleCalendar: false, listings: who === 'desk' ? [CLINIC] : [], doctorAt: who === 'lopez' ? [{ clinicId: CLINIC, doctorId: LOPEZ }] : [], demo: { name: 'Somebody', role: 'Staff' } } };
    if (path === '/unread') return { json: { threads: 0, appointments: { clinic: true, mine: false, toAnswer: requests.length } } };
    if (path === '/demo/people') return { json: { listings: { [CLINIC]: 'Clínica Demo', [LOPEZ]: 'Dr. Demo López', [RUIZ]: 'Dra. Demo Ruiz', [LEFT]: 'Dr. Demo Seva', ...Object.fromEntries(many.map((id, i) => [id, `Dr. Prueba ${i + 1}`])) }, people: [{ token: `demo:${DESK}`, userId: DESK, name: 'Somebody', role: 'Staff' }] } };
    const at = `/listings/${CLINIC}/`;
    if (!path.startsWith(at)) return { status: 404, json: { error: 'not_found' } };
    const rest = path.slice(at.length);
    if (rest === 'setup') return { json: setup() };
    if (!body) read.push(rest); else sent.push({ path: rest, body });
    if (text) searched.push(text);
    if (next && (body || rest.endsWith('/free'))) { const { status, error } = next; next = null; return { status, json: { error } }; }
    const mine = (calendar: string | null) => people.filter((p) => calendar === null || p === calendar);
    const from = q.get('from') ?? '';
    if (rest === 'calendar') {
        const days = Array.from({ length: Number(q.get('days')) }, (_, i) => addDays(from, i));
        const each = mine(q.get('calendar')).flatMap((p) => days.map((d) => [p, d] as const));
        return { json: {
            listingId: CLINIC, from, to: days.at(-1)!, now: { day: TODAY, minute: 550 }, visits: visits.filter((v) => days.includes(v.day) && (q.get('calendar') ? v.calendar === q.get('calendar') : theirs(v)) && v.status !== 'cancelled').map(shownAs),
            hours: each.flatMap(([p, d]) => { const h = hoursOn(p, d); return h ? does(p).map((s) => [p, s, d, h[0], h[1]] as [string, string, string, number, number]) : []; }),
            open: each.flatMap(([p, d]) => { const m = openOn(p, d); return m.length ? does(p).map((s) => [p, s, d, m] as [string, string, string, number[]]) : []; }), busy: google, unread: [],
        } satisfies CalendarDays };
    }
    if (rest === 'calendar/week') return { json: { from, left: people.filter((p) => !q.get('service') || does(p).includes(q.get('service')!)).flatMap((p) => Array.from({ length: 7 }, (_, i) => [p, addDays(from, i), openOn(p, addDays(from, i)).length] as [string, string, number])).filter(([, , n]) => n > 0) } satisfies WeekLeft };
    if (rest === 'calendar/month') {
        const there = visits.filter((v) => v.day.startsWith(q.get('month')!) && v.status === 'confirmed' && theirs(v));
        const [calendars, services] = [[...new Set(there.map((v) => v.calendar))], [...new Set(there.map((v) => v.service))]];
        return { json: { month: q.get('month')!, calendars, services, booked: there.map((v) => [Number(v.day.slice(8)), calendars.indexOf(v.calendar), services.indexOf(v.service), 1] as [number, number, number, number]) } satisfies MonthBooked };
    }
    if (rest === 'calendar/times') {
        const who = mine(q.get('calendar')).filter((p) => does(p).includes(q.get('service')!));
        const days = Array.from({ length: 31 }, (_, i) => addDays(`${q.get('month')}-01`, i)).filter((d) => d.startsWith(q.get('month')!));
        return { json: { month: q.get('month')!, service: q.get('service')!, days: Object.fromEntries(days.map((d) => [d, [...new Map(who.flatMap((p) => openOn(p, d).map((m) => [m, p] as const)).reverse()).entries()].sort((a, b) => a[0] - b[0])]).filter(([, t]) => t!.length > 0)) as MonthTimes['days'] } satisfies MonthTimes };
    }
    if (rest === 'calendar/next') return { json: { service: q.get('service')!, next: Object.fromEntries(people.filter((p) => does(p).includes(q.get('service')!)).map((p) => [p, Array.from({ length: 9 }, (_, i) => addDays(TODAY, i)).find((d) => openOn(p, d).length > 0)!])) } satisfies NextOpen };
    if (rest === 'visits/requests') return { json: { requests: requests.filter((r) => r.choices.some((c) => seen(c.calendar))).map((r) => ({ ...r, mayDecline: mayDecline(r) })), more: false } satisfies Requests };
    if (rest === 'visits/history') return { json: history(q.get('tab')!, q, text.toLowerCase()) };
    if (rest === 'visits/find') return { json: { visits: visits.filter((v) => v.patient!.toLowerCase().includes(text.toLowerCase())).map(shownAs) } };
    if (rest === 'visits/patients') {
        const by = text.includes('@') ? 'email' : /^[\d ]+$/.test(text) ? 'phone' : 'name';
        const all = PATIENTS.filter((p) => (by === 'phone' ? p.phone!.replace(/ /g, '').includes(text.replace(/ /g, '')) : by === 'name' && p.name.toLowerCase().includes(text.toLowerCase())));
        const page = Number(q.get('page'));
        return { json: { by, page, patients: all.slice(page * 6, page * 6 + 6), more: all.length > page * 6 + 6 } satisfies KnownPage };
    }
    if (rest === 'visits') {
        const b = body as { service: string; calendar: string; day: string; minute: number; sure: boolean; patient: { id?: string; name?: string; phone?: string | null } };
        if (booked) return { json: { visit: whole(booked), already: true } };
        const same = b.patient.name ? PATIENTS.filter((p) => p.name.toLowerCase() === b.patient.name!.toLowerCase()) : [];
        if (same.length && !b.sure) return { json: { same } };
        const p = b.patient.id ? PATIENTS.find((x) => x.id === b.patient.id)! : null;
        const v: Kept = { id: `n${visits.length}`, ...kindOf(b.service), calendar: b.calendar, day: b.day, minute: b.minute, status: 'confirmed', patient: p?.name ?? b.patient.name!, patientId: p?.id ?? 'new', cancelledBy: null, letGo: false };
        visits.push(v);
        return { json: { visit: whole(v) } };
    }
    const [, id = '', action] = rest.split('/');
    const r = requests.find((x) => x.id === id);
    if (r) {
        if (action === 'free') return { json: { id, choices: r.choices.filter((c) => !c.passed).map((c) => ({ position: c.position, free: free(c), busy: google.filter(([p, d]) => d === c.day && free(c).includes(p)).map(([p]) => p) })) } satisfies WhoCan };
        if (action === 'decline' && !mayDecline(r)) return { status: 404, json: { error: 'not_found' } };
        requests = requests.filter((x) => x.id !== id);
        if (action === 'decline') return { json: {} };
        const c = r.choices.find((x) => x.position === body!.choice)!;
        const v = visit(`c${id}`, PATIENTS.findIndex((p) => p.name === r.patient) + 1, r.service, (body!.calendar as string | null) ?? c.calendar!, c.day, c.minute);
        visits = [...visits.filter((x) => x.id !== r.moves?.id), v];
        return { json: { visit: whole(v) } };
    }
    const v = visits.find((x) => x.id === id);
    if (!v) return { status: 404, json: { error: 'not_found' } };
    if (action === 'move') Object.assign(v, { calendar: body!.calendar, day: body!.day, minute: body!.minute });
    if (action === 'cancel') Object.assign(v, { status: 'cancelled', cancelledBy: 'clinic' });
    if (action === 'no-show') v.status = body!.came ? 'confirmed' : 'no_show';
    if (action === 'let-go') v.letGo = !body!.back;
    return { json: { visit: whole(v) } };
}

// ---------------------------------------------------------------- the pages
let passed = 0;
const server = await createServer({ configFile: 'vite.config.ts', cacheDir: fileURLToPath(new URL('./.cache/vite-calendar', import.meta.url)), server: { host: 'localhost', port: 5197, hmr: false, watch: null }, logLevel: 'error' });
let browser: Browser | undefined;
try {
    await server.listen();
    const site = `http://localhost:${(server.httpServer!.address() as AddressInfo).port}`;
    browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }))
        .catch(() => { throw new Error('no browser to test with: install Chrome, or run npx playwright install chromium'); });
    const urls: string[] = [];
    const open = async (phone: boolean, lang = 'en') => {
        const context = await browser!.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 1000 }, hasTouch: phone, locale: 'en-US' });
        context.setDefaultTimeout(8_000);
        await context.clock.setFixedTime(NOW);
        await context.addInitScript(([person, l]: string[]) => { localStorage.setItem('ms-messaging-demo-person', person!); localStorage.setItem('medsociety-language', l!); }, [`demo:${DESK}`, lang]);
        await context.route((url) => url.origin !== site, (route) => route.abort());
        await context.route('**/messaging-api/v1/**', async (route) => {
            const url = new URL(route.request().url());
            urls.push(url.pathname + url.search);
            if (url.pathname.endsWith('/live')) { await route.fulfill({ status: 200, contentType: 'text/event-stream', body: await live }).catch(() => undefined); return; }
            const { status = 200, json } = answer(url.pathname.replace('/messaging-api/v1', ''), url.searchParams, route.request().postDataJSON() as Record<string, unknown> | null, decodeURIComponent(route.request().headers()['x-search'] ?? ''));
            if (slow && url.pathname.endsWith(slow.path)) await slow.until;
            await route.fulfill({ status, json }).catch(() => undefined);
        });
        return context;
    };
    start();
    const [desktop, phone, spanish] = [await open(false), await open(true), await open(false, 'es')];
    const check = async (label: string, fn: (page: Page) => Promise<void>, context = desktop) => {
        start();
        const page = await context.newPage();
        const broke: string[] = [];
        page.on('pageerror', (e) => broke.push(e.message));
        try { await fn(page); assert.deepEqual(broke, [], 'an error on the page'); passed += 1; console.log(`ok   ${label}`); }
        catch (err) { console.error(`FAIL ${label}\n     ${err instanceof Error ? err.message : String(err)}`); process.exitCode = 1; }
        finally { news(''); await page.close(); }
    };
    // The first visit builds the site's packages, which can take a while and reloads the page.
    const first = await desktop.newPage();
    await first.goto(`${site}/appointments/clinic`, { timeout: 60_000 });
    await first.locator('.cal-visit, .cal-slot').first().waitFor({ timeout: 60_000 });
    await first.close();

    const calendar = async (page: Page, search = '?view=day&day=2027-01-07') => { await page.goto(`${site}/appointments/clinic${search}`); await page.locator('.cal-grid, .cal-roster, .cal-big').first().waitFor(); };
    const past = async (page: Page, tab = 'again') => { await page.goto(`${site}/appointments/clinic/history?tab=${tab}`); await page.locator('.cal-row, .ap-note').first().waitFor(); };
    const card = (page: Page) => page.locator('dialog.su-sheet');
    const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
    const inCard = (page: Page, name: string | RegExp) => card(page).getByRole('button', { name, exact: typeof name === 'string' });
    const said = (page: Page, text: string | RegExp) => page.locator('.su-said').getByText(text).waitFor();
    const gone = (page: Page) => card(page).waitFor({ state: 'detached' });
    const question = async (page: Page, yes: boolean) => { const d = page.locator('dialog.ms-confirm'); await d.waitFor(); const text = await d.textContent(); if (yes) await d.locator('.ms-confirm-yes').click(); else await page.keyboard.press('Escape'); await d.waitFor({ state: 'detached' }); return (text ?? '').replace(/[\u00a0\u202f]/g, ' '); };
    const block = (page: Page, id: string) => page.locator(`[data-visit="${id}"]`);
    const find = async (page: Page, text: string) => { await page.getByRole('textbox', { name: words.findPatient }).fill(text); await inCard(page, words.search).click(); };
    const born = async (page: Page, [d, m, y]: [string, string, string]) => { await card(page).getByLabel('Day', { exact: true }).fill(d); await card(page).locator('.ms-birth').getByRole('combobox').click(); await page.getByRole('option', { name: m, exact: true }).click(); await card(page).getByLabel('Year', { exact: true }).fill(y); };
    const asked = (part: string) => read.filter((x) => x.includes(part)).length;

    await check('an open time asks only who it is for, looks nobody up before Search, and books with its number', async (page) => {
        await calendar(page);
        await button(page, /^Book 8:30.AM, Thursday, January 7, Dr\. Demo López$/).click();
        await card(page).getByText(/^Thu, Jan 7, 8:30.AM$/).waitFor();
        assert.deepEqual([await card(page).locator('.cal-steps').count(), asked('patients'), asked('times')], [0, 0, 0]);
        const column = (await page.locator('.cal-col').first().boundingBox())!;
        assert.ok((await card(page).boundingBox())!.x >= column.x + column.width - 2, 'beside what was clicked, not over it');
        await page.getByRole('textbox', { name: words.findPatient }).fill('pedro');
        await page.waitForTimeout(600);
        assert.equal(asked('patients'), 0, 'typing alone asks nothing');
        await inCard(page, words.search).click();
        await card(page).locator('.cal-pick', { hasText: 'Pedro Muestra' }).click();
        await inCard(page, words.bookIt).click();
        await said(page, /^Pedro Muestra is booked for Thu, Jan 7, 8:30.AM\. Confirmation number: D2M4-K7/);
        const { client, ...body } = sent[0]!.body;
        assert.deepEqual([typeof client, body], ['string', { service: CHECKUP, calendar: LOPEZ, day: '2027-01-07', minute: 510, sure: false, patient: { id: '9a5' } }]);
        await page.locator('.cal-visit', { hasText: '8:30 Pedro Muestra' }).waitFor();
    });
    await check('what somebody looks for is never in the address, where it would be logged', async (page) => {
        urls.length = 0;
        await calendar(page);
        await button(page, words.newTitle).click();
        await card(page).locator('.cal-pick', { hasText: 'X-ray' }).click();
        await inCard(page, /^9:30.AM$/).click();
        await find(page, 'rosa');
        await card(page).locator('.cal-pick').first().waitFor();
        await page.keyboard.press('Escape');
        await question(page, true);
        await page.locator('.cal-find input').fill('rosa');
        await page.locator('.cal-found button').first().waitFor();
        await past(page);
        await page.locator('.ap-find input').fill('rosa');
        await page.getByText(words.noMatch).waitFor();
        assert.ok(searched.filter((x) => x === 'rosa').length >= 3);
        assert.deepEqual(urls.filter((u) => /rosa/i.test(u)), []);
    });
    await check('New appointment: service, doctor, time; changing one keeps what still fits and asks before clearing the rest', async (page) => {
        await calendar(page);
        await button(page, words.newTitle).click();
        await card(page).locator('.cal-pick', { hasText: 'Check-up' }).click();
        await card(page).locator('.cal-pick', { hasText: words.any }).click();
        await inCard(page, 'Friday, January 8').click();
        await inCard(page, /^11.AM$/).click();
        await page.getByRole('heading', { name: 'Friday, January 8' }).waitFor();
        await page.locator('.cal-mark', { hasText: '11:00 New' }).waitFor();
        await find(page, 'pedro');
        await card(page).locator('.cal-pick').click();
        await inCard(page, words.changeDoctor).click();
        await card(page).locator('.cal-pick', { hasText: 'Ruiz' }).click();
        await inCard(page, words.changeService).waitFor();
        assert.equal(await page.locator('dialog.ms-confirm').count(), 0, 'Dra. Ruiz is free then too: nothing to ask');
        await inCard(page, words.changeTime).click();
        await inCard(page, /^1.PM$/).click();
        await inCard(page, words.changeDoctor).click();
        await card(page).locator('.cal-pick', { hasText: 'López' }).click();
        assert.match(await question(page, false), /This clears Fri, Jan 8, 1 PM\. You will choose again\./);
        await card(page).getByText('Dra. Demo Ruiz').waitFor();
        await inCard(page, words.changeDoctor).click();
        await card(page).locator('.cal-pick', { hasText: 'López' }).click();
        await question(page, true);
        await inCard(page, 'Friday, January 8').click();
        await inCard(page, /^9.AM$/).click();
        await card(page).getByText('Pedro Muestra').waitFor();
        await inCard(page, words.bookIt).click();
        await said(page, 'Pedro Muestra is booked for Fri, Jan 8');
        assert.deepEqual([sent[0]!.body.calendar, sent[0]!.body.minute, sent[0]!.body.patient], [LOPEZ, 540, { id: '9a5' }]);
    });
    await check('two patients with one name: asked for their date of birth, or their phone, before it can be booked', async (page) => {
        await calendar(page);
        await page.locator('.cal-slot').first().click();
        await find(page, 'rosa');
        await card(page).locator('.cal-pick', { hasText: '0103' }).click();
        await card(page).getByText('May 2, 1990', { exact: true }).waitFor();
        assert.equal(await inCard(page, words.bookIt).isDisabled(), true);
        await inCard(page, words.matchesNot).click();
        await card(page).locator('.cal-pick', { hasText: '0104' }).click();
        await card(page).getByText(words.askPhone).waitFor();
        await inCard(page, words.matches).click();
        await inCard(page, words.bookIt).click();
        await said(page, 'Rosa Inventada is booked');
        assert.deepEqual(sent[0]!.body.patient, { id: '9a4' });
    });
    await check('someone new: what was searched for is filled in; one who is a patient already is pointed out, and can still be booked as new', async (page) => {
        await calendar(page);
        await page.locator('.cal-slot').first().click();
        await find(page, 'Nadia Ficticia');
        await inCard(page, 'Add Nadia Ficticia as someone new').click();
        assert.equal(await card(page).getByLabel(words.name).inputValue(), 'Nadia Ficticia');
        await born(page, ['4', 'Jun', '1991']);
        assert.equal(await inCard(page, words.bookIt).isDisabled(), true, 'without a phone or an e-mail');
        await card(page).getByLabel(words.phone).fill('915 555 0199');
        await card(page).getByLabel(words.name).fill('ana prueba');
        await inCard(page, words.bookIt).click();
        await inCard(page, "It's them: Ana Prueba, 915 555 0101").waitFor();
        await inCard(page, words.goBack).click();
        await inCard(page, words.bookIt).click();
        await inCard(page, words.notThem).click();
        await said(page, 'ana prueba is booked');
        assert.deepEqual([sent.length, sent[2]!.body.sure, sent[2]!.body.patient], [3, true, { name: 'ana prueba', phone: '915 555 0199', email: null, born: '1991-06-04' }]);
    });
    await check('a name many have comes a page at a time', async (page) => {
        await calendar(page);
        await page.locator('.cal-slot').first().click();
        await find(page, 'carla');
        await card(page).getByText('Carla Simulada 1').waitFor();
        assert.equal(await card(page).locator('.cal-pick').count(), 6);
        await inCard(page, words.pageAfter).click();
        await card(page).getByText('Carla Simulada 8').waitFor();
        assert.deepEqual([await card(page).locator('.cal-pick').count(), await inCard(page, words.pageAfter).isDisabled()], [2, true]);
    });
    await check('somebody was quicker: said, the patient stays, and only the time is chosen again', async (page) => {
        await calendar(page);
        await page.locator('.cal-slot').first().click();
        await find(page, 'pedro');
        await card(page).locator('.cal-pick').click();
        next = { status: 409, error: 'time_taken' };
        await inCard(page, words.bookIt).click();
        await card(page).getByText(words.taken).waitFor();
        await inCard(page, /^9.AM$/).click();
        await card(page).getByText('Pedro Muestra').waitFor();
        await inCard(page, words.bookIt).click();
        await said(page, 'Pedro Muestra is booked');
    });
    await check('nothing typed goes without a word: Escape, another appointment, the week, a link; another open time keeps it', async (page) => {
        await calendar(page);
        await page.locator('.cal-slot').first().click();
        await page.getByRole('textbox', { name: words.findPatient }).fill('nad');
        for (const go of [() => page.keyboard.press('Escape'), () => block(page, 'v1').click(), () => button(page, words.week).first().click(), () => page.getByRole('link', { name: words.history }).click()]) {
            await go();
            assert.match(await question(page, false), /Leave the new appointment\?/);
            assert.equal(await page.getByRole('textbox', { name: words.findPatient }).inputValue(), 'nad');
        }
        await button(page, /^Book 9:30.AM, Thursday, January 7, Dr\. Demo López$/).click();
        await card(page).getByText(/^Thu, Jan 7, 9:30.AM$/).waitFor();
        assert.equal(await page.getByRole('textbox', { name: words.findPatient }).inputValue(), 'nad');
    });
    await check('requests: the late one first and shown on its day; for any doctor, whoever is free is chosen', async (page) => {
        await calendar(page);
        assert.deepEqual(await page.locator('.cal-request strong').allTextContents(), ['Luis EjemploLate', 'Ana Prueba']);
        await page.locator('.cal-ask.is-chosen', { hasText: '9:00 Luis Ejemplo' }).waitFor();
        await button(page, 'Confirm Luis Ejemplo, Check-up').click();
        await said(page, /^Luis Ejemplo is confirmed for Thu, Jan 7, 9.AM\.$/);
        assert.deepEqual(sent[0], { path: 'visits/r2/confirm', body: { choice: 1, calendar: null } });
        await page.getByText(/To replace Thu, Jan 7, 10.AM, which stands until you confirm\./).waitFor();
        assert.equal(await button(page, 'Confirm Ana Prueba, Check-up').isDisabled(), true, 'nobody is chosen yet');
        await page.locator('.cal-who button', { hasText: 'Ruiz' }).click();
        await page.getByRole('heading', { name: 'Friday, January 8' }).waitFor();
        await page.locator('.cal-ask.is-chosen', { hasText: words.chosen }).waitFor();
        await page.locator('.cal-ask.is-could', { hasText: words.could }).waitFor();
        await button(page, 'Confirm Ana Prueba, Check-up').click();
        await said(page, 'Ana Prueba is confirmed for Fri, Jan 8');
        assert.deepEqual(sent[1], { path: 'visits/r1/confirm', body: { choice: 1, calendar: RUIZ } });
        await page.getByText(words.allAnswered).waitFor();
    });
    await check('a request: their other time, a doctor who is no longer free, a busy Google Calendar, a refusal, and Not available after asking', async (page) => {
        google = [[LOPEZ, '2027-01-08', 540, 600]];
        visits.push(visit('v9', 5, CHECKUP, LOPEZ, '2027-01-07', 540));
        await calendar(page);
        await page.getByText("Dr. Demo López isn't free then any more.").waitFor();
        assert.equal(await button(page, 'Confirm Luis Ejemplo, Check-up').isDisabled(), true);
        await page.locator('.cal-request-in .su-tiles button').nth(1).click();
        await page.getByText('Dr. Demo López: busy in Google Calendar then.').waitFor();
        await page.locator('.cal-busy', { hasText: words.busy }).waitFor();
        next = { status: 409, error: 'appointment_changed' };
        await button(page, 'Confirm Luis Ejemplo, Check-up').click();
        await page.locator('.cal-request-in [role=alert]').waitFor();
        await button(page, words.decline).click();
        await question(page, false);
        assert.equal(requests.length, 2);
        await button(page, words.decline).click();
        await question(page, true);
        await said(page, 'Luis Ejemplo\'s request is answered');
        assert.deepEqual(requests.map((r) => r.id), ['r1']);
    });
    await check('who is free can\'t be read: said, rather than loading for ever', async (page) => {
        next = { status: 500, error: 'server' };
        await calendar(page);
        await page.locator('.cal-request-in [role=alert]').getByText(en.appointments.error.generic).waitFor();
    });
    await check('requests can be put away, and the calendar gets the room', async (page) => {
        await calendar(page);
        await page.locator('.cal-ask').first().waitFor();
        assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.cal-visit, .cal-ask')].filter((b) => b.scrollHeight > b.clientHeight).map((b) => b.textContent)), [], 'both lines fit in half an hour');
        const wide = async () => (await page.locator('.cal-main').boundingBox())!.width;
        const before = await wide();
        await button(page, words.closeRequests).click();
        assert.ok(await wide() > before + 200);
        assert.equal(await page.locator('.cal-ask.is-chosen').count(), 0);
        await button(page, 'Open requests, 2 to answer').click();
        await page.locator('.cal-request').first().waitFor();
    });
    await check('the week: how many slots and nothing else; its times open beside it, and one of them opens the form, with a way back', async (page) => {
        await calendar(page, '?view=week&day=2027-01-07');
        assert.deepEqual(await page.locator('.cal-roster tbody tr').first().locator('td').allTextContents(), ['', '', '5 slots', '7 slots', '8 slots', '']);
        await page.locator('.cal-roster tbody tr').first().locator('td button').nth(1).click();
        await card(page).getByRole('heading', { name: 'Thursday, January 7' }).waitFor();
        await inCard(page, /^10:30.AM$/).click();
        await card(page).getByText(/^Thu, Jan 7, 10:30.AM$/).waitFor();
        await inCard(page, en.appointments.back).click();
        await inCard(page, /^11.AM$/).click();
        await find(page, 'pedro');
        await card(page).locator('.cal-pick').click();
        await inCard(page, words.bookIt).click();
        await said(page, 'Pedro Muestra is booked');
        await page.locator('.cal-roster tbody tr').first().locator('td button', { hasText: '6 slots' }).waitFor();
    });
    await check('services and doctors: one service at a time, only those ticked, and one doctor\'s week', async (page) => {
        await calendar(page);
        await page.locator('.cal-services button', { hasText: 'X-ray' }).click();
        await page.getByText('Blank is open for X-ray.').waitFor();
        assert.equal(await page.locator('.cal-col').count(), 2, 'whoever the open request is with stays, so that it can be seen');
        await button(page, words.closeRequests).click();
        await page.waitForFunction(() => document.querySelectorAll('.cal-col').length === 1);
        await page.locator('.cal-services button').first().click();
        await page.waitForFunction(() => document.querySelectorAll('.cal-col').length === 2);
        await button(page, words.none).click();
        await page.getByText(words.nobodyIn).waitFor();
        await button(page, 'See the week of Dra. Demo Ruiz').click();
        await page.waitForFunction(() => document.querySelectorAll('.cal-col').length === 6);
        assert.match(page.url(), new RegExp(`view=week.*who=${RUIZ}`));
        await page.reload();
        await block(page, 'v2').waitFor();
        await button(page, words.showEveryone).click();
        await page.locator('.cal-roster, .ap-sub').first().waitFor();
    });
    await check('the month: what is booked and asked for each day, and a click opens the day', async (page) => {
        await calendar(page, '?view=month&day=2027-01-07');
        await button(page, 'Thursday, January 7: 2 booked, 1 asking').click();
        await page.getByRole('heading', { name: 'Thursday, January 7' }).waitFor();
        await block(page, 'v1').waitFor();
    });
    await check('an appointment: who, when and its number; moved to an open time, and when that is refused it can be tried again', async (page) => {
        await calendar(page);
        await block(page, 'v1').click();
        for (const text of ['915 555 0101', 'Thursday, January 7', 'Check-up, 30 min', 'D2M4-K7V1']) await card(page).getByText(text, { exact: true }).waitFor();
        assert.equal(await card(page).getByRole('link', { name: words.conversation }).getAttribute('href'), '/messages/a0000000-0000-4000-8000-000000000001');
        await inCard(page, words.move).click();
        await gone(page);
        await page.getByText('Moving Ana Prueba, Check-up. Click an open time.').waitFor();
        next = { status: 409, error: 'time_taken' };
        await button(page, /^Move it to 1.PM, Thursday, January 7, Dra\. Demo Ruiz$/).click();
        await said(page, words.taken);
        await button(page, /^Move it to 1:30.PM, Thursday, January 7, Dra\. Demo Ruiz$/).click();
        await said(page, /^Moved\. Ana Prueba is now on Thu, Jan 7, 1:30.PM\.$/);
        assert.deepEqual(sent.at(-1), { path: 'visits/v1/move', body: { calendar: RUIZ, day: '2027-01-07', minute: 810 } });
        await block(page, 'v1').click();
        await inCard(page, words.move).click();
        await button(page, words.keepIt).click();
        assert.equal(await page.locator('.cal-slot.is-move').count(), 0);
    });
    await check('cancelling asks first; a past one can be a no show, and that taken back', async (page) => {
        await calendar(page);
        await block(page, 'v1').click();
        await inCard(page, words.cancelIt).click();
        await card(page).getByText(words.cancelSure).waitFor();
        assert.equal(sent.length, 0);
        await inCard(page, words.cancelYes).click();
        await said(page, 'Ana Prueba\'s appointment on Thu, Jan 7');
        await block(page, 'v1').waitFor({ state: 'detached' });
        await button(page, words.before.day).click();
        await button(page, words.before.day).click();
        await block(page, 'v3').click();
        await inCard(page, words.status.no_show).waitFor();
        assert.equal(await inCard(page, words.cancelIt).count(), 0, 'what took place can\'t be cancelled');
        await inCard(page, words.status.no_show).click();
        await said(page, 'Rosa Inventada is marked as no show');
        await page.locator('.cal-visit.is-missed').waitFor();
        await button(page, en.appointments.setup.undo).click();
        await said(page, en.appointments.setup.undone);
        assert.equal(visits.find((v) => v.id === 'v3')!.status, 'confirmed');
    });
    await check('found by name from anywhere, and the calendar goes there', async (page) => {
        await calendar(page, '?view=month&day=2027-03-01');
        await page.locator('.cal-find input').fill('pedro');
        await page.locator('.cal-found button').click();
        await page.getByRole('heading', { name: 'Thursday, January 7' }).first().waitFor();
        await page.locator('[data-visit="v2"].is-on').waitFor();
        await page.keyboard.press('Escape');
        await page.locator('.cal-find input').fill('zzz');
        await page.getByText(words.noneFound).waitFor();
    });
    await check('a doctor who left: their patients still have a column, and can be moved to or booked with somebody else', async (page) => {
        visits.push(visit('x1', 5, CHECKUP, LEFT, '2027-01-07', 600), visit('x2', 2, XRAY, LEFT, '2027-01-08', 600));
        await calendar(page);
        const column = page.getByRole('region', { name: 'Dr. Demo Seva, Thursday, January 7' });
        await column.getByText(words.leftClinic).waitFor();
        await block(page, 'x1').click();
        await card(page).getByText('Dr. Demo Seva').waitFor();
        await inCard(page, words.move).click();
        await column.waitFor();
        await button(page, /^Move it to 9:30.AM, Thursday, January 7, Dr\. Demo López$/).click();
        await said(page, 'Moved. Pedro Muestra is now on Thu, Jan 7, 9:30');
        await column.waitFor({ state: 'detached' });
        assert.deepEqual(sent.at(-1)!.body, { calendar: LOPEZ, day: '2027-01-07', minute: 570 });
        // Only for what it does of that service.
        await button(page, words.after.day).click();
        await block(page, 'x2').waitFor();
        await page.locator('.cal-services button', { hasText: 'Check-up' }).click();
        await block(page, 'x2').waitFor({ state: 'detached' });
        // An old one of theirs is booked again with whoever does it now.
        visits.push(visit('x3', 5, CHECKUP, LEFT, '2027-01-05', 600));
        await calendar(page, '?view=day&day=2027-01-05');
        await block(page, 'x3').click();
        await inCard(page, words.again).click();
        await card(page).getByText('Check-up').waitFor();
        await card(page).locator('.cal-pick', { hasText: words.any }).waitFor();
        assert.doesNotMatch(await card(page).innerText(), /Seva/);
    });
    await check('the same where only one doctor is left: in the day, the week, the month, the card and the history', async (page) => {
        start('desk', [LOPEZ]);
        visits = [visit('v1', 1, CHECKUP, LOPEZ, '2027-01-07', 600), visit('x1', 5, CHECKUP, LEFT, '2027-01-07', 600), visit('x2', 2, CHECKUP, LEFT, '2027-01-04', 600, 'cancelled', 'patient'), visit('v2', 3, CHECKUP, LOPEZ, '2027-01-04', 600, 'cancelled', 'patient')];
        requests = [];
        await calendar(page);
        await page.getByRole('region', { name: 'Dr. Demo Seva, Thursday, January 7' }).locator('[data-visit="x1"]').waitFor();
        await button(page, words.week).first().click();
        await page.waitForFunction(() => document.querySelectorAll('.cal-col').length === 7);
        assert.deepEqual([await page.locator('.cal-col').evaluateAll((all) => all.findIndex((c) => c.getAttribute('aria-label')!.includes('Seva'))), await block(page, 'v1').count()], [4, 1], 'beside its day');
        await block(page, 'x1').click();
        await card(page).getByText('Dr. Demo Seva').waitFor();
        await inCard(page, words.move).click();
        await button(page, /^Move it to 9.AM, Friday, January 8, Dr\. Demo López$/).click();
        await said(page, 'Moved. Pedro Muestra is now on Fri, Jan 8, 9');
        await page.waitForFunction(() => document.querySelectorAll('.cal-col').length === 6);
        await block(page, 'x1').click();
        await card(page).getByText('Friday, January 8').waitFor();
        assert.doesNotMatch(await card(page).innerText(), /Demo/, 'the only one there isn\'t named');
        visits.push(visit('x3', 5, CHECKUP, LEFT, '2027-01-12', 600));
        await calendar(page, '?view=month&day=2027-01-07');
        await button(page, 'Tuesday, January 12: 1 booked').waitFor();
        await past(page);
        await page.locator('.cal-row', { hasText: 'Luis' }).getByText('Check-up with Dr. Demo Seva').waitFor();
        assert.doesNotMatch(await page.locator('.cal-row', { hasText: 'Rosa' }).innerText(), /Demo/);
    });
    await check('the month: a service that isn\'t offered any more is counted as Other', async (page) => {
        visits = [{ ...visit('o1', 5, CHECKUP, LOPEZ, '2027-01-12', 600), service: '5e100000-0000-4000-8000-000000000009' }];
        await calendar(page, '?view=month&day=2027-01-07');
        await button(page, 'Tuesday, January 12: 1 booked').getByText(`1 ${words.otherService}`, { exact: true }).waitFor();
        assert.doesNotMatch(await page.locator('.cal-big').innerText(), /{{|booked there/);
    });
    await check('a request opened while another is being answered stays open, and a refusal shows only under its own', async (page) => {
        requests.push(ask('r3', 5, '2027-01-06T16:00:00Z', [[LOPEZ, '2027-01-07', 660]]));
        await calendar(page);
        const openNow = () => page.locator('.cal-request[aria-expanded="true"] strong').innerText();
        let go = hold('visits/r2/confirm');
        next = { status: 409, error: 'time_taken' };
        await button(page, 'Confirm Luis Ejemplo, Check-up').click();
        await page.locator('.cal-request', { hasText: 'Pedro' }).click();
        go();
        await page.waitForFunction((name) => !document.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)?.disabled, 'Confirm Pedro Muestra, Check-up');
        assert.deepEqual([await openNow(), await page.locator('.cal-request-in [role=alert]').count()], ['Pedro Muestra', 0]);
        await page.locator('.cal-request', { hasText: 'Luis' }).click();
        go = hold('visits/r2/confirm');
        await button(page, 'Confirm Luis Ejemplo, Check-up').click();
        await page.locator('.cal-request', { hasText: 'Pedro' }).click();
        go();
        await said(page, 'Luis Ejemplo is confirmed');
        await page.locator('.cal-request', { hasText: 'Luis' }).waitFor({ state: 'detached' });
        assert.equal(await openNow(), 'Pedro Muestra');
    });
    await check('a late answer doesn\'t touch what was opened meanwhile: a booking, an undo, and Book again', async (page) => {
        await calendar(page);
        const typed = async () => page.getByRole('textbox', { name: words.findPatient }).inputValue();
        const fill = async () => { await page.locator('.cal-slot').first().click(); await find(page, 'pedro'); await card(page).locator('.cal-pick').click(); };
        // Refused after it was closed: it doesn't come back.
        await fill();
        let go = hold('/visits');
        next = { status: 409, error: 'time_taken' };
        await inCard(page, words.bookIt).click();
        await page.keyboard.press('Escape');
        await question(page, true);
        await gone(page);
        go();
        await page.waitForTimeout(400);
        assert.equal(await card(page).count(), 0);
        // Booked after it was closed: said, and the next form stays.
        await fill();
        go = hold('/visits');
        await inCard(page, words.bookIt).click();
        await page.keyboard.press('Escape');
        await question(page, true);
        await page.locator('.cal-slot').last().click();
        await page.getByRole('textbox', { name: words.findPatient }).fill('nad');
        go();
        await said(page, 'Pedro Muestra is booked');
        assert.equal(await typed(), 'nad');
        await page.keyboard.press('Escape');
        await question(page, true);
        // An undo.
        await calendar(page, '?view=day&day=2027-01-05');
        await block(page, 'v3').click();
        await inCard(page, words.status.no_show).click();
        go = hold('visits/v3/no-show');
        await button(page, en.appointments.setup.undo).click();
        await button(page, words.after.day).click();
        await page.locator('.cal-slot').first().click();
        await page.getByRole('textbox', { name: words.findPatient }).fill('nad');
        go();
        await said(page, en.appointments.setup.undone);
        assert.equal(await typed(), 'nad');
        await page.keyboard.press('Escape');
        await question(page, true);
        // Book again on one, then on another: the last one pressed is the one booked.
        await past(page);
        go = hold('visits/v4');
        await button(page, 'Book Luis Ejemplo again').click();
        await button(page, 'Book Carla Simulada 1 again').click();
        await card(page).getByText('Dra. Demo Ruiz').waitFor();
        go();
        await page.waitForTimeout(400);
        await card(page).getByText('Dra. Demo Ruiz').waitFor();
    });
    await check('a longer appointment than its service is now: only the times where it fits', async (page) => {
        requests = [];
        visits = [{ ...visit('l1', 5, CHECKUP, LOPEZ, '2027-01-08', 480), minutes: 60, gapMinutes: 15 }, visit('l2', 1, CHECKUP, LOPEZ, '2027-01-07', 600)];
        google = [[RUIZ, '2027-01-07', 660, 720]];
        const starts = (name: RegExp) => button(page, name).evaluateAll((all) => all.map((b) => b.textContent!.replace(/[^\d:]/g, '')));
        await calendar(page, '?view=day&day=2027-01-08');
        await block(page, 'l1').click();
        await inCard(page, words.move).click();
        await button(page, words.before.day).click();
        await page.getByRole('region', { name: 'Dr. Demo López, Thursday, January 7' }).waitFor();
        // An hour and then 15 minutes free. López is in from 8 to 12 and has somebody at 10; Ruiz from 9 to 3, and is busy from 11 to 12.
        assert.deepEqual(await starts(/^Move it to .*López$/), ['8:00', '8:30', '10:30', '11:00']);
        assert.deepEqual(await starts(/^Move it to .*Ruiz$/), ['9:00', '9:30', '12:00', '12:30', '1:00', '1:30', '2:00']);
        await button(page, words.week).first().click();
        await page.locator('.cal-roster tbody tr').first().locator('td button').nth(1).click();
        await card(page).locator('.su-tiles button').first().waitFor();
        assert.deepEqual((await card(page).locator('.su-tiles button').allTextContents()).map((x) => x.replace(/[^\d:]/g, '')), ['8', '8:30', '10:30', '11']);
    });
    await check('a colleague answers the request on screen: said, and no other takes its place under the button', async (page) => {
        await calendar(page);
        await button(page, 'Confirm Luis Ejemplo, Check-up').waitFor();
        requests = requests.filter((r) => r.id !== 'r2');
        news(`event: ready\n\ndata: ${JSON.stringify({ kind: 'visit', listing: CLINIC, visit: 'r2' })}\n\n`);
        await page.getByText(words.notWaiting).waitFor();
        assert.deepEqual([await page.locator('.cal-request').count(), await page.locator('.cal-request-in').count(), await button(page, /^Confirm /).count()], [1, 0, 0]);
        await page.locator('.cal-request', { hasText: 'Ana' }).click();
        await page.locator('.cal-request-in').waitFor();
        assert.equal(await page.getByText(words.notWaiting).count(), 0);
    });
    await check('a service chosen by hand isn\'t changed by an open time without asking', async (page) => {
        await calendar(page);
        await button(page, words.newTitle).click();
        await card(page).locator('.cal-pick', { hasText: 'X-ray' }).click();
        const at = (time: string, name: string) => button(page, new RegExp(`^Book ${time}.AM, Thursday, January 7, ${name}$`));
        const service = async () => (await card(page).innerText()).includes('X-ray') ? 'X-ray' : 'Check-up';
        await at('9:30', 'Dra\\. Demo Ruiz').click();
        assert.deepEqual([await page.locator('dialog.ms-confirm').count(), await service()], [0, 'X-ray'], 'it can be booked there');
        await at('9:30', 'Dr\\. Demo López').click();
        assert.match(await question(page, false), /X-ray can't be booked there\. Change it to Check-up\?/);
        assert.equal(await service(), 'X-ray');
        await at('9:30', 'Dr\\. Demo López').click();
        await question(page, true);
        await card(page).getByText('Check-up').waitFor();
        assert.equal(await service(), 'Check-up');
    });
    await check('booked already by a try whose answer was lost: what stands is said and shown, not what was changed since', async (page) => {
        await calendar(page);
        await button(page, /^Book 8:30.AM, .*López$/).click();
        await find(page, 'pedro');
        await card(page).locator('.cal-pick').click();
        booked = visit('b1', 5, CHECKUP, LOPEZ, '2027-01-07', 480);
        visits.push(booked);
        await inCard(page, words.bookIt).click();
        await said(page, /^Pedro Muestra was already booked for Thu, Jan 7, 8.AM, the first time you pressed Book it\./);
        await card(page).getByText('Thursday, January 7', { exact: true }).waitFor();
        await inCard(page, words.move).waitFor();
        booked.status = 'cancelled';
        await past(page);
        await button(page, 'Book Carla Simulada 1 again').click();
        await inCard(page, 'Friday, January 8').click();
        await inCard(page, /^1.PM$/).click();
        await inCard(page, words.bookIt).click();
        await said(page, "that appointment doesn't stand any more. Nothing new was booked.");
        await inCard(page, words.move).waitFor({ state: 'detached' });
    });
    await check('history: a new appointment being filled in isn\'t lost by a row, another one, a tab or another page; and asked once', async (page) => {
        await past(page);
        await button(page, 'Book Luis Ejemplo again').click();
        await inCard(page, 'Monday, January 11').click();
        await inCard(page, /^8.AM$/).click();
        await inCard(page, words.changePatient).click();
        await page.getByRole('textbox', { name: words.findPatient }).fill('nad');
        const rows = [() => page.locator('.cal-row', { hasText: 'Carla' }).click({ position: { x: 8, y: 8 } }), () => button(page, 'Book Carla Simulada 1 again').click(), () => button(page, words.tabs.cancelled).click(), () => page.getByRole('link', { name: words.tab }).first().click()];
        for (const go of rows) {
            await go();
            assert.match(await question(page, false), /Leave the new appointment\?/);
            assert.equal(await page.getByRole('textbox', { name: words.findPatient }).inputValue(), 'nad');
        }
        await rows[1]!();
        await question(page, true);
        await card(page).getByText('Dra. Demo Ruiz').waitFor();
        assert.equal(await page.locator('dialog.ms-confirm').count(), 0, 'asked once');
        await button(page, words.tabs.cancelled).click();
        await page.locator('.cal-row', { hasText: words.by.patient }).waitFor();
    });
    await check('what somebody else books shows by itself', async (page) => {
        await calendar(page);
        await block(page, 'v1').waitFor();
        visits.push(visit('v8', 5, CHECKUP, RUIZ, '2027-01-07', 540));
        await page.waitForTimeout(300);
        assert.equal(await block(page, 'v8').count(), 0);
        news(`event: ready\n\ndata: ${JSON.stringify({ kind: 'visit', listing: CLINIC, visit: 'v8' })}\n\n`);
        await block(page, 'v8').waitFor();
    });
    await check('history: who to book again, who leaves the list once booked, and who doesn\'t want to', async (page) => {
        await past(page);
        assert.deepEqual(await page.locator('.cal-row strong').allTextContents(), ['Luis Ejemplo', 'Carla Simulada 1']);
        await button(page, 'Book Luis Ejemplo again').click();
        await card(page).getByText('Dr. Demo López').waitFor();
        await inCard(page, 'Monday, January 11').click();
        await inCard(page, /^8.AM$/).click();
        await inCard(page, words.bookIt).click();
        await said(page, 'Luis Ejemplo is booked for Mon, Jan 11');
        assert.deepEqual(sent[0]!.body.patient, { id: '9a2' });
        await page.locator('.cal-row', { hasText: 'Luis' }).waitFor({ state: 'detached' });
        await page.locator('.cal-row', { hasText: 'Carla' }).click();
        await inCard(page, words.dontWant).click();
        await page.getByText(words.allAgain).waitFor();
        await button(page, en.appointments.setup.undo).click();
        await page.locator('.cal-row', { hasText: 'Carla' }).waitFor();
        await button(page, words.tabs.cancelled).click();
        await page.locator('.cal-row', { hasText: words.by.patient }).waitFor();
        await page.getByText(words.newDate, { exact: true }).waitFor();
    });
    await check('history: by doctor, and the older ones on asking', async (page) => {
        visits.push(...Array.from({ length: 30 }, (_, i) => visit(`h${i}`, 5, CHECKUP, RUIZ, addDays('2026-12-28', -i), 600)));
        await past(page, 'done');
        assert.equal(await page.locator('.cal-row').count(), 20);
        await button(page, words.showMore).click();
        await page.waitForFunction(() => document.querySelectorAll('.cal-row').length === 31);
        await page.getByRole('combobox', { name: words.doctor }).click();
        await page.getByRole('option', { name: 'Dr. Demo López' }).click();
        await page.waitForFunction(() => document.querySelectorAll('.cal-row').length === 1);
    });
    await check('a doctor: their own week, no list of doctors, no Services, nobody named', async (page) => {
        start('lopez');
        await calendar(page, '');
        await page.waitForFunction(() => document.querySelectorAll('.cal-col').length === 6);
        assert.deepEqual([await page.locator('.cal-people').count(), await page.locator('.ap-bar a', { hasText: en.appointments.setup.servicesTab }).count(), await block(page, 'v2').count()], [0, 0, 0]);
        assert.doesNotMatch(await page.locator('main').innerText(), /Demo (López|Ruiz)/);
        await button(page, words.newTitle).click();
        await inCard(page, 'Friday, January 8').click();
        await inCard(page, /^9.AM$/).click();
        assert.doesNotMatch(await card(page).innerText(), /Demo López/);
        await find(page, 'pedro');
        await card(page).locator('.cal-pick').click();
        await inCard(page, words.bookIt).click();
        await said(page, 'Pedro Muestra is booked for Fri, Jan 8');
        assert.equal(sent[0]!.body.calendar, LOPEZ);
    });
    await check('a doctor turns down what is theirs alone; of the rest it says who can', async (page) => {
        start('lopez');
        await calendar(page, '');
        await button(page, 'Confirm Luis Ejemplo, Check-up').waitFor();
        assert.equal(await button(page, words.decline).count(), 1);
        await page.locator('.cal-request', { hasText: 'Ana' }).click();
        await page.getByText(words.othersCan).waitFor();
        assert.equal(await button(page, words.decline).count(), 0);
        await page.locator('.cal-request', { hasText: 'Luis' }).click();
        await button(page, words.decline).click();
        await question(page, true);
        await said(page, 'Luis Ejemplo\'s request is answered');
    });
    await check('100 doctors: found by name beside the calendar, when booking, and for a request', async (page) => {
        start('desk', [LOPEZ, RUIZ, ...many]);
        await calendar(page);
        assert.equal(await page.locator('.cal-people li').count(), 100);
        await page.locator('.cal-side .ap-find input').fill('prueba 77');
        assert.equal(await page.locator('.cal-people li').count(), 1);
        await page.locator('.cal-request', { hasText: 'Ana' }).click();
        await page.locator('.cal-who .ap-find input').fill('prueba 41');
        await page.locator('.cal-who .su-tiles button').click();
        await page.locator('.cal-ask.is-chosen').waitFor();
        const at = (await page.locator('.cal-ask.is-chosen').boundingBox())!;
        const grid = (await page.locator('.cal-grid').boundingBox())!;
        assert.ok(at.x >= grid.x && at.x + at.width <= grid.x + grid.width + 1, 'brought into view');
        await button(page, words.newTitle).click();
        await card(page).locator('.cal-pick', { hasText: 'Check-up' }).click();
        await card(page).locator('.ap-find input').fill('prueba 63');
        await card(page).locator('.cal-pick').click();
        await card(page).getByText('Dr. Prueba 63').waitFor();
    });
    await check('on a phone: nothing wider than the screen, requests and the form from the bottom', async (page) => {
        await calendar(page);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        await button(page, '2 requests').click();
        await card(page).locator('.cal-request').first().waitFor();
        await button(page, 'Confirm Luis Ejemplo, Check-up').click();
        await said(page, 'Luis Ejemplo is confirmed');
        await inCard(page, en.appointments.setup.close).click();
        await page.locator('.cal-slot').first().click();
        const box = (await card(page).boundingBox())!;
        assert.deepEqual([box.x, Math.round(box.x + box.width), Math.round(box.y + box.height)], [0, 390, 844]);
        await find(page, 'pedro');
        await card(page).locator('.cal-pick').click();
        await inCard(page, words.bookIt).click();
        await said(page, 'Pedro Muestra is booked');
        for (const view of [words.week, words.month]) { await button(page, view).click(); await page.waitForTimeout(200); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), view); }
        await past(page);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'history');
    }, phone);
    await check('in Spanish', async (page) => {
        const w = es.appointments.calendar;
        await calendar(page);
        await page.getByRole('heading', { name: 'Jueves, 7 de enero' }).waitFor();
        await page.locator('.cal-slot').first().click();
        await card(page).getByRole('heading', { name: w.newTitle }).waitFor();
        await page.getByText(w.find).waitFor();
        assert.doesNotMatch(await page.locator('main').innerText(), /appointments\.|{{/);
        await past(page);
        await page.getByText(w.about.again).waitFor();
    }, spanish);
    if (process.exitCode) console.error('\nsome failed'); else console.log(`\ncalendar pages self-test: all ${passed} passed`);
} finally {
    await browser?.close();
    await server.close();
}
