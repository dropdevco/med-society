/**
 * Flights: the partner link, airport entry and the optional commission wrapper.
 * No network, no credentials.
 *   npx tsx scripts/flights-selftest.ts
 */
import { readFileSync } from 'node:fs';
import { GUIDE, guideFor } from '../src/utils/gettingHere';
import { pickFare, readQuery, upstreamUrl } from '../api/flight-fares';
import searchHandler, { flightQuery as serverQuery, limiter, margin, pickFares, pickJourneys, readTrip, upstreamBody, visitorOf } from '../api/flight-search';
import bookHandler, { bookingToken, limiter as bookLimiter, readContact, readPassengers, refusal, sandboxKey, visitorOf as bookVisitorOf } from '../api/flight-book';
import { ageFits, arrange, flightQuery, passengerTypes, tripFrom } from '../src/utils/flightSearch';
import { buildFlightHref, earnsFlightCommission, FLIGHT_DESTINATIONS, parseAirport, suggestedTrip, validFlightQuery } from '../src/utils/flightLinks';

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ` → ${JSON.stringify(detail)}`}`);
    if (!ok) failed++;
}

const TODAY = '2026-11-23';
const TP = 'https://tp.media/r?marker=123456&p=4114&u={url}';

console.log('airports');
check('a 3-letter code, any case', parseAirport('lax') === 'LAX' && parseAirport(' SAN ') === 'SAN');
check('the datalist form', parseAirport('Los Angeles (LAX)') === 'LAX');
check('a known city name', parseAirport('Chicago O’Hare') === 'ORD');
check('nonsense is refused', parseAirport('') === null && parseAirport('Narnia') === null && parseAirport('12') === null);
check('four destinations, both regions, both sides', FLIGHT_DESTINATIONS.map((d) => d.code).join() === 'SAN,TIJ,ELP,CJS'
    && FLIGHT_DESTINATIONS.filter((d) => d.side === 'us').length === 2);

console.log('links');
{
    const round = buildFlightHref({ from: 'lax', to: 'SAN', depart: '2026-12-01', ret: '2026-12-05', adults: 1, today: TODAY }, {});
    check('round trip uses the Aviasales form ORIGIN DDMM DEST DDMM ADULTS', round === 'https://www.aviasales.com/search/LAX0112SAN05121', round);
    const oneWay = buildFlightHref({ from: 'ORD', to: 'ELP', depart: '2026-12-01', adults: 2, today: TODAY }, {});
    const family = buildFlightHref({ from: 'LAX', to: 'SAN', depart: '2026-12-01', ret: '2026-12-05', adults: 2, children: 1, infants: 1, today: TODAY }, {});
    check('children and infants follow the adults digit', family === 'https://www.aviasales.com/search/LAX0112SAN0512211', family);
    const infantOnly = buildFlightHref({ from: 'LAX', to: 'SAN', depart: '2026-12-01', adults: 1, infants: 1, today: TODAY }, {});
    check('an infant without children keeps a 0 for children', infantOnly === 'https://www.aviasales.com/search/LAX0112SAN101', infantOnly);
    check('nine seats at most, and no more infants than adults', validFlightQuery({ from: 'LAX', to: 'SAN', depart: '2026-12-01', adults: 7, children: 5, infants: 9, today: TODAY })?.children === 2
        && validFlightQuery({ from: 'LAX', to: 'SAN', depart: '2026-12-01', adults: 2, infants: 9, today: TODAY })?.infants === 2);
    check('one way has no return date', oneWay === 'https://www.aviasales.com/search/ORD0112ELP2', oneWay);
    const wrapped = buildFlightHref({ from: 'LAX', to: 'TIJ', depart: '2026-12-01', ret: '2026-12-05', today: TODAY }, { template: TP });
    check('a network template wraps the encoded partner address', wrapped === `https://tp.media/r?marker=123456&p=4114&u=${encodeURIComponent('https://www.aviasales.com/search/LAX0112TIJ05121')}`, wrapped);
    check('commission only when a template is set', earnsFlightCommission(wrapped, { template: TP }) && !earnsFlightCommission(round, {}));
    check('a template without {url}, with two, or over http is ignored',
        buildFlightHref({ from: 'LAX', to: 'SAN', depart: '2026-12-01', today: TODAY }, { template: 'https://x.test/r' })?.startsWith('https://www.aviasales.com/') === true
        && buildFlightHref({ from: 'LAX', to: 'SAN', depart: '2026-12-01', today: TODAY }, { template: 'https://x.test/{url}/{url}' })?.startsWith('https://www.aviasales.com/') === true
        && buildFlightHref({ from: 'LAX', to: 'SAN', depart: '2026-12-01', today: TODAY }, { template: 'http://x.test/?u={url}' })?.startsWith('https://www.aviasales.com/') === true);
}

