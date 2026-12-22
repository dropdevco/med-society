/**
 * My trips: how reservations fall into trips, the day-by-day timeline and
 * what comes next. No network, no database.
 *   npx tsx scripts/trips-selftest.ts
 */
import { readFileSync } from 'node:fs';
import { draftForTrip, draftPlan, planWindow, previewTrip, proposalChecks, toRaw, tripForModel, validateProposal, type PlanFacts } from '../src/utils/tripPlan';
import { REQUEST_WORD, looseRequests, requestStage } from '../src/utils/tripRequests';
import { requestsNote } from '../src/utils/adminRequestView';
import { bookingRegion, bookingSpan, checkKey, entriesOf, nextUp, placeBookings, sortTrips, timeline, tripChecks, tripDays, tripName, type BookingLike, type Trip, type TripItem } from '../src/utils/itinerary';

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

console.log('checks');
{
    const t = trip('t', '2027-03-11', '2027-03-16');
    const ids = (items: TripItem[], books: BookingLike[]) => tripChecks(t, timeline(t, items, new Map(books.map((b) => [b.id, b])))).map((c) => c.id).join();
    const visit = (day: string, time: string | null) => item({ id: `v${day}${time}`, kind: 'visit', on_day: day, at_time: time, title: 'Dentist' });
    const fly = (legs: [string, string, string, string][]) => flight('f', legs);
    const booked = (b: BookingLike) => item({ id: `i${b.id}`, kind: b.kind, source: 'booked', booking_id: b.id });
    const h = hotel('h', '2027-03-11', '2027-03-16');
    check('no hotel for a multi-night trip', ids([visit('2027-03-13', '10:00')], []) === 'noHotel');
    check('a hotel for every night: nothing to say', ids([visit('2027-03-13', '10:00'), booked(h)], [h]) === '');
    const short = hotel('h', '2027-03-11', '2027-03-13');
    {
        const c = tripChecks(t, timeline(t, [booked(short)], new Map([['h', short]])));
        check('nights without a hotel: the first gap', c.length === 1 && c[0].id === 'nights' && c[0].from === '2027-03-13' && c[0].to === '2027-03-16' && c[0].count === 3, c);
    }
    const late = fly([['LAX', 'TIJ', '2027-03-13T08:00', '2027-03-13T09:30'], ['TIJ', 'LAX', '2027-03-16T08:00', '2027-03-16T09:00']]);
    check('landing at TIJ 30 min before the visit is too tight', ids([visit('2027-03-13', '10:00'), booked(h), booked(late)], [h, late]) === 'lateArrival');
    const sanLate = fly([['DEN', 'SAN', '2027-03-13T06:00', '2027-03-13T08:00'], ['SAN', 'DEN', '2027-03-16T08:00', '2027-03-16T11:00']]);
    check('landing in San Diego leaves time for the border', ids([visit('2027-03-13', '10:00'), booked(h), booked(sanLate)], [h, sanLate]) === 'lateArrival');
    const fine = fly([['LAX', 'TIJ', '2027-03-11T19:00', '2027-03-11T20:10'], ['TIJ', 'LAX', '2027-03-16T08:00', '2027-03-16T09:00']]);
    check('arriving the evening before: fine', ids([visit('2027-03-13', '10:00'), booked(h), booked(fine)], [h, fine]) === '');
    const early = fly([['LAX', 'TIJ', '2027-03-11T19:00', '2027-03-11T20:10'], ['TIJ', 'LAX', '2027-03-13T12:30', '2027-03-13T13:40']]);
    check('flying home right after a 10:00 visit is too tight', ids([visit('2027-03-13', '10:00'), booked(h), booked(early)], [h, early]) === 'leavesEarly');
    check('flying home the day of an untimed visit counts as too early', ids([visit('2027-03-13', null), booked(h), booked(early)], [h, early]) === 'leavesEarly');
    const oneWay = fly([['LAX', 'TIJ', '2027-03-11T19:00', '2027-03-11T20:10']]);
    check('no flight home', ids([booked(h), booked(oneWay)], [h, oneWay]) === 'noReturn');
    const gone = { ...h, status: 'CANCELLED' };
    check('a cancelled hotel: says so, and the nights are open again', ids([booked(gone)], [gone]) === 'cancelled,noHotel');
    check('a one-day trip needs no hotel', tripChecks(trip('d', '2027-03-11', '2027-03-11'), timeline(trip('d', '2027-03-11', '2027-03-11'), [], new Map())).length === 0);
    const waiting = item({ id: 'r', kind: 'visit', source: 'requested', on_day: null, title: 'Clinic' });
    const tl = timeline(t, [waiting], new Map());
    check('a requested visit without a date waits apart from the days', tl.undated.length === 1 && tl.days.every((d) => d.entries.length === 0));
    const keyA = checkKey(tripChecks(t, timeline(t, [visit('2027-03-13', '10:00'), booked(h), booked(late)], new Map([['h', h], ['f', late]])))[0]);
    const keyB = checkKey(tripChecks(t, timeline(t, [visit('2027-03-13', '10:15'), booked(h), booked(late)], new Map([['h', h], ['f', late]])))[0]);
    check('moving the visit makes a dismissed warning come back', keyA !== keyB);
}


