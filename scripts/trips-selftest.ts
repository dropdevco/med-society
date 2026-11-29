/**
 * My trips: how reservations fall into trips, the day-by-day timeline and
 * what comes next. No network, no database.
 *   npx tsx scripts/trips-selftest.ts
 */
import { readFileSync } from 'node:fs';
import { bookingRegion, bookingSpan, entriesOf, nextUp, placeBookings, sortTrips, timeline, tripDays, tripName, type BookingLike, type Trip, type TripItem } from '../src/utils/itinerary';

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ` → ${JSON.stringify(detail)}`}`);
    if (!ok) failed++;
}

const hotel = (id: string, checkin: string, checkout: string, city = 'Tijuana', status = 'CONFIRMED'): BookingLike =>
    ({ id, kind: 'hotel', reference: `R-${id}`, status, is_test: true, details: { title: `Hotel ${id}`, city, checkin, checkout } });
const flight = (id: string, legs: [string, string, string, string][]): BookingLike =>
    ({ id, kind: 'flight', reference: `F-${id}`, status: 'CONFIRMED', is_test: true, details: { title: 'Flight', legs: legs.map(([from, to, depart, arrive]) => ({ from, to, depart, arrive, airline: 'Volaris', flight: 'Y4 1' })) } });
const trip = (id: string, starts_on: string, ends_on: string, region: Trip['region'] = 'sandiego-tijuana'): Trip => ({ id, name: id, region, starts_on, ends_on });
const item = (over: Partial<TripItem>): TripItem => ({
    id: 'i', trip_id: 't', kind: 'note', source: 'manual', booking_id: null, on_day: '2027-03-12', at_time: null,
    until_day: null, until_time: null, title: 'x', place: '', confirmation: '', notes: '', ...over,
});

console.log('dates and names');
check('a trip lists every day, both ends included', tripDays({ starts_on: '2027-02-27', ends_on: '2027-03-02' }).join() === '2027-02-27,2027-02-28,2027-03-01,2027-03-02');
check('English name', tripName('sandiego-tijuana', '2027-03-12', '2027-03-15', 'en', 'Trip') === 'Tijuana, Mar 12–15', tripName('sandiego-tijuana', '2027-03-12', '2027-03-15', 'en', 'Trip'));
check('Spanish name', /^Tijuana, 12–15 mar/.test(tripName('sandiego-tijuana', '2027-03-12', '2027-03-15', 'es', 'Viaje')), tripName('sandiego-tijuana', '2027-03-12', '2027-03-15', 'es', 'Viaje'));
check('across months', tripName('elpaso-juarez', '2027-03-30', '2027-04-02', 'en', 'Trip') === 'Ciudad Juárez, Mar 30 – Apr 2');
check('no city falls back', tripName(null, '2027-03-12', '2027-03-12', 'en', 'Trip').startsWith('Trip, '));

console.log('reservations');
check('a stay spans check-in to check-out', JSON.stringify(bookingSpan(hotel('a', '2027-03-12', '2027-03-15'))) === '{"from":"2027-03-12","to":"2027-03-15"}');
check('a round trip spans first departure to last arrival', JSON.stringify(bookingSpan(flight('f', [['LAX', 'TIJ', '2027-03-11T19:00', '2027-03-11T21:10'], ['TIJ', 'LAX', '2027-03-16T08:00', '2027-03-16T10:00']]))) === '{"from":"2027-03-11","to":"2027-03-16"}');
check('city from the airport', bookingRegion(flight('f', [['MEX', 'CJS', '2027-03-11T19:00', '2027-03-11T21:00']])) === 'elpaso-juarez');
check('city from the hotel address', bookingRegion({ ...hotel('a', '2027-03-12', '2027-03-13', ''), details: { title: 'x', address: 'Blvd. Agua Caliente 4558, Tijuana, B.C.' } }) === 'sandiego-tijuana');
check('a US-side hotel counts as its region', bookingRegion(hotel('a', '2027-03-12', '2027-03-13', 'San Diego')) === 'sandiego-tijuana');

console.log('placing reservations in trips');
{
    const p = placeBookings([], [hotel('h', '2027-03-12', '2027-03-15'), flight('f', [['LAX', 'TIJ', '2027-03-11T19:00', '2027-03-11T21:10']])], new Set());
    check('no trip yet: the first starts one and the second joins it', p.length === 2 && p[0].action === 'new' && p[1].action === 'join', p.map((x) => x.action));
    check('the flight booked first in time starts it', p[0].booking.id === 'f');
    check('joining a day early grows the trip', p[1].action === 'join' && p[1].extend?.ends_on === '2027-03-15', p[1]);
}
{
    const p = placeBookings([trip('t1', '2027-03-12', '2027-03-15')], [hotel('h', '2027-03-13', '2027-03-14')], new Set());
    check('inside an existing trip: joins without changing it', p[0].action === 'join' && p[0].tripId === 't1' && !('extend' in p[0] && p[0].extend));
}
{
    const p = placeBookings([trip('t1', '2027-03-12', '2027-03-15', 'elpaso-juarez')], [hotel('h', '2027-03-13', '2027-03-14')], new Set());
    check('another city: a trip of its own', p[0].action === 'new');
}
{
    const p = placeBookings([trip('t1', '2027-03-12', '2027-03-15'), trip('t2', '2027-03-14', '2027-03-20')], [hotel('h', '2027-03-14', '2027-03-15')], new Set());
    check('two trips fit: asks', p[0].action === 'ask' && p[0].tripIds.length === 2);
}
{
    const p = placeBookings([], [hotel('h', '2027-03-12', '2027-03-15', 'Tijuana', 'CANCELLED'), hotel('k', '2027-03-12', '2027-03-15')], new Set(['k']));
    check('cancelled or already placed: left alone', p.length === 0);
}
{
    const p = placeBookings([trip('t1', '2027-03-12', '2027-03-15')], [hotel('h', '2027-03-16', '2027-05-30')], new Set());
    check('growing past 60 days: asks instead', p[0].action === 'ask', p[0].action);
}

console.log('timeline');
{
    const t = trip('t', '2027-03-11', '2027-03-16');
    const h = hotel('h', '2027-03-12', '2027-03-15');
    const f = flight('f', [['LAX', 'TIJ', '2027-03-11T19:00', '2027-03-11T21:10'], ['TIJ', 'LAX', '2027-03-16T08:00', '2027-03-16T10:00']]);
    const items = [
        item({ id: 'ih', kind: 'hotel', source: 'booked', booking_id: 'h' }),
        item({ id: 'if', kind: 'flight', source: 'booked', booking_id: 'f' }),
        item({ id: 'v', kind: 'visit', on_day: '2027-03-13', at_time: '10:00:00', title: 'Dentist' }),
        item({ id: 'm', kind: 'meal', on_day: '2027-03-13', at_time: '08:30', title: 'Breakfast' }),
        item({ id: 'o', kind: 'note', on_day: '2027-03-20', title: 'Late' }),
    ];
    const tl = timeline(t, items, new Map([['h', h], ['f', f]]));
    check('one row a day', tl.days.length === 6);
    const d13 = tl.days.find((d) => d.day === '2027-03-13')!.entries;
    check('a day: timed things in order, then the night at the hotel', d13.map((e) => e.phase ?? e.title).join() === 'Breakfast,Dentist,stay', d13.map((e) => e.phase ?? e.title));
    check('a stay shows check-in and check-out', tl.days[1].entries.some((e) => e.phase === 'in') && tl.days[4].entries.some((e) => e.phase === 'out'));
    check('a flight leg on its day with its time', tl.days[0].entries[0]?.title === 'LAX → TIJ' && tl.days[0].entries[0].time === '19:00');
    check('the booking number shows on booked items', tl.days[0].entries[0].confirmation === 'F-f');
    check('an item after the trip is listed apart', tl.outside.length === 1 && tl.outside[0].title === 'Late');
    check('next up skips what has passed', nextUp(tl, new Date('2027-03-13T09:00:00Z'))?.title === 'Dentist');
    check('next up skips a night at the hotel', nextUp(tl, new Date('2027-03-14T09:00:00Z'))?.phase === 'out');
    check('nothing left', nextUp(tl, new Date('2027-03-17T00:00:00Z')) === null);
    const gone = timeline(t, items.slice(0, 1), new Map([['h', { ...h, status: 'CANCELLED' }]]));
    check('a cancelled reservation shows as cancelled', gone.days[1].entries[0].cancelled);
    check('a reservation not loaded yet still shows a typed-in title', entriesOf(item({ source: 'booked', booking_id: 'zz', title: '' }))[0].title === '');
    check('a hand-added hotel with two dates spans its nights', entriesOf(item({ kind: 'hotel', on_day: '2027-03-12', until_day: '2027-03-14', title: 'Casa' })).length === 3);
}

console.log('trip lists');
{
    const s = sortTrips([trip('a', '2027-01-01', '2027-01-03'), trip('b', '2027-05-01', '2027-05-03'), trip('c', '2027-03-01', '2027-03-03'), trip('d', '2026-12-01', '2026-12-02')], '2027-02-01');
    check('coming up: soonest first', s.upcoming.map((t) => t.id).join() === 'c,b');
    check('past: latest first', s.past.map((t) => t.id).join() === 'a,d');
}

console.log('words');
{
    // StayDates kind="plan" reads its labels from mytrips.*; a missing one shows as a raw key.
    const picker = readFileSync('src/components/hotels/StayDates.tsx', 'utf8');
    const shared = ['addDate', 'clearDates', 'nextMonth', 'prevMonth'];
    const keys = [...new Set([...picker.matchAll(/hotels\.([a-zA-Z]+)/g)].map((m) => m[1]))].filter((k) => !shared.includes(k));
    for (const lang of ['en', 'es']) {
        const mine = JSON.parse(readFileSync(`src/i18n/locales/${lang}.json`, 'utf8')).mytrips as Record<string, unknown>;
        const missing = keys.filter((k) => !(k in mine) && !(`${k}_one` in mine));
        check(`${lang}: every date-picker label has a My trips word`, missing.length === 0, missing);
    }
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);
