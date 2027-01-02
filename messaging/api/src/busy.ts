// When a clinic's people are busy in Google Calendar (ADR 0026), as the open times need it, and
// connecting, choosing and disconnecting one: a doctor's own, or the clinic's. Google is never asked while a
// database transaction is open: the connection is read, let go of, and only then is Google asked.
//
// Google not answering never stops a patient from asking: the clinic confirms every request, and
// is told a calendar couldn't be checked. Busy times stay in this server's memory for two
// minutes at most, and are written nowhere.
import { createHash } from 'node:crypto';
import { audit } from './audit.js';
import type { RequestContext } from './context.js';
import { withContext, type Db, type Tx } from './db.js';
import { HttpError, invalid, unavailable } from './errors.js';
import { CalendarError, accountOf, readState, seal, sealedFor, startState, unseal, type CalendarName, type CalendarSource, type Holder, type Span } from './google-calendar.js';
import { addMonths, dayIn, type Taken, type TimeZone } from './slots.js';

/** Where busy times come from, and the key connections are sealed with. */
export interface Calendars { source: CalendarSource; key: Buffer }

/** `none`: nothing connected or matched. `unchecked`: at least one calendar couldn't be read just now. */
export interface Busy {
    state: 'none' | 'ok' | 'unchecked'; taken: Taken[];
    /** Whose calendar couldn't be read, so nothing is known about when they are busy. */
    unread: string[];
}
export const NO_CALENDAR: Busy = { state: 'none', taken: [], unread: [] };

interface Answer { at: number; spans: Promise<Map<string, Span[] | null> | null>; failed: boolean }
/** How old an answer may be: while choosing, when it is about to count, and after Google failed. */
const LOOKING_MS = 120_000;
const DECIDING_MS = 10_000;
const FAILED_MS = 20_000;
/** Per source, so separate servers (the self-tests) don't share answers. */
const answers = new WeakMap<CalendarSource, Map<string, Answer>>();

interface Link { personal: boolean; owner: string; token: string; connected_at: Date; broken: boolean; ref: string; google_id: string }
/** A clinic, its clock, and the doctors whose own calendars may be looked up there (`there`: appointment-routes.ts). `second`: its people are those of the second version (0008), and named by `refs` only. */
export interface BusyPlace { id: string; zone: TimeZone; there: readonly string[]; second?: boolean }
/** `refs` or `typeId`: whom it matters for (whoever does that type); nobody named: everyone. `deciding`: a request is about to be made, so an answer from a moment ago won't do. */
export interface BusyFor { refs?: readonly string[] | null; typeId?: string; deciding?: boolean }

/** How many connections Google is asked about at once, and until when a new one is still started: patients wait for this. */
const AT_ONCE = 20;
const START_WITHIN_MS = 4_000;

/** When a clinic's people are busy in the months those moments fall in, on its clock: in their own calendar, else in the one the clinic chose for them. */
export async function busyIn(app: { db: Db; calendars?: Calendars | null }, ctx: RequestContext, clinic: BusyPlace, moments: readonly number[], asked: BusyFor = {}): Promise<Busy> {
    if (!app.calendars || !moments.length) return NO_CALENDAR;
    const calendars = app.calendars;
    const { links, only } = await withContext(app.db, ctx, async (tx) => ({
        links: (await tx.query<Link>(`select personal, owner, token, connected_at, broken, ref, google_id from messaging.${clinic.second ? 'people_lookup' : 'calendar_lookup'}($1, $2::uuid[])`, [clinic.id, clinic.there])).rows,
        only: asked.refs ?? (asked.typeId ? (await tx.query<{ calendars: string[] }>('select calendars::text[] as calendars from messaging.booking_types where id = $1 and provider_id = $2', [asked.typeId, clinic.id])).rows[0]?.calendars ?? [] : null),
    }));
    const wanted = (l: Link) => !only || only.includes(l.ref);
    const connections = new Map<string, Link[]>();
    for (const l of links) {
        // A clinic's connection is one question whoever it is about, so its answer serves everybody.
        if (l.personal && !wanted(l)) continue;
        const key = `${l.personal}:${l.owner}`;
        connections.set(key, [...(connections.get(key) ?? []), l]);
    }
    const waiting = [...connections.values()].filter((all) => all.some(wanted));
    if (!waiting.length) return NO_CALENDAR;
    const months = [...new Set(moments.map((m) => dayIn(m, clinic.zone).slice(0, 7)))];
    const taken: Taken[] = [];
    const unread = new Set<string>();
    const until = Date.now() + START_WITHIN_MS;
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, waiting.length) }, async () => {
        for (let all = waiting.pop(); all; all = waiting.pop()) {
            const spans = Date.now() < until ? await spansOf(app.db, calendars, ctx, all, months, asked.deciding ?? false) : null;
            for (const l of all.filter(wanted)) {
                const its = spans?.get(l.google_id);
                if (!its) unread.add(l.ref);
                else taken.push(...its.map(([from, to]) => ({ ref: l.ref, at: from, minutes: (to - from) / 60_000 })));
            }
        }
    }));
    return { state: unread.size ? 'unchecked' : 'ok', taken, unread: [...unread] };
}