console.log('AI planner: typed-in flights count for the checks');
{
    const t = trip('t', '2027-03-11', '2027-03-13');
    const typed = item({ id: 'f', kind: 'flight', title: 'DEN → SAN', on_day: '2027-03-12', at_time: '08:00', until_time: '09:30' });
    const visit = item({ id: 'v', kind: 'visit', title: 'Dr', on_day: '2027-03-12', at_time: '10:00' });
    const e = entriesOf(typed);
    check('a typed-in "DEN → SAN" with times becomes a leg', e.length === 1 && e[0].leg?.from === 'DEN' && e[0].leg?.to === 'SAN' && e[0].leg?.arrive === '2027-03-12T09:30', e);
    check('...and the late-arrival check sees it', tripChecks(t, timeline(t, [typed, visit], new Map())).some((c) => c.id === 'lateArrival'));
    const back = item({ id: 'r', kind: 'flight', title: 'Flight from SAN', on_day: '2027-03-13' });
    check('a flight home typed in without times still counts as one', !tripChecks(t, timeline(t, [typed, back], new Map())).some((c) => c.id === 'noReturn'));
    check('...but with no flight after landing, "no flight home" shows', tripChecks(t, timeline(t, [typed], new Map())).some((c) => c.id === 'noReturn'));
    check('a typed-in flight without times stays a plain line', !entriesOf(item({ kind: 'flight', title: 'DEN → SAN', at_time: null })).some((x) => x.leg));
}

