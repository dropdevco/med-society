/**
 * Reading and writing the signed-in person's trips (migration 0062). Row level
 * security does the guarding: these calls only ever see the owner's rows.
 */
import { supabase } from './supabase';
import { RECORDS_ON, myReservations, type Reservation } from '../utils/trips';
export { TRIPS_ON } from '../utils/trips';
import { placeBookings, tripName, type ItemKind, type Trip, type TripItem } from '../utils/itinerary';

const ITEM_COLS = 'id, trip_id, kind, source, booking_id, on_day, at_time, until_day, until_time, title, place, confirmation, notes';
const TRIP_COLS = 'id, name, region, starts_on, ends_on';

function db() {
    if (!supabase) throw new Error('not configured');
    return supabase;
}
function must<T>(r: { data: T | null; error: unknown }): T {
    if (r.error) throw r.error;
    return r.data as T;
}

export interface TripsData { trips: Trip[]; items: TripItem[]; bookings: Reservation[] }

export async function loadTrips(): Promise<TripsData> {
    const [trips, items, bookings] = await Promise.all([
        db().from('trips').select(TRIP_COLS).order('starts_on', { ascending: false }).limit(50).then(must<Trip[]>),
        db().from('trip_items').select(ITEM_COLS).limit(2000).then(must<TripItem[]>),
        RECORDS_ON ? myReservations().catch(() => [] as Reservation[]) : Promise.resolve([] as Reservation[]),
    ]);
    return { trips, items, bookings };
}

export async function createTrip(t: Omit<Trip, 'id'>): Promise<Trip> {
    return must(await db().from('trips').insert(t).select(TRIP_COLS).single()) as Trip;
}
export async function updateTrip(id: string, patch: Partial<Omit<Trip, 'id'>>) {
    must(await db().from('trips').update(patch).eq('id', id));
}
export async function deleteTrip(id: string) {
    must(await db().from('trips').delete().eq('id', id));
}

export type ItemInput = { kind: ItemKind; on_day: string; at_time: string | null; until_day: string | null; until_time: string | null; title: string; place: string; confirmation: string; notes: string };

export async function addItem(tripId: string, v: ItemInput) {
    must(await db().from('trip_items').insert({ trip_id: tripId, source: 'manual', ...v }));
}
export async function updateItem(id: string, v: Partial<ItemInput>) {
    must(await db().from('trip_items').update(v).eq('id', id));
}
export async function deleteItem(id: string) {
    must(await db().from('trip_items').delete().eq('id', id));
}
export async function linkBooking(tripId: string, b: Reservation, day: string) {
    must(await db().from('trip_items').insert({ trip_id: tripId, kind: b.kind, source: 'booked', booking_id: b.id, on_day: day }));
}

/**
 * Puts reservations not yet in a trip where they belong (utils/itinerary.ts
 * placeBookings): joins a matching trip, or starts one. Returns the ones that
 * fit more than one trip, for the traveller to choose. Writes nothing when
 * every reservation is already placed.
 */
export async function placeNewBookings(data: TripsData, lang: string, fallbackName: string): Promise<{ changed: boolean; ask: { booking: Reservation; tripIds: string[] }[] }> {
    const linked = new Set(data.items.map((i) => i.booking_id).filter((x): x is string => Boolean(x)));
    const plan = placeBookings(data.trips, data.bookings, linked);
    const made = new Map<number, string>();
    const ask: { booking: Reservation; tripIds: string[] }[] = [];
    let changed = false;
    let n = 0;
    for (const p of plan) {
        const b = p.booking as Reservation;
        const span = { from: b.details.checkin ?? b.details.legs?.[0]?.depart ?? '' };
        const day = span.from.slice(0, 10);
        if (p.action === 'ask') { ask.push({ booking: b, tripIds: p.tripIds }); continue; }
        let tripId: string;
        if (p.action === 'new') {
            const t = await createTrip({ ...p.trip, name: tripName(p.trip.region, p.trip.starts_on, p.trip.ends_on, lang, fallbackName) });
            made.set(n++, t.id);
            tripId = t.id;
        } else {
            // A trip started earlier in this same pass has a temporary id ("new-0").
            tripId = p.tripId.startsWith('new-') ? made.get(Number(p.tripId.slice(4)))! : p.tripId;
            if (p.extend) await updateTrip(tripId, p.extend);
        }
        await linkBooking(tripId, b, day);
        changed = true;
    }
    return { changed, ask };
}
