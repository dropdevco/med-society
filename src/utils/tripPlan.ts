/**
 * AI trip planner (docs/roadmap/ai-trip-planner.md): the rules, with no browser
 * or database imports, so scripts/trips-selftest.ts can run them.
 *
 * A proposal is a list of changes to a trip ("ops"). The AI (ours, or another
 * one through MCP) only proposes; the traveller accepts some or all of them,
 * and migration 0066's apply_trip_proposal writes them. Nothing is booked.
 *
 * Whatever a model returns goes through validateProposal before anyone sees
 * it: hotels, things to do and the doctor come only from the facts we gave
 * it, by id, so a model can't invent an address, a hotel or a doctor. Booked,
 * requested and clinic-confirmed items are never changed or removed.
 *
 * A copy of this file's logic is in api/agent.ts (it cannot import from src/);
 * scripts/agent-selftest.ts checks the two give the same answers.
 */
import { addDays, daysBetween, timeline, tripChecks, tripName, type Check, type ItemKind, type RegionId, type Trip, type TripItem } from './itinerary';

export const PLAN_KINDS: ItemKind[] = ['visit', 'hotel', 'flight', 'crossing', 'ride', 'activity', 'meal', 'note'];
/** At most this many changes in one proposal. */
export const MAX_OPS = 40;

export interface PlanHotel { id: string; name: string; address: string; lat: number | null; lng: number | null; side: 'mx' | 'us'; price_band: number | null; rating: number | null }
export interface PlanActivity { id: string; kind: 'activity' | 'meal'; name: string; place: string; family: boolean }
export interface PlanVisit {
    provider_id: string; name: string; specialty: string[]; address: string; lat: number | null; lng: number | null;
    /** Which side of the border the clinic is on (some listings are in San Diego or El Paso). Unknown counts as Mexico. */
    country?: 'US' | 'MX';
}

/** Everything a plan may use. Built by the server from public data only. */
export interface PlanFacts {
    region: RegionId;
    city: string;
    usCity: string;
    visit: PlanVisit | null;
    hotels: PlanHotel[];
    activities: PlanActivity[];
    /** Our airports for the region, US side first. */
    airports: { code: string; name: string; side: 'us' | 'mx' }[];
    crossings: string[];
}

/** What the traveller (or the calling AI) asked for, in plain fields. */
export interface PlanAsk {
    region: RegionId;
    provider_id?: string | null;
    visit_day?: string | null;
    visit_time?: string | null;
    nights?: number | null;
    /** Home airport code (DEN) or city ("Denver"). */
    from?: string | null;
    travellers?: number | null;
    stay_side?: 'mx' | 'us' | null;
}

export interface PlanItem {
    kind: ItemKind;
    on_day: string;
    at_time: string | null;
    until_day: string | null;
    until_time: string | null;
    title: string;
    place: string;
    notes: string;
    provider_id: string | null;
}
export type PlanOp =
    | { op: 'add'; item: PlanItem; why: string; ref?: string }
    | { op: 'update'; item_id: string; patch: Partial<Omit<PlanItem, 'kind' | 'provider_id'>>; why: string }
    | { op: 'remove'; item_id: string; why: string }
    | { op: 'dates'; starts_on: string; ends_on: string; why: string };

export interface Proposal {
    summary: string;
    /** For a proposal that starts a new trip. */
    new_trip: { name: string; region: RegionId; starts_on: string; ends_on: string } | null;
    ops: PlanOp[];
    /** What was thrown out of the model's answer, and why (for the log, never shown as fact). */
    dropped: { index: number; reason: string }[];
}

