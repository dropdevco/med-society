/**
 * Reading and writing the signed-in person's trips (migrations 0062-0065). Row
 * level security does the guarding: these calls see the person's own trips and
 * the ones they joined as a companion, and nothing else.
 */
import { supabase } from './supabase';
import { RECORDS_ON, myReservations, type Reservation } from '../utils/trips';
export { TRIPS_ON } from '../utils/trips';
import { placeBookings, tripName, type ItemKind, type Trip, type TripItem } from '../utils/itinerary';

const ITEM_COLS = 'id, trip_id, kind, source, booking_id, inquiry_id, provider_id, on_day, at_time, until_day, until_time, title, place, confirmation, notes'
    // proposal_id (0066) only where the AI planner is on, so builds without it don't need the migration.
    + (import.meta.env?.VITE_TRIP_AI === 'on' ? ', proposal_id' : '');
const TRIP_COLS = 'id, user_id, name, region, starts_on, ends_on, share_token, share_medical';

function db() {
    if (!supabase) throw new Error('not configured');
    return supabase;
}
function must<T>(r: { data: T | null; error: unknown }): T {
    if (r.error) throw r.error;
    return r.data as T;
}

/** A question the person sent to a clinic (my_patient_inquiries, 0063): never the message itself. */
export interface MyInquiry {
    id: string; provider_id: string | null; provider_name: string | null; practitioner_id: string | null; status: string; created_at: string;
    /** The date the clinic gave, recorded by the team in Admin (0065). */
    appointment_on?: string | null; appointment_time?: string | null; appointment_note?: string | null;
}

export interface TripsData {
    trips: Trip[]; items: TripItem[]; bookings: Reservation[]; inquiries: MyInquiry[];
    /** The signed-in person: a trip whose user_id differs is one they joined. */
    me: string;
}

export async function loadTrips(): Promise<TripsData> {
    const me = (await db().auth.getSession()).data.session?.user.id ?? '';
    const [trips, items, mine, inquiries] = await Promise.all([
        db().from('trips').select(TRIP_COLS).order('starts_on', { ascending: false }).limit(60).then(must<Trip[]>),
        db().from('trip_items').select(ITEM_COLS).limit(3000).overrideTypes<TripItem[], { merge: false }>().then(must<TripItem[]>),
        RECORDS_ON ? myReservations().catch(() => [] as Reservation[]) : Promise.resolve([] as Reservation[]),
        db().rpc('my_patient_inquiries').then((r) => (r.error ? [] : (r.data ?? []) as MyInquiry[])),
    ]);
    // Bookings someone else on the trip made: read per trip, without price or manage token.
    const known = new Set(mine.map((b) => b.id));
    const others = [...new Set(items.filter((i) => i.booking_id && !known.has(i.booking_id)).map((i) => i.trip_id))];
    const shared = (await Promise.all(others.map((id) => db().rpc('trip_bookings', { p_trip: id })
        .then((r) => (r.error ? [] : (r.data ?? []) as Reservation[]))))).flat()
        .map((b) => ({ ...b, total: null, manage_token: '', email: '' }) as Reservation);
    return { trips, items, bookings: [...mine, ...shared.filter((b) => !known.has(b.id))], inquiries, me };
}

export const isMine = (trip: Trip, data: TripsData) => !trip.user_id || trip.user_id === data.me;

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

/* ─── Companions (0065) ─── */

export interface Member { id: string; trip_id: string; user_id: string | null; label: string; invite_token: string | null; created_at: string; accepted_at: string | null }

export async function listMembers(tripId: string): Promise<Member[]> {
    return must(await db().from('trip_members').select('id, trip_id, user_id, label, invite_token, created_at, accepted_at').eq('trip_id', tripId).order('created_at')) as Member[];
}
export async function createInvite(tripId: string, label: string): Promise<string> {
    const r = await db().rpc('trip_invite_create', { p_trip: tripId, p_label: label });
    if (r.error) throw r.error;
    return r.data as string;
}
export async function removeMember(id: string) {
    must(await db().from('trip_members').delete().eq('id', id));
}
/** A companion leaving a trip they joined. */
export async function leaveTrip(tripId: string, me: string) {
    must(await db().from('trip_members').delete().eq('trip_id', tripId).eq('user_id', me));
}
export const inviteUrl = (token: string) => `${window.location.origin}/trips/join/${token}`;
export async function previewInvite(token: string): Promise<{ name: string; region: string | null; starts_on: string; ends_on: string } | null> {
    if (!/^[0-9a-f]{64}$/.test(token)) return null;
    const r = await db().rpc('trip_invite_preview', { p_token: token });
    if (r.error) throw r.error;
    return (r.data as { name: string; region: string | null; starts_on: string; ends_on: string } | null) ?? null;
}
export async function acceptInvite(token: string): Promise<string> {
    const r = await db().rpc('trip_invite_accept', { p_token: token });
    if (r.error) throw r.error;
    return r.data as string;
}

/* ─── Things to do (0065) ─── */

export interface TripActivity {
    id: string; region: 'sandiego-tijuana' | 'elpaso-juarez'; kind: 'activity' | 'meal'; name: string;
    blurb_en: string; blurb_es: string; place: string; lat: number | null; lng: number | null; link: string | null;
    family: boolean; status: 'draft' | 'live'; sort: number;
}
const ACTIVITY_COLS = 'id, region, kind, name, blurb_en, blurb_es, place, lat, lng, link, family, status, sort';
/** The published ones for a city (admins also see drafts, so this filters to live). */
export async function listActivities(region: string): Promise<TripActivity[]> {
    return must(await db().from('trip_activities').select(ACTIVITY_COLS).eq('region', region).eq('status', 'live').order('sort').limit(40)) as TripActivity[];
}
export async function listAllActivities(): Promise<TripActivity[]> {
    return must(await db().from('trip_activities').select(ACTIVITY_COLS).order('region').order('sort').limit(500)) as TripActivity[];
}
export async function saveActivity(id: string | null, v: Omit<TripActivity, 'id'>) {
    if (id) must(await db().from('trip_activities').update({ ...v, updated_at: new Date().toISOString() }).eq('id', id));
    else must(await db().from('trip_activities').insert(v));
}
export async function deleteActivity(id: string) {
    must(await db().from('trip_activities').delete().eq('id', id));
}

/* ─── Admin: confirming request dates (0065) ─── */

export interface AdminRequest {
    id: string; created_at: string; provider_id: string | null; provider_name: string | null; patient_name: string; status: string;
    appointment_on: string | null; appointment_time: string | null; appointment_note: string | null; in_trip: boolean;
}
export async function adminRequests(): Promise<AdminRequest[]> {
    const r = await db().rpc('admin_trip_requests', { p_limit: 150 });
    if (r.error) throw r.error;
    return (r.data ?? []) as AdminRequest[];
}
export async function adminConfirm(id: string, day: string | null, time: string | null, note: string) {
    const r = await db().rpc('admin_request_confirm', { p_id: id, p_day: day, p_time: time, p_note: note });
    if (r.error) throw r.error;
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
    // Only into the person's own trips, and only their own bookings.
    const own = data.trips.filter((t) => isMine(t, data));
    const theirs = data.bookings.filter((b) => b.manage_token !== '');
    const plan = placeBookings(own, theirs, linked);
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
