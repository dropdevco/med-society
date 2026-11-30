/**
 * My trips (docs/roadmap/trip-itinerary.md, T1): the rules, with no browser or
 * database imports so scripts/trips-selftest.ts can run them.
 *
 * A trip is a city and dates. Its timeline is built from two sources: items the
 * traveller typed in, and reservations made on the site. A reservation is read
 * live (my_travel_bookings), never copied into the item, so a cancelled hotel
 * shows as cancelled.
 */
import type { TripDetails, TripLeg } from './calendarFile';

export type RegionId = 'sandiego-tijuana' | 'elpaso-juarez';
export type ItemKind = 'visit' | 'hotel' | 'flight' | 'crossing' | 'ride' | 'activity' | 'meal' | 'note';
/** What a traveller can add by hand. Hotels and flights too: one booked elsewhere. */
export const MANUAL_KINDS: ItemKind[] = ['visit', 'hotel', 'flight', 'crossing', 'ride', 'activity', 'meal', 'note'];

export interface Trip {
    id: string; name: string; region: RegionId | null; starts_on: string; ends_on: string;
    /** The owner (0065): a companion sees trips whose user_id is someone else's. */
    user_id?: string;
    /** The read-only link's token (0064), when the owner shares the trip. */
    share_token?: string | null;
    share_medical?: boolean;
}
export interface TripItem {
    id: string;
    trip_id: string;
    kind: ItemKind;
    source: 'manual' | 'booked' | 'requested' | 'confirmed';
    booking_id: string | null;
    inquiry_id?: string | null;
    provider_id?: string | null;
    /** Empty only for a requested visit still waiting for its date (0063). */
    on_day: string | null;
    at_time: string | null;
    until_day: string | null;
    until_time: string | null;
    title: string;
    place: string;
    confirmation: string;
    notes: string;
    /** The AI proposal it came from (0066): shown as "From the AI plan". */
    proposal_id?: string | null;
}
/** The part of a reservation (utils/trips.ts) the timeline needs. */
export interface BookingLike {
    id: string;
    kind: 'flight' | 'hotel';
    reference: string;
    status: string;
    is_test: boolean;
    details: TripDetails;
}

const DAY = 86400000;
const ms = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
export const addDays = (iso: string, n: number) => new Date(ms(iso) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((ms(b) - ms(a)) / DAY);
const cancelled = (b: BookingLike) => /cancel/i.test(b.status);

/** Every date of the trip, first to last. */
export function tripDays(trip: Pick<Trip, 'starts_on' | 'ends_on'>): string[] {
    const n = Math.max(0, daysBetween(trip.starts_on, trip.ends_on));
    return Array.from({ length: n + 1 }, (_, i) => addDays(trip.starts_on, i));
}

/** The first and last day a reservation covers, or null when it has no dates. */
export function bookingSpan(b: BookingLike): { from: string; to: string } | null {
    const d = b.details;
    if (d.checkin && d.checkout) return { from: d.checkin.slice(0, 10), to: d.checkout.slice(0, 10) };
    const legs = d.legs ?? [];
    if (!legs.length) return null;
    return { from: legs[0].depart.slice(0, 10), to: legs[legs.length - 1].arrive.slice(0, 10) };
}

const AIRPORTS: Record<string, RegionId> = { TIJ: 'sandiego-tijuana', SAN: 'sandiego-tijuana', CJS: 'elpaso-juarez', ELP: 'elpaso-juarez' };

/** Which of our two regions a reservation is in, from its airports or its hotel's city and address. */
export function bookingRegion(b: BookingLike): RegionId | null {
    for (const l of b.details.legs ?? []) {
        const r = AIRPORTS[l.to] ?? AIRPORTS[l.from];
        if (r) return r;
    }
    const where = `${b.details.city ?? ''} ${b.details.address ?? ''}`.toLowerCase();
    if (/tijuana|san diego|chula vista|san ysidro|rosarito|tecate|national city/.test(where)) return 'sandiego-tijuana';
    if (/ju[aá]rez|el paso|sunland park/.test(where)) return 'elpaso-juarez';
    return null;
}

export const CITY: Record<RegionId, string> = { 'sandiego-tijuana': 'Tijuana', 'elpaso-juarez': 'Ciudad Juárez' };

/** "Tijuana, Mar 12–15" in the reader's language; the traveller can rename it. */
export function tripName(region: RegionId | null, from: string, to: string, lang: string, fallback: string): string {
    const locale = lang.startsWith('es') ? 'es-MX' : 'en-US';
    const fmt = (iso: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...o, timeZone: 'UTC' }).format(new Date(ms(iso)));
    const sameMonth = from.slice(0, 7) === to.slice(0, 7);
    let when: string;
    if (from === to) when = fmt(from, { month: 'short', day: 'numeric' });
    else if (sameMonth) when = lang.startsWith('es')
        ? `${fmt(from, { day: 'numeric' })}–${fmt(to, { day: 'numeric', month: 'short' })}`
        : `${fmt(from, { month: 'short', day: 'numeric' })}–${fmt(to, { day: 'numeric' })}`;
    else when = `${fmt(from, { month: 'short', day: 'numeric' })} – ${fmt(to, { month: 'short', day: 'numeric' })}`;
    return `${region ? CITY[region] : fallback}, ${when}`.slice(0, 80);
}