/** One connection's busy times in those months, by Google calendar; one that couldn't be read is left out. Null: none of them. */
async function spansOf(db: Db, { source, key }: Calendars, ctx: RequestContext, links: readonly Link[], months: readonly string[], deciding: boolean): Promise<Map<string, Span[]> | null> {
    const { personal, owner, token: sealed, connected_at: since, broken } = links[0]!;
    const holder: Holder = { own: personal, id: owner };
    if (broken) return null;
    const token = unseal(key, sealed, sealedFor(holder));
    if (!token) { await noteRefused(db, ctx, holder, since); return null; }

    const ids = [...new Set(links.map((l) => l.google_id))].sort();
    const mine = createHash('sha256').update(JSON.stringify([sealedFor(holder), sealed, ids])).digest('hex');
    const kept = answers.get(source) ?? new Map<string, Answer>();
    answers.set(source, kept);
    const read = await Promise.all(months.map((month) => {
        const at = `${mine}:${month}`;
        const hit = kept.get(at);
        if (hit && Date.now() - hit.at < (hit.failed ? FAILED_MS : deciding ? DECIDING_MS : LOOKING_MS)) return hit.spans;
        // Both cities are behind UTC, so their month ends inside the next one; a day more for a long appointment.
        const [from, to] = [Date.parse(`${month}-01T00:00:00Z`), Date.parse(`${addMonths(`${month}-01`, 1)}T00:00:00Z`) + 2 * 86_400_000];
        const answer: Answer = { at: Date.now(), failed: false, spans: Promise.resolve(null) };
        answer.spans = source.busy(token, ids, from, to).catch(async (err: unknown) => {
            answer.failed = true;
            await failed(db, ctx, holder, since, err);
            return null;
        });
        kept.set(at, answer);
        if (kept.size > 2_000) for (const [k, a] of kept) if (Date.now() - a.at > LOOKING_MS) kept.delete(k);
        return answer.spans;
    }));
    const out = new Map<string, Span[]>();
    for (const id of ids) {
        const each = read.map((spans) => spans?.get(id) ?? null);
        if (each.some((x) => !x)) continue;
        // Months overlap by two days: the same busy time once.
        out.set(id, [...new Map(each.flatMap((x) => x!).map((x) => [x.join(':'), x])).values()]);
    }
    return out;
}

/** Which of these calendars are busy during an appointment at each of those times. By time, then calendar. */
export function busyAt(busy: Busy, times: readonly string[], refs: readonly string[], minutes: number): Record<string, string[]> {
    return Object.fromEntries(times.map((t) => {
        const from = Date.parse(t);
        const then = new Set(busy.taken.filter((b) => b.at < from + minutes * 60_000 && b.at + b.minutes * 60_000 > from).map((b) => b.ref));
        return [t, refs.filter((r) => then.has(r))];
    }));
}

