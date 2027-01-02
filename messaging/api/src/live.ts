// Live updates: each open tab keeps one connection (GET /v1/live) and is told that something changed,
// as ids only. It then asks for it the usual way, so who may read what stays with the database's rules.
//
// Every change is a row in messaging.changes, written with what it is about (0007_live_updates.sql). This
// server reads the new ones twice a second, once for everyone connected to it, so it works the same with
// one server or several. With nobody connected it reads nothing.
import type { ServerResponse } from 'node:http';
import type { RequestContext } from './context.js';
import { databaseUnavailable, doctorClinics, isDatabaseDown, withContext, type Db } from './db.js';
import { HttpError, rateLimited } from './errors.js';
import { noteOpen, type Open } from './presence.js';

/** A change, as the database keeps it. */
interface Change {
    kind: 'thread' | 'appointment' | 'read' | 'typing' | 'visit';
    clinic: string;
    /** Their account; null for an appointment (visit) of someone who has none. */
    patient: string | null;
    /** The conversation; null for an appointment. */
    thread: string | null;
    /** An appointment of 0008_visits.sql. */
    visit: string | null;
    clinicOnly: boolean;
    user: string | null;
}

interface Connection {
    res: ServerResponse;
    userId: string;
    /** The clinics whose conversations this person reads, as the database says. */
    clinics: ReadonlySet<string>;
    /** The conversation open in that tab. */
    open: Open | null;
    checking: boolean;
    /** Since when Supabase hasn't been able to say whether they are still signed in. */
    unsure: number | null;
}

const READ_MS = 500;
/** What a new connection is told again: it covers the moment between a page's own reading and its connection. */
const REPLAY_MS = 10_000;
/**
 * A line with nothing in it: the connection is alive, and the tab has missed nothing up to then. More often
 * than REPLAY_MS, so that what a connection lost unnoticed never said is told again or asked for.
 */
const BEAT_MS = 5_000;
/** The changes were read this recently: only then can a tab be told that it has missed nothing. */
const FRESH_MS = 2_000;
/** A reading without an answer for this long is given up, with its database connection (one that died without closing never answers). */
const READ_LIMIT_MS = 3_000;
const OPEN_MS = 10_000;
/** How often each connection's sign-in and clinics are looked at again. */
const CHECK_MS = 60_000;
const UNSURE_MS = 5 * 60_000;
/** Tabs one person may have connected to one server. */
const MAX_EACH = 20;
/** A tab that doesn't take what it is sent is let go; it connects again. */
const MAX_BEHIND = 64 * 1024;

export interface LiveOptions { readMs?: number; checkMs?: number; beatMs?: number }

export interface Live {
    /** Takes over the answer and keeps it open. `again`: looks at the sign-in once more, throwing as at first. */
    connect(res: ServerResponse, ctx: RequestContext, open: Open | null, again: () => Promise<RequestContext>): Promise<void>;
    /** Lets everyone go (they connect again, to another server or this one once it is back). */
    close(): void;
}

/** Who is told of a change: see the columns of messaging.changes. */
export function isFor(c: Change, to: Pick<Connection, 'userId' | 'clinics' | 'open'>): boolean {
    if (c.kind === 'read') return c.user === to.userId;
    // Only where it shows, and not to whoever is typing.
    if (c.kind === 'typing' && (c.user === to.userId || to.open?.thread !== c.thread)) return false;
    // Somebody at the clinic who is also this patient is only the patient here.
    if (c.patient === to.userId) return !c.clinicOnly;
    return to.clinics.has(c.clinic);
}

/** What the tab is sent. The number of a change is not: a gap would say that something else happened. */
const lineOf = (c: Change) => `data: ${JSON.stringify(c.kind === 'appointment' ? { kind: c.kind, listing: c.clinic, patient: c.patient }
    : c.kind === 'visit' ? { kind: c.kind, listing: c.clinic, visit: c.visit } : { kind: c.kind, thread: c.thread })}\n\n`;

