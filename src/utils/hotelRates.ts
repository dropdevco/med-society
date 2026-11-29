import { useEffect, useState } from 'react';
import type { Occupancy } from './hotelLinks';

/** Read from Vite's env, and safe where there is none (scripts/hotels-selftest.ts under tsx). */
const env = ((import.meta as unknown as { env?: Record<string, string | undefined> }).env) ?? {};

/** Live prices are off unless this is set; off means the page never calls /api/hotel-rates. */
export const RATES_ON = env.VITE_HOTEL_RATES === 'on';

export interface HotelRate { total: number; nightly: number; refundable: boolean; breakfast: boolean }
export interface HotelRates { nights: number; test: boolean; rates: Record<string, HotelRate> }

/**
 * The one form a rates query takes; the server refuses any other
 * (api/hotel-rates.ts `rateQuery`). One query per city side and stay.
 */
export function rateQuery(q: { group: string; checkin: string; checkout: string; adults: number; children: number; rooms: number }): string {
    return new URLSearchParams({
        group: q.group, checkin: q.checkin, checkout: q.checkout,
        adults: String(q.adults), children: String(q.children), rooms: String(q.rooms),
    }).toString();
}

/** Answers already fetched in this tab, so going back and forth never asks again. */
const TAB_MS = 10 * 60_000;
const inTab = new Map<string, { at: number; value: Promise<HotelRates | null> }>();

function fetchRates(key: string): Promise<HotelRates | null> {
    const hit = inTab.get(key);
    if (hit && Date.now() - hit.at < TAB_MS) return hit.value;
    const value = fetch(`/api/hotel-rates?${key}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((b: HotelRates | null) => (b?.rates ? b : null))
        .catch(() => null);
    inTab.set(key, { at: Date.now(), value });
    // A failed answer is not kept, so the next visit tries again.
    value.then((v) => { if (!v) inTab.delete(key); });
    return value;
}

/**
 * Prices for the hotels on one side of one region, for this stay. Nothing is
 * asked without dates. Null until they arrive or when anything fails.
 */
export function useHotelRates(region: string, side: 'mx' | 'us', stay: { checkin: string; checkout: string } | null, guests: Occupancy): { prices: HotelRates | null; loading: boolean } {
    const key = RATES_ON && stay ? rateQuery({ group: `${region}:${side}`, ...stay, ...guests }) : '';
    // Keyed by the query, so prices for old dates are never shown beside new ones.
    const [found, setFound] = useState<{ key: string; prices: HotelRates | null } | null>(null);

    useEffect(() => {
        if (!key) return;
        let live = true;
        // A short wait, so stepping through guests does not fire a request per click.
        const wait = setTimeout(() => { fetchRates(key).then((prices) => { if (live) setFound({ key, prices }); }); }, 400);
        return () => { live = false; clearTimeout(wait); };
    }, [key]);

    const current = key && found?.key === key ? found : null;
    return { prices: current?.prices ?? null, loading: Boolean(key) && !current };
}