/** Google said no to the connection itself: whoever made it is asked to connect again. */
const noteRefused = (db: Db, ctx: RequestContext, holder: Holder, since: Date) =>
    withContext(db, ctx, (tx) => tx.query(`select messaging.${holder.own ? 'doctor_calendar_broken' : 'calendar_broken'}($1, $2)`, [holder.id, since])).then(() => undefined);
async function failed(db: Db, ctx: RequestContext, holder: Holder, since: Date, err: unknown): Promise<void> {
    console.error('[messaging]', err instanceof CalendarError ? err.message : 'Google Calendar: unreadable answer');
    if (err instanceof CalendarError && err.kind === 'refused') await noteRefused(db, ctx, holder, since).catch(() => undefined);
}

// ---------------------------------------------------------------- connecting

/** Reads something the database allows only to whoever may do this. */
type Allowed = (tx: Tx) => Promise<unknown>;
/** Who is asking, about whose connection. `there`: the doctors at the clinic now (a clinic's only). */
export interface Asker { db: Db; calendars: Calendars; ctx: RequestContext; requestId: string; holder: Holder; there: readonly string[]; allowed: Allowed }
type Status = 'off' | 'on' | 'away' | 'broken';

/** Its calendars, as Google lists them now, and how the connection stands. */
async function listed(a: Asker, sealed: string | null, since: Date): Promise<{ status: Status; calendars: CalendarName[] | null }> {
    const token = unseal(a.calendars.key, sealed ?? '', sealedFor(a.holder));
    if (!token) { await noteRefused(a.db, a.ctx, a.holder, since); return { status: 'broken', calendars: null }; }
    try { return { status: 'on', calendars: await a.calendars.source.calendars(token) }; } catch (err) {
        await failed(a.db, a.ctx, a.holder, since, err);
        return { status: err instanceof CalendarError && err.kind === 'refused' ? 'broken' : 'away', calendars: null };
    }
}

