/**
 * Hotels: affiliate links, stay dates, and the finder's picking rules.
 * No network, no credentials, made-up places only.
 *   npx tsx scripts/hotels-selftest.ts
 */
import * as fs from 'fs';
import { ACCESSIBILITY_KEYS, AMENITY_FILTERS, AMENITY_KEYS, accessibilityFrom, amenitiesOf, cardAmenities, facilitiesFrom, matchesFilters } from '../src/utils/hotelAmenities';
import { googleRefused } from './hotels/googleRefused';
import { addDays, buildBookingHref, earnsCommission, validOccupancy, validStay } from '../src/utils/hotelLinks';
import { bookingSearchUrl, clusterCentres, describe, describeCrossing, isUnsuitableName, pick, priceBand, rejectReason, scoreNearCrossing, type Candidate } from './hotels/pick';
import * as rates from '../api/hotel-rates';
import * as book from '../api/hotel-book';
import { rateQuery as pageRateQuery } from '../src/utils/hotelRates';
import { bookPath, roomsQuery as pageRoomsQuery } from '../src/utils/hotelBooking';
import { BORDER_CROSSINGS, crossingsOf, formatCrossingDistance, fromCrossing, nearestCrossing } from '../src/utils/borderCrossings';

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ` → ${JSON.stringify(detail)}`}`);
    if (!ok) failed++;
}

const TODAY = '2026-11-19';
const booking = { booking_url: 'https://www.booking.com/searchresults.html?ss=Hotel%20Prueba%2C%20Tijuana', website: null };
const ownSite = { booking_url: null, website: 'https://hotel-prueba.example/reservas' };
const CJ = 'https://www.anrdoezrs.net/click-1234567-15734286?url={url}';

console.log('links');
{
    const plain = buildBookingHref(booking, { lang: 'es', checkin: '2026-12-01', checkout: '2026-12-04', today: TODAY }, {});
    const u = new URL(plain!);
    check('plain link keeps the search and adds lang, label and dates', u.hostname === 'www.booking.com'
        && u.searchParams.get('ss') === 'Hotel Prueba, Tijuana' && u.searchParams.get('lang') === 'es'
        && u.searchParams.get('label') === 'medsociety' && u.searchParams.get('checkin') === '2026-12-01'
        && u.searchParams.get('checkout') === '2026-12-04', plain);
    check('no commission configured → not marked sponsored', !earnsCommission(plain, {}));

    const wrapped = buildBookingHref(booking, { lang: 'en', checkin: '2026-12-01', checkout: '2026-12-04', today: TODAY }, { template: CJ });
    check('template wraps the Booking.com link', wrapped!.startsWith('https://www.anrdoezrs.net/click-1234567-15734286?url='), wrapped);
    const inner = new URL(decodeURIComponent(wrapped!.split('?url=')[1]));
    check('the wrapped link round-trips with dates, lang and label', inner.hostname === 'www.booking.com'
        && inner.searchParams.get('checkin') === '2026-12-01' && inner.searchParams.get('lang') === 'en-us'
        && inner.searchParams.get('label') === 'medsociety' && inner.searchParams.get('ss') === 'Hotel Prueba, Tijuana', inner.toString());
    check('the destination is encoded, so its & cannot leak into the network link', !wrapped!.split('?url=')[1].includes('&'));
    check('wrapped link counts as commission', earnsCommission(wrapped, { template: CJ }));
    check('template wins over an old aid', !wrapped!.includes('aid='));

    const own = buildBookingHref(ownSite, { lang: 'es' }, { template: CJ, aid: '999' });
    check("a hotel's own website is never wrapped or changed", own === 'https://hotel-prueba.example/reservas', own);
    check('…and is not marked sponsored', !earnsCommission(own, { template: CJ }));

    const aid = buildBookingHref(booking, {}, { aid: '1234' });
    check('old direct aid still works without a template', new URL(aid!).searchParams.get('aid') === '1234' && earnsCommission(aid, { aid: '1234' }), aid);

    for (const bad of ['http://www.anrdoezrs.net/click-1?url={url}', 'https://x.example/click?url=', 'https://x.example/{url}?u={url}', 'javascript:{url}']) {
        const out = buildBookingHref(booking, {}, { template: bad });
        check(`unusable template is ignored: ${bad}`, new URL(out!).hostname === 'www.booking.com', out);
    }
    check('a javascript: hotel link is refused', buildBookingHref({ booking_url: null, website: 'javascript:alert(1)' }, {}, {}) === null);
}

console.log('stay dates');
check('valid stay', JSON.stringify(validStay('2026-12-01', '2026-12-03', TODAY)) === '{"checkin":"2026-12-01","checkout":"2026-12-03"}');
check('check-out on or before check-in → no stay', validStay('2026-12-03', '2026-12-03', TODAY) === null && validStay('2026-12-04', '2026-12-03', TODAY) === null);
check('check-in in the past → no stay (stale shared links)', validStay('2026-11-01', '2026-11-03', TODAY) === null);
check('impossible dates → no stay', validStay('2026-02-30', '2026-03-02', TODAY) === null && validStay('tomorrow', '2026-12-01', TODAY) === null);
check('a stale stay is dropped from the link, the rest kept',
    !new URL(buildBookingHref(booking, { checkin: '2026-11-01', checkout: '2026-11-02', today: TODAY }, {})!).searchParams.has('checkin'));
check('addDays crosses months and years', addDays('2026-12-31', 1) === '2027-01-01' && addDays('2026-02-28', 1) === '2026-03-01');

console.log('guests');
{
    check('defaults are 2 adults, 0 children, 1 room', JSON.stringify(validOccupancy()) === '{"adults":2,"children":0,"rooms":1}');
    check('URL strings parse', JSON.stringify(validOccupancy('3', '1', '2')) === '{"adults":3,"children":1,"rooms":2}');
    check('junk falls back to defaults', JSON.stringify(validOccupancy('x', '-1', '1.5')) === '{"adults":2,"children":0,"rooms":1}');
    check('limits clamp, and rooms never exceed adults', JSON.stringify(validOccupancy('99', '99', '99')) === '{"adults":12,"children":8,"rooms":6}' && validOccupancy('1', '0', '4').rooms === 1);
    const u = new URL(buildBookingHref(booking, { guests: { adults: 3, children: 1, rooms: 2 } }, {})!);
    check('the link carries group_adults, group_children and no_rooms', u.searchParams.get('group_adults') === '3' && u.searchParams.get('group_children') === '1' && u.searchParams.get('no_rooms') === '2', u.toString());
    check('no guests given, none sent', !new URL(buildBookingHref(booking, {}, {})!).searchParams.has('group_adults'));
    check("a hotel's own site never gets guests", buildBookingHref(ownSite, { guests: { adults: 3, children: 0, rooms: 1 } }, {}) === 'https://hotel-prueba.example/reservas');
}

console.log('finder rules');
const base: Candidate = { placeId: 'p', name: 'Hotel Prueba', lat: 32.527, lng: -117.022, address: null, rating: 4.5, reviews: 500, priceLevel: null, businessStatus: 'OPERATIONAL', types: ['lodging'] };
for (const n of ['Auto Hotel Las Palmas', 'AutoHotel Real', 'Motel Fiesta', 'Hostal del Centro', 'Villa Motel Love']) check(`refuses "${n}"`, isUnsuitableName(n));
for (const n of ['Hotel Lucerna Tijuana', 'Real Inn Tijuana', 'Holiday Inn Express & Suites', 'Hotel Ticuán']) check(`keeps "${n}"`, !isUnsuitableName(n));
check('closed hotels are dropped', rejectReason({ ...base, businessStatus: 'CLOSED_PERMANENTLY' }) !== null);
check('under 4.0 stars is dropped', rejectReason({ ...base, rating: 3.9 }) !== null);
check('under 100 reviews is dropped', rejectReason({ ...base, reviews: 99 }) !== null);
check('no rating is dropped', rejectReason({ ...base, rating: null }) !== null);
check('a good hotel is kept', rejectReason(base) === null);

const clinics = [
    ...Array.from({ length: 30 }, (_, i) => ({ lat: 32.527 + i * 0.0001, lng: -117.022 })),
    ...Array.from({ length: 10 }, (_, i) => ({ lat: 32.533 + i * 0.0001, lng: -117.040 })),
    { lat: 32.40, lng: -117.10 },
];
const centres = clusterCentres(clinics, 3, 1.5);
check('densest cluster comes first', centres[0].n >= 30 && Math.abs(centres[0].lat - 32.53) < 0.011, centres);
check('centres are at least 1.5 km apart', centres.every((a, i) => centres.slice(i + 1).every((b) => Math.hypot(a.lat - b.lat, a.lng - b.lng) > 0.0135)), centres);

const near = { ...base, placeId: 'near', name: 'Cerca', reviews: 300 };
const far = { ...base, placeId: 'far', name: 'Lejos', lat: 32.45, lng: -116.95, rating: 4.7, reviews: 5000 };
const picked = pick([far, near, near, { ...base, placeId: 'motel', name: 'Auto Hotel X' }], clinics, 5);
check('a hotel next to the clinics beats a better-rated one 10 km away', picked[0].placeId === 'near', picked.map((p) => p.placeId));
check('duplicates and motels are removed', picked.length === 2 && !picked.some((p) => p.placeId === 'motel'));
const levelled = pick(Array.from({ length: 10 }, (_, i) => ({ ...base, placeId: `l${i}`, priceLevel: i < 8 ? 1 : 3, reviews: 1000 - i })), clinics, 4);
check('no more than half from one price level when others exist', levelled.filter((p) => p.priceLevel === 1).length === 2, levelled.map((p) => p.priceLevel));
check('price level maps to $–$$$$', priceBand(0) === 1 && priceBand(1) === 1 && priceBand(2) === 2 && priceBand(4) === 4 && priceBand(null) === null);

const d = describe({ clinicsWithin1Km: 120, nearestClinicKm: 0.62 });
check('description counts listings and the nearest, in both languages', d.en === '120 doctors and clinics listed within 1 km. The nearest is 600 m away.'
    && d.es === '120 médicos y clínicas a menos de 1 km. El más cercano está a 600 m.', d);
check('large counts get a thousands separator', describe({ clinicsWithin1Km: 1730, nearestClinicKm: 0.03 }).en.startsWith('1,730 doctors') && describe({ clinicsWithin1Km: 1730, nearestClinicKm: 0.03 }).es.startsWith('1,730 médicos'));
check('description without a cluster nearby', describe({ clinicsWithin1Km: 0, nearestClinicKm: 2.34 }).en === 'The nearest listed doctor or clinic is 2.3 km away.');
check('Booking.com search link for a hotel name with accents and &', bookingSearchUrl('Hotel Ticuán & Suites', 'Tijuana')
    === 'https://www.booking.com/searchresults.html?ss=Hotel%20Ticu%C3%A1n%20%26%20Suites%2C%20Tijuana');

console.log('US side');
{
    const sd = crossingsOf('sandiego-tijuana');
    const ep = crossingsOf('elpaso-juarez');
    check('both regions have crossings', sd.length >= 2 && ep.length >= 2);
    check('every crossing is in its region by longitude', BORDER_CROSSINGS.every((c) => (c.lng < -110) === (c.region === 'sandiego-tijuana')));
    const near = { ...base, placeId: 'usnear', name: 'Cerca de la Garita', lat: 32.545, lng: -117.03, reviews: 300 };
    const far = { ...base, placeId: 'usfar', name: 'Lejos', lat: 32.68, lng: -117.1, rating: 4.8, reviews: 6000 };
    const out = pick([far, near], [], 2, (c) => scoreNearCrossing(c, sd));
    check('a hotel 0.3 km from the crossing beats a better-rated one 17 km away', out[0].placeId === 'usnear' && out[0].crossing?.id === 'san-ysidro', out.map((o) => [o.placeId, o.crossingKm]));
    check('nearestCrossing picks Zaragoza for east Juárez', nearestCrossing({ lat: 31.68, lng: -106.34 }, 'elpaso-juarez').crossing.id === 'ysleta-zaragoza');
    check('nearestCrossing picks Paso del Norte for downtown El Paso', nearestCrossing({ lat: 31.757, lng: -106.485 }, 'elpaso-juarez').crossing.id === 'paso-del-norte');
    const c = describeCrossing({ crossing: sd[0], crossingKm: 2.1 });
    check('crossing description, English: miles and km, straight line', c.en === '1.3 mi (2.1 km) in a straight line from the San Ysidro crossing.', c.en);
    check('crossing description, Spanish: km, straight line', c.es === 'A 2.1 km en línea recta de la garita de San Ysidro.', c.es);
    const epd = describeCrossing({ crossing: ep[0], crossingKm: 1 });
    check('Spanish "de el" contracts to "del" for a bridge', epd.es === 'A 1 km en línea recta del puente internacional Paso del Norte.', epd.es);
    check('descriptions never promise waits, times or safety', ![c.en, c.es, epd.en, epd.es].some((t) => /wait|minute|minuto|\bsafe|segur|espera/i.test(t)));
    check('fromCrossing reads in both languages', fromCrossing(sd[1], 'en') === 'from the Otay Mesa crossing' && fromCrossing(sd[1], 'es') === 'de la garita de Otay Mesa');
    check('caption distance: miles in English, km in Spanish', formatCrossingDistance(2.1, 'en') === '1.3 mi' && formatCrossingDistance(2.1, 'es') === '2.1 km');
    check('the city Google reports reaches the Booking.com search', bookingSearchUrl('Hotel Prueba', 'Chula Vista') === 'https://www.booking.com/searchresults.html?ss=Hotel%20Prueba%2C%20Chula%20Vista');
}

console.log('live rates (api/hotel-rates, made-up answers)');
const { LITE_IDS, HOTEL_GROUPS, margin, occupancies, pickRates, readQuery, rateQuery, upstreamBody } = rates;
{
    const group = 'sandiego-tijuana:mx';
    const ask = (over: Record<string, string | number> = {}) => rateQuery({ group, checkin: '2026-12-01', checkout: '2026-12-04', adults: 2, children: 0, rooms: 1, ...over } as Parameters<typeof rateQuery>[0]);
    const q = readQuery(ask(), TODAY)!;
    check('one query asks for every hotel on one side of one city, and only those', q.ids.length === HOTEL_GROUPS[group].length && q.nights === 3, q);
    check('bad queries are refused', [{ group: 'tijuana' }, { checkin: '2026-11-01' }, { checkout: '2026-12-01' }, { checkout: '2027-02-01' },
        { adults: 0 }, { rooms: 3 }, { checkin: '2026-02-30' }].every((o) => readQuery(ask(o), TODAY) === null));
    const rooms = occupancies(3, 1, 2);
    check('guests are dealt into rooms, children with an age', rooms.length === 2 && rooms[0].adults === 2 && rooms[1].adults === 1 && rooms[0].children?.[0] === 8 && !rooms[1].children, rooms);
    check('the request sends supplier ids in USD with our margin', upstreamBody(q).hotelIds.every((id) => id.startsWith('lp')) && upstreamBody(q).currency === 'USD' && upstreamBody(q).margin === 15);

    const [a, b] = q.ids;
    const money = (amount: number, currency = 'USD') => ({ amount, currency });
    const offer = (retail: number, ssp: number, rate: object = {}) => ({ offerRetailRate: money(retail), suggestedSellingPrice: money(ssp), rates: [rate] });
    const refundable = { boardType: 'RO', cancellationPolicies: { refundableTag: 'RFN' }, retailRate: { taxesAndFees: [{ ...money(5), included: true }, { ...money(12), included: false }] } };
    const got = pickRates({ data: [
        { hotelId: LITE_IDS[a], roomTypes: [offer(400, 300), offer(200, 240, refundable)] },
        { hotelId: LITE_IDS[b], roomTypes: [offer(100, 100, { retailRate: { taxesAndFees: [{ ...money(90, 'MXN'), included: false }] } })] },
        { hotelId: 'lp-someone-else', roomTypes: [offer(1, 1)] },
    ] }, q);
    check('cheapest offer, never below the selling price, plus fees not included', got[a]?.total === 252 && got[a]?.nightly === 84 && got[a]?.refundable === true && got[a]?.breakfast === false, got[a]);
    check('a fee in another currency, or a hotel we did not ask about, shows nothing', Object.keys(got).length === 1, got);
    check('a broken answer shows nothing', Object.keys(pickRates({ error: { code: 1 } }, q)).length === 0 && Object.keys(pickRates(null, q)).length === 0);
}

console.log('LiteAPI usage rules (docs/travel-booking.md)');
{
    const all = Object.values(HOTEL_GROUPS).flat();
    check('every priced hotel is in exactly one city group, and groups stay small', all.length === Object.keys(LITE_IDS).length && new Set(all).size === all.length
        && Object.values(HOTEL_GROUPS).every((ids) => ids.length <= 40) && Object.keys(HOTEL_GROUPS).every((g) => /^(sandiego-tijuana|elpaso-juarez):(mx|us)$/.test(g)));
    const stay = { group: 'elpaso-juarez:mx', checkin: '2026-12-01', checkout: '2026-12-03', adults: 2, children: 1, rooms: 1 };
    check('the page builds exactly the query the server accepts (one cache copy per search)', pageRateQuery(stay) === rateQuery(stay) && readQuery(pageRateQuery(stay), TODAY) !== null);
    const shuffled = 'checkin=2026-12-01&group=elpaso-juarez%3Amx&checkout=2026-12-03&adults=2&children=1&rooms=1';
    check('any other form of the same query is refused, so it cannot bypass the edge cache', readQuery(shuffled, TODAY) === null && readQuery(`${rateQuery(stay)}&x=1`, TODAY) === null);
    const roomsStay = { hotel: Object.keys(LITE_IDS)[0], checkin: '2026-12-01', checkout: '2026-12-03', adults: 2, children: 0, rooms: 1 };
    check('rooms queries too: one form, built the same on both sides', pageRoomsQuery(roomsStay) === book.roomsQuery(roomsStay) && book.readStay(book.roomsQuery(roomsStay), TODAY)?.nights === 2
        && book.readStay('checkin=2026-12-01&hotel=' + roomsStay.hotel + '&checkout=2026-12-03&adults=2&children=0&rooms=1', TODAY) === null);
    const edge = (h: string) => Number(/s-maxage=(\d+)/.exec(h)?.[1] ?? 0);
    check('answers are shared at the edge: rates 15 min, rooms 5 min, hotel photos a day', edge(rates.RATES_CACHE) >= 900 && edge(book.ROOMS_CACHE) >= 300 && edge(book.PHOTOS_CACHE) >= 86400
        && [rates.RATES_CACHE, book.ROOMS_CACHE, book.PHOTOS_CACHE].every((h) => h.startsWith('public') && h.includes('stale-while-revalidate')));
    check('limits stay at or under LiteAPI sandbox pace', rates.UPSTREAM_AT_ONCE <= 4 && rates.PER_VISITOR_PER_MINUTE <= 30 && rates.MEMO_MS >= 10 * 60_000);

    for (const [name, lib] of [['hotel-rates', rates], ['hotel-book', book]] as const) {
        let clock = 0;
        let calls = 0;
        const remember = lib.memo<number>(1000, 2, () => clock);
        const load = () => { calls++; return Promise.resolve(calls); };
        void remember('a', load); void remember('a', load);
        clock = 500; void remember('a', load);
        const shared = calls === 1;
        clock = 1500; void remember('a', load);
        const expired = calls === 2;
        void remember('b', load); void remember('c', load); void remember('a', load);
        // b and c fill the two places, so a was pushed out and is asked again.
        const capped = calls === 5;
        check(`${name}: the same query is asked upstream once while fresh, again once stale, and the store is capped`, shared && expired && capped, { calls });
        const allow = lib.limiter(2, () => clock);
        check(`${name}: one visitor is slowed after the per-minute limit`, allow('v') && allow('v') && !allow('v') && allow('w'));
    }
    {
        const run = rates.gate(2);
        let active = 0;
        let peak = 0;
        const job = () => run(async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 5)); active--; });
        await Promise.all([job(), job(), job(), job(), job()]);
        check('no more upstream calls at once than the gate allows', peak === 2, { peak });
    }
    check('a card link carries the hotel and, only when there are dates, the stay', bookPath({ id: 'h', region: 'elpaso-juarez', country: 'MX' }) === '/hotels/book?hotel=h&region=elpaso-juarez&side=mx'
        && bookPath({ id: 'h', region: 'r', country: 'US' }, { checkin: '2026-12-01', checkout: '2026-12-03' }).includes('side=us&checkin=2026-12-01&checkout=2026-12-03'));
}

console.log('test booking (api/hotel-book, made-up answers)');
{
    const { cancelToken, groupRooms, hotelPhotos, pickRooms, readHolder, readStay, sandboxKey } = book;
    check('the hotel map and margin are the same in both functions', JSON.stringify(book.LITE_IDS) === JSON.stringify(LITE_IDS)
        && [undefined, '', '0', '12', '90', 'x'].every((v) => book.margin(v) === margin(v)) && margin('12') === 12 && margin(undefined) === 15 && margin('90') === 15);
    const on = { HOTEL_BOOKING_TEST: 'on', NUITEE_API_KEY: 'sand_made-up' };
    check('works only with the switch on AND a sandbox key', sandboxKey(on) === 'sand_made-up' && sandboxKey({ ...on, HOTEL_BOOKING_TEST: '' }) === null
        && sandboxKey({ ...on, NUITEE_API_KEY: 'prod_made-up' }) === null && sandboxKey({ HOTEL_BOOKING_TEST: 'on' }) === null);
    const stay = (hotel: string) => book.roomsQuery({ hotel, checkin: '2026-12-01', checkout: '2026-12-03', adults: 2, children: 0, rooms: 1 });
    check('real stays only; a hotel id that is not one is refused', readStay(stay('00000000-0000-4000-8000-000000000000'), TODAY)?.nights === 2 && readStay(stay('x'), TODAY) === null);
    check('guest details are checked and the phone tidied', readHolder({ firstName: ' Ana ', lastName: 'Prueba', email: 'ana@example.com', phone: '+1 (619) 555-0100' })?.phone === '+16195550100'
        && readHolder({ firstName: 'Ana', lastName: 'Prueba', email: 'no', phone: '+16195550100' }) === null && readHolder({}) === null);
    const money = (amount: number) => ({ amount, currency: 'USD' });
    const offer = (offerId: string, retail: number, floor: number, tag = 'RFN') => ({
        offerId, offerRetailRate: money(retail), suggestedSellingPrice: money(floor),
        rates: [{ name: 'Room', boardName: 'Room Only', retailRate: { taxesAndFees: [{ ...money(10), included: false }] },
            cancellationPolicies: { refundableTag: tag, cancelPolicyInfos: [{ cancelTime: '2026-11-30 17:59:00' }] } }],
    });
    const rooms = pickRooms({ data: [{ roomTypes: [offer('b', 200, 200.5, 'NRFN'), offer('a', 150, 150), offer('under', 100, 130)] }] });
    check('rooms under the public price are left out; cheapest first', rooms.map((r) => r.offerId).join() === 'a,b', rooms);
    check('fees paid at the hotel are shown in the total, not in what is charged', rooms[0]?.payNow === 150 && rooms[0]?.atHotel === 10 && rooms[0]?.total === 160);
    const repeated = pickRooms({ data: [{ roomTypes: [offer('dear', 180, 180), offer('cheap', 170, 170), offer('strict', 150, 150, 'NRFN')] }] });
    check('the same room, meals and refund rule is listed once, at its lowest', repeated.map((r) => r.offerId).join() === 'strict,cheap', repeated.map((r) => r.offerId));
    const grouped = groupRooms(repeated, { data: { rooms: [{ id: 'Room', maxOccupancy: 3, bedTypes: [{ quantity: 2, bedType: 'Double bed' }], photos: [{ url: 'https://elsewhere.example/x.jpg' }] }] } });
    check('options sit under one room; only the supplier’s image host is used', grouped.length === 1 && grouped[0].options.length === 2 && grouped[0].beds === '2 × Double bed' && grouped[0].sleeps === 3 && grouped[0].photos.length === 0, grouped);
    const img = (n: string, defaultImage = false) => ({ url: `https://static.cupid.travel/hotels/${n}.jpg`, defaultImage });
    const shots = hotelPhotos({ data: { hotelImages: [img('a'), img('b', true), img('a'), { url: 'http://static.cupid.travel/x.jpg' }] } });
    check('hotel photos: main first, no repeats, https from the supplier only', shots.length === 2 && shots[0].endsWith('/b.jpg') && hotelPhotos(null).length === 0, shots);
    check('rooms list without the hotel record', groupRooms(repeated, null)[0]?.options.length === 2);
    check('free cancellation only on refundable rates', rooms[0]?.freeCancelUntil === '2026-11-30T17:59:00.000Z' && rooms[1]?.refundable === false);
    check('a cancel token fits one booking and one key', cancelToken('abc', 'k') === cancelToken('abc', 'k') && cancelToken('abc', 'k') !== cancelToken('abd', 'k') && cancelToken('abc', 'k') !== cancelToken('abc', 'j'));
}