/* ─── small helpers ─── */

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (v: unknown): v is string => typeof v === 'string' && DAY_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const timeOf = (v: unknown): string | null => {
    if (typeof v !== 'string') return null;
    const m = /^([01]\d|2[0-3]):([0-5]\d)/.exec(v.trim());
    return m ? `${m[1]}:${m[2]}` : null;
};
/** Plain text from a model or a person: no control characters, no markup, clamped. */
export function plainText(v: unknown, max: number): string {
    let s = typeof v === 'string' ? v : '';
    // eslint-disable-next-line no-control-regex
    s = s.replace(/[\u0000-\u001F\u007F<>]/g, ' ').replace(/\s+/g, ' ').trim();
    return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
}
const iata = (v: unknown) => (typeof v === 'string' && /^[A-Za-z]{3}$/.test(v.trim()) ? v.trim().toUpperCase() : null);

/** Straight-line distance in km. */
export function km(a: { lat: number | null; lng: number | null }, b: { lat: number | null; lng: number | null }): number | null {
    if (a.lat == null || a.lng == null || b.lat == null || b.lng == null) return null;
    const r = (d: number) => (d * Math.PI) / 180;
    const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
    return Math.round(12742 * Math.asin(Math.sqrt(h)) * 10) / 10;
}

/** Hotels on one side, nearest the clinic first (best rated first when there is no clinic). */
export function nearestHotels(facts: PlanFacts, side: 'mx' | 'us'): (PlanHotel & { km: number | null })[] {
    return facts.hotels.filter((h) => h.side === side)
        .map((h) => ({ ...h, km: facts.visit ? km(facts.visit, h) : null }))
        .sort((a, b) => (a.km ?? 999) - (b.km ?? 999) || (b.rating ?? 0) - (a.rating ?? 0) || a.name.localeCompare(b.name));
}

/** The days a proposal may use: the trip's dates with three either side, or around the visit for a new trip. */
export function planWindow(trip: Pick<Trip, 'starts_on' | 'ends_on'> | null, ask: Pick<PlanAsk, 'visit_day'> | null, today: string): { from: string; to: string } {
    if (trip) return { from: addDays(trip.starts_on, -3), to: addDays(trip.ends_on, 3) };
    const anchor = ask?.visit_day && isDay(ask.visit_day) ? ask.visit_day : null;
    return anchor ? { from: addDays(anchor, -5), to: addDays(anchor, 21) } : { from: today, to: addDays(today, 400) };
}

const blankItem = (kind: ItemKind, on_day: string): PlanItem => ({ kind, on_day, at_time: null, until_day: null, until_time: null, title: '', place: '', notes: '', provider_id: null });
const minus = (hhmm: string, min: number) => {
    const t = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5)) - min;
    const c = Math.max(0, t);
    return `${String(Math.floor(c / 60)).padStart(2, '0')}:${String(c % 60).padStart(2, '0')}`;
};

/* ─── the draft built by rules (no model) ─── */

/**
 * A sensible first plan from the facts alone: arrive the day before the visit,
 * stay the nights asked for at the hotel nearest the clinic, cross the border
 * when landing on the US side, a ride to the clinic, and a published thing to
 * do on a free afternoon. Flight times are left empty: we don't make them up.
 * Used for other AIs without an account, and as the fallback when the model fails.
 */
