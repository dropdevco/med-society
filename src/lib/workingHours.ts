/**
 * How long a patient has waited for an answer, counted in the clinic's working
 * hours: 8am to 5pm, Monday to Friday, on the clinic's own clock. A message sent
 * on Friday evening has waited no working time until Monday at 8.
 *
 * After NO_ANSWER_HOURS of that, the patient's conversation offers other doctors
 * (docs/open-questions.md, M2). Nothing is sent to anyone; it is a note on the page.
 *
 * Free of imports from the app so `scripts/working-hours-selftest.ts` can run it.
 */

/** Working hours a patient waits before the conversation offers other doctors. */
export const NO_ANSWER_HOURS = 8;

const DAY_START = 8;
const DAY_END = 17;
const HOUR = 3_600_000;

/** The clock each region's clinics keep (the same zones api/stats.ts uses). */
export const REGION_TIME_ZONE: Record<string, string> = {
    'elpaso-juarez': 'America/Denver',
    'sandiego-tijuana': 'America/Tijuana',
};
export const DEFAULT_TIME_ZONE = REGION_TIME_ZONE['elpaso-juarez']!;

const formatters = new Map<string, Intl.DateTimeFormat>();

/** The weekday (0 = Sunday) and the time of day in milliseconds, on that zone's clock. */
function localClock(at: number, timeZone: string): { weekday: number; ms: number } {
    let f = formatters.get(timeZone);
    if (!f) {
        f = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
        formatters.set(timeZone, f);
    }
    const parts = Object.fromEntries(f.formatToParts(new Date(at)).map((p) => [p.type, p.value]));
    const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday ?? '');
    return { weekday, ms: (Number(parts.hour) * 60 + Number(parts.minute)) * 60_000 + Number(parts.second) * 1000 + (at % 1000) };
}

/**
 * Working hours between two moments on a zone's clock, as a number of hours.
 * Stops counting at `enough` (default: no limit) so a long wait costs no more to work out.
 */
export function workingHoursBetween(from: number, to: number, timeZone: string, enough = Infinity): number {
    let t = from;
    let worked = 0;
    // Each turn lands on the next edge of a working day, so a year of waiting is a few hundred turns.
    for (let turn = 0; turn < 2000 && t < to && worked < enough * HOUR; turn++) {
        const { weekday, ms } = localClock(t, timeZone);
        const workday = weekday >= 1 && weekday <= 5;
        if (workday && ms >= DAY_START * HOUR && ms < DAY_END * HOUR) {
            // Inside working hours: count up to closing time, or to `to` if that comes first.
            const until = Math.min(to, t + (DAY_END * HOUR - ms));
            worked += until - t;
            t = until;
        } else if (workday && ms < DAY_START * HOUR) {
            t += DAY_START * HOUR - ms;
        } else {
            // After closing, or a weekend: on to the next midnight, and look again from there.
            t += 24 * HOUR - ms;
        }
    }
    return Math.min(worked / HOUR, enough);
}

/** Whether a patient who has waited since `since` has waited NO_ANSWER_HOURS working hours by `now`. */
export function waitedTooLong(since: string | null, now: number, timeZone: string = DEFAULT_TIME_ZONE): boolean {
    if (!since) return false;
    const from = Date.parse(since);
    return Number.isFinite(from) && workingHoursBetween(from, now, timeZone, NO_ANSWER_HOURS) >= NO_ANSWER_HOURS;
}
