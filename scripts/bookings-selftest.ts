/**
 * Reservations: what is kept, who may record one, the e-mail and the calendar
 * file. No network, no credentials, nothing sent.
 *   npx tsx scripts/bookings-selftest.ts
 */
import { readFileSync } from 'node:fs';
import handler, { cleanDetails, emailFor, manageToken, readBooking, readEmail } from '../api/booking-record';
import { bookingToken } from '../api/flight-book';
import { calendarFile } from '../src/utils/calendarFile';
import { usd } from '../src/utils/money';

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ` → ${JSON.stringify(detail)}`}`);
    if (!ok) failed++;
}

const KEY = 'sand_selftest';

console.log('tokens');
check('flight token is api/flight-book.ts’s', manageToken('flight', 'abc123', KEY) === bookingToken('abc123', KEY));
check('hotel token uses the same rule as api/hotel-book.ts', readFileSync('api/hotel-book.ts', 'utf8').includes('`cancel:${'));
check('one kind’s token does not open the other', manageToken('flight', 'abc123', KEY) !== manageToken('hotel', 'abc123', KEY));

console.log('what is kept');
const details = cleanDetails({
    title: 'LAX → TIJ', travellers: 2, fare: 'Basic', passport: 'X123', birthday: '1990-01-01', phone: '5551234',
    legs: [{ from: 'LAX', to: 'TIJ', depart: '2026-12-10T08:05:00', arrive: '2026-12-10T09:10:00', airline: 'Volaris', flight: 'Y4 100' }, { from: 'LAX' }],
    photo: 'https://evil.example/x.png', address: 'see www.evil.example', room: 'Room <script>', checkin: '10/12/2026',
});
check('only the ticket’s own fields', !!details && !JSON.stringify(details).match(/passport|birthday|phone|1990/));
check('a broken leg is dropped', details?.legs?.length === 1);
check('no links or addresses get into our e-mail', !details?.address && !details?.photo);
check('markup is removed', details?.room === 'Room script');
check('bad dates are dropped', details?.checkin === undefined);
check('a reservation needs a title', cleanDetails({}) === null && cleanDetails({ title: 'go to http://x.com' }) === null);
check('a hotel photo from the supplier is allowed', cleanDetails({ title: 'H', photo: 'https://static.cupid.travel/hotels/1.jpg' })?.photo !== undefined);
check('e-mail is lowercased and one address only', readEmail(' Ana@Mail.com ') === 'ana@mail.com' && readEmail('a@b.com,c@d.com') === null && readEmail('nope') === null);

console.log('the supplier’s record');
const flight = readBooking('flight', { data: [{ booking: { status: 'CONFIRMED', bookingRef: 'FH-1', pricing: { totalAmount: 674.96, currency: 'USD' }, airlineLocators: [{ airlineName: 'Volaris', airlinePnr: 'ABC123' }] } }] });
check('flight', flight?.status === 'CONFIRMED' && flight.reference === 'FH-1' && flight.total === 674.96 && flight.airlineCodes[0]?.code === 'ABC123', flight);
const hotel = readBooking('hotel', { data: { status: 'CANCELLED', hotelConfirmationCode: 'H9', price: 210.5, currency: 'USD' } });
check('hotel', hotel?.status === 'CANCELLED' && hotel.reference === 'H9' && hotel.total === 210.5, hotel);
check('no record, nothing saved', readBooking('hotel', { error: 'x' }) === null);

console.log('e-mail and calendar');
const mail = emailFor({ kind: 'flight', details: details!, reference: 'FH-1', total: 674.96, currency: 'USD', lang: 'es', test: true });
check('says it is a test, in Spanish', mail.subject.startsWith('[PRUEBA] Tu reservación') && mail.html.includes('no se cobró dinero real'));
check('names the currency', mail.html.includes('674.96 USD'));
check('says it is not a boarding pass', mail.html.includes('No es un pase de abordar'));
const ics = calendarFile({ reference: 'FH-1', details: details! }, new Date('2026-11-29T12:00:00Z'));
check('one event a flight, at the airport’s own time', ics.includes('DTSTART:20261210T080500') && ics.includes('DTEND:20261210T091000') && ics.split('BEGIN:VEVENT').length === 2, ics);
const stay = calendarFile({ reference: 'H9', details: { title: 'Hotel, Centro', checkin: '2026-12-10', checkout: '2026-12-12' } });
check('a stay is all-day, text escaped', stay.includes('DTSTART;VALUE=DATE:20261210') && stay.includes('SUMMARY:Hotel\\, Centro'));
check('"USD" is joined by a non-breaking space, so it never wraps alone', ['en', 'es'].every(l => usd(674.96, l).endsWith('\u00a0USD')), [usd(674.96, 'en'), usd(674.96, 'es')]);
check('prices name the currency', usd(674.96, 'es') === '$674.96 USD' || usd(674.96, 'es').replace(/\s/g, ' ') === 'USD 674.96 USD' || /674[.,]96\sUSD$/.test(usd(674.96, 'es')), usd(674.96, 'es'));

console.log('the endpoint');
const run = async (env: Record<string, string>, body: unknown) => {
    const before = { ...process.env };
    Object.assign(process.env, { BOOKING_RECORDS: '', NUITEE_API_KEY: '', VITE_SUPABASE_URL: '', VITE_SUPABASE_ANON_KEY: '', SUPABASE_SERVICE_ROLE_KEY: '' }, env);
    let status = 0, text = '';
    const res = { setHeader() {}, set statusCode(v: number) { status = v; }, end(t: string) { text = t; } };
    await handler({ method: 'POST', headers: { 'content-type': 'application/json' }, body, socket: {} } as never, res as never);
    process.env = before;
    return { status, body: JSON.parse(text) as { error?: string } };
};
const on = { BOOKING_RECORDS: 'on', NUITEE_API_KEY: KEY, VITE_SUPABASE_URL: 'http://127.0.0.1:1', VITE_SUPABASE_ANON_KEY: 'a', SUPABASE_SERVICE_ROLE_KEY: 's' };
void (async () => {
    check('off unless switched on', (await run({}, {})).status === 404);
    check('never with a live key', (await run({ ...on, NUITEE_API_KEY: 'prod_x' }, {})).status === 404);
    check('refuses another booking’s token', (await run(on, { kind: 'flight', bookingId: 'abc123', token: manageToken('flight', 'zzz999', KEY) })).status === 403);
    check('refuses a bad booking id', (await run(on, { kind: 'flight', bookingId: '../x', token: '' })).status === 400);

    console.log('the table');
    const sql = readFileSync('supabase/migrations/0061_travel_bookings.sql', 'utf8');
    check('row level security, and nobody reads it directly', /enable row level security/.test(sql) && /revoke all on public\.travel_bookings from public, anon, authenticated/.test(sql) && !/create policy/.test(sql));
    check('only a confirmed e-mail finds its bookings', sql.includes('email_confirmed_at is not null'));

    console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
    process.exit(failed ? 1 : 0);
})();
