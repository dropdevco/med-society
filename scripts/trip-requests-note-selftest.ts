/**
 * Admin → Trip requests: the line above the list says what saving a date does
 * for the patient, and promises My trips only while My trips is on (VITE_TRIPS).
 * Production has it off, so the panel the team sees must say the e-mail is the
 * patient's only copy.
 *
 * Renders the real panel (src/components/admin/TripsAdminPanel.tsx) in this
 * build's configuration (no VITE_ variables: My trips and reminders off, as in
 * production), then checks the other configurations through `requestsNote`,
 * the function the panel calls. No network: the panel's load runs in an effect,
 * which server rendering never starts.
 *
 *   npx tsx scripts/trip-requests-note-selftest.ts
 */
import { register } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { requestsNote } from '../src/utils/adminRequestView';

// Components import image and CSS files, which Vite handles and Node does not.
// The Supabase client reads import.meta.env, which only Vite fills; the panel
// never calls it here (its load runs in an effect), so an empty one stands in.
register('data:text/javascript,' + encodeURIComponent(
    'export async function load(url, ctx, next) {'
    + ' if (/\\.(webp|png|jpe?g|svg|gif|css)$/.test(url)) return { format: "module", source: "export default \\"\\"", shortCircuit: true };'
    + ' if (/\\/src\\/lib\\/supabase\\.ts$/.test(url)) return { format: "module", source: "export const supabase = {};", shortCircuit: true };'
    + ' return next(url, ctx); }',
));
(globalThis as { React?: typeof React }).React = React;
const { TripRequestsPanel } = await import('../src/components/admin/TripsAdminPanel');
const { TRIPS_ON } = await import('../src/utils/trips');
const { APPOINTMENT_REMINDERS_ON } = await import('../src/lib/appointmentNotify');

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

console.log('the panel as production builds it (My trips off, reminders off)');
check('this run has My trips and reminders off', !TRIPS_ON && !APPOINTMENT_REMINDERS_ON, { TRIPS_ON, APPOINTMENT_REMINDERS_ON });
const shown = text(renderToStaticMarkup(React.createElement(TripRequestsPanel)));
check('does not promise the patient sees the date in My trips', !/sees it in My trips/.test(shown), shown);
check('says the patient does not see it on the site', shown.includes('does not see it on the site (My trips is off)'), shown);
check('says the e-mail is offered after saving', shown.includes('only in the e-mail you are offered after saving'));
check('no reminder instruction while reminders are off', !shown.includes('Visits today or tomorrow" and send'));
check('still says the clinic is not told', shown.includes('The clinic is not told by this.'));

console.log('other configurations');
const on = requestsNote(true, false);
check('My trips on: names My trips', on.includes('The patient sees it in My trips as confirmed') && !on.includes('My trips is off'));
check('reminders on: tells the team to send reminders', requestsNote(false, true).includes('open "Visits today or tomorrow" and send each patient a reminder'));
check('reminders off: no reminder line', !requestsNote(true, false).includes('reminder'));
for (const [t, r] of [[false, false], [true, false], [false, true], [true, true]] as const) {
    const n = requestsNote(t, r);
    check(`(${t ? 'trips on' : 'trips off'}, ${r ? 'reminders on' : 'reminders off'}) starts with when to set a date and ends with the clinic`, n.startsWith('Set the date only once the clinic has given it.') && n.endsWith('The clinic is not told by this.') && !n.includes('  '));
}

if (failures) { console.log(`\n${failures} check(s) FAILED`); process.exit(1); }
console.log('\nall passing');