export type Placement =
    | { booking: BookingLike; action: 'join'; tripId: string; extend?: { starts_on: string; ends_on: string } }
    | { booking: BookingLike; action: 'new'; trip: Omit<Trip, 'id' | 'name'> }
    | { booking: BookingLike; action: 'ask'; tripIds: string[] };

/**
 * Where each reservation not yet in a trip belongs. It joins a trip in the same
 * city whose dates it touches (a day either side counts: the flight lands the
 * evening before). With no such trip it starts one; with two it asks, since
 * guessing wrong is worse than asking (TripIt's lesson). Cancelled reservations
 * and ones without dates are left alone. Trips made earlier in the same pass
 * are reused, so a hotel and its flights end up together.
 */
export function placeBookings(trips: Trip[], bookings: BookingLike[], linked: Set<string>): Placement[] {
    const pool = trips.map((t) => ({ ...t }));
    const out: Placement[] = [];
    let made = 0;
    const loose = bookings
        .filter((b) => !linked.has(b.id) && !cancelled(b) && bookingSpan(b))
        .sort((a, b) => bookingSpan(a)!.from.localeCompare(bookingSpan(b)!.from));
    for (const b of loose) {
        const span = bookingSpan(b)!;
        const region = bookingRegion(b);
        const fits = pool.filter((t) =>
            (!region || !t.region || t.region === region)
            && span.from <= addDays(t.ends_on, 1) && span.to >= addDays(t.starts_on, -1));
        if (fits.length > 1) { out.push({ booking: b, action: 'ask', tripIds: fits.map((t) => t.id) }); continue; }
        if (fits.length === 1) {
            const t = fits[0];
            const starts_on = span.from < t.starts_on ? span.from : t.starts_on;
            const ends_on = span.to > t.ends_on ? span.to : t.ends_on;
            const grows = starts_on !== t.starts_on || ends_on !== t.ends_on;
            if (grows && daysBetween(starts_on, ends_on) > 60) { out.push({ booking: b, action: 'ask', tripIds: [t.id] }); continue; }
            Object.assign(t, { starts_on, ends_on });
            out.push({ booking: b, action: 'join', tripId: t.id, ...(grows ? { extend: { starts_on, ends_on } } : {}) });
            continue;
        }
        const trip = { region, starts_on: span.from, ends_on: span.to };
        const id = `new-${made++}`;
        pool.push({ id, name: '', ...trip });
        out.push({ booking: b, action: 'new', trip });
    }
    return out;
}

/** One line on the timeline. */
export interface Entry {
    key: string;
    day: string;
    time: string | null;
    kind: ItemKind;
    /** check-in, check-out, a night in between, or a flight leg; null for a typed-in item. */
    phase: 'in' | 'out' | 'stay' | 'leg' | null;
    title: string;
    place: string;
    confirmation: string;
    notes: string;
    source: TripItem['source'];
    cancelled: boolean;
    test: boolean;
    item: TripItem;
    booking?: BookingLike;
    /** A flight leg's airports and times, for the checks. */
    leg?: TripLeg;
}

const hhmm = (v: string | null | undefined) => (v && /\d{2}:\d{2}/.test(v) ? v.match(/\d{2}:\d{2}/)![0] : null);