export function draftPlan(ask: PlanAsk, facts: PlanFacts, today: string, lang: string, fallbackName = 'Trip'): Proposal {
    const visitDay = ask.visit_day && isDay(ask.visit_day) && ask.visit_day >= today ? ask.visit_day : addDays(today, 14);
    const nights = Math.max(0, Math.min(14, Math.trunc(Number(ask.nights ?? 2)) || 0));
    const arrive = nights > 0 ? addDays(visitDay, -1) : visitDay;
    const leave = addDays(arrive, nights);
    const time = timeOf(ask.visit_time);
    // A clinic on the US side: stay on the US side too, unless asked otherwise, and no crossing for the visit.
    const clinicUs = facts.visit?.country === 'US';
    const side = ask.stay_side === 'us' || (clinicUs && ask.stay_side !== 'mx') ? 'us' : 'mx';
    const airport = facts.airports.find((a) => a.side === 'us') ?? facts.airports[0];
    const crossing = facts.crossings[0];
    const home = iata(ask.from);
    const family = (ask.travellers ?? 1) > 1;
    const ops: PlanOp[] = [];
    const add = (item: PlanItem, why: string, ref?: string) => ops.push({ op: 'add', item, why, ...(ref ? { ref } : {}) });

    if (airport) {
        add({ ...blankItem('flight', arrive), title: home ? `${home} → ${airport.code}` : (lang === 'es' ? `Vuelo a ${airport.code}` : `Flight to ${airport.code}`), place: airport.name },
            lang === 'es' ? `Llega a ${airport.name}. Elige tu vuelo en la pestaña Vuelos.` : `Land at ${airport.name}. Pick your flight in the Flights tab.`);
    }
    if (airport?.side === 'us' && crossing && side === 'mx') {
        add({ ...blankItem('crossing', arrive), title: crossing, place: crossing },
            lang === 'es' ? 'Revisa los tiempos de espera en vivo antes de salir.' : 'Check the live border wait times before you leave.');
    }
    const hotel = nights > 0 ? nearestHotels(facts, side)[0] : undefined;
    if (hotel) {
        add({ ...blankItem('hotel', arrive), until_day: leave, title: hotel.name, place: hotel.address },
            hotel.km == null ? '' : hotel.km < 1 ? (lang === 'es' ? 'A menos de 1 km de la clínica.' : 'Under 1 km from the clinic.') : (lang === 'es' ? `A ${hotel.km} km de la clínica en línea recta.` : `${hotel.km} km from the clinic in a straight line.`), `hotel:${hotel.id}`);
    }
    if (facts.visit) {
        if (side === 'us' && !clinicUs && airport?.side === 'us' && crossing) {
            add({ ...blankItem('crossing', visitDay), at_time: time ? minus(time, 120) : null, title: crossing, place: crossing },
                lang === 'es' ? 'Cruza con tiempo: la espera cambia cada hora.' : 'Leave plenty of time: waits change by the hour.');
        }
        add({ ...blankItem('ride', visitDay), at_time: time ? minus(time, 45) : null, title: lang === 'es' ? `Traslado a ${facts.visit.name}` : `Ride to ${facts.visit.name}`, place: facts.visit.address },
            lang === 'es' ? 'Pide a tu clínica u hotel que coordine el auto.' : 'Ask your clinic or hotel to arrange the car.');
        add({ ...blankItem('visit', visitDay), at_time: time, title: facts.visit.name, place: facts.visit.address, provider_id: facts.visit.provider_id },
            lang === 'es' ? 'Solicitada: el equipo te confirma la fecha con la clínica.' : 'Requested: our team confirms the date with the clinic.', `provider:${facts.visit.provider_id}`);
    }
    const free = nights > 0 ? (leave !== visitDay ? leave : arrive) : null;
    const meal = facts.activities.find((a) => a.kind === 'meal');
    if (meal && nights > 0) add({ ...blankItem('meal', arrive), at_time: '19:00', title: meal.name, place: meal.place }, '', `activity:${meal.id}`);
    const fun = facts.activities.filter((a) => a.kind === 'activity' && (!family || a.family)).slice(0, nights > 1 ? 2 : 1);
    if (free) for (const a of fun) add({ ...blankItem('activity', free), title: a.name, place: a.place }, lang === 'es' ? 'Algo tranquilo, sin prisa.' : 'Something gentle, no rush.', `activity:${a.id}`);
    if (airport && airport.side === 'us' && crossing && side === 'mx' && nights > 0) {
        add({ ...blankItem('crossing', leave), title: crossing, place: crossing },
            lang === 'es' ? 'De regreso a EE. UU.: lleva tu pasaporte.' : 'Back to the US: have your passport ready.');
    }
    if (airport) {
        add({ ...blankItem('flight', leave), title: home ? `${airport.code} → ${home}` : (lang === 'es' ? `Vuelo desde ${airport.code}` : `Flight from ${airport.code}`), place: airport.name },
            lang === 'es' ? 'Vuelo de regreso.' : 'Flight home.');
    }
    const starts_on = arrive, ends_on = leave;
    return {
        summary: lang === 'es'
            ? `${nights} ${nights === 1 ? 'noche' : 'noches'} en ${side === 'us' ? facts.usCity : facts.city}${facts.visit ? `, con tu visita a ${facts.visit.name}` : ''}.`
            : `${nights} ${nights === 1 ? 'night' : 'nights'} in ${side === 'us' ? facts.usCity : facts.city}${facts.visit ? `, around your visit to ${facts.visit.name}` : ''}.`,
        new_trip: { name: tripName(facts.region, starts_on, ends_on, lang, fallbackName), region: facts.region, starts_on, ends_on },
        ops,
        dropped: [],
    };
}