/** Where to send the browser. Nothing is kept until its owner has agreed and come back. */
export async function startConnecting(a: Asker) {
    await withContext(a.db, a.ctx, a.allowed);
    const { state, challenge } = startState(a.calendars.key, a.holder, a.ctx.userId);
    return { url: a.calendars.source.connectUrl(state, challenge, a.holder.own) };
}
/** Whose connection someone coming back from Google was making, if it was them who started. */
export function returning(calendars: Calendars, ctx: RequestContext, state: string) {
    const s = readState(calendars.key, state, ctx.userId);
    if (!s) throw new HttpError(409, 'google_start_over');
    return s;
}
/** A connection the database just let go of. `last`: its Google account has nothing else here. */
interface LetGo { token: string; last: boolean }
/** Tells Google we no longer need it, unless its account has another connection here: Google would end that one too. */
async function tellGoogle(a: Asker, was: LetGo | null): Promise<void> {
    const token = was?.last && unseal(a.calendars.key, was.token, sealedFor(a.holder));
    if (token) await a.calendars.source.forget(token);
}
/** What Google gave is kept in place of any connection before it; if that one was another Google account's, Google is told to forget it. */
export async function finishConnecting(a: Asker, code: string, verifier: string) {
    // Still theirs to connect, before the code is spent.
    await withContext(a.db, a.ctx, a.allowed);
    const { source, key } = a.calendars;
    let token: string;
    try { token = await source.connect(code, verifier); } catch (err) {
        if (!(err instanceof CalendarError)) throw err;
        if (err.kind === 'down') throw unavailable('Google Calendar', err.message);
        throw new HttpError(409, err.kind === 'permission' ? 'google_permission' : 'google_start_over');
    }
    const sealed = seal(key, token, sealedFor(a.holder));
    if (a.holder.own) {
        const names = await source.calendars(token).catch(() => null);
        const was = await withContext(a.db, a.ctx, async (tx) => {
            // What they had chosen still counts; the first time, their main calendar does without having to say so.
            const before = (await ownState(tx, a.holder.id))?.google_ids ?? [];
            const kept = names ? before.filter((id) => names.some((c) => c.id === id)) : before;
            const chosen = kept.length ? kept : (names ?? []).filter((c) => c.main).map((c) => c.id);
            const { was } = (await tx.query<{ was: LetGo | null }>('select messaging.doctor_calendar_connect($1, $2, $3::text[], $4) as was', [a.holder.id, sealed, chosen, accountOf(key, names)])).rows[0]!;
            await audit(tx, a.ctx, a.requestId, 'doctor.google_connect', { providerId: a.holder.id });
            return was;
        });
        await tellGoogle(a, was);
        return { listingId: a.holder.id, own: true };
    }
    const before = await withContext(a.db, a.ctx, (tx) => clinicState(tx, a.holder.id));
    let names: CalendarName[] | null = null;
    try { names = await source.calendars(token); } catch (err) {
        // In a colleague's place: what they chose stays only where this person sees that calendar too, so it has to be known.
        if (before && !before.mine) throw unavailable('Google Calendar', err instanceof CalendarError ? err.message : 'the list of calendars');
    }
    const was = await withContext(a.db, a.ctx, async (tx) => {
        const { was } = (await tx.query<{ was: LetGo | null }>('select messaging.calendar_connect($1, $2, $3::text[], $4) as was', [a.holder.id, sealed, (names ?? []).map((c) => c.id), accountOf(key, names)])).rows[0]!;
        await audit(tx, a.ctx, a.requestId, 'booking.google_connect', { providerId: a.holder.id });
        return was;
    });
    await tellGoogle(a, was);
    return { listingId: a.holder.id, own: false };
}
/** Our copy goes first, whatever Google says; then Google is told (tellGoogle()). */
export async function disconnect(a: Asker) {
    const { own, id } = a.holder;
    const was = await withContext(a.db, a.ctx, async (tx) => {
        await a.allowed(tx);
        const { was } = (await tx.query<{ was: LetGo | null }>(`select messaging.${own ? 'doctor_calendar_disconnect' : 'calendar_disconnect'}($1) as was`, [id])).rows[0]!;
        if (was) await audit(tx, a.ctx, a.requestId, own ? 'doctor.google_disconnect' : 'booking.google_disconnect', { providerId: id });
        return was;
    });
    await tellGoogle(a, was);
}
/** Turn "it changed meanwhile" into an answer. */
async function changing(work: () => Promise<{ rows: { changed: boolean }[] }>): Promise<boolean> {
    try { return (await work()).rows[0]!.changed; } catch (err) {
        const code = (err as { code?: unknown }).code;
        // 23514: more calendars than one person can choose.
        throw code === '55000' ? new HttpError(409, 'settings_changed') : code === '23514' ? invalid('googleId') : err;
    }
}
/** Only a calendar that Google lists for this connection can be chosen. */
function mustList(now: { status: Status; calendars: CalendarName[] | null }, googleId: string) {
    if (now.status === 'away') throw unavailable('Google Calendar', 'the list of calendars');
    if (now.status !== 'on' || !now.calendars) throw new HttpError(409, 'google_start_over');
    if (!now.calendars.some((c) => c.id === googleId)) throw invalid('googleId');
}

// ---------------------------------------------------------------- a clinic's

const clinicState = async (tx: Tx, id: string) =>
    (await tx.query<{ connected_at: Date; broken: boolean; mine: boolean }>('select connected_at, broken, mine from messaging.calendar_state($1)', [id])).rows[0] ?? null;

/**
 * What the clinic's settings page shows. `calendars` and `matches` (Google's ids) only for whoever connected it, and
 * `calendars` is null when Google can't be reached or has to be connected again. `chosen`: whom the clinic picked a
 * calendar for. `own`: the doctors who connected theirs, which is used instead, and whether it still works.
 */