/** The entries of one item: a stay becomes check-in, the nights and check-out; a flight one line a leg. */
export function entriesOf(item: TripItem, booking?: BookingLike): Entry[] {
    const base = {
        kind: item.kind, source: item.source, item, booking,
        cancelled: booking ? cancelled(booking) : false, test: booking?.is_test ?? false,
        confirmation: booking?.reference ?? item.confirmation, notes: item.notes,
    };
    if (booking?.kind === 'flight' && booking.details.legs?.length) {
        return booking.details.legs.map((l, i) => ({
            ...base, key: `${item.id}:leg${i}`, day: l.depart.slice(0, 10), time: hhmm(l.depart.slice(11)), phase: 'leg' as const, leg: l,
            title: `${l.from} → ${l.to}`, place: [l.airline, l.flight].filter(Boolean).join(' '),
        }));
    }
    if (!item.on_day) return [];
    // A typed-in flight written as "DEN → SAN" with a departure and arrival time counts as a leg,
    // so the checks see it too (the AI planner writes flights this way).
    const typed = !booking && item.kind === 'flight' ? /^([A-Z]{3}) → ([A-Z]{3})$/.exec(item.title.trim()) : null;
    const dep = hhmm(item.at_time), arr = hhmm(item.until_time);
    if (typed && dep && arr) {
        const leg: TripLeg = { from: typed[1], to: typed[2], depart: `${item.on_day}T${dep}`, arrive: `${item.until_day ?? item.on_day}T${arr}`, airline: '', flight: '' };
        return [{ ...base, key: item.id, day: item.on_day, time: dep, phase: null, leg, title: item.title.trim(), place: item.place }];
    }
    const stay = booking?.kind === 'hotel'
        ? { from: booking.details.checkin?.slice(0, 10), to: booking.details.checkout?.slice(0, 10), title: booking.details.title, place: booking.details.address ?? '' }
        : item.kind === 'hotel' && item.until_day
            ? { from: item.on_day as string, to: item.until_day, title: item.title, place: item.place }
            : null;
    if (stay?.from && stay.to && stay.to > stay.from) {
        const nights = daysBetween(stay.from, stay.to);
        const middle = Array.from({ length: Math.max(0, nights - 1) }, (_, i) => addDays(stay.from!, i + 1));
        return [
            { ...base, key: `${item.id}:in`, day: stay.from, time: booking ? null : hhmm(item.at_time), phase: 'in' as const, title: stay.title, place: stay.place },
            ...middle.map((day) => ({ ...base, key: `${item.id}:${day}`, day, time: null, phase: 'stay' as const, title: stay.title, place: stay.place })),
            { ...base, key: `${item.id}:out`, day: stay.to, time: booking ? null : hhmm(item.until_time), phase: 'out' as const, title: stay.title, place: stay.place },
        ];
    }
    return [{
        ...base, key: item.id, day: item.on_day as string, time: hhmm(item.at_time), phase: null,
        title: item.title || booking?.details.title || '', place: item.place || booking?.details.address || '',
    }];
}

// Within a day: check-out first, then by time, untimed things after timed ones, and the night's stay last.
const order = (e: Entry) => (e.phase === 'out' ? 0 : e.phase === 'stay' ? 3 : e.phase === 'in' ? 2 : 1);

export interface Timeline {
    days: { day: string; entries: Entry[] }[];
    /** Items whose day falls outside the trip's dates. */
    outside: Entry[];
    /** Requested visits still waiting for a date. */
    undated: TripItem[];
}

export function timeline(trip: Trip, items: TripItem[], bookings: Map<string, BookingLike>): Timeline {
    const all = items.flatMap((it) => entriesOf(it, it.booking_id ? bookings.get(it.booking_id) : undefined));
    const days = tripDays(trip).map((day) => ({
        day,
        entries: all.filter((e) => e.day === day).sort((a, b) =>
            order(a) - order(b) || (a.time ?? '99').localeCompare(b.time ?? '99') || a.title.localeCompare(b.title)),
    }));
    // A night of a stay outside the trip is noise; its check-in or check-out is what matters.
    const outside = all.filter((e) => (e.day < trip.starts_on || e.day > trip.ends_on) && e.phase !== 'stay');
    return { days, outside, undated: items.filter((i) => !i.on_day) };
}

/** The next thing to do: the first entry from now on that isn't cancelled or a night's stay. */
export function nextUp(t: Timeline, now: Date): Entry | null {
    const today = now.toISOString().slice(0, 10);
    const clock = now.toISOString().slice(11, 16);
    for (const { day, entries } of t.days) {
        if (day < today) continue;
        const e = entries.find((x) => !x.cancelled && x.phase !== 'stay' && (day > today || !x.time || x.time >= clock));
        if (e) return e;
    }
    return null;
}

/** Trips coming up first (soonest first), then past ones (latest first). */
export function sortTrips<T extends Trip>(trips: T[], today: string): { upcoming: T[]; past: T[] } {
    return {
        upcoming: trips.filter((t) => t.ends_on >= today).sort((a, b) => a.starts_on.localeCompare(b.starts_on)),
        past: trips.filter((t) => t.ends_on < today).sort((a, b) => b.starts_on.localeCompare(a.starts_on)),
    };
}

/* ─── T2: checks ─────────────────────────────────────────────────────── */