console.log('AI planner: the rules-built draft');
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const FACTS: PlanFacts = {
    region: 'sandiego-tijuana', city: 'Tijuana', usCity: 'San Diego',
    visit: { provider_id: U(1), name: 'Dr. Ana Lopez', specialty: ['dentist'], address: 'Zona Rio, Tijuana', lat: 32.53, lng: -117.03 },
    hotels: [
        { id: U(10), name: 'Far Hotel', address: 'Playas', lat: 32.52, lng: -117.12, side: 'mx', price_band: 2, rating: 4.8 },
        { id: U(11), name: 'Near Hotel', address: 'Zona Rio', lat: 32.531, lng: -117.031, side: 'mx', price_band: 3, rating: 4.1 },
        { id: U(12), name: 'US Hotel', address: 'San Ysidro', lat: 32.55, lng: -117.04, side: 'us', price_band: 2, rating: 4.5 },
    ],
    activities: [
        { id: U(20), kind: 'meal', name: 'Tacos place', place: 'Centro', family: true },
        { id: U(21), kind: 'activity', name: 'Gentle walk', place: 'Parque', family: true },
        { id: U(22), kind: 'activity', name: 'Late club', place: 'Centro', family: false },
    ],
    airports: [{ code: 'SAN', name: 'San Diego (SAN)', side: 'us' }, { code: 'TIJ', name: 'Tijuana (TIJ)', side: 'mx' }],
    crossings: ['San Ysidro', 'Otay Mesa'],
};
const TODAY = '2027-03-01';
{
    const d = draftPlan({ region: 'sandiego-tijuana', provider_id: U(1), visit_day: '2027-03-12', visit_time: '10:00', nights: 2, from: 'den', travellers: 2 }, FACTS, TODAY, 'en');
    const adds = d.ops.flatMap((o) => (o.op === 'add' ? [o.item] : []));
    check('arrives the day before, two nights', d.new_trip?.starts_on === '2027-03-11' && d.new_trip?.ends_on === '2027-03-13', d.new_trip);
    check('the hotel is the one nearest the clinic', adds.find((i) => i.kind === 'hotel')?.title === 'Near Hotel' && adds.find((i) => i.kind === 'hotel')?.until_day === '2027-03-13');
    check('the visit is with the doctor asked, at the time asked', adds.some((i) => i.kind === 'visit' && i.provider_id === U(1) && i.at_time === '10:00' && i.on_day === '2027-03-12'));
    check('flights in and out, with the home airport, and no invented times', adds.filter((i) => i.kind === 'flight').map((i) => i.title).join() === 'DEN → SAN,SAN → DEN' && adds.filter((i) => i.kind === 'flight').every((i) => !i.at_time));
    check('crossing there and back when landing on the US side', adds.filter((i) => i.kind === 'crossing').length === 2);
    check('a ride 45 minutes before the visit', adds.some((i) => i.kind === 'ride' && i.at_time === '09:15'));
    check('with family along, only family-friendly things to do', adds.some((i) => i.title === 'Gentle walk') && !adds.some((i) => i.title === 'Late club'));
    check('Spanish draft', /noches en Tijuana/.test(draftPlan({ region: 'sandiego-tijuana', nights: 2 }, FACTS, TODAY, 'es').summary));
    const us = draftPlan({ region: 'sandiego-tijuana', provider_id: U(1), visit_day: '2027-03-12', nights: 1, stay_side: 'us' }, FACTS, TODAY, 'en');
    check('staying on the US side: a US hotel and a crossing on the visit day', us.ops.some((o) => o.op === 'add' && o.item.title === 'US Hotel') && us.ops.some((o) => o.op === 'add' && o.item.kind === 'crossing' && o.item.on_day === '2027-03-12'));
    const usClinic = draftPlan({ region: 'sandiego-tijuana', provider_id: U(1), visit_day: '2027-03-12', visit_time: '10:00', nights: 2, from: 'DEN' }, { ...FACTS, visit: { ...FACTS.visit!, country: 'US' } }, TODAY, 'en');
    check('a clinic on the US side: a US hotel and no border crossing at all', usClinic.ops.some((o) => o.op === 'add' && o.item.title === 'US Hotel') && !usClinic.ops.some((o) => o.op === 'add' && o.item.kind === 'crossing'), usClinic.ops.map((o) => o.op === 'add' ? o.item.title : o.op));
    const round = validateProposal(toRaw(d), { facts: FACTS, trip: null, items: [], owner: true, today: TODAY, lang: 'en', ask: { region: 'sandiego-tijuana', visit_day: '2027-03-12' } });
    check('the draft survives its own checks unchanged', round.ops.length === d.ops.length && round.dropped.length === 0, round.dropped);
    const noHome = draftPlan({ region: 'sandiego-tijuana', visit_day: '2027-03-12', nights: 2 }, FACTS, TODAY, 'en');
    const noHomeRound = validateProposal(toRaw(noHome), { facts: FACTS, trip: null, items: [], owner: true, today: TODAY, lang: 'en', ask: { region: 'sandiego-tijuana', visit_day: '2027-03-12' } });
    check('a draft with no home airport keeps its placeholder flights', noHomeRound.ops.filter((o) => o.op === 'add' && o.item.kind === 'flight').length === 2, noHomeRound.dropped);
    const existing = [item({ id: 'h', kind: 'hotel', title: 'Mine', on_day: '2027-03-11', until_day: '2027-03-13' })];
    check('for a trip that has a hotel, the draft adds no second one', !draftForTrip(d, existing).ops.some((o) => o.op === 'add' && o.item.kind === 'hotel'));
}

