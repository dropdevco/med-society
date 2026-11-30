/**
 * Reading and writing the signed-in person's trips (migration 0062). Row level
 * security does the guarding: these calls only ever see the owner's rows.
 */
import { supabase } from './supabase';
import { RECORDS_ON, myReservations, type Reservation } from '../utils/trips';
export { TRIPS_ON } from '../utils/trips';
import { placeBookings, tripName, type ItemKind, type Trip, type TripItem } from '../utils/itinerary';

const ITEM_COLS = 'id, trip_id, kind, source, booking_id, inquiry_id, provider_id, on_day, at_time, until_day, until_time, title, place, confirmation, notes';
const TRIP_COLS = 'id, name, region, starts_on, ends_on, share_token, share_medical';

function db() {
    if (!supabase) throw new Error('not configured');
    return supabase;
}
function must<T>(r: { data: T | null; error: unknown }): T {
    if (r.error) throw r.error;
    return r.data as T;
}

/** A question the person sent to a clinic (my_patient_inquiries, 0063): never the message itself. */
export interface MyInquiry { id: string; provider_id: string | null; provider_name: string | null; practitioner_id: string | null; status: string; created_at: string }

export interface TripsData { trips: Trip[]; items: TripItem[]; bookings: Reservation[]; inquiries: MyInquiry[] }

export async function loadTrips(): Promise<TripsData> {
    const [trips, items, bookings, inquiries] = await Promise.all([
        db().from('trips').select(TRIP_COLS).order('starts_on', { ascending: false }).limit(50).then(must<Trip[]>),
        db().from('trip_items').select(ITEM_COLS).limit(2000).then(must<TripItem[]>),
        RECORDS_ON ? myReservations().catch(() => [] as Reservation[]) : Promise.resolve([] as Reservation[]),
        db().rpc('my_patient_inquiries').then((r) => (r.error ? [] : (r.data ?? []) as MyInquiry[])),
    ]);
    return { trips, items, bookings, inquiries };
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

export type ItemInput = { kind: ItemKind; on_day: string | null; at_time: string | null; until_day: string | null; until_time: string | null; title: string; place: string; confirmation: string; notes: string };

export async function addItem(tripId: string, v: ItemInput) {
    must(await db().from('trip_items').insert({ trip_id: tripId, source: 'manual', ...v }));
}
export async function updateItem(id: string, v: Partial<ItemInput>) {
    must(await db().from('trip_items').update(v).eq('id', id));
}
export async function deleteItem(id: string) {
    must(await db().from('trip_items').delete().eq('id', id));
}
/** A question to a clinic, in a trip as a requested visit with no date yet. */
export async function addRequest(tripId: string, q: MyInquiry) {
    must(await db().from('trip_items').insert({
        trip_id: tripId, kind: 'visit', source: 'requested', inquiry_id: q.id, provider_id: q.provider_id, on_day: null,
        title: (q.provider_name ?? '').slice(0, 120) || 'Visit',
    }));
}

/** Questions sent in the last 120 days that aren't in a trip yet, newest first. */
export function looseRequests(data: TripsData, now = new Date()): MyInquiry[] {
    const linked = new Set(data.items.map((i) => i.inquiry_id).filter(Boolean));
    const since = new Date(now.getTime() - 120 * 86400000).toISOString();
    return data.inquiries.filter((q) => !linked.has(q.id) && q.status !== 'closed' && q.created_at >= since);
}

/** Turns the read-only link on or off (0064). Returns its token, or null when off. */
export async function setShare(tripId: string, on: boolean, medical: boolean): Promise<string | null> {
    const r = await db().rpc('trip_share_set', { p_trip: tripId, p_on: on, p_medical: medical });
    if (r.error) throw r.error;
    return (r.data as string | null) ?? null;
}

export const shareUrl = (token: string) => `${window.location.origin}/share/${token}`;

/** A shared trip, read with no account. Null when the link is wrong, off or past its week. */
export async function loadShared(token: string): Promise<{ trip: Trip; items: TripItem[]; bookings: Reservation[] } | null> {
    if (!/^[0-9a-f]{64}$/.test(token)) return null;
    const r = await db().rpc('shared_trip', { p_token: token });
    if (r.error) throw r.error;
    return (r.data as { trip: Trip; items: TripItem[]; bookings: Reservation[] } | null) ?? null;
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