/** Our airports. A US-side one means crossing the border, which takes time. */
const REGION_AIRPORTS = new Set(Object.keys(AIRPORTS));
const MX_AIRPORTS = new Set(['TIJ', 'CJS']);

export type Check =
    | { id: 'lateArrival'; visit: Entry; leg: Entry }
    | { id: 'leavesEarly'; visit: Entry; leg: Entry }
    | { id: 'cancelled'; entry: Entry }
    | { id: 'noHotel'; from: string; to: string }
    | { id: 'nights'; from: string; to: string; count: number }
    | { id: 'noReturn'; leg: Entry };

const at = (day: string, time: string | null, fallback: string) => Date.parse(`${day}T${time ?? fallback}:00Z`);
const MIN = 60000;

/**
 * Where the pieces of a trip no longer fit, most serious first. Gentle: each
 * is a suggestion with a fix, never a block. The minutes are rough on purpose:
 * from TIJ or CJS to a clinic is about an hour; from SAN or ELP the border adds
 * more (docs/roadmap/trip-itinerary.md).
 */
export function tripChecks(trip: Trip, t: Timeline): Check[] {
    const all = t.days.flatMap((d) => d.entries).concat(t.outside);
    const live = all.filter((e) => !e.cancelled);
    const out: Check[] = [];
    const legs = live.filter((e) => e.leg).sort((a, b) => a.leg!.depart.localeCompare(b.leg!.depart));
    const inbound = legs.find((e) => REGION_AIRPORTS.has(e.leg!.to));
    const home = inbound ? legs.find((e) => REGION_AIRPORTS.has(e.leg!.from) && e.leg!.depart > inbound.leg!.arrive) : undefined;
    const visits = live.filter((e) => e.kind === 'visit' && e.phase === null);
    for (const v of visits) {
        if (inbound) {
            const need = (MX_AIRPORTS.has(inbound.leg!.to) ? 60 : 150) * MIN;
            const lands = Date.parse(`${inbound.leg!.arrive.slice(0, 16)}:00Z`);
            if (lands + need > at(v.day, v.time, '23:59')) out.push({ id: 'lateArrival', visit: v, leg: inbound });
        }
        if (home) {
            const leaves = Date.parse(`${home.leg!.depart.slice(0, 16)}:00Z`);
            const need = (MX_AIRPORTS.has(home.leg!.from) ? 60 : 150) * MIN;
            // A timed visit takes about two hours; an untimed one could be any time that day.
            const done = v.time ? at(v.day, v.time, '00:00') + 120 * MIN : at(v.day, null, '00:00') + 24 * 60 * MIN;
            if (leaves - need < done) out.push({ id: 'leavesEarly', visit: v, leg: home });
        }
    }
    const seen = new Set<string>();
    for (const e of all) {
        if (!e.cancelled || e.phase === 'stay' || seen.has(e.item.id)) continue;
        seen.add(e.item.id);
        out.push({ id: 'cancelled', entry: e });
    }
    const nights = tripDays(trip).slice(0, -1);
    if (nights.length) {
        const hotels = live.filter((e) => e.kind === 'hotel' && (e.phase === 'in' || e.phase === 'stay'));
        if (!hotels.length) out.push({ id: 'noHotel', from: trip.starts_on, to: trip.ends_on });
        else {
            const covered = new Set(hotels.map((e) => e.day));
            const open = nights.filter((n) => !covered.has(n));
            if (open.length) {
                let end = 0;
                while (end + 1 < open.length && daysBetween(open[end], open[end + 1]) === 1) end++;
                out.push({ id: 'nights', from: open[0], to: addDays(open[end], 1), count: open.length });
            }
        }
    }
    // A flight home typed in without times (a plan's placeholder) still counts as one.
    const laterFlight = inbound && live.some((e) => e.kind === 'flight' && e.item.id !== inbound.item.id && e.day >= inbound.leg!.arrive.slice(0, 10));
    if (inbound && !home && !laterFlight) out.push({ id: 'noReturn', leg: inbound });
    return out;
}

/** A stable name for a check, so the traveller can dismiss it and it stays dismissed until it changes. */
export function checkKey(c: Check): string {
    switch (c.id) {
        case 'lateArrival': case 'leavesEarly': return `${c.id}:${c.visit.key}:${c.leg.key}:${c.visit.day}${c.visit.time ?? ''}`;
        case 'cancelled': return `cancelled:${c.entry.item.id}`;
        case 'noHotel': case 'nights': return `${c.id}:${c.from}:${c.to}`;
        case 'noReturn': return `noReturn:${c.leg.key}`;
    }
}