console.log('validation');
{
    const ok = { from: 'LAX', to: 'SAN', depart: '2026-12-01', today: TODAY };
    check('same origin and destination is refused', validFlightQuery({ ...ok, to: 'LAX' }) === null);
    check('a past departure is refused', validFlightQuery({ ...ok, depart: '2026-11-22' }) === null);
    check('today is fine', validFlightQuery({ ...ok, depart: TODAY }) !== null);
    check('a return on or before departure is refused', validFlightQuery({ ...ok, ret: '2026-12-01' }) === null && validFlightQuery({ ...ok, ret: '2026-11-30' }) === null);
    check('an impossible date is refused', validFlightQuery({ ...ok, depart: '2026-02-30' }) === null);
    check('bad codes are refused', validFlightQuery({ ...ok, from: 'LA' }) === null && validFlightQuery({ ...ok, to: 'S4N' }) === null);
    check('adults are clamped to 1–9, default 1', validFlightQuery({ ...ok, adults: 40 })?.adults === 9
        && validFlightQuery({ ...ok, adults: 0 })?.adults === 1 && validFlightQuery(ok)?.adults === 1);
    const s = suggestedTrip(TODAY);
    check('the suggested trip is two weeks out, back a week later', s.depart === '2026-12-07' && s.ret === '2026-12-14', s);
}

console.log('recent fares (api/flight-fares.ts, made-up response)');
{
    const params = (s: string) => new URLSearchParams(s);
    const q = readQuery(params('from=lax&to=san&depart=2026-12-10&return=2026-12-15'), TODAY);
    check('a good query is read, upper-cased', q?.from === 'LAX' && q.to === 'SAN' && q.ret === '2026-12-15', q);
    check('only our four destinations, real dates, return after departure',
        readQuery(params('from=LAX&to=CUN&depart=2026-12-10'), TODAY) === null
        && readQuery(params('from=LAX&to=SAN&depart=2026-02-30'), TODAY) === null
        && readQuery(params('from=LAX&to=SAN&depart=2025-12-10'), TODAY) === null
        && readQuery(params('from=LAX&to=SAN&depart=2026-12-10&return=2026-12-10'), TODAY) === null
        && readQuery(params('from=SAN&to=SAN&depart=2026-12-10'), TODAY) === null);
    const url = new URL(upstreamUrl(q!));
    check('upstream asks for USD, round trip, cheapest first, and carries no token',
        url.searchParams.get('one_way') === 'false' && url.searchParams.get('currency') === 'usd'
        && url.searchParams.get('sorting') === 'price' && url.searchParams.get('return_at') === '2026-12-15' && !url.searchParams.has('token'), url.href);
    const body = { success: true, currency: 'usd', data: [
        { price: 90, destination_airport: 'LAX', airline: 'XX', transfers: 0 },
        { price: 180, destination_airport: 'SAN', airline: 'Y4', transfers: 1 },
        { price: 150, destination_airport: 'SAN', airline: 'AS', transfers: 0 },
        { price: 0, destination_airport: 'SAN' },
    ] };
    const fare = pickFare(body, q!);
    check('the cheapest fare that lands where asked', fare?.price === 150 && fare.airline === 'AS' && fare.transfers === 0, fare);
    check('errors, other currencies and empty answers give no fare', pickFare({ success: false, data: [] }, q!) === null
        && pickFare({ ...body, currency: 'rub' }, q!) === null && pickFare({ success: true, data: [] }, q!) === null && pickFare(null, q!) === null);
}