export async function readConnection(a: Asker) {
    const { state, people, sealed } = await withContext(a.db, a.ctx, async (tx) => {
        await a.allowed(tx);
        const state = await clinicState(tx, a.holder.id);
        const people = (await tx.query<{ ref: string; matched: boolean; google_id: string | null; own: 'on' | 'broken' | null }>(
            'select ref, matched, google_id, own from messaging.calendar_people($1, $2::uuid[])', [a.holder.id, a.there])).rows;
        const sealed = state?.mine ? (await tx.query<{ token: string | null }>('select messaging.calendar_token($1) as token', [a.holder.id])).rows[0]!.token : null;
        return { state, people, sealed };
    });
    const base = {
        listingId: a.holder.id, invented: a.calendars.source.invented,
        /** Whether this person made the connection. */
        mine: state?.mine ?? false,
        matches: Object.fromEntries(people.filter((p) => p.google_id !== null).map((p) => [p.ref, p.google_id!])),
        chosen: people.filter((p) => p.matched).map((p) => p.ref),
        own: Object.fromEntries(people.filter((p) => p.own).map((p) => [p.ref, p.own!])),
    };
    if (!state) return { ...base, status: 'off' as Status, calendars: null };
    if (state.broken) return { ...base, status: 'broken' as Status, calendars: null };
    if (!state.mine) return { ...base, status: 'on' as Status, calendars: null };
    return { ...base, ...await listed(a, sealed, state.connected_at) };
}
/** Whose calendar one is. */
export async function matchCalendar(a: Asker, ref: string, googleId: string | null) {
    const now = await readConnection(a);
    if (now.status !== 'off' && !now.mine) throw new HttpError(403, 'not_yours');
    if (googleId !== null) mustList(now, googleId);
    await withContext(a.db, a.ctx, async (tx) => {
        await a.allowed(tx);
        if (await changing(() => tx.query('select messaging.calendar_match($1, $2, $3) as changed', [a.holder.id, ref, googleId]))) {
            await audit(tx, a.ctx, a.requestId, 'booking.google_match', { providerId: a.holder.id });
        }
    });
    return {
        ...now, matches: Object.fromEntries(Object.entries({ ...now.matches, [ref]: googleId }).filter(([, id]) => id !== null)),
        chosen: [...now.chosen.filter((r) => r !== ref), ...(googleId === null ? [] : [ref])],
    };
}

// ---------------------------------------------------------------- a doctor's own

const ownState = async (tx: Tx, id: string) =>
    (await tx.query<{ connected_at: Date; broken: boolean; mine: boolean; google_ids: string[]; token: string | null }>(
        'select connected_at, broken, mine, google_ids, token from messaging.doctor_calendar_state($1)', [id])).rows[0] ?? null;

/** What the doctor's page shows. Only for that doctor; if somebody else connected it (the listing changed hands), only that there is one. */
export async function readOwn(a: Asker) {
    const state = await withContext(a.db, a.ctx, async (tx) => { await a.allowed(tx); return ownState(tx, a.holder.id); });
    const base = { listingId: a.holder.id, invented: a.calendars.source.invented, mine: state?.mine ?? false, chosen: state?.google_ids ?? [] };
    if (!state) return { ...base, status: 'off' as Status, calendars: null };
    if (state.broken || !state.mine) return { ...base, status: state.broken ? 'broken' as Status : 'on' as Status, calendars: null };
    return { ...base, ...await listed(a, state.token, state.connected_at) };
}
/** One of their calendars counts as busy, or no longer. */
export async function chooseOwn(a: Asker, googleId: string, on: boolean) {
    const now = await readOwn(a);
    if (on) mustList(now, googleId);
    await withContext(a.db, a.ctx, async (tx) => {
        await a.allowed(tx);
        if (await changing(() => tx.query('select messaging.doctor_calendar_choose($1, $2, $3) as changed', [a.holder.id, googleId, on]))) {
            await audit(tx, a.ctx, a.requestId, 'doctor.google_choose', { providerId: a.holder.id });
        }
    });
    return { ...now, chosen: [...now.chosen.filter((id) => id !== googleId), ...(on ? [googleId] : [])] };
}
