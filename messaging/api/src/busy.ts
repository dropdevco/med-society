// When a clinic's people are busy in its Google Calendar (ADR 0026), as the open times need it,
// and connecting, matching and disconnecting that calendar. Google is never asked while a
// database transaction is open: the connection is read, let go of, and only then is Google asked.
//
// Google not answering never stops a patient from asking: the clinic confirms every request, and
// is told its calendar couldn't be checked. Busy times stay in this server's memory for two
// minutes at most, and are written nowhere.
import { createHash } from 'node:crypto';
import { audit } from './audit.js';
import type { RequestContext } from './context.js';
import { withContext, type Db, type Tx } from './db.js';
import { HttpError, invalid, unavailable } from './errors.js';
import { CalendarError, readState, seal, startState, unseal, type CalendarName, type CalendarSource, type Span } from './google-calendar.js';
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

interface Link { token: string; connected_at: Date; broken: boolean; ref: string; google_id: string }

/**
 * When a clinic's matched calendars are busy in the months those moments fall in, on its clock.
 * `deciding`: a request is about to be made, so an answer from a moment ago won't do.
 */
export async function busyIn(app: { db: Db; calendars?: Calendars | null }, ctx: RequestContext, listingId: string, zone: TimeZone, moments: readonly number[], deciding = false): Promise<Busy> {
    if (!app.calendars || !moments.length) return NO_CALENDAR;
    const { source, key } = app.calendars;
    const links = await withContext(app.db, ctx, async (tx) => (await tx.query<Link>('select token, connected_at, broken, ref, google_id from messaging.calendar_lookup($1)', [listingId])).rows);
    if (!links.length) return NO_CALENDAR;
    const { token: sealed, connected_at: since, broken } = links[0]!;
    const nothing: Busy = { state: 'unchecked', taken: [], unread: links.map((l) => l.ref) };
    if (broken) return nothing;
    const token = unseal(key, sealed, listingId);
    if (!token) { await noteRefused(app.db, ctx, listingId, since); return nothing; }

    const ids = [...new Set(links.map((l) => l.google_id))].sort();
    const mine = createHash('sha256').update(JSON.stringify([listingId, sealed, ids])).digest('hex');
    const kept = answers.get(source) ?? new Map<string, Answer>();
    answers.set(source, kept);
    const months = [...new Set(moments.map((m) => dayIn(m, zone).slice(0, 7)))];
    const read = await Promise.all(months.map((month) => {
        const at = `${mine}:${month}`;
        const hit = kept.get(at);
        if (hit && Date.now() - hit.at < (hit.failed ? FAILED_MS : deciding ? DECIDING_MS : LOOKING_MS)) return hit.spans;
        // Both cities are behind UTC, so their month ends inside the next one; a day more for a long appointment.
        const [from, to] = [Date.parse(`${month}-01T00:00:00Z`), Date.parse(`${addMonths(`${month}-01`, 1)}T00:00:00Z`) + 2 * 86_400_000];
        const answer: Answer = { at: Date.now(), failed: false, spans: Promise.resolve(null) };
        answer.spans = source.busy(token, ids, from, to).catch(async (err: unknown) => {
            answer.failed = true;
            await failed(app.db, ctx, listingId, since, err);
            return null;
        });
        kept.set(at, answer);
        if (kept.size > 2_000) for (const [k, a] of kept) if (Date.now() - a.at > LOOKING_MS) kept.delete(k);
        return answer.spans;
    }));

    const seen = new Set<string>();
    const taken: Taken[] = [];
    const unread = new Set<string>();
    for (const spans of read) {
        for (const { ref, google_id } of links) {
            const its = spans?.get(google_id) ?? null;
            if (!its) { unread.add(ref); continue; }
            for (const [from, to] of its) {
                // Months overlap by two days: the same busy time once.
                const once = `${ref}:${from}:${to}`;
                if (seen.has(once)) continue;
                seen.add(once);
                taken.push({ ref, at: from, minutes: (to - from) / 60_000 });
            }
        }
    }
    return { state: unread.size ? 'unchecked' : 'ok', taken, unread: [...unread] };
}

/** Which of these calendars are busy during an appointment at each of those times. By time, then calendar. */
export function busyAt(busy: Busy, times: readonly string[], refs: readonly string[], minutes: number): Record<string, string[]> {
    return Object.fromEntries(times.map((t) => {
        const from = Date.parse(t);
        const then = new Set(busy.taken.filter((b) => b.at < from + minutes * 60_000 && b.at + b.minutes * 60_000 > from).map((b) => b.ref));
        return [t, refs.filter((r) => then.has(r))];
    }));
}

/** Google said no to the connection itself: the clinic is asked to connect again. */
const noteRefused = (db: Db, ctx: RequestContext, listingId: string, since: Date) =>
    withContext(db, ctx, (tx) => tx.query('select messaging.calendar_broken($1, $2)', [listingId, since])).then(() => undefined);
async function failed(db: Db, ctx: RequestContext, listingId: string, since: Date, err: unknown): Promise<void> {
    console.error('[messaging]', err instanceof CalendarError ? err.message : 'Google Calendar: unreadable answer');
    if (err instanceof CalendarError && err.kind === 'refused') await noteRefused(db, ctx, listingId, since).catch(() => undefined);
}

// ---------------------------------------------------------------- the clinic's side

