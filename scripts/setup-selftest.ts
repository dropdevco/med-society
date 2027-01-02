/**
 * Hours as people type, drag and read them on the clinic's Hours and Services pages (src/lib/setup.ts), and that
 * everything those pages say exists in both languages. No network. Run: npx tsx scripts/setup-selftest.ts
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
    clicked, dragged, hoursBody, hoursOf, mondayOf, monthDays, offOn, readSpan, readTime, spansOn, tidy, tidyHours, timeText, weekText, weekdayText, withGap, withSpans,
    type PersonSetup, type Span, type Weekly,
} from '../src/lib/setup';

let failed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); console.log(`ok   ${name}`); } catch (e) { failed += 1; console.error(`FAIL ${name}\n     ${e instanceof Error ? e.message : String(e)}`); }
}

check('a typed time is read as people write it, in both languages', () => {
    const cases: [string, number, boolean, number | null][] = [
        ['8', 360, false, 480], ['8:30', 360, false, 510], ['830', 360, false, 510], ['8.30 am', 360, false, 510], ['8 AM', 360, false, 480], ['8:30 a. m.', 360, false, 510], ['8 a.m.', 360, false, 480],
        ['noon', 0, false, 720], ['mediodía', 0, false, 720], ['1730', 0, true, 1050], ['17:30', 0, true, 1050], ['5', 540, true, 1020], ['5pm', 540, true, 1020], ['5 p. m.', 540, true, 1020],
        ['1', 360, false, 780], ['12', 480, true, 720], ['12', 720, true, 1440], ['12 am', 720, true, 1440], ['12 am', 0, false, 0], ['midnight', 720, true, 1440], ['medianoche', 720, true, 1440], ['24', 720, true, 1440], ['0', 720, true, 1440],
        ['12 pm', 0, false, 720], ['25', 0, false, null], ['8:75', 0, false, null], ['13 pm', 0, false, null], ['soon', 0, false, null], ['', 0, false, null], ['24:30', 0, true, null], ['8 8 8', 0, false, null],
    ];
    for (const [text, after, end, want] of cases) assert.equal(readTime(text, after, end), want, `"${text}"${end ? ' as an end' : ''}`);
});
check('every time the page writes is read back as the same', () => {
    for (const lang of ['en', 'es']) {
        for (let m = 0; m < 1440; m += 5) assert.equal(readTime(timeText(m, lang), 0), m, timeText(m, lang));
        for (let m = 5; m <= 1440; m += 5) assert.equal(readTime(timeText(m, lang), 0, true), m, timeText(m, lang));
    }
    assert.deepEqual([timeText(480, 'en'), timeText(510, 'en'), timeText(1020, 'es')], ['8\u00a0AM', '8:30\u00a0AM', '5\u00a0p.m.']);
});
check('what is typed in one day: kept, or refused for a reason', () => {
    const day: Span[] = [[480, 720], [780, 1020]];
    assert.deepEqual(readSpan(day, 0, { from: '9' }, 30), { span: [540, 720] });
    assert.deepEqual(readSpan(day, 1, { to: '6' }, 30), { span: [780, 1080] });
    assert.deepEqual(readSpan(day, 0, { from: 'nine' }, 30), { bad: 'notTime' });
    assert.deepEqual(readSpan(day, 0, { from: '8:07' }, 30), { bad: 'step' });
    assert.deepEqual(readSpan(day, 0, { from: '2 pm' }, 30), { bad: 'order', from: 840, to: 720 });
    assert.deepEqual(readSpan(day, 0, { from: '11:45' }, 30), { bad: 'short' });
    assert.deepEqual(readSpan(day, 0, { to: '1:30 pm' }, 30), { bad: 'overlap' });
});
check('a gap goes at noon when that is open, in the middle when it isn\'t, and after the last when there is no room', () => {
    assert.deepEqual(withGap([[480, 1020]], 30), [[480, 720], [780, 1020]]);
    assert.deepEqual(withGap([[780, 1080]], 30), [[780, 900], [960, 1080]]);
    assert.deepEqual(withGap([[480, 600]], 30), [[480, 600], [660, 780]]);
    assert.equal(withGap([[1200, 1440]], 100), null);
    assert.equal(withGap([], 30), null);
    for (const minutes of [15, 30, 60, 90, 120, 240]) for (let a = 0; a < 1400; a += 35) for (let b = a + minutes; b <= 1440; b += 45) {
        const next = withGap([[a, b]], minutes);
        if (next) assert.ok(next.length === 2 && next.every(([x, y]) => y - x >= minutes && x >= 0 && y <= 1440) && next[0]![1] < next[1]![0], `${a}-${b}, ${minutes} min: ${JSON.stringify(next)}`);
    }
});
check('dragging: an edge, the middle and an empty space, by quarter hours', () => {
    const view: Span = [360, 1200];
    const day: Span[] = [[480, 720], [780, 1020]];
    assert.deepEqual(dragged(day, 0, 'start', 480, 543, 30, view), [540, 720]);
    assert.deepEqual(dragged(day, 0, 'end', 720, 900, 30, view), [480, 780], 'stops at the next hours');
    assert.deepEqual(dragged(day, 0, 'start', 480, 800, 30, view), [690, 720], 'never shorter than one appointment');
    assert.deepEqual([dragged(day, 0, 'end', 708, 738, 30, view), dragged(day, 0, 'start', 490, 520, 30, view)], [[480, 750], [510, 720]], 'by how far it is pulled, wherever the handle was picked up');
    assert.deepEqual(dragged(day, 1, 'move', 800, 980, 30, view), [960, 1200]);
    assert.deepEqual(dragged(day, 1, 'move', 800, 0, 30, view), [720, 960]);
    assert.deepEqual(dragged(day, -1, 'new', 1050, 1130, 30, view), [1050, 1125]);
    assert.deepEqual(dragged(day, -1, 'new', 1130, 1060, 30, view), [1065, 1125], 'upwards too');
    assert.equal(dragged(day, -1, 'new', 750, 760, 90, view), null, 'no room between the two');
    assert.deepEqual(clicked(day, 1100, 30, view), [1080, 1140]);
    assert.deepEqual(clicked(day, 1195, 90, view), [1110, 1200]);
});
check('whatever is dragged wherever: in view, off its neighbours, long enough, in quarter hours', () => {
    const view: Span = [360, 1200];
    let seed = 7;
    const random = (n: number) => { seed = (seed * 48_271) % 2_147_483_647; return seed % n; };
    for (let k = 0; k < 20_000; k += 1) {
        const day = tidy(Array.from({ length: 1 + random(3) }, (): Span => { const a = 360 + 15 * random(50); return [a, Math.min(1200, a + 30 + 15 * random(16))]; }));
        const grip = (['start', 'end', 'move', 'new'] as const)[random(4)]!;
        const at = 360 + random(840);
        if (grip === 'new' && day.some(([a, b]) => a < at && at < b)) continue;
        const i = grip === 'new' ? -1 : random(day.length);
        const made = dragged(day, i, grip, at, random(1440), 30, view);
        if (!made) continue;
        const rest = day.filter((_, x) => x !== i);
        assert.ok(made[1] - made[0] >= 30 && made[0] >= 360 && made[1] <= 1200 && made[0] % 15 === 0 && made[1] % 15 === 0 && rest.every(([a, b]) => made[1] <= a || b <= made[0]), `${JSON.stringify(day)} ${grip} ${i} from ${at}: ${JSON.stringify(made)}`);
    }
});

const person: PersonSetup = {
    calendar: 'd', services: [{ id: 'a', does: true, stamp: 's', week: [[1, 540, 720], [1, 780, 1020], [2, 540, 1020]], dates: [['2027-01-11', 600, 660]] }],
    daysOff: [{ id: '1', everyone: false, services: ['a'], from: '2027-01-12', to: '2027-01-12' }, { id: '2', everyone: true, services: null, from: '2027-01-19', to: '2027-01-20' }, { id: '3', everyone: false, services: ['b'], from: '2027-01-26', to: '2027-01-26' }],
};
check('hours are read, changed for every week or for one date, and sent back whole', () => {
    const h = hoursOf(person, 'a');
    assert.deepEqual(hoursBody(h), { week: person.services[0]!.week, dates: [['2027-01-11', 600, 660]], closed: ['2027-01-12'] });
    assert.deepEqual([spansOn(h, { weekday: 1, date: null }).length, spansOn(h, { weekday: 1, date: '2027-01-11' }), spansOn(h, { weekday: 2, date: '2027-01-12' }), spansOn(h, { weekday: 1, date: '2027-01-18' }).length], [2, [[600, 660]], [], 2]);
    assert.deepEqual([offOn(person, 'a', '2027-01-12'), offOn(person, 'a', '2027-01-19')?.id, offOn(person, 'a', '2027-01-26')], [undefined, '2', undefined]);
    const one = withSpans(h, { weekday: 2, date: '2027-01-12' }, [[600, 720]]);
    assert.deepEqual([one.dates['2027-01-12'], one.week], [[[600, 720]], h.week], 'a date leaves the week alone');
    assert.ok(!('2027-01-12' in withSpans(one, { weekday: 2, date: '2027-01-12' }, [[540, 1020]]).dates), 'the usual hours again: nothing of its own');
    assert.deepEqual(hoursBody(tidyHours(withSpans(h, { weekday: 1, date: null }, [[780, 1020], [540, 780]]))).week, [[1, 540, 1020], [2, 540, 1020]]);
    assert.deepEqual(hoursBody(tidyHours(withSpans(h, { weekday: 1, date: null }, []))).week, [[2, 540, 1020]]);
});
check('a week in words, a month and its weeks', () => {
    const week: Weekly[] = [1, 2, 3, 4, 5].map((w) => [w, 540, 1020]);
    assert.equal(weekText([...week, [6, 540, 780]], 'en', { to: 'to', and: 'and' }).replace(/\u00a0/g, ' '), 'Mon to Fri, 9 AM to 5 PM; Sat, 9 AM to 1 PM');
    assert.equal(weekText([[1, 540, 720], [1, 780, 1020], [3, 540, 720], [3, 780, 1020]], 'en', { to: 'to', and: 'and' }).replace(/\u00a0/g, ' '), 'Mon, Wed, 9 AM to 12 PM and 1 PM to 5 PM');
    assert.equal(weekText(week, 'es', { to: 'a', and: 'y' }).replace(/\u00a0/g, ' '), 'Lun a Vie, 9 a.m. a 5 p.m.');
    assert.equal(weekText([], 'en', { to: 'to', and: 'and' }), '');
    assert.deepEqual([weekdayText(1, 'en'), weekdayText(7, 'es'), mondayOf('2027-01-03'), mondayOf('2027-01-04')], ['Monday', 'Domingo', '2026-12-28', '2027-01-04']);
    assert.deepEqual([monthDays('2027-02').blanks, monthDays('2027-02').days.length, monthDays('2027-01').blanks], [0, 28, 4]);
});
check('everything the pages say is there in both languages, and nothing is left over', () => {
    const root = new URL('../src/', import.meta.url);
    const read = (p: string) => readFileSync(new URL(p, root), 'utf8');
    const folder = 'components/appointments/setup/';
    const code = [...readdirSync(new URL(folder, root)).filter((f) => f.endsWith('.tsx') || f.endsWith('.ts')).map((f) => read(folder + f)), read('pages/ClinicHoursPage.tsx'), read('pages/ClinicServicesPage.tsx'), read('components/appointments/ClinicAppointmentTabs.tsx')].join('\n');
    const flat = (o: object, at = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'string' ? [at + k] : flat(v as object, `${at}${k}.`)));
    const plural = /_(one|other|many)$/;
    const keys = (lang: string) => new Set(flat((JSON.parse(read(`i18n/locales/${lang}.json`)) as { appointments: { setup: object } }).appointments.setup).map((k) => k.replace(plural, '')));
    const [en, es] = [keys('en'), keys('es')];
    assert.deepEqual([...en].sort(), [...es].sort());
    const used = new Set([...code.matchAll(/['"`]appointments\.setup\.([\w.]+)/g)].map((m) => m[1]!));
    for (const k of used) assert.ok(en.has(k) || [...en].some((e) => e.startsWith(k)), `appointments.setup.${k} has no words`);
    for (const k of en) assert.ok([...used].some((u) => u === k || (u.endsWith('.') && k.startsWith(u))), `appointments.setup.${k} isn't used`);
});

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log('\nsetup self-test: all passing');