/* ─── checking what a model (or another AI) proposed ─── */

export interface ValidateContext {
    facts: PlanFacts;
    /** The trip being changed, or null for a new one. */
    trip: Trip | null;
    items: TripItem[];
    /** Whether the person may change the trip's dates (only the owner can). */
    owner: boolean;
    today: string;
    lang: string;
    ask?: PlanAsk | null;
    fallbackName?: string;
}

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === 'object' && !Array.isArray(v) ? v as Raw : {});

/**
 * Turns whatever came back into a proposal we stand behind. Every rule is a
 * filter: a change that breaks one is dropped (with the reason), never repaired
 * into something the model didn't say. Names and addresses of hotels, things
 * to do and the doctor are copied from the facts by id.
 */
export function validateProposal(raw: unknown, ctx: ValidateContext): Proposal {
    const r = obj(raw);
    const { facts, trip } = ctx;
    const win = planWindow(trip, ctx.ask ?? null, ctx.today);
    const inWin = (d: string) => d >= win.from && d <= win.to;
    const dropped: Proposal['dropped'] = [];
    const ops: PlanOp[] = [];
    const editable = new Map(ctx.items.filter((i) => i.source === 'manual').map((i) => [i.id, i]));
    const hasVisit = ctx.items.some((i) => i.kind === 'visit');
    const hotels = new Map(facts.hotels.map((h) => [h.id, h]));
    const acts = new Map(facts.activities.map((a) => [a.id, a]));
    const codes = new Set(facts.airports.map((a) => a.code));
    const touched = new Set<string>();
    let visits = 0;

    const list = Array.isArray(r.ops) ? r.ops : [];
    list.slice(0, MAX_OPS * 2).forEach((rawOp, index) => {
        if (ops.length >= MAX_OPS) { dropped.push({ index, reason: 'too many changes' }); return; }
        const o = obj(rawOp);
        const why = plainText(o.why, 300);
        const drop = (reason: string) => dropped.push({ index, reason });
        switch (o.op) {
            case 'add': {
                const kind = o.kind as ItemKind;
                if (!PLAN_KINDS.includes(kind)) return drop('unknown kind');
                const day = o.day ?? o.on_day;
                if (!isDay(day) || !inWin(day)) return drop('day outside the trip');
                const item: PlanItem = { ...blankItem(kind, day), at_time: timeOf(o.time ?? o.at_time), notes: why };
                const ref = typeof o.ref === 'string' ? o.ref : '';
                if (kind === 'hotel') {
                    const h = hotels.get(ref.replace(/^hotel:/, ''));
                    if (!h) return drop('hotel not from our list');
                    const until = o.until_day;
                    if (!isDay(until) || until <= day || !inWin(until)) return drop('hotel needs a check-out day after check-in');
                    Object.assign(item, { title: h.name.slice(0, 120), place: h.address.slice(0, 200), until_day: until, until_time: timeOf(o.until_time) });
                    ops.push({ op: 'add', item, why, ref: `hotel:${h.id}` });
                    return;
                }
                if (kind === 'visit') {
                    if (hasVisit) return drop('the trip already has a visit');
                    if (!facts.visit || ref.replace(/^provider:/, '') !== facts.visit.provider_id) return drop('visit not with the doctor asked about');
                    if (++visits > 1) return drop('one visit at a time');
                    Object.assign(item, { title: facts.visit.name.slice(0, 120), place: facts.visit.address.slice(0, 200), provider_id: facts.visit.provider_id });
                    ops.push({ op: 'add', item, why, ref: `provider:${facts.visit.provider_id}` });
                    return;
                }
                if ((kind === 'activity' || kind === 'meal') && ref) {
                    const a = acts.get(ref.replace(/^activity:/, ''));
                    if (!a) return drop('activity not from our list');
                    Object.assign(item, { kind: a.kind, title: a.name.slice(0, 120), place: a.place.slice(0, 200) });
                    ops.push({ op: 'add', item, why, ref: `activity:${a.id}` });
                    return;
                }
                if (kind === 'flight') {
                    const f = obj(o.flight);
                    const from = iata(f.from), to = iata(f.to);
                    if (!from || !to) {
                        // A placeholder ("Flight to SAN"): fine when it names one of our airports, with no times.
                        const title = plainText(o.title, 80);
                        const code = [...codes].find((c) => new RegExp(`\\b${c}\\b`).test(title));
                        if (!code) return drop('flight must start or end at one of our airports');
                        Object.assign(item, { title, at_time: null, place: (facts.airports.find((a) => a.code === code)?.name ?? '').slice(0, 200) });
                        ops.push({ op: 'add', item, why });
                        return;
                    }
                    if (from === to || (!codes.has(from) && !codes.has(to))) return drop('flight must start or end at one of our airports');
                    const arriveDay = isDay(f.arrive_day) ? f.arrive_day : day;
                    if (!inWin(arriveDay) || arriveDay < day) return drop('flight lands before it leaves');
                    Object.assign(item, { title: `${from} → ${to}`, at_time: timeOf(f.depart_time ?? o.time), until_day: arriveDay === day ? null : arriveDay, until_time: timeOf(f.arrive_time),
                        place: (facts.airports.find((a) => a.code === (codes.has(to) ? to : from))?.name ?? '').slice(0, 200) });
                    ops.push({ op: 'add', item, why });
                    return;
                }
                if (kind === 'crossing') {
                    const name = facts.crossings.find((c) => plainText(o.title, 120).toLowerCase().includes(c.toLowerCase()) || plainText(o.place, 200).toLowerCase().includes(c.toLowerCase()));
                    if (!name) return drop('crossing not one of the region\'s');
                    Object.assign(item, { title: name, place: name });
                    ops.push({ op: 'add', item, why });
                    return;
                }
                // ride, note, and a plain meal or activity with no list entry: the model's words, kept short and with no address.
                const title = plainText(o.title, 80);
                if (!title) return drop('no title');
                Object.assign(item, { title, place: kind === 'ride' && facts.visit && /clinic|cl[ií]nica|doctor|visit|cita/i.test(String(o.place ?? '')) ? facts.visit.address.slice(0, 200) : '' });
                ops.push({ op: 'add', item, why });
                return;
            }
            case 'update': {
                const id = typeof o.item_id === 'string' ? o.item_id : '';
                const cur = editable.get(id);
                if (!cur) return drop('only items you typed in can change');
                if (touched.has(id)) return drop('changed twice');
                const p = obj(o.patch ?? o);
                const patch: Partial<PlanItem> = {};
                const day = p.day ?? p.on_day;
                if (day !== undefined) { if (!isDay(day) || !inWin(day)) return drop('day outside the trip'); patch.on_day = day; }
                if (p.time !== undefined || p.at_time !== undefined) patch.at_time = timeOf(p.time ?? p.at_time);
                if (p.until_day !== undefined) {
                    if (p.until_day !== null && (!isDay(p.until_day) || p.until_day < (patch.on_day ?? cur.on_day ?? '') || !inWin(p.until_day))) return drop('bad end day');
                    patch.until_day = (p.until_day as string | null) ?? null;
                }
                if (p.until_time !== undefined) patch.until_time = timeOf(p.until_time);
                // A typed-in hotel, visit or listed activity keeps its name and place: those came from our lists or the traveller.
                if (cur.kind !== 'hotel' && cur.kind !== 'visit' && p.title !== undefined) { const t = plainText(p.title, 80); if (t) patch.title = t; }
                if (why) patch.notes = why;
                if (!Object.keys(patch).length) return drop('nothing to change');
                touched.add(id);
                ops.push({ op: 'update', item_id: id, patch, why });
                return;
            }
            case 'remove': {
                const id = typeof o.item_id === 'string' ? o.item_id : '';
                if (!editable.has(id)) return drop('only items you typed in can be removed');
                if (touched.has(id)) return drop('changed twice');
                touched.add(id);
                ops.push({ op: 'remove', item_id: id, why });
                return;
            }
            case 'dates': {
                if (!trip || !ctx.owner) return drop('only the owner can change the dates');
                const s = o.starts_on, e = o.ends_on;
                if (!isDay(s) || !isDay(e) || e < s || daysBetween(s, e) > 60 || !inWin(s) || !inWin(e)) return drop('bad dates');
                if (ops.some((x) => x.op === 'dates')) return drop('dates twice');
                ops.push({ op: 'dates', starts_on: s, ends_on: e, why });
                return;
            }
            default: drop('unknown change');
        }
    });

    let new_trip: Proposal['new_trip'] = null;
    if (!trip) {
        const days = ops.flatMap((x) => (x.op === 'add' ? [x.item.on_day, x.item.until_day ?? x.item.on_day] : []));
        const t = obj(r.trip);
        let s = isDay(t.starts_on) && inWin(t.starts_on) ? t.starts_on : days.sort()[0];
        let e = isDay(t.ends_on) && inWin(t.ends_on) ? t.ends_on : days.sort().at(-1);
        if (s && e) {
            if (days.length) { s = [s, ...days].sort()[0]; e = [e, ...days].sort().at(-1)!; }
            if (e >= s && daysBetween(s, e) <= 60) new_trip = { name: tripName(facts.region, s, e, ctx.lang, ctx.fallbackName ?? 'Trip'), region: facts.region, starts_on: s, ends_on: e };
        }
        if (!new_trip) return { summary: '', new_trip: null, ops: [], dropped: [...dropped, { index: -1, reason: 'no dates for the new trip' }] };
    }
    return { summary: plainText(r.summary, 600), new_trip, ops, dropped };
}

