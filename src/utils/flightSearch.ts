/**
 * The browser half of live flight fares (api/flight-search.ts) and the test
 * booking (api/flight-book.ts). Rules for calling LiteAPI: docs/travel-booking.md.
 */
import { useEffect, useState } from 'react';
import { validFlightQuery } from './flightLinks';

const env = ((import.meta as unknown as { env?: Record<string, string | undefined> }).env) ?? {};

/** Search shows fares on our own page. Off, it opens the partner's results as before. */
export const FLIGHT_LIVE = env.VITE_FLIGHT_LIVE === 'on';
/** Fares can be test-booked on our page. The server has its own switch and refuses live keys. */
export const FLIGHT_BOOKING_ON = FLIGHT_LIVE && env.VITE_FLIGHT_BOOKING === 'on';

export interface Trip { from: string; to: string; depart: string; ret: string; adults: number; children: number; infants: number }
export interface Segment { from: string; to: string; depart: string; arrive: string; airline: string; airlineName: string; logo: string; flight: string }
export interface Leg { minutes: number; segments: Segment[] }
export interface Fare { offerId: string; family: string; total: number; carryOn: boolean; checked: boolean; addCarryOn: number | null; addChecked: number | null; refundable: boolean; changeable: boolean; expires: string }
export interface Journey { key: string; legs: Leg[]; fares: Fare[] }

/** The one form a search takes; the server refuses any other (api/flight-search.ts `flightQuery`). */
export function flightQuery(t: Trip): string {
    return new URLSearchParams({
        from: t.from, to: t.to, depart: t.depart, ...(t.ret ? { return: t.ret } : {}),
        adults: String(t.adults), children: String(t.children), infants: String(t.infants),
    }).toString();
}

export const flightsPath = (t: Trip) => `/flights?${flightQuery(t)}`;

/** The trip in a /flights address, or null when it is not one that can be searched. */
export function tripFrom(params: URLSearchParams, today?: string): Trip | null {
    const n = (key: string, fallback: number) => (/^\d$/.test(params.get(key) ?? '') ? Number(params.get(key)) : fallback);
    return validFlightQuery({
        from: params.get('from') ?? '', to: params.get('to') ?? '',
        depart: params.get('depart') ?? '', ret: params.get('return') ?? '',
        adults: n('adults', 1), children: n('children', 0), infants: n('infants', 0), today,
    });
}

export type Sort = 'price' | 'time';
export const totalMinutes = (j: Journey) => j.legs.reduce((sum, l) => sum + l.minutes, 0);
export const stopsOf = (j: Journey) => Math.max(...j.legs.map((l) => l.segments.length - 1));

export function arrange(journeys: Journey[], sort: Sort, nonstopOnly: boolean): Journey[] {
    return journeys.filter((j) => !nonstopOnly || stopsOf(j) === 0)
        .sort((a, b) => (sort === 'time' ? totalMinutes(a) - totalMinutes(b) : 0) || a.fares[0].total - b.fares[0].total);
}

/**
 * Airline age bands, on the day of the flight: adult 12 or older (type 0),
 * child 2 to 11 (1), infant under 2 (2).
 */
export function ageFits(type: 0 | 1 | 2, birthday: string, flightDay: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(birthday) || birthday > flightDay) return false;
    let age = Number(flightDay.slice(0, 4)) - Number(birthday.slice(0, 4));
    if (flightDay.slice(5) < birthday.slice(5)) age -= 1;
    if (age > 120) return false;
    return type === 0 ? age >= 12 : type === 1 ? age >= 2 && age <= 11 : age < 2;
}

/** The passengers a search asks for, in the order the form shows them. */
export function passengerTypes(t: { adults: number; children: number; infants: number }): (0 | 1 | 2)[] {
    return [...Array<0>(t.adults).fill(0), ...Array<1>(t.children).fill(1), ...Array<2>(t.infants).fill(2)];
}

// Kept in the tab for as long as the offers are good, so going back does not search again.
const TTL = 4 * 60_000;
const cache = new Map<string, { at: number; value: Promise<Journey[]> }>();

export function fetchFlights(query: string): Promise<Journey[]> {
    const hit = cache.get(query);
    if (hit && Date.now() - hit.at < TTL) return hit.value;
    const value = fetch(`/api/flight-search?${query}`)
        .then(async (r) => {
            const b = await r.json() as { ok: boolean; journeys?: Journey[] };
            if (!b.ok) throw new Error('search failed');
            return b.journeys ?? [];
        });
    cache.set(query, { at: Date.now(), value });
    value.catch(() => cache.delete(query));
    return value;
}

/** Drops what is cached for a search, for when the airline says an offer has gone. */
export const forgetFlights = (query: string) => { cache.delete(query); };

/** `null` journeys = still searching. `round` bumps to search again. */
export function useFlights(query: string, round = 0): { journeys: Journey[] | null; failed: boolean } {
    const [found, setFound] = useState<{ key: string; journeys: Journey[]; failed: boolean } | null>(null);
    const key = `${query}#${round}`;
    useEffect(() => {
        if (!query) return;
        let live = true;
        // A short wait, so changing the form twice in a row searches once.
        const wait = setTimeout(() => {
            fetchFlights(query)
                .then((journeys) => { if (live) setFound({ key, journeys, failed: false }); })
                .catch(() => { if (live) setFound({ key, journeys: [], failed: true }); });
        }, 300);
        return () => { live = false; clearTimeout(wait); };
    }, [query, key]);
    // An old search's fares are never shown beside a new one.
    const current = found?.key === key ? found : null;
    return { journeys: current?.journeys ?? null, failed: current?.failed ?? false };
}

export const PENDING_KEY = 'ms-flight-booking';

export interface Pending {
    prebookId: string;
    transactionId: string;
    /** What was bought, for the confirmation page: no passenger details. */
    route: string;
    depart: string;
    ret: string;
    travellers: number;
    price: number;
    back: string;
    /** For the ticket and the confirmation e-mail. */
    legs?: { from: string; to: string; depart: string; arrive: string; airline: string; flight: string }[];
    fare?: string;
    email?: string;
    done?: unknown;
    cancelled?: unknown;
}

/** sessionStorage: this tab only, gone when it closes. */
export function savePending(p: Pending): boolean {
    try { sessionStorage.setItem(PENDING_KEY, JSON.stringify(p)); return true; } catch { return false; }
}

export function readPending(): Pending | null {
    try { return JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null') as Pending | null; } catch { return null; }
}
