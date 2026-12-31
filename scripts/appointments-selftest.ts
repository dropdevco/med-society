// Self-test for the site's side of appointments (ADR 0025): days and times read on the clinic's
// clock, where an appointment belongs on the patient's page, the settings form, and that the
// site, the API and the wording name the same things. No network.
//   npx tsx scripts/appointments-selftest.ts
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
    appointmentNews, clinicStatus, mineStatus, type Appointment,
    CLOCK_NAME, TYPE_KINDS, appointmentFile, dayIn, dayLabel, errorKey, firstDays, isGoogleAddress, groupByDay, isLate, personCalendar, planLines, shelfOf, toggleTime, whenLabel, type BookingSettings, type ClinicAppointment,
} from '../src/lib/appointments';
import { compareNames, nameMatches } from '../src/utils/nameSearch';
import { bodyOf, draftOf, isOff, lengthChoices, problemsOf, withExtraDays, withoutCalendar } from '../src/lib/bookingDraft';
import { REGION_TIME_ZONE } from '../src/lib/workingHours';
import { addMonths, monthCells } from '../src/utils/monthGrid';
import { hoursOf } from '../src/utils/openingHours';
import { listingHours } from '../messaging/api/src/slots';
import en from '../src/i18n/locales/en.json';
import es from '../src/i18n/locales/es.json';

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const quoted = (text: string) => [...text.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
let passed = 0;
function check(label: string, fn: () => void) {
    try { fn(); passed += 1; console.log(`ok   ${label}`); } catch (err) { console.error(`FAIL ${label}\n     ${err instanceof Error ? err.message : err}`); process.exitCode = 1; }
}
const JUAREZ = REGION_TIME_ZONE['elpaso-juarez']!;
const NOW = Date.parse('2026-12-26T18:00:00Z');

check('days and times are read on the clinic\'s clock, in both languages, with the year when it is another one', () => {
    const clean = (s: string) => s.replace(/\s/g, ' ');
    assert.equal(clean(whenLabel('2027-01-05T17:00:00Z', JUAREZ, 'en', NOW)), 'Tuesday, January 5, 2027, 10:00 AM');
    assert.match(clean(whenLabel('2027-07-06T03:00:00Z', 'America/Tijuana', 'es', NOW)), /^Lunes, 5 de julio de 2027, 8:00 p\.? ?m\.?$/i);
    assert.equal(dayLabel('2026-12-28', 'en', NOW), 'Monday, December 28');
    assert.equal(dayIn(Date.parse('2027-01-01T05:00:00Z'), JUAREZ), '2026-12-31', 'late evening there is already tomorrow in UTC');
});
check('a doctor\'s own calendar is named before the clinic\'s choice, and every state has its words', () => {
    const g = { chosen: ['a', 'b', 'c'], own: { b: 'on', c: 'broken' } as const };
    assert.deepEqual(['a', 'b', 'c', 'd'].map((ref) => personCalendar(g, ref)), ['clinic', 'own', 'ownBroken', 'none']);
    for (const words of [en, es]) {
        assert.deepEqual(Object.keys(words.appointments.settings.google.person).sort(), ['clinic', 'none', 'own', 'ownBroken', 'paused']);
        assert.ok(words.messaging.alerts.reason.appointment_doctor);
    }
});

check('connecting a Google Calendar leads only to Google\'s own page, or back to this site', () => {
    const go = (url: string) => isGoogleAddress(url, 'https://medsociety.one');
    assert.deepEqual([go('https://accounts.google.com/o/oauth2/v2/auth?x=1'), go('https://medsociety.one/appointments/google?code=demo')], [true, true]);
    for (const bad of ['https://accounts.google.com.evil.example/', 'http://accounts.google.com/', 'javascript:alert(1)', 'https://evil.example/https://accounts.google.com', '']) assert.equal(go(bad), false, bad);
    // The code Google sends back isn't taken for a sign-in to the site.
    assert.match(read('src/lib/supabase.ts'), /detectSessionInUrl: .*'\/appointments\/google'/);
    assert.match(read('src/App.tsx'), /path="\/appointments\/google"/);
});
check('months: moving through them and their cells, leap years included', () => {
    assert.deepEqual([addMonths('2026-12-26', 1), addMonths('2027-01-31', -1), addMonths('2027-01-01', 13)], ['2027-01-01', '2026-12-01', '2028-02-01']);
    const cells = monthCells('2028-02-01');
    assert.deepEqual([cells.indexOf('2028-02-01'), cells.at(-1)], [2, '2028-02-29']);
});
check('where an appointment belongs: booked until it is over, waiting while one of its times is ahead', () => {
    const at = (h: number) => new Date(NOW + h * 3_600_000).toISOString();
    const a = (status: 'requested' | 'confirmed' | 'declined' | 'cancelled', times: string[], startsAt: string | null = null) => shelfOf({ status, times, startsAt, minutes: 60 }, NOW);
    assert.deepEqual([a('confirmed', [at(5)], at(5)), a('confirmed', [at(-0.5)], at(-0.5)), a('confirmed', [at(-2)], at(-2))], ['upcoming', 'upcoming', 'past']);
    assert.deepEqual([a('requested', [at(-1), at(5)]), a('requested', [at(-1)]), a('declined', [at(5)]), a('cancelled', [at(5)], at(5))], ['waiting', 'past', 'past', 'past']);
});
check('choosing times: in the order tapped, three at most, a second tap takes one out', () => {
    let p: string[] = [];
    for (const x of ['b', 'a', 'c', 'd']) p = toggleTime(p, x);
    assert.deepEqual(p, ['b', 'a', 'c']);
    assert.deepEqual(toggleTime(p, 'b'), ['a', 'c']);
});

const S: BookingSettings = {
    listingId: 'clinic', version: 4, accepting: true, noticeDays: 1, monthsAhead: 12, timeZone: JUAREZ, listingHours: { mon: [['09:00', '18:00']] },
    calendars: [{ ref: 'xray', kind: 'department', name: 'Imaging', hours: { mon: [['08:00', '12:00']] }, capacity: 2 }, { ref: 'clinic', kind: 'clinic', name: null, hours: null, capacity: 1 }, { ref: 'lopez', kind: 'doctor', name: null, hours: null, capacity: 1 }],
    types: [{ id: 't1', kind: 'checkup', name: null, minutes: 30, gapMinutes: 10, needsAppointment: true, note: null, calendars: ['lopez'] }, { id: 't2', kind: 'xray', name: null, minutes: 20, gapMinutes: 0, needsAppointment: true, note: null, calendars: ['xray'] }],
    closures: [{ ref: 'xray', from: '2027-01-01', to: '2027-01-02' }], openings: [{ ref: 'xray', day: '2027-01-09', spans: [['09:00', '12:00']] }], doctors: [{ ref: 'lopez', name: 'Demo' }, { ref: 'ruiz', name: 'Demo' }],
};
check('settings form: every doctor has a row, the clinic first; saved unchanged, it sends what it got', () => {
    const d = draftOf(S);
    assert.deepEqual(d.calendars.map((c) => c.ref), ['clinic', 'lopez', 'ruiz', 'xray']);
    const body = bodyOf(d);
    assert.deepEqual(body.calendars.map((c) => c.ref), ['clinic', 'lopez', 'xray'], 'a doctor nothing was set for is only a row');
    assert.deepEqual(body.calendars[2]!.hours?.mon, [['08:00', '12:00']]);
    assert.deepEqual([body.version, body.types, body.closures, body.openings], [4, S.types, S.closures, S.openings]);
    assert.deepEqual(problemsOf(d), []);
});
check('settings form: someone who is in only on extra days, and adding those days', () => {
    const d = draftOf(S);
    const rare = { ...d, calendars: d.calendars.map((c) => (c.ref === 'ruiz' ? { ...c, week: 'none' as const } : c)) };
    assert.deepEqual([bodyOf(rare).calendars.find((c) => c.ref === 'ruiz')!.hours, problemsOf(rare)], [{}, []], 'sent even with nothing else set');
    const again = draftOf({ ...S, calendars: [...S.calendars, { ref: 'ruiz', kind: 'doctor', name: null, hours: {}, capacity: 1 }] });
    assert.deepEqual(again.calendars.map((c) => c.week), ['same', 'same', 'none', 'own'], 'and read back as it was');
    const more = withExtraDays(S.openings, 'xray', ['2027-01-09', '2027-01-03'], ['10:00', '11:00']);
    assert.deepEqual(more.map((o) => [o.day, o.spans[0]![0]]), [['2027-01-03', '10:00'], ['2027-01-09', '10:00']], 'the new hours take the place of the old');
    assert.equal(withExtraDays(more, null, ['2027-01-09'], ['08:00', '09:00']).length, 3, 'everyone\'s day is another one');
    assert.deepEqual([isOff(S.closures, 'xray', '2027-01-02'), isOff(S.closures, null, '2027-01-02'), isOff([{ ref: null, from: '2027-01-02', to: '2027-01-02' }], 'ruiz', '2027-01-02')], [true, false, true]);
});
check('a request is late after 8 of the clinic\'s working hours, only while it waits', () => {
    // Friday 18 December 2026, 3 pm in Juárez.
    const a = { status: 'requested' as const, createdAt: '2026-12-18T22:00:00Z', timeZone: JUAREZ };
    assert.equal(isLate(a, Date.parse('2026-12-21T20:59:00Z')), false, 'Monday at 1:59 pm: the weekend doesn\'t count');
    assert.equal(isLate(a, Date.parse('2026-12-21T21:00:00Z')), true);
    assert.equal(isLate({ ...a, status: 'confirmed' }, NOW), false);
});
check('settings form: what must be put right first, and removing a department', () => {
    const d = draftOf(S);
    const bad = { ...d, types: [{ ...d.types[0]!, kind: 'other' as const, calendars: [] }], calendars: d.calendars.map((c) => (c.ref === 'xray' ? { ...c, name: ' ' } : c.ref === 'ruiz' ? { ...c, week: 'own' as const } : c)) };
    assert.deepEqual(problemsOf(bad).map((p) => `${p.at}:${p.key}`), ['t1:name', 't1:who', 'ruiz:hours', 'xray:department']);
    const gone = withoutCalendar(d, 'xray');
    assert.deepEqual([gone.closures.length + gone.openings.length, problemsOf(gone).map((p) => p.at)], [0, ['t2']], 'what was only there needs someone else');
    assert.ok(lengthChoices(25).includes(25) && !lengthChoices(30).includes(25));
});
check('the site, the API, the database and both languages name the same types and clocks', () => {
    const api = read('messaging/api/src/appointments.ts');
    const sql = read('messaging/db/migrations/0002_appointments.sql');
    assert.deepEqual(quoted(/TYPE_KINDS = \[([^\]]+)\]/.exec(api)![1]!), [...TYPE_KINDS]);
    assert.deepEqual(quoted(/kind in \(('consultation'[^)]+)\)/.exec(sql)![1]!), [...TYPE_KINDS]);
    assert.deepEqual(quoted(/time_zone in \(([^)]+)\)/.exec(sql)![1]!).sort(), Object.keys(CLOCK_NAME).sort());
    for (const words of [en, es]) {
        assert.deepEqual(Object.keys(words.appointments.kind), [...TYPE_KINDS]);
        for (const zone of Object.values(REGION_TIME_ZONE)) assert.ok((words.appointments.clock as Record<string, string>)[CLOCK_NAME[zone]!], zone);
        for (const code of ['appointment_changed', 'appointment_passed', 'time_taken', 'time_not_open', 'too_many_waiting', 'settings_changed', 'own_listing', 'rate_limited', 'network', 'invalid_request', 'not_messageable', 'not_claimed', 'anything'])
            assert.ok((words.appointments.error as Record<string, string>)[errorKey(code).split('.').at(-1)!], code);
    }
});
check('a listing\'s opening hours are the same to patients on its page and to the API that offers times', () => {
    const week = { mon: [['09:00', '14:00'], ['16:00', '19:00']], sat: [['08:00', '24:00']], sun: [] };
    assert.deepEqual(listingHours(week), week);
    for (const raw of [week, { mon: '9:00-17:00', tue: '9:00-14:00, 16:00-19:00' }, { mon: '9:00–17:00', tue: 'by appointment' }, { mon: [['9:00', '17:00'], ['x', 'y']] }, { mon: [['16:00', '19:00'], ['09:00', '14:00']] },
        { mon: [['18:00', '09:00']] }, { mon: [['25:00', '26:00']] }, { mon: [['09:60', '10:00']] }, { mon: [[null, {}]] }, { mon: [] }, {}, [], 'x', null, undefined]) assert.deepEqual(listingHours(raw), hoursOf(raw), JSON.stringify(raw));
    // The one difference: shifts that overlap or touch are one, so no time is offered twice.
    assert.deepEqual(listingHours({ mon: '9:00-13:00, 12:00-17:00', tue: '9:00-14:00, 14:00-18:00' }), { mon: [['09:00', '17:00']], tue: [['09:00', '18:00']] });
});
check('long lists: a name is found by any part of it, whatever its accents, and doctors go by name, not by title', () => {
    assert.ok(nameMatches('Dra. María Peña Ruiz', 'pena maria') && nameMatches('Dr. López', '') && nameMatches('Dr. López', 'LÓP'));
    assert.ok(!nameMatches('Dr. López', 'lopez ruiz'));
    assert.deepEqual(['Dra. Ruiz', 'Dr. Zapata', 'Dr. Ávila', 'Draco Beltrán', 'Dra Cano'].sort(compareNames), ['Dr. Ávila', 'Dra Cano', 'Draco Beltrán', 'Dra. Ruiz', 'Dr. Zapata']);
});
check('settings form: a clinic that never set its appointments up opens with its first save, unless it says no', () => {
    const fresh = { ...S, version: 0, accepting: false };
    assert.deepEqual([bodyOf(draftOf(fresh)).accepting, bodyOf(draftOf({ ...fresh, version: 1 })).accepting], [true, false], 'one that closed itself stays closed');
    assert.equal(bodyOf({ ...draftOf(fresh), accepting: false }).accepting, false);
});
check('no way to book where nobody would answer: the button shows only where the API says so (claimed, in Mexico, set up), and no answer is a no', () => {
    const cta = read('src/components/appointments/BookingCta.tsx');
    assert.match(cta, /useBookableListings\([^\n]+\?\? \[\]/);
    assert.match(cta, /at\.length === 0 && !open\.includes\(listingId\)\) return null/);
    const hook = read('src/hooks/useBookableListings.ts');
    assert.match(hook, /openForBooking\(key\.split\(','\)\)\.catch\(\(\) => \[\]\)/);
    const links = ['src/components', 'src/pages'].flatMap((dir) => (readdirSync(new URL(`../${dir}`, import.meta.url), { recursive: true }) as string[]).map((f) => `${dir}/${f}`))
        .filter((f) => f.endsWith('.tsx') && /to=.*\/appointments\/book\//.test(read(f)));
    assert.deepEqual(links.sort(), ['src/components/appointments/BookingCta.tsx', 'src/pages/MyAppointmentsPage.tsx'], 'the other is for someone who already has one there');
});
check('every wording key the pages use exists in both languages', () => {
    const files = ['pages/BookAppointmentPage', 'pages/MyAppointmentsPage', 'pages/ClinicAppointmentsPage', 'pages/AppointmentSettingsPage', 'components/appointments/settings/TypesSection', 'components/appointments/settings/CalendarsSection', 'components/appointments/settings/DaysSections', 'components/appointments/useCancelBooked.ts', 'components/appointments/words.ts', 'components/appointments/AppointmentPage', 'components/appointments/BookingCta', 'components/appointments/AppointmentCard', 'components/appointments/ClinicAppointmentCard', 'components/appointments/RequestAnswer', 'components/appointments/ClinicCalendar', 'components/messages/Conversation', 'components/messages/ThreadList', 'components/appointments/ClinicAppointmentTabs', 'components/layout/Navbar'];
    const keys = files.flatMap((f) => [read(`src/${f}${f.endsWith('.ts') ? '' : '.tsx'}`)]).flatMap((s) => [...s.matchAll(/'(appointments\.[A-Za-z.]+)'/g)].map((m) => m[1]!));
    assert.ok(keys.length > 90, String(keys.length));
    for (const words of [en, es]) for (const key of keys) {
        const at = (k: string) => k.split('.').reduce<unknown>((o, p) => (o as Record<string, unknown> | undefined)?.[p], words);
        assert.ok(typeof at(key) === 'string' || typeof at(`${key}_other`) === 'string', key);
    }
});
check('in messages: how an appointment stands, and which one is named beside each clinic', () => {
    const now = Date.parse('2027-01-04T18:00:00Z');
    const a = (id: string, over: Partial<Appointment>): Appointment => ({
        id, listingId: 'clinic', status: 'requested', typeId: 't', type: { kind: 'checkup', name: null }, minutes: 30, note: null, with: null, times: ['2027-01-20T17:00:00Z'], startsAt: null,
        timeZone: JUAREZ, cancelledBy: null, moves: null, moveAsked: false, threadId: null, createdAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-01T00:00:00Z', ...over,
    });
    const booked = { status: 'confirmed' as const, startsAt: '2027-01-20T17:00:00Z' };
    const all: [Partial<Appointment>, string, boolean][] = [
        [{}, 'waiting', true], [booked, 'upcoming', true], [{ status: 'declined' }, 'declined', true], [{ ...booked, status: 'cancelled', cancelledBy: 'clinic' }, 'cancelledClinic', true],
        [{ ...booked, status: 'cancelled', cancelledBy: 'patient' }, 'cancelled', false], [{ status: 'declined', times: ['2027-01-02T17:00:00Z'] }, 'declined', false],
        [{ ...booked, startsAt: '2027-01-02T17:00:00Z' }, 'done', false], [{ times: ['2027-01-02T17:00:00Z'] }, 'expired', false], [{ ...booked, status: 'replaced' }, 'expired', false],
    ];
    for (const [over, status, named] of all) assert.deepEqual([mineStatus(a('x', over), now), appointmentNews([a('x', over)], now).size === 1], [status, named], JSON.stringify(over));
    const news = appointmentNews([a('old', booked), a('new', { updatedAt: '2027-01-03T00:00:00Z' }), a('else', { listingId: 'other' })], now);
    assert.deepEqual([news.get('clinic')!.id, news.get('other')!.id], ['new', 'else'], 'the one that changed last, per clinic');
});
check('in a conversation: the patient reads their own at that clinic; the clinic gets that patient\'s, with one set of answer buttons for both its screens', () => {
    const cards = read('src/components/appointments/useThreadCards.tsx');
    assert.match(cards, /thread\.me\.role !== 'patient' && clinicsOf\(me\)\.includes\(thread\.listingId\)/);
    assert.match(cards, /appointments\?patient=\$\{thread!\.patient\.userId\}/);
    assert.match(cards, /own\.filter\(\(a\) => a\.listingId === thread\.listingId/);
    assert.ok(!/RequestAnswer|cancel|messagingApi/.test(read('src/components/appointments/AppointmentCard.tsx').split('*/')[1]!), 'nothing to press but the link');
    for (const f of ['src/pages/ClinicAppointmentsPage.tsx', 'src/components/appointments/ClinicAppointmentCard.tsx']) assert.match(read(f), /<RequestAnswer [\s\S]*useCancelBooked\(|useCancelBooked\([\s\S]*<RequestAnswer /, f);
    const at = Date.parse('2027-01-04T18:00:00Z');
    const off = { status: 'cancelled' as const, times: ['2027-01-20T17:00:00Z'], startsAt: '2027-01-20T17:00:00Z', minutes: 30 };
    assert.deepEqual([clinicStatus({ ...off, cancelledBy: 'patient' }, at), clinicStatus({ ...off, cancelledBy: 'clinic' }, at), clinicStatus({ ...off, status: 'confirmed', cancelledBy: null }, at)], ['cancelledPatient', 'cancelled', 'upcoming']);
});
check('the clinic\'s list: by day on its own clock, a few days at a time, and never part of a day', () => {
    const at = (startsAt: string) => ({ startsAt, timeZone: JUAREZ });
    // 5 January 03:00 UTC is still the 4th in Juárez.
    const days = groupByDay([at('2027-01-04T17:00:00Z'), at('2027-01-05T03:00:00Z'), at('2027-01-05T17:00:00Z'), at('2027-01-09T17:00:00Z')]);
    assert.deepEqual([...days].map(([d, items]) => [d, items.length]), [['2027-01-04', 2], ['2027-01-05', 1], ['2027-01-09', 1]]);
    assert.deepEqual([1, 2, 3, 99].map((n) => firstDays(days, n).length), [1, 1, 2, 3]);
});
check('one person\'s day reads in order; before the rest is known, what is booked stands alone', () => {
    const at = (h: string) => `2027-01-04T${h}:00.000Z`;
    const booked = [{ id: 'a', startsAt: at('17:00') }, { id: 'b', startsAt: at('19:00') }] as ClinicAppointment[];
    const said = (day: Parameters<typeof planLines>[1]) => planLines(booked, day).map((l) => (l.what === 'booked' ? l.a.id : l.what));
    assert.deepEqual(said(null), ['a', 'b']);
    assert.deepEqual(said({ busy: [{ from: at('18:00'), to: at('19:00') }], free: null }), ['a', 'busy', 'b'], 'free time that isn\'t known isn\'t drawn');
    assert.deepEqual(said({ busy: [{ from: at('18:00'), to: at('19:00') }], free: [{ from: at('20:00'), to: at('21:00') }, { from: at('16:00'), to: at('17:00') }] }), ['free', 'a', 'busy', 'b', 'free']);
});
check('a line that closes keeps what was chosen in it; the view kept on the device says nothing about anyone', () => {
    const fold = read('src/components/appointments/Fold.tsx');
    assert.match(fold, /\{seen && <div [^>]*hidden=\{!open\}/);
    const page = read('src/pages/ClinicAppointmentsPage.tsx');
    assert.match(page, /\{data\.requests\.map\(\(r\) => \(\s*<RequestRow [^>]*off=\{!inSight\(r\)\}/, 'one out of sight is hidden, not taken out');
    assert.deepEqual([...page.matchAll(/localStorage\.setItem\(([^)]*)\)/g)].map((m) => m[1]), ['VIEW_KEY, v']);
});
check('the calendar file holds the time and the title, and nothing can be slipped into it', () => {
    const file = appointmentFile({ id: 'a1', startsAt: '2027-01-05T17:00:00.000Z', minutes: 30 }, 'Check-up: Clínica, A\nATTENDEE:x', new Date(NOW));
    assert.ok(file.includes('DTSTART:20270105T170000Z\r\nDTEND:20270105T173000Z\r\nSUMMARY:Check-up: Clínica\\, A\\nATTENDEE:x\r\n'));
    assert.ok(!file.split('\r\n').some((l) => l.startsWith('ATTENDEE')));
});
console.log(process.exitCode ? `FAILED (${passed} passed)` : `all ${passed} checks passed`);