/* ─── seeing the result before accepting ─── */

/** The trip as it would be with the chosen changes (all when `chosen` is omitted). Ids of new items are "new-0", "new-1"… */
export function previewTrip(trip: Trip | null, items: TripItem[], proposal: Proposal, chosen?: number[]): { trip: Trip; items: TripItem[] } | null {
    const pick = (i: number) => !chosen || chosen.includes(i);
    let t: Trip | null = trip ? { ...trip } : proposal.new_trip ? { id: 'new', ...proposal.new_trip } : null;
    if (!t) return null;
    let out = items.map((i) => ({ ...i }));
    proposal.ops.forEach((op, i) => {
        if (!pick(i)) return;
        if (op.op === 'add') out.push({ id: `new-${i}`, trip_id: t!.id, source: 'manual', booking_id: null, inquiry_id: null, confirmation: '', ...op.item });
        else if (op.op === 'update') out = out.map((x) => (x.id === op.item_id ? { ...x, ...op.patch } : x));
        else if (op.op === 'remove') out = out.filter((x) => x.id !== op.item_id);
        else if (op.op === 'dates') t = { ...t!, starts_on: op.starts_on, ends_on: op.ends_on };
    });
    return { trip: t, items: out };
}

/** The trip checks (utils/itinerary.ts) on the trip as it would be. */
export function proposalChecks(trip: Trip | null, items: TripItem[], proposal: Proposal, chosen?: number[]): Check[] {
    const p = previewTrip(trip, items, proposal, chosen);
    return p ? tripChecks(p.trip, timeline(p.trip, p.items, new Map())) : [];
}