console.log('AI planner: what a model may and may not propose');
{
    const t: Trip = { ...trip('t', '2027-03-11', '2027-03-13'), user_id: 'me' };
    const items = [
        item({ id: 'm', kind: 'meal', title: 'Dinner', on_day: '2027-03-11', at_time: '19:00' }),
        item({ id: 'b', kind: 'hotel', source: 'booked', booking_id: 'bk', on_day: '2027-03-11' }),
        item({ id: 'c', kind: 'visit', source: 'confirmed', title: 'Dr. Ana Lopez', provider_id: U(1), on_day: '2027-03-12', at_time: '10:00' }),
    ];
    const ctx = { facts: FACTS, trip: t, items, owner: true, today: TODAY, lang: 'en' };
    const raw = { summary: 'Plan <b>here</b>', ops: [
        { op: 'add', kind: 'hotel', day: '2027-03-11', until_day: '2027-03-13', ref: `hotel:${U(11)}`, title: 'IGNORED NAME', why: 'close' },
        { op: 'add', kind: 'hotel', day: '2027-03-11', until_day: '2027-03-13', ref: 'hotel:made-up', title: 'Fake Inn' },
        { op: 'add', kind: 'visit', day: '2027-03-12', ref: `provider:${U(1)}` },
        { op: 'add', kind: 'activity', day: '2027-03-13', ref: `activity:${U(21)}` },
        { op: 'add', kind: 'activity', day: '2027-03-13', ref: 'activity:nope' },
        { op: 'add', kind: 'meal', day: '2027-03-12', title: 'Lunch near the clinic' },
        { op: 'add', kind: 'flight', day: '2027-03-11', flight: { from: 'den', to: 'SAN', depart_time: '06:00', arrive_time: '07:30' } },
        { op: 'add', kind: 'flight', day: '2027-03-11', flight: { from: 'DEN', to: 'LAX' } },
        { op: 'add', kind: 'crossing', day: '2027-03-11', title: 'Cross at Otay Mesa on foot' },
        { op: 'add', kind: 'crossing', day: '2027-03-11', title: 'Secret tunnel' },
        { op: 'add', kind: 'note', day: '2027-09-01', title: 'Far away' },
        { op: 'add', kind: 'spaceship', day: '2027-03-11', title: 'x' },
        { op: 'update', item_id: 'm', patch: { time: '20:00' }, why: 'later' },
        { op: 'update', item_id: 'c', patch: { day: '2027-03-13' } },
        { op: 'remove', item_id: 'b' },
        { op: 'dates', starts_on: '2027-03-10', ends_on: '2027-03-13' },
    ] };
    const p = validateProposal(raw, ctx);
    const adds = p.ops.flatMap((o) => (o.op === 'add' ? [o.item] : []));
    check('the hotel name and address come from our list, not the model', adds.find((i) => i.kind === 'hotel')?.title === 'Near Hotel' && adds.find((i) => i.kind === 'hotel')?.place === 'Zona Rio');
    check('a hotel not on our list is dropped', !adds.some((i) => i.title === 'Fake Inn') && p.dropped.some((d) => d.reason === 'hotel not from our list'));
    check('no second visit when the trip has one', !adds.some((i) => i.kind === 'visit'));
    check('a listed activity keeps our name; an unknown ref is dropped', adds.some((i) => i.title === 'Gentle walk') && p.dropped.some((d) => d.reason === 'activity not from our list'));
    check('a generic meal is kept without an address', adds.some((i) => i.kind === 'meal' && i.title === 'Lunch near the clinic' && i.place === ''));
    check('a flight is written "DEN → SAN" with its times', adds.some((i) => i.kind === 'flight' && i.title === 'DEN → SAN' && i.at_time === '06:00' && i.until_time === '07:30'));
    check('a flight that touches none of our airports is dropped', !adds.some((i) => i.title.includes('LAX')));
    check('a crossing must be one of the region\'s', adds.filter((i) => i.kind === 'crossing').map((i) => i.title).join() === 'Otay Mesa');
    check('days far outside the trip and unknown kinds are dropped', !adds.some((i) => i.title === 'Far away' || i.title === 'x'));
    check('a typed-in item can change', p.ops.some((o) => o.op === 'update' && o.item_id === 'm' && o.patch.at_time === '20:00'));
    check('a confirmed visit and a booked hotel are never changed or removed', !p.ops.some((o) => (o.op === 'update' || o.op === 'remove') && (o.item_id === 'c' || o.item_id === 'b')));
    check('the owner may move the dates', p.ops.some((o) => o.op === 'dates'));
    check('markup is taken out of the summary', !/[<>]/.test(p.summary), p.summary);
    check('a companion may not move the dates', !validateProposal(raw, { ...ctx, owner: false }).ops.some((o) => o.op === 'dates'));
    const pv = previewTrip(t, items, p, p.ops.map((_, i) => i).filter((i) => p.ops[i].op !== 'dates'));
    check('the preview adds the chosen items and applies the change', pv !== null && pv.items.some((i) => i.title === 'Near Hotel') && pv.items.find((i) => i.id === 'm')?.at_time === '20:00' && pv.trip.starts_on === '2027-03-11');
    check('the checks run on the preview (the 06:00 → 07:30 flight lands in time for 10:00)', !proposalChecks(t, items, p).some((c) => c.id === 'lateArrival'));
    const late = validateProposal({ ops: [{ op: 'add', kind: 'flight', day: '2027-03-12', flight: { from: 'DEN', to: 'SAN', depart_time: '08:00', arrive_time: '09:30' } }] }, ctx);
    check('...and warn when a proposed flight lands too close to the visit', proposalChecks(t, items, late).some((c) => c.id === 'lateArrival'));
    check('a junk answer becomes an empty proposal, not an error', validateProposal('not json', ctx).ops.length === 0 && validateProposal(null, ctx).ops.length === 0);
    check('at most 40 changes', validateProposal({ ops: Array.from({ length: 90 }, () => ({ op: 'add', kind: 'note', day: '2027-03-12', title: 'n' })) }, ctx).ops.length === 40);
    const fresh = validateProposal({ trip: { starts_on: '2027-03-11', ends_on: '2027-03-12' }, ops: [{ op: 'add', kind: 'note', day: '2027-03-13', title: 'later' }] }, { ...ctx, trip: null, items: [], ask: { region: 'sandiego-tijuana', visit_day: '2027-03-12' } });
    check('a new trip stretches to cover its items', fresh.new_trip?.starts_on === '2027-03-11' && fresh.new_trip?.ends_on === '2027-03-13', fresh.new_trip);
    check('a new trip with no dates at all is refused', validateProposal({ ops: [] }, { ...ctx, trip: null, items: [] }).new_trip === null);
    check('the planning window is the trip with three days either side', JSON.stringify(planWindow(t, null, TODAY)) === JSON.stringify({ from: '2027-03-08', to: '2027-03-16' }));
}