console.log('live fares (api/flight-search.ts): the query, and what is shown');
{
    const trip = { from: 'LAX', to: 'TIJ', depart: '2026-12-15', ret: '2026-12-20', adults: 2, children: 1, infants: 1 };
    const query = flightQuery(trip);
    check('page and server write the query the same way', query === serverQuery(trip), query);
    check('the server reads it back', JSON.stringify(readTrip(query, TODAY)) === JSON.stringify(trip));
    check('one form only: another order or an extra parameter is refused',
        readTrip(`to=TIJ&from=LAX&depart=2026-12-15&adults=1&children=0&infants=0`, TODAY) === null && readTrip(`${query}&x=1`, TODAY) === null);
    const bad = (patch: Partial<typeof trip>) => readTrip(flightQuery({ ...trip, ...patch }), TODAY) === null;
    check('only our four destinations, future dates, sensible travellers',
        bad({ to: 'CUN' }) && bad({ depart: '2026-11-01' }) && bad({ depart: '2027-12-01', ret: '' }) && bad({ ret: '2026-12-15' })
        && bad({ adults: 0 }) && bad({ adults: 7, children: 3 }) && bad({ infants: 3 }) && bad({ from: 'TIJ' }));
    check('nothing is searched without dates', tripFrom(new URLSearchParams('from=LAX&to=TIJ'), TODAY) === null
        && tripFrom(new URLSearchParams(query), TODAY)?.depart === '2026-12-15');
    const body = upstreamBody(trip, 0);
    check('upstream gets airports, dates, counts and the margin, nothing about the visitor',
        body.legs.length === 2 && body.legs[1].origin === 'TIJ' && body.adults === 2 && body.currency === 'USD'
        && Object.keys(body).sort().join() === 'adults,children,country,currency,infants,legs,margin', body);
    check('no margin unless one is set', margin('') === 0 && margin('8') === 8 && margin('-1') === 0 && margin('90') === 0);

    const offer = (id: string, total: number, family: string, extra: object = {}) => ({
        offerId: id, pricing: { display: { total, currency: 'USD' } }, fare: { family }, terms: { refundable: false, changeable: false },
        baggage: { hasCarryOnBag: false, hasCheckedBag: false, paid: [{ bagType: 'cabin', pricing: { display: { amount: 40, currency: 'USD' } } }, { bagType: 'cabin', pricing: { display: { amount: 33.5, currency: 'USD' } } }] }, ...extra,
    });
    const fares = pickFares([offer('b', 60, 'Light'), offer('a', 50, 'Light'), offer('c', 90, 'Flex'), { offerId: 'x', pricing: { display: { total: 10, currency: 'EUR' } } }]);
    check('one fare per set of conditions, cheapest first, dollars only', fares.map((f) => f.offerId).join() === 'a,c', fares);
    check('the cheapest way to add a missing bag', fares[0].addCarryOn === 33.5 && fares[0].addChecked === null);

    const seg = (o: string, d: string, direction: string) => ({
        originCode: o, destinationCode: d, departureTime: '2026-12-15T06:00:00', arrivalTime: '2026-12-15T07:00:00', direction,
        carrier: { marketingCode: 'ZZ', marketingName: 'Made Up Air', marketingLogo: 'https://evil.example/x.png' }, flight: { marketingNumber: '1' }, duration: { minutes: 60 },
    });
    const journey = (key: string, total: number, out: string, extra: object[] = []) => ({ journeyKey: key, segments: [seg('LAX', out, 'OUTBOUND'), seg(out, 'LAX', 'INBOUND'), ...extra], offers: [offer(key, total, 'Light')] });
    const picked = pickJourneys({ data: [{ journeys: [journey('far', 200, 'TIJ'), journey('near', 100, 'TIJ'), journey('other', 50, 'SAN')] }] }, trip);
    check('only journeys landing where asked, cheapest first', picked.map((j) => j.key).join() === 'near,far' && picked[0].legs.length === 2, picked);
    check('a logo from anywhere else is dropped', picked[0].legs[0].segments[0].logo === '');
    check('an empty or broken answer gives nothing', pickJourneys(null, trip).length === 0 && pickJourneys({ data: [] }, trip).length === 0);
    check('nonstop filter keeps direct journeys', arrange(picked, 'time', true).length === 2);
}

console.log('live fares: switches and usage rules');
{
    const call = async (url: string) => {
        let body = '';
        const headers: Record<string, string> = {};
        const res = { statusCode: 0, setHeader: (k: string, v: string) => { headers[k] = v; }, end: (b: string) => { body = b; } };
        await searchHandler({ method: 'GET', url, headers: {}, socket: {} } as never, res as never);
        return { status: res.statusCode, body: JSON.parse(body), headers };
    };
    const realFetch = globalThis.fetch;
    const realInfo = console.info;
    const saved = { key: process.env.NUITEE_API_KEY, on: process.env.FLIGHT_SEARCH };
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return new Response(JSON.stringify({ data: [{ journeys: [] }] }), { status: 200 }); }) as typeof fetch;
    console.info = () => { /* quiet */ };
    const soon = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
    const url = `/api/flight-search?${flightQuery({ from: 'LAX', to: 'SAN', depart: soon, ret: '', adults: 1, children: 0, infants: 0 })}`;
    try {
        process.env.NUITEE_API_KEY = 'sand_selftest';
        delete process.env.FLIGHT_SEARCH;
        const off = await call(url);
        check('the hotel key alone does not turn flights on', off.status === 404 && calls === 0, off.status);
        process.env.FLIGHT_SEARCH = 'on';
        const [a, b] = await Promise.all([call(url), call(url)]);
        await call(url);
        check('the same search asked three times reaches the supplier once', calls === 1 && a.status === 200 && b.status === 200, calls);
        check('shared at the edge, never served stale', a.headers['Cache-Control'] === 'public, s-maxage=240');
        const bad = await call(`${url}&x=1`);
        check('a different form is refused without a call', bad.status === 400 && calls === 1);
    } finally {
        globalThis.fetch = realFetch;
        console.info = realInfo;
        process.env.NUITEE_API_KEY = saved.key;
        process.env.FLIGHT_SEARCH = saved.on;
        if (saved.key === undefined) delete process.env.NUITEE_API_KEY;
        if (saved.on === undefined) delete process.env.FLIGHT_SEARCH;
    }
    check('the guards are the same in both functions', String(limiter) === String(bookLimiter) && String(visitorOf) === String(bookVisitorOf));
}