/** A check as plain words for another AI (MCP), in English. */
export function checkText(c: Check): string {
    switch (c.id) {
        case 'lateArrival': return `The flight ${c.leg.title} lands too close to the visit on ${c.visit.day}${c.visit.time ? ` at ${c.visit.time}` : ''}.`;
        case 'leavesEarly': return `The flight ${c.leg.title} leaves before the visit on ${c.visit.day} is likely done.`;
        case 'cancelled': return `${c.entry.title || c.entry.kind} was cancelled.`;
        case 'noHotel': return `No place to stay between ${c.from} and ${c.to}.`;
        case 'nights': return `${c.count} night(s) without a place to stay, from ${c.from}.`;
        case 'noReturn': return `A flight in (${c.leg.title}) but none home.`;
    }
}

/** What the model is told about the trip as it is: kind, day, time and title only (no notes, numbers or prices). */
export function tripForModel(trip: Trip | null, items: TripItem[]) {
    return {
        trip: trip ? { starts_on: trip.starts_on, ends_on: trip.ends_on, region: trip.region } : null,
        items: items.map((i) => ({
            item_id: i.id, kind: i.kind, day: i.on_day, time: i.at_time?.slice(0, 5) ?? null, until_day: i.until_day,
            title: i.source === 'booked' ? `(booked ${i.kind})` : plainText(i.title, 80),
            can_change: i.source === 'manual',
        })),
    };
}