console.log('AI planner: what the model is told');
{
    const its = [
        item({ id: 'b', kind: 'hotel', source: 'booked', booking_id: 'bk', title: '', confirmation: 'ABC123', notes: 'room 12, card ending 4242' }),
        item({ id: 'n', kind: 'note', title: 'Bring X-rays', notes: 'private note', confirmation: 'Z9' }),
    ];
    const told = JSON.stringify(tripForModel(trip('t', '2027-03-11', '2027-03-13'), its));
    check('no notes, confirmation numbers or booking references go to the model', !/ABC123|4242|private note|Z9|"bk"/.test(told), told);
    check('booked items are marked as not changeable', told.includes('"can_change":false') && told.includes('(booked hotel)'));
}
{
    // Every planner word exists in both languages.
    const en = JSON.parse(readFileSync('src/i18n/locales/en.json', 'utf8')).planner as Record<string, unknown>;
    const es = JSON.parse(readFileSync('src/i18n/locales/es.json', 'utf8')).planner as Record<string, unknown>;
    const used = new Set([...['src/components/travel/TripPlanner.tsx', 'src/pages/OAuthConsentPage.tsx', 'src/pages/MyTripsPage.tsx']
        .flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/t\('planner\.([a-zA-Z]+)/g)].map((m) => m[1]))]);
    const has = (d: Record<string, unknown>, k: string) => k in d || `${k}_one` in d;
    check('every planner word is in English and Spanish', [...used].every((k) => has(en, k) && has(es, k)), [...used].filter((k) => !has(en, k) || !has(es, k)));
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

console.log('requests');
{
    // My trips must not say "The clinic replied" when the team only reached the clinic, or closed it unanswered (0072).
    check('a new question is waiting', requestStage({ status: 'new' }) === 'waiting');
    check('clinic contacted is still waiting, not replied', requestStage({ status: 'contacted' }) === 'waiting');
    check('a recorded reply says the clinic replied', requestStage({ status: 'replied' }) === 'answered');
    check('an appointment date is confirmed whatever the status', requestStage({ status: 'contacted', appointment_on: '2026-12-20' }) === 'confirmed' && requestStage({ status: 'replied', appointment_on: '2026-12-20' }) === 'confirmed');

    // The list the card is drawn from: what a patient can actually see.
    const now = new Date('2026-12-12T12:00:00Z');
    const q = (id: string, status: string, extra: Record<string, string | null> = {}) => ({ id, status, created_at: '2026-12-01T10:00:00Z', ...extra });
    const rows = [
        q('new', 'new'), q('contacted', 'contacted'), q('replied', 'replied'), q('dated', 'contacted', { appointment_on: '2026-12-20' }),
        q('closed', 'closed'), q('closed-dated', 'closed', { appointment_on: '2026-12-20' }),
        q('linked', 'new'), q('old', 'new', { created_at: '2026-07-01T10:00:00Z' }),
    ];
    const shown = looseRequests({ items: [{ inquiry_id: 'linked' }, { inquiry_id: null }], inquiries: rows }, now);
    const ids = shown.map((r) => r.id);
    check('My trips lists new, contacted, replied and dated questions', ['new', 'contacted', 'replied', 'dated'].every((id) => ids.includes(id)), ids.join(','));
    check('a question the team closed is not listed, with or without a date', !ids.includes('closed') && !ids.includes('closed-dated'), ids.join(','));
    check('a question already in a trip, or older than 120 days, is not listed', !ids.includes('linked') && !ids.includes('old'), ids.join(','));
    check('the list keeps the order it was given', ids.join(',') === 'new,contacted,replied,dated', ids.join(','));
    // Every word My trips can say must be reachable from a listed question, or the PR claims a word no one sees.
    const reachable = new Set(shown.map((r) => requestStage(r)));
    for (const stage of Object.keys(REQUEST_WORD)) check(`request stage "${stage}" is reachable from a listed question`, reachable.has(stage as keyof typeof REQUEST_WORD));
    const en = JSON.parse(readFileSync('src/i18n/locales/en.json', 'utf8'));
    const es = JSON.parse(readFileSync('src/i18n/locales/es.json', 'utf8'));
    const word = (o: Record<string, Record<string, string>>, k: string) => o.mytrips[k.split('.')[1]];
    for (const [stage, key] of Object.entries(REQUEST_WORD)) check(`request stage "${stage}" has words in EN and ES`, !!word(en, key) && !!word(es, key), key);
    check('contacted does not read as a reply in either language', word(en, REQUEST_WORD[requestStage({ status: 'contacted' })]) === 'Waiting for the clinic' && word(es, REQUEST_WORD[requestStage({ status: 'contacted' })]) === 'Esperando a la clínica');
    const page = readFileSync('src/pages/MyTripsPage.tsx', 'utf8');
    check('the My trips request card uses requestStage', /REQUEST_WORD\[requestStage\(q\)\]/.test(page) && !/q\.status === 'new' \?/.test(page));
    check('the My trips page draws its request cards from looseRequests', /const requests = data \? looseRequests\(data\)/.test(page) && /export \{ looseRequests \} from '\.\.\/utils\/tripRequests'/.test(readFileSync('src/lib/myTrips.ts', 'utf8')));
}

console.log('Admin → Trips → Patient requests: the note names only the places that show the date in this build (src/utils/adminRequestView.ts)');
{
    const off = requestsNote(false, false, false);
    const on = requestsNote(true, false, false);
    const profile = requestsNote(false, false, true);
    const both = requestsNote(true, false, true);
    check('My trips off (production): no promise that the patient sees the date in My trips', !/My trips/.test(off) && /sees it nowhere on the site/.test(off) && /e-mail/.test(off), off);
    check('My trips on: says the patient sees it there, and that you are asked about the e-mail', /The patient sees it in My trips as confirmed/.test(on) && /asked whether to e-mail it/.test(on), on);
    check('profile note on, My trips off: says the clinic\'s page shows it, not "nowhere", and keeps the e-mail as how they learn it', /The patient sees it only on the clinic's page, above the message box, when signed in/.test(profile) && !/nowhere/.test(profile) && !/My trips/.test(profile) && /that e-mail is how they learn it/.test(profile), profile);
    check('profile note and My trips on: names both places', /sees it in My trips as confirmed and on the clinic's page, above the message box/.test(both) && !/nowhere/.test(both), both);
    check('all: start with "set the date only once the clinic has given it" and end with "the clinic is not told"', [off, on, profile, both].every((n) => n.startsWith('Set the date only once the clinic has given it. ') && n.endsWith(' The clinic is not told by this.')));
    check('the reminder sentence only while reminders are on', !/Visits today or tomorrow/.test(off) && /open "Visits today or tomorrow" and send each patient a reminder\. The clinic/.test(requestsNote(false, true, false)), requestsNote(false, true, false));
    const panel = readFileSync('src/components/admin/TripsAdminPanel.tsx', 'utf8');
    const form = readFileSync('src/components/provider/InquiryForm.tsx', 'utf8');
    check('the panel shows requestsNote with the real switches (profile note = VITE_INQUIRY_STATUS on and messaging off, as InquiryForm renders it), and has no other My trips promise',
        /\{requestsNote\(TRIPS_ON, APPOINTMENT_REMINDERS_ON, INQUIRY_STATUS_ON && !MESSAGING_ON\)\}/.test(panel)
        && /\{INQUIRY_STATUS_ON && !messaging && sessionUser && <InquiryStatusNote/.test(form) && /const messaging = MESSAGING_ON;/.test(form) && !/sees it in My trips/.test(panel));
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);