console.log('test booking (api/flight-book.ts)');
{
    check('only with the switch and a sandbox key',
        sandboxKey({ FLIGHT_BOOKING_TEST: 'on', NUITEE_API_KEY: 'sand_x' }) === 'sand_x'
        && sandboxKey({ FLIGHT_BOOKING_TEST: 'on', NUITEE_API_KEY: 'prod_x' }) === null
        && sandboxKey({ NUITEE_API_KEY: 'sand_x' }) === null && sandboxKey({ HOTEL_BOOKING_TEST: 'on', NUITEE_API_KEY: 'sand_x' }) === null);
    let status = 0;
    const saved = process.env.FLIGHT_BOOKING_TEST;
    delete process.env.FLIGHT_BOOKING_TEST;
    await bookHandler({ method: 'POST', url: '/api/flight-book', headers: {}, socket: {} } as never, { set statusCode(n: number) { status = n; }, setHeader() { }, end() { } } as never);
    if (saved !== undefined) process.env.FLIGHT_BOOKING_TEST = saved;
    check('switched off, the function is not there', status === 404, status);
    const contact = { firstName: 'Maria', lastName: 'Lopez', email: 'maria@example.com', phoneCountryCode: '+1', phoneNumber: '(555) 555-0100' };
    check('contact details are checked and tidied', readContact(contact)?.phoneNumber === '5555550100' && readContact(contact)?.phoneCountryCode === '1'
        && readContact({ ...contact, email: 'nope' }) === null && readContact({ ...contact, firstName: '<b>' }) === null);
    const person = { passengerType: 0, firstName: 'María José', lastName: "O'Neil-Peña", birthday: '1990-01-01', gender: 'F', nationality: 'MX', documentNumber: 'X1' };
    const read = readPassengers([person], TODAY);
    check('passengers: accents allowed, and only the expected fields go on', read?.length === 1 && !('documentNumber' in read[0]), read);
    check('bad passengers are refused', readPassengers([], TODAY) === null && readPassengers([{ ...person, birthday: '2030-01-01' }], TODAY) === null
        && readPassengers([{ ...person, gender: 'Q' }], TODAY) === null && readPassengers([{ ...person, passengerType: 5 }], TODAY) === null);
    check('age bands on the day of the flight',
        ageFits(0, '2014-12-15', '2026-12-15') && !ageFits(0, '2014-12-16', '2026-12-15') && ageFits(1, '2019-03-01', '2026-12-15')
        && !ageFits(1, '2025-09-01', '2026-12-15') && ageFits(2, '2025-09-01', '2026-12-15') && !ageFits(2, '2024-01-01', '2026-12-15') && !ageFits(0, '', '2026-12-15'));
    check('adults first, then children, then infants', passengerTypes({ adults: 2, children: 1, infants: 1 }).join() === '0,0,1,2');
    check('refusals the page can explain', refusal(43004) === 'expired' && refusal(53021) === 'fare_changed' && refusal(53010) === 'sold_out' && refusal(43002) === 'bad_details' && refusal(1) === 'supplier');
    check('cancelling needs the token of that booking', bookingToken('a', 'sand_x') !== bookingToken('b', 'sand_x') && bookingToken('a', 'sand_x').length === 64);
}

console.log('getting-here guide (api/agent.ts keeps an English copy)');
{
    const agent = readFileSync(new URL('../api/agent.ts', import.meta.url), 'utf8');
    const strings = [
        ...GUIDE.bring.map((b) => b.text.en), GUIDE.cbx.en, GUIDE.disclaimer.en, GUIDE.groundIntro.en,
        ...(['sandiego-tijuana', 'elpaso-juarez'] as const).flatMap((r) => guideFor(r, 'en').ground.map((g) => g.text.en)),
        ...(['sandiego-tijuana', 'elpaso-juarez'] as const).flatMap((r) => guideFor(r, 'en').airports.map((a) => a.next.en)),
    ];
    const missing = strings.filter((x) => !agent.includes(x));
    check('the prerendered guide has the same English text as the page', missing.length === 0, missing);
    check('each region has a US and a Mexican airport and its crossings', (['sandiego-tijuana', 'elpaso-juarez'] as const).every((r) => {
        const g = guideFor(r, 'en');
        return g.airports.length === 2 && g.airports[0].side === 'us' && g.airports[1].side === 'mx' && g.crossings.length >= 2;
    }));
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
