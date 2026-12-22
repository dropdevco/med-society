/**
 * Which patient requests Admin → Trips → Patient requests shows
 * (components/admin/TripsAdminPanel.tsx). Pure, so
 * scripts/appointment-notify-selftest.ts can check it.
 */

/**
 * How many requests the admin list loads: the most `admin_trip_requests`
 * returns (migration 0065 caps p_limit at 500). Newest first, so when a load
 * comes back this full, older requests may be missing from every view.
 */
export const ADMIN_REQUESTS_LIMIT = 500;

export type RequestFilter = 'open' | 'soon' | 'all';

/**
 * The "Show" choices, in order. "Visits today or tomorrow" exists only for
 * sending reminders, so it is offered only while they are switched on
 * (VITE_APPOINTMENT_REMINDERS, src/lib/appointmentNotify.ts).
 */
export function requestFilters(remindersOn: boolean): { value: RequestFilter; label: string }[] {
    return [
        { value: 'open', label: 'Waiting for a date' },
        ...(remindersOn ? [{ value: 'soon' as const, label: 'Visits today or tomorrow' }] : []),
        { value: 'all', label: 'All recent requests' },
    ];
}

/**
 * The line above the list: what saving a date does for the patient. It names
 * My trips only while My trips is on (VITE_TRIPS, src/utils/trips.ts); while it
 * is off the patient sees the date only in the e-mail, so the admin is told that
 * instead of a promise the site does not keep.
 */
export function requestsNote(tripsOn: boolean, remindersOn: boolean): string {
    return [
        'Set the date only once the clinic has given it.',
        tripsOn
            ? 'The patient sees it in My trips as confirmed; after saving you are asked whether to e-mail it to them too.'
            : 'The patient does not see it on the site (My trips is off), only in the e-mail you are offered after saving, so send it unless you have told them another way.',
        ...(remindersOn ? ['The day before a visit, open "Visits today or tomorrow" and send each patient a reminder.'] : []),
        'The clinic is not told by this.',
    ].join(' ');
}

/**
 * A calendar date (YYYY-MM-DD) `days` from `now` on the browser's clock.
 * Counts calendar days, not 24-hour steps, so a daylight-saving change never
 * skips or repeats a day.
 */
export function localDay(days: number, now = new Date()): string {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * The requests a filter shows, and whether the loaded list may be incomplete
 * (it came back at the load limit, so older requests were not checked).
 */
export function requestView<T extends { status: string; appointment_on: string | null }>(
    list: T[], filter: RequestFilter, now = new Date(), limit = ADMIN_REQUESTS_LIMIT,
): { shown: T[]; maybeIncomplete: boolean } {
    const today = localDay(0, now);
    const tomorrow = localDay(1, now);
    const shown = list.filter((r) => filter === 'all'
        || (filter === 'soon'
            ? r.status !== 'closed' && (r.appointment_on === today || r.appointment_on === tomorrow)
            : !r.appointment_on && r.status !== 'closed'));
    return { shown, maybeIncomplete: list.length >= limit };
}