console.log('amenities (src/utils/hotelAmenities, its copy in api/agent.ts, migration 0060)');
{
    const agent = fs.readFileSync(new URL('../api/agent.ts', import.meta.url), 'utf8');
    const block = (from: string, to: string) => agent.slice(agent.indexOf(from), agent.indexOf(to, agent.indexOf(from)));
    const agentKeys = [...block('const HOTEL_AMENITY_NAMES', '\n};').matchAll(/(\w+): '/g)].map((m) => m[1]);
    check('the agent names exactly the same amenities, in the same order', agentKeys.join() === AMENITY_KEYS.join(), agentKeys);
    const pairs = [...block('const HOTEL_AMENITY_REPLACES', '\n];').matchAll(/\['(\w+)', '(\w+)'\]/g)].map((m) => [m[1], m[2]]);
    check('and hides the same weaker statements', pairs.length === 5 && pairs.every(([s, w]) => !amenitiesOf({ facilities: [s, w] }).includes(w as never)), pairs);
    const sql = fs.readFileSync(new URL('../supabase/migrations/0060_hotel_facilities.sql', import.meta.url), 'utf8');
    const allowed = [...sql.slice(sql.indexOf('array[')).matchAll(/'(\w+)'/g)].map((m) => m[1]);
    const record = { facilities: Array.from({ length: 2000 }, (_, facilityId) => ({ facilityId })), rooms: [{ roomAmenities: Array.from({ length: 2000 }, (_, amenitiesId) => ({ amenitiesId })) }] };
    const reachable = [...facilitiesFrom(record), ...facilitiesFrom({ facilities: [{ facilityId: 47 }, { facilityId: 43 }, { facilityId: 304 }, { facilityId: 25 }], parking: 'PAID' })];
    reachable.push(...accessibilityFrom({ wheelchairAccessibleEntrance: true }), ...accessibilityFrom({ wheelchairAccessibleParking: true }));
    check('everything the importer can write is allowed by the database', reachable.length > 20 && reachable.every((k) => allowed.includes(k)), reachable.filter((k) => !allowed.includes(k)));
    check('accessibility never comes from LiteAPI (H1: Google Maps only)', !facilitiesFrom(record).some((k) => (ACCESSIBILITY_KEYS as readonly string[]).includes(k)), facilitiesFrom(record));
    check('Google: an accessible entrance is wheelchair access', accessibilityFrom({ wheelchairAccessibleEntrance: true, wheelchairAccessibleRestroom: true }).join() === 'wheelchair');
    check('Google: a yes on restroom, seating or parking alone is the weaker claim', ['wheelchairAccessibleRestroom', 'wheelchairAccessibleSeating', 'wheelchairAccessibleParking'].every((f) => accessibilityFrom({ [f]: true }).join() === 'accessible_features'));
    check('Google: no, missing or no answer claims nothing', [undefined, null, {}, { wheelchairAccessibleEntrance: false, wheelchairAccessibleParking: false }, { wheelchairAccessibleEntrance: null }].every((o) => accessibilityFrom(o).length === 0));
    const script = fs.readFileSync(new URL('./hotels/amenities.ts', import.meta.url), 'utf8');
    check('the Places call asks for accessibilityOptions only, key in a header', /'X-Goog-FieldMask': 'accessibilityOptions'/.test(script) && !/places\.googleapis\.com[^`]*key=/.test(script));
    const workflow = fs.readFileSync(new URL('../.github/workflows/hotel-amenities.yml', import.meta.url), 'utf8');
    check('weekly workflow: scheduled, manual, commits, secrets from GitHub, prints none', /schedule:/.test(workflow) && /workflow_dispatch:/.test(workflow) && /amenities\.ts --commit/.test(workflow)
        && ['NUITEE_API_KEY', 'GOOGLE_PLACES_SERVER_KEY', 'VITE_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].every((k) => workflow.includes(`\${{ secrets.${k} }}`)) && !/echo[^\n]*secrets\./.test(workflow));
    check('a refused key or quota, or every call failing, stops the write', [[403], [200, 429, 200], [401, 401], [400, 400], [0, 0], [404, 500]].every((s) => googleRefused(s) !== null));
    check('one hotel failing, or no calls, does not', [[], [200], [200, 404, 200], [200, 0], [500, 200]].every((s) => googleRefused(s) === null));
    check('the script decides before its first write', script.indexOf('googleRefused(statuses)') > 0 && script.indexOf('googleRefused(statuses)') < script.indexOf('.update('));
    check('nothing listed means nothing claimed', facilitiesFrom({}).length === 0 && amenitiesOf({}).length === 0);
    check('the parking field wins over a listed "Parking"', facilitiesFrom({ parking: 'NOT_AVAILABLE', facilities: [{ facilityId: 2 }] }).length === 0 && facilitiesFrom({ parking: 'FREE' }).join() === 'free_parking');
    check('admin ticks and supplier facts merge', amenitiesOf({ amenities: ['accessible', 'clinic_shuttle'], facilities: ['accessible_features', 'pool'] }).join() === 'clinic_shuttle,pool,wheelchair');
    check('filters narrow: all chosen must match', matchesFilters({ facilities: ['free_breakfast', 'pool'] }, ['breakfast', 'pool']) && !matchesFilters({ facilities: ['pool'] }, ['pool', 'gym']));
    check('a card shows at most four', cardAmenities({ facilities: [...AMENITY_KEYS] }).length === 4);
    for (const lang of ['en', 'es']) {
        const strings = JSON.parse(fs.readFileSync(new URL(`../src/i18n/locales/${lang}.json`, import.meta.url), 'utf8')).hotels.amenity;
        check(`${lang}: every amenity and filter has a name`, [...AMENITY_KEYS, ...Object.keys(AMENITY_FILTERS)].every((k) => strings[k]), [...AMENITY_KEYS, ...Object.keys(AMENITY_FILTERS)].filter((k) => !strings[k]));
    }
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