export function createLive(db: Db, { readMs = READ_MS, checkMs = CHECK_MS, beatMs = BEAT_MS }: LiveOptions = {}): Live {
    const people = new Map<string, Set<Connection>>();
    const clinics = new Map<string, Set<Connection>>();
    const all = new Map<Connection, () => Promise<RequestContext>>();
    let recent: { at: number; change: Change }[] = [];
    /** The last reading, as a Postgres snapshot; null before the first. */
    let seen: string | null = null;
    let reading: Promise<void> | null = null;
    /** When the last reading was asked for that got an answer. */
    let readAt = 0;
    let timers: NodeJS.Timeout[] = [];
    let failing = false;

    const put = (map: Map<string, Set<Connection>>, key: string, c: Connection) => { (map.get(key) ?? map.set(key, new Set()).get(key)!).add(c); };
    const take = (map: Map<string, Set<Connection>>, key: string, c: Connection) => { const s = map.get(key); if (s?.delete(c) && s.size === 0) map.delete(key); };

    function write(c: Connection, line: string): void {
        if (!all.has(c)) return;
        if (c.res.writableLength > MAX_BEHIND) drop(c);
        else c.res.write(line);
    }

    function tell(change: Change): void {
        const near = [change.patient ? people.get(change.patient) : undefined, change.user ? people.get(change.user) : undefined, clinics.get(change.clinic)];
        for (const c of new Set(near.flatMap((s) => [...(s ?? [])]))) if (isFor(change, c)) write(c, lineOf(change));
    }

    /** One reading at a time; whoever needs one while it runs waits for the same one. */
    function read(): Promise<void> {
        reading ??= (async () => {
            const askedAt = Date.now();
            const question = { text: 'select seen, changes from messaging.changes_since($1::pg_snapshot)', values: [seen], query_timeout: READ_LIMIT_MS };
            const row = (await db.query<{ seen: string; changes: Change[] }>(question)).rows[0]!;
            const at = Date.now();
            recent = recent.filter((r) => r.at > at - REPLAY_MS);
            for (const change of row.changes) { recent.push({ at, change }); tell(change); }
            seen = row.seen;
            readAt = askedAt;
        })().finally(() => { reading = null; });
        return reading;
    }
    async function turn(): Promise<void> {
        try {
            await read();
            failing = false;
        } catch (err) {
            // The next reading starts from the same place, so nothing is skipped.
            if (!failing) console.error('[messaging] live updates can\'t read the changes:', err instanceof Error ? err.message : 'unknown error');
            failing = true;
        }
    }

    const sayOpen = () => {
        const open = new Map([...all.keys()].flatMap((c) => (c.open ? [[`${c.open.thread}:${c.open.user}`, c.open] as const] : [])));
        if (open.size) void noteOpen(db, [...open.values()]).catch(() => undefined);
    };

    async function check(c: Connection, again: () => Promise<RequestContext>): Promise<void> {
        if (c.checking) return;
        c.checking = true;
        try {
            const ctx = await again();
            const now = await clinicsOf(db, ctx);
            c.unsure = null;
            if (!all.has(c)) return;
            // They left a clinic: the tab connects again as who they now are.
            if (ctx.userId !== c.userId || [...c.clinics].some((id) => !now.has(id))) return drop(c);
            for (const id of now) put(clinics, id, c);
            c.clinics = now;
        } catch (err) {
            c.unsure ??= Date.now();
            // Signed out, or nobody has been able to say for minutes.
            if ((err instanceof HttpError && err.status < 500) || Date.now() - c.unsure > UNSURE_MS) drop(c);
        } finally { c.checking = false; }
    }

    function start(): void {
        timers = [
            setInterval(() => void turn(), readMs),
            setInterval(() => { if (Date.now() - readAt < FRESH_MS) for (const c of all.keys()) write(c, ':\n\n'); }, beatMs),
            setInterval(sayOpen, OPEN_MS),
        ];
    }
    function stop(): void {
        for (const t of timers) clearInterval(t);
        timers = [];
        seen = null;
        recent = [];
    }

    function drop(c: Connection): void {
        if (!all.delete(c)) return;
        take(people, c.userId, c);
        for (const id of c.clinics) take(clinics, id, c);
        c.res.end();
        if (all.size === 0) stop();
    }

    return {
        async connect(res, ctx, open, again) {
            if ((people.get(ctx.userId)?.size ?? 0) >= MAX_EACH) throw rateLimited(60);
            const c: Connection = { res, userId: ctx.userId, clinics: await clinicsOf(db, ctx), open, checking: false, unsure: null };
            if (open) await noteOpen(db, [open]);
            // Read up to now before joining, so that what it is told again ends where what is new begins.
            if (all.size === 0 && !reading) { seen = null; recent = []; readAt = 0; }
            if (Date.now() - readAt > FRESH_MS) await read().catch((err: unknown) => { throw isDatabaseDown(err) ? databaseUnavailable(err) : err; });
            if (res.destroyed) return;
            res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
            if (all.size === 0) start();
            all.set(c, again);
            put(people, c.userId, c);
            for (const id of c.clinics) put(clinics, id, c);
            const look = setInterval(() => void check(c, again), checkMs);
            res.once('close', () => { clearInterval(look); drop(c); });
            res.write('event: ready\ndata: {}\n\n');
            const from = Date.now() - REPLAY_MS;
            for (const r of recent) if (r.at > from && isFor(r.change, c)) write(c, lineOf(r.change));
        },
        close() { for (const c of [...all.keys()]) drop(c); },
    };
}

/** The clinics whose conversations this person reads on the clinic's side: the database's own rule, not a copy of it. */
async function clinicsOf(db: Db, ctx: RequestContext): Promise<Set<string>> {
    const maybe = [...new Set([...ctx.providerIds, ...doctorClinics(ctx.doctorLinks), ...ctx.doctorLinks.map((l) => l.split(':')[0]!)])];
    if (maybe.length === 0) return new Set();
    const rows = await withContext(db, ctx, async (tx) => (await tx.query<{ id: string }>(
        'select id from unnest($1::uuid[]) id where messaging.is_team(id) or messaging.is_clinic_doctor(id)', [maybe])).rows);
    return new Set(rows.map((r) => r.id));
}
