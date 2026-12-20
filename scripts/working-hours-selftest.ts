// Self-test for the "no answer yet" rule (src/lib/workingHours.ts): 8 working hours,
// counted 8am to 5pm, Monday to Friday, on the clinic's clock. No network.
//   npx tsx scripts/working-hours-selftest.ts
import assert from 'node:assert/strict';
import { NO_ANSWER_HOURS, REGION_TIME_ZONE, waitedTooLong, workingHoursBetween } from '../src/lib/workingHours';

const JUAREZ = REGION_TIME_ZONE['elpaso-juarez']!;
const TIJUANA = REGION_TIME_ZONE['sandiego-tijuana']!;

// December: Juárez is UTC-7, Tijuana UTC-8. 2026-12-07 is a Monday.
const juarez = (day: string, time: string) => Date.parse(`${day}T${time}:00-07:00`);
const tijuana = (day: string, time: string) => Date.parse(`${day}T${time}:00-08:00`);
const near = (got: number, want: number, label: string) => assert.ok(Math.abs(got - want) < 1e-6, `${label}: got ${got}, expected ${want}`);

let passed = 0;
function check(label: string, fn: () => void) {
    try { fn(); passed += 1; console.log(`ok   ${label}`); } catch (err) { console.error(`FAIL ${label}\n     ${err instanceof Error ? err.message : err}`); process.exitCode = 1; }
}

check('inside one working day, time counts as it passes', () => {
    near(workingHoursBetween(juarez('2026-12-07', '09:00'), juarez('2026-12-07', '11:30'), JUAREZ), 2.5, 'Monday 9 to 11:30');
});
check('the evening and the night don\'t count', () => {
    near(workingHoursBetween(juarez('2026-12-07', '16:00'), juarez('2026-12-08', '09:00'), JUAREZ), 2, 'Monday 4pm to Tuesday 9am');
    near(workingHoursBetween(juarez('2026-12-07', '19:00'), juarez('2026-12-08', '07:59'), JUAREZ), 0, 'Monday 7pm to Tuesday 7:59am');
});
check('before opening, the clock starts at 8', () => {
    near(workingHoursBetween(juarez('2026-12-07', '06:00'), juarez('2026-12-07', '10:00'), JUAREZ), 2, 'Monday 6am to 10am');
});
check('the weekend doesn\'t count', () => {
    near(workingHoursBetween(juarez('2026-12-11', '16:00'), juarez('2026-12-14', '08:30'), JUAREZ), 1.5, 'Friday 4pm to Monday 8:30am');
    near(workingHoursBetween(juarez('2026-12-12', '10:00'), juarez('2026-12-13', '18:00'), JUAREZ), 0, 'Saturday to Sunday');
});
check('a full working day is 9 hours; a week is 45', () => {
    near(workingHoursBetween(juarez('2026-12-07', '00:00'), juarez('2026-12-08', '00:00'), JUAREZ), 9, 'all of Monday');
    near(workingHoursBetween(juarez('2026-12-07', '00:00'), juarez('2026-12-14', '00:00'), JUAREZ), 45, 'a whole week');
});
check('each clinic keeps its own clock: 8am in Tijuana is an hour after 8am in Juárez', () => {
    const from = Date.parse('2026-12-07T15:00:00Z'); // 8am Juárez, 7am Tijuana
    const to = Date.parse('2026-12-07T17:00:00Z');
    near(workingHoursBetween(from, to, JUAREZ), 2, 'Juárez');
    near(workingHoursBetween(from, to, TIJUANA), 1, 'Tijuana');
    near(workingHoursBetween(tijuana('2026-12-07', '08:00'), tijuana('2026-12-07', '17:00'), TIJUANA), 9, 'Tijuana\'s own day');
});
check('a clock change (March, a Sunday) doesn\'t add or lose working time', () => {
    // 2027-03-14: clocks go forward in both regions. Friday 4pm to Monday 9am is still 1 + 1.
    const from = Date.parse('2027-03-12T16:00:00-07:00');
    const to = Date.parse('2027-03-15T09:00:00-06:00');
    near(workingHoursBetween(from, to, JUAREZ), 2, 'across the change');
});
check(`"no answer yet" comes after ${NO_ANSWER_HOURS} working hours, not before`, () => {
    const since = new Date(juarez('2026-12-07', '10:00')).toISOString();
    assert.equal(waitedTooLong(since, juarez('2026-12-07', '17:00'), JUAREZ), false, 'Monday 10am, asked at 5pm: 7 hours');
    assert.equal(waitedTooLong(since, juarez('2026-12-08', '08:59'), JUAREZ), false, 'Tuesday 8:59am: 7 h 59');
    assert.equal(waitedTooLong(since, juarez('2026-12-08', '09:00'), JUAREZ), true, 'Tuesday 9am: 8 hours');
    // Written on Friday evening: nothing until Monday, then 8 working hours end at 4pm.
    const friday = new Date(juarez('2026-12-11', '18:30')).toISOString();
    assert.equal(waitedTooLong(friday, juarez('2026-12-14', '15:59'), JUAREZ), false);
    assert.equal(waitedTooLong(friday, juarez('2026-12-14', '16:00'), JUAREZ), true);
});
check('nothing owed, or a bad time, never says "no answer"', () => {
    assert.equal(waitedTooLong(null, Date.now(), JUAREZ), false);
    assert.equal(waitedTooLong('not a time', Date.now(), JUAREZ), false);
    near(workingHoursBetween(juarez('2026-12-08', '10:00'), juarez('2026-12-07', '10:00'), JUAREZ), 0, 'end before start');
});
check('a very long wait is worked out without counting every day', () => {
    const t0 = Date.now();
    assert.equal(waitedTooLong('2020-01-01T00:00:00Z', Date.now(), JUAREZ), true);
    near(workingHoursBetween(juarez('2026-01-05', '00:00'), juarez('2026-12-07', '00:00'), JUAREZ), 48 * 45, '48 weeks');
    assert.ok(Date.now() - t0 < 1000, 'took too long');
});

console.log(process.exitCode ? '\nsome checks failed' : `\nall ${passed} checks passed`);
