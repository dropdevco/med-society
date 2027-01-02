/**
 * How the clinic's calendar lays out a day, puts requests in order and fills in a new appointment (src/lib/visits.ts),
 * and that everything the calendar and the history say exists in both languages. No network.
 * Run: npx tsx scripts/calendar-selftest.ts
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
    ANY, agoText, askingOn, bookBody, canSearch, clockIn, daysAgo, hoursShown, inOn, isDayText, lanes, lateFirst, monthAfter, monthDay, monthTitle, newDraft, outside, readyToBook, settled, slotsOf, stepOf, typedIn, whenText,
    type CalendarVisit, type Known, type OpenTimes, type VisitRequest,
} from '../src/lib/visits';

let failed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); console.log(`ok   ${name}`); } catch (e) { failed += 1; console.error(`FAIL ${name}\n     ${e instanceof Error ? e.message : String(e)}`); }
}
const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');

check('open times: one place each, as long as until the next, with every service that fits, and none under what is drawn', () => {
    const open: OpenTimes[] = [['a', 'long', '2027-01-07', [480, 540]], ['a', 'short', '2027-01-07', [480, 510, 540, 570]], ['a', 'short', '2027-01-08', [600]], ['b', 'short', '2027-01-07', [600]]];
    const length = (s: string) => (s === 'long' ? 60 : 30);
    assert.deepEqual(slotsOf(open, 'a', '2027-01-07', null, length), [{ from: 480, to: 510, services: ['long', 'short'] }, { from: 510, to: 540, services: ['short'] }, { from: 540, to: 570, services: ['long', 'short'] }, { from: 570, to: 600, services: ['short'] }]);
    assert.deepEqual(slotsOf(open, 'a', '2027-01-07', 'long', length).map((s) => [s.from, s.to]), [[480, 540], [540, 600]]);
    assert.deepEqual(slotsOf(open, 'a', '2027-01-07', 'short', length, [[500, 545]]).map((s) => s.from), [570]);
});
check('in, out, and the hours on screen: eight to six, and whatever is outside that', () => {
    const days = { hours: [['a', 's', '2027-01-07', 540, 720], ['a', 't', '2027-01-07', 660, 840], ['b', 's', '2027-01-07', 400, 500]] as [string, string, string, number, number][], visits: [{ minute: 1130, minutes: 45 } as CalendarVisit] };
    assert.deepEqual([inOn(days, 'a', '2027-01-07', null), inOn(days, 'a', '2027-01-07', 't'), inOn(days, 'a', '2027-01-08', null)], [[[540, 840]], [[660, 840]], []]);
    assert.deepEqual(outside([[540, 720], [780, 1020]], [480, 1080]), [[480, 540], [720, 780], [1020, 1080]]);
    assert.deepEqual([outside([], [480, 1080]), outside([[480, 1080]], [480, 1080])], [[[480, 1080]], []]);
    assert.deepEqual([hoursShown(days), hoursShown({ hours: [], visits: [] })], [[360, 1200], [480, 1080]]);
});
check('what is at the same time goes side by side, and what isn\'t has the whole width', () => {
    assert.deepEqual(lanes([[540, 570], [570, 600]]), [{ at: 0, of: 1 }, { at: 0, of: 1 }]);
    assert.deepEqual(lanes([[540, 600], [540, 570], [570, 600], [660, 690]]), [{ at: 0, of: 2 }, { at: 1, of: 2 }, { at: 1, of: 2 }, { at: 0, of: 1 }]);
});

const ask = (id: string, askedAt: string, over: Partial<VisitRequest> = {}): VisitRequest => ({ id, service: 's', kind: 'checkup', name: null, minutes: 30, askedAt, timeZone: 'America/Denver', patient: id, phone: null, moves: null, choices: [{ position: 1, calendar: 'a', day: '2027-01-08', minute: 600, passed: false }], ...over });
check('requests: the ones waiting over eight working hours first, then the oldest', () => {
    const now = Date.parse('2027-01-06T17:00:00Z');
    assert.deepEqual(lateFirst([ask('new', '2027-01-06T16:30:00Z'), ask('hour', '2027-01-06T16:00:00Z'), ask('old', '2027-01-04T16:00:00Z')], now).map((r) => [r.id, r.late]), [['old', true], ['hour', false], ['new', false]]);
});
check('a month: how many of each service, and who asks, of the people and the service shown', () => {
    const m = { month: '2027-01', calendars: ['a', 'b'], services: ['s', 't'], booked: [[8, 0, 0, 2], [8, 1, 0, 1], [8, 1, 1, 4], [9, 0, 0, 1]] as [number, number, number, number][] };
    assert.deepEqual(monthDay(m, '2027-01-08', () => true, null), [{ service: 's', n: 3 }, { service: 't', n: 4 }]);
    assert.deepEqual([monthDay(m, '2027-01-08', (c) => c === 'a', null), monthDay(m, '2027-01-08', () => true, 't')], [[{ service: 's', n: 2 }], [{ service: 't', n: 4 }]]);
    const anyone = ask('any', '2027-01-06T16:00:00Z', { choices: [{ position: 1, calendar: null, day: '2027-01-08', minute: 600, passed: false }, { position: 2, calendar: null, day: '2027-01-08', minute: 660, passed: false }, { position: 3, calendar: null, day: '2027-01-02', minute: 660, passed: true }] });
    assert.deepEqual([askingOn([ask('x', '2027-01-06T16:00:00Z'), anyone], '2027-01-08', (c) => c === 'b', null), askingOn([anyone], '2027-01-02', () => true, null), askingOn([anyone], '2027-01-08', () => true, 't')], [1, 0, 0]);
});
check('a new appointment: what is asked next, and what there is no choice about', () => {
    const offers = (s: string) => (s === 'x' ? ['a'] : ['a', 'b']);
    const d = newDraft('c');
    assert.deepEqual([stepOf(d), stepOf({ ...d, service: 's' }), stepOf({ ...d, service: 's', who: ANY }), stepOf({ ...d, service: 's', who: ANY, day: '2027-01-08', minute: 600, calendar: 'b' })], ['service', 'who', 'time', null]);
    assert.equal(stepOf({ ...d, service: 's', who: 'a', day: '2027-01-08', minute: 600, calendar: 'a', edit: 'who' }), 'who');
    assert.deepEqual([settled(d, ['x'], offers), settled(d, ['x', 's'], offers), settled({ ...d, service: 's' }, ['x', 's'], offers)].map((x) => [x.service, x.who]), [['x', 'a'], [null, null], ['s', null]]);
});
const rosa: Known = { id: 'p1', account: null, name: 'Rosa', phone: '915 555 0103', email: null, born: '1990-05-02', connected: false, last: null, next: null, alike: true };
check('it can be booked once the clinic knows who it is for, and two with one name are told apart first', () => {
    const d = newDraft('c', { service: 's', who: ANY, day: '2027-01-08', minute: 600, calendar: 'b' });
    const fresh = { ...d, fresh: true, name: ' Nadia ', born: '1991-06-04', phone: '915 555 0199' };
    assert.deepEqual([d, fresh, { ...fresh, phone: '' }, { ...fresh, phone: '', email: 'n@example.com' }, { ...fresh, email: 'n@' }, { ...fresh, born: '' }, { ...fresh, name: ' ' }, { ...fresh, edit: 'time' as const }].map(readyToBook), [false, true, false, true, false, false, false, false]);
    assert.deepEqual([{ ...d, patient: rosa }, { ...d, patient: rosa, checked: true }, { ...d, patient: { ...rosa, alike: false } }].map(readyToBook), [false, true, true]);
    assert.deepEqual(bookBody(fresh, false), { client: 'c', service: 's', calendar: 'b', day: '2027-01-08', minute: 600, sure: false, patient: { name: 'Nadia', phone: '915 555 0199', email: null, born: '1991-06-04' } });
    assert.deepEqual([bookBody({ ...fresh, patient: rosa }, false).patient, bookBody({ ...d, patient: { ...rosa, id: null, account: 'u' } }, false).patient], [{ id: 'p1' }, { account: 'u' }]);
    assert.deepEqual([typedIn(d), typedIn({ ...d, find: 'ro' }), typedIn({ ...d, patient: rosa }), typedIn({ ...d, name: '  ' })], [false, true, true, false]);
});
check('a search is sent from two letters, or three digits of a phone', () => {
    assert.deepEqual(['', 'r', 'ro', '91', '915', '(91)', '(915)', 'a@'].map(canSearch), [false, false, true, false, true, false, true, true]);
});
check('days and times in words, and the clinic\'s clock', () => {
    assert.deepEqual([whenText({ day: '2027-01-07', minute: 600 }, 'en', '2027-01-06'), whenText({ day: '2026-12-30', minute: 660 }, 'en', '2027-01-06')].map(plain), ['Thu, Jan 7, 10 AM', 'Wed, Dec 30, 2026, 11 AM']);
    const now = Date.parse('2027-01-06T17:00:00Z');
    assert.deepEqual([agoText('2027-01-06T16:40:00Z', now, 'en'), agoText('2027-01-06T14:00:00Z', now, 'en'), agoText('2027-01-05T17:00:00Z', now, 'en'), agoText('2027-01-06T16:40:00Z', now, 'es')], ['20 minutes ago', '3 hours ago', 'yesterday', 'hace 20 minutos']);
    assert.deepEqual([daysAgo('2027-01-06', '2027-01-06', 'en'), daysAgo('2027-01-02', '2027-01-06', 'en'), daysAgo('2026-12-01', '2027-01-06', 'en')], ['today', '4 days ago', null]);
    assert.deepEqual([clockIn('America/Denver', Date.parse('2027-01-07T05:30:00Z')), clockIn('America/Tijuana', Date.parse('2027-01-07T08:00:00Z'))], [{ day: '2027-01-06', minute: 1350 }, { day: '2027-01-07', minute: 0 }]);
    assert.deepEqual([monthAfter('2026-12', 1), monthAfter('2027-01', -1), monthTitle('2027-02', 'es')], ['2027-01', '2026-12', 'Febrero de 2027']);
    assert.deepEqual(['2027-01-07', '2027-02-30', '1999-01-01', 'today', null].map(isDayText), [true, false, false, false, false]);
});
check('everything the calendar and the history say is there in both languages, and nothing is left over', () => {
    const root = new URL('../src/', import.meta.url);
    const read = (p: string) => readFileSync(new URL(p, root), 'utf8');
    const folder = 'components/appointments/calendar/';
    const code = [...readdirSync(new URL(folder, root)).filter((f) => /\.tsx?$/.test(f)).map((f) => read(folder + f)), read('pages/ClinicCalendarPage.tsx'), read('pages/ClinicHistoryPage.tsx'), read('components/appointments/ClinicAppointmentTabs.tsx')].join('\n');
    const flat = (o: object, at = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'string' ? [at + k] : flat(v as object, `${at}${k}.`)));
    const all = (lang: string) => JSON.parse(read(`i18n/locales/${lang}.json`)) as object;
    const keys = (lang: string) => new Set(flat(all(lang)).map((k) => k.replace(/_(one|other|many)$/, '')));
    const [en, es] = [keys('en'), keys('es')];
    // JSON.parse() keeps the last of two with one name, and says nothing.
    for (const lang of ['en', 'es']) {
        const inside: Set<string>[] = [new Set()];
        for (const line of read(`i18n/locales/${lang}.json`).split('\n')) {
            const key = /^\s*"((?:[^"\\]|\\.)*)"\s*:/.exec(line)?.[1];
            if (key !== undefined) { assert.ok(!inside.at(-1)!.has(key), `${lang}.json has ${key} twice in one place`); inside.at(-1)!.add(key); }
            if (/[{[]\s*$/.test(line)) inside.push(new Set()); else if (/^\s*[}\]],?\s*$/.test(line)) inside.pop();
        }
    }
    const own = (from: Set<string>) => [...from].filter((k) => k.startsWith('appointments.calendar.')).sort();
    assert.deepEqual(own(en), own(es));
    const holes = (lang: string) => Object.fromEntries(flat(all(lang)).filter((k) => k.startsWith('appointments.calendar.')).map((k) => [k, [...String(k.split('.').reduce<unknown>((o, x) => (o as Record<string, unknown>)[x], all(lang))).matchAll(/{{(\w+)}}/g)].map((m) => m[1]).sort()]));
    assert.deepEqual(holes('en'), holes('es'), 'the same is filled in');
    const used = new Set([...code.matchAll(/['"`](appointments\.[\w.]+)/g)].map((m) => m[1]!));
    for (const k of used) for (const has of [en, es]) assert.ok(has.has(k) || [...has].some((e) => e.startsWith(k)), `${k} has no words`);
    // `t(x ? 'appointments.calendar.a' : …)` is found above; `appointments.calendar.${what}` by what it can start with.
    const open = code.includes('`appointments.calendar.${');
    const named = new Set([...code.matchAll(/'(\w+)'/g)].map((m) => m[1]!));
    for (const k of own(en)) assert.ok([...used].some((u) => u === k || (u.endsWith('.') && u !== 'appointments.calendar.' && k.startsWith(u))) || (open && named.has(k.split('.')[2]!)), `${k} isn't used`);
});

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log('\ncalendar self-test: all passing');