/**
 * A proposal back in the shape a model answers in (the reverse of
 * validateProposal), so a rule-built draft goes through the same checks, and
 * so other AIs see the format they are asked to send.
 */
export function toRaw(p: Proposal): { summary: string; trip: { starts_on: string; ends_on: string } | null; ops: Record<string, unknown>[] } {
    return {
        summary: p.summary,
        trip: p.new_trip ? { starts_on: p.new_trip.starts_on, ends_on: p.new_trip.ends_on } : null,
        ops: p.ops.map((o) => {
            if (o.op === 'add') {
                const it = o.item;
                const f = it.kind === 'flight' ? /^([A-Z]{3}) → ([A-Z]{3})$/.exec(it.title) : null;
                return {
                    op: 'add', kind: it.kind, day: it.on_day, time: it.at_time, until_day: it.until_day, until_time: it.until_time,
                    title: it.title, place: it.place, why: o.why, ...(o.ref ? { ref: o.ref } : {}),
                    ...(f ? { flight: { from: f[1], to: f[2], depart_time: it.at_time, arrive_time: it.until_time, arrive_day: it.until_day } } : {}),
                };
            }
            if (o.op === 'update') return { op: 'update', item_id: o.item_id, patch: { ...o.patch, ...(o.patch.on_day ? { day: o.patch.on_day } : {}) }, why: o.why };
            if (o.op === 'remove') return { op: 'remove', item_id: o.item_id, why: o.why };
            return { op: 'dates', starts_on: o.starts_on, ends_on: o.ends_on, why: o.why };
        }),
    };
}

/** For an existing trip, the draft's additions that the trip doesn't have yet (no second visit, hotel or flight in). */
export function draftForTrip(draft: Proposal, items: TripItem[]): Proposal {
    const has = new Set(items.map((i) => i.kind));
    return { ...draft, new_trip: null, ops: draft.ops.filter((o) => o.op !== 'add' || !['visit', 'hotel', 'flight'].includes(o.item.kind) || !has.has(o.item.kind)) };
}