/** Reads or changes something the database allows only to whoever keeps the clinic's settings. */
type Allowed = (tx: Tx) => Promise<unknown>;
interface Asker { db: Db; calendars: Calendars; ctx: RequestContext; requestId: string; listingId: string }

/** What the settings page shows. `calendars` is null when Google can't be reached or has to be connected again. */
export async function readConnection(a: Asker, allowed: Allowed) {
    const { source, key } = a.calendars;
    const { link, matches } = await withContext(a.db, a.ctx, async (tx) => {
        await allowed(tx);
        const link = (await tx.query<{ connected_at: Date; broken_at: Date | null }>('select connected_at, broken_at from messaging.calendar_links where provider_id = $1', [a.listingId])).rows[0];
        const matches = (await tx.query<{ ref: string; google_id: string }>('select ref, google_id from messaging.calendar_matches where provider_id = $1', [a.listingId])).rows;
        return { link, matches };
    });
    const base = { listingId: a.listingId, invented: source.invented, matches: Object.fromEntries(matches.map((m) => [m.ref, m.google_id])) };
    if (!link) return { ...base, status: 'off' as const, calendars: null };
    if (link.broken_at) return { ...base, status: 'broken' as const, calendars: null };
    const token = unseal(key, await sealedToken(a), a.listingId);
    if (!token) { await noteRefused(a.db, a.ctx, a.listingId, link.connected_at); return { ...base, status: 'broken' as const, calendars: null }; }
    let calendars: CalendarName[] | null = null;
    try { calendars = await source.calendars(token); } catch (err) {
        await failed(a.db, a.ctx, a.listingId, link.connected_at, err);
        if (err instanceof CalendarError && err.kind === 'refused') return { ...base, status: 'broken' as const, calendars: null };
    }
    return { ...base, status: calendars ? 'on' as const : 'away' as const, calendars };
}
const sealedToken = async (a: Asker) => (await withContext(a.db, a.ctx, async (tx) =>
    (await tx.query<{ token: string | null }>('select messaging.calendar_token($1) as token', [a.listingId])).rows[0]))?.token ?? '';

/** Where to send the browser. Nothing is kept until its owner has agreed and come back. */
export async function startConnecting(a: Asker, allowed: Allowed) {
    await withContext(a.db, a.ctx, allowed);
    const { state, challenge } = startState(a.calendars.key, a.listingId, a.ctx.userId);
    return { url: a.calendars.source.connectUrl(state, challenge) };
}
/** Which clinic someone coming back from Google was connecting, if it was them who started. */
export function returning(calendars: Calendars, ctx: RequestContext, state: string) {
    const s = readState(calendars.key, state, ctx.userId);
    if (!s) throw new HttpError(409, 'google_start_over');
    return s;
}
export async function finishConnecting(a: Asker, allowed: Allowed, code: string, verifier: string) {
    // Still theirs to connect, before the code is spent.
    await withContext(a.db, a.ctx, allowed);
    let token: string;
    try { token = await a.calendars.source.connect(code, verifier); } catch (err) {
        if (!(err instanceof CalendarError)) throw err;
        if (err.kind === 'down') throw unavailable('Google Calendar', err.message);
        throw new HttpError(409, err.kind === 'permission' ? 'google_permission' : 'google_start_over');
    }
    await withContext(a.db, a.ctx, async (tx) => {
        await tx.query('select messaging.calendar_connect($1, $2)', [a.listingId, seal(a.calendars.key, token, a.listingId)]);
        await audit(tx, a.ctx, a.requestId, 'booking.google_connect', { providerId: a.listingId });
    });
    return { listingId: a.listingId };
}
/** Our copy goes first, whatever Google says; then Google is told. */
export async function disconnect(a: Asker, allowed: Allowed) {
    const was = await withContext(a.db, a.ctx, async (tx) => {
        await allowed(tx);
        const { was } = (await tx.query<{ was: string | null }>('select messaging.calendar_disconnect($1) as was', [a.listingId])).rows[0]!;
        if (was) await audit(tx, a.ctx, a.requestId, 'booking.google_disconnect', { providerId: a.listingId });
        return was;
    });
    const token = was && unseal(a.calendars.key, was, a.listingId);
    if (token) await a.calendars.source.forget(token);
    return readConnection(a, allowed);
}
/** Whose calendar one is. Only one that Google lists for this connection can be chosen. */
export async function matchCalendar(a: Asker, allowed: Allowed, ref: string, googleId: string | null) {
    const now = await readConnection(a, allowed);
    if (googleId !== null) {
        if (now.status === 'away') throw unavailable('Google Calendar', 'the list of calendars');
        if (now.status !== 'on') throw new HttpError(409, 'google_start_over');
        if (!now.calendars!.some((c) => c.id === googleId)) throw invalid('googleId');
    }
    await withContext(a.db, a.ctx, async (tx) => {
        await allowed(tx);
        let changed: boolean;
        try {
            changed = (await tx.query<{ changed: boolean }>('select messaging.calendar_match($1, $2, $3) as changed', [a.listingId, ref, googleId])).rows[0]!.changed;
        } catch (err) {
            throw (err as { code?: unknown }).code === '55000' ? new HttpError(409, 'settings_changed') : err;
        }
        if (changed) await audit(tx, a.ctx, a.requestId, 'booking.google_match', { providerId: a.listingId });
    });
    const matches = Object.fromEntries(Object.entries({ ...now.matches, [ref]: googleId }).filter(([, id]) => id !== null));
    return { ...now, matches };
}
