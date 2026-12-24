/**
 * Is the site up? A health check, a watcher that e-mails the team when something
 * breaks and again when it is back, and a receiver that counts our own functions'
 * runtime errors.
 *
 *   GET  /api/health             public, for an outside uptime service. Reads the
 *                                database once with the anon key and checks that the
 *                                e-mail settings are present. Answers 200 when both are
 *                                fine, 503 otherwise, with no detail beyond ok/fail.
 *                                The CDN keeps the answer 30 seconds, so calling it
 *                                often cannot load the database.
 *   GET  /api/health?job=watch   the cron, every 5 minutes (Authorization: Bearer
 *                                CRON_SECRET). Checks the site, the database, the e-mail
 *                                path (asks GHL whether the token is accepted; sends
 *                                nothing) and our functions' failed requests over the last
 *                                15 minutes. Two failing runs in a row e-mail the team
 *                                once; two good runs after that e-mail "recovered".
 *   POST /api/health?job=drain   a Vercel log drain (x-vercel-signature checked with
 *                                HEALTH_DRAIN_SECRET). Counts failed requests of our own
 *                                functions in 5-minute buckets. Until the drain is set up
 *                                the watcher says "not connected" and ignores this part.
 *
 * Why the state is not in the database: the database is one of the things that
 * breaks (18 December 2026, about four hours). The watcher's memory lives in Vercel's
 * Runtime Cache instead (as api/agent.ts uses it), which does not depend on Supabase.
 * The cache can drop an entry; the worst that does is one extra e-mail.
 *
 * What this cannot see: Vercel itself being down (then neither the cron nor this
 * function runs). An outside uptime service calling GET /api/health covers that; see
 * docs/health-alerts.md.
 *
 * ── Env (server-only) ───────────────────────────────────────────────────────
 *   VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY   the database read (anon key only)
 *   GHL_PIT_MEDSOCIETY, TEAM_NOTIFY_TO          the alert, see api/_ghlMail.ts
 *   HEALTH_NOTIFY_TO          optional, a different list for these alerts
 *   CRON_SECRET               for the watch job
 *   HEALTH_DRAIN_SECRET       the log drain's signature secret; unset: the drain is refused
 *   HEALTH_ERROR_THRESHOLD    failed requests in 15 minutes that count as a problem (default 10)
 *   PUBLIC_SITE_URL           defaults to https://www.medsociety.one
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { getCache } from '@vercel/functions';
import { ghlMailConfig, ghlTokenRejected, htmlFromLines, sendToTeam, teamRecipients } from './_ghlMail.js';

export const config = { maxDuration: 30 };

type Req = IncomingMessage & { body?: unknown; query?: Record<string, string | string[] | undefined> };
type Res = ServerResponse & { status: (code: number) => Res; json: (body: unknown) => void };
type Fetch = typeof fetch;
type Env = Record<string, string | undefined>;

// ── Rules (the self-test checks these) ──────────────────────────────────────

/** Failing runs in a row before the team is told: one slow answer is not an outage. */
export const DOWN_AFTER = 2;
/** Good runs in a row before "recovered" is sent: no flapping pairs of e-mails. */
export const UP_AFTER = 2;
/** A database read slower than this counts as failing (on 18 December reads took 10 s and more). */
export const DB_SLOW_MS = 4000;
export const DB_TIMEOUT_MS = 6000;
export const SITE_TIMEOUT_MS = 8000;
/** Our functions' failed requests are counted in buckets of this size, and summed over WINDOW_BUCKETS. */
export const BUCKET_MS = 5 * 60_000;
export const WINDOW_BUCKETS = 3;
export const DEFAULT_ERROR_THRESHOLD = 10;
/** The drain counts as connected while it has sent something within this time. */
export const DRAIN_FRESH_MS = 60 * 60_000;

export type CheckName = 'site' | 'database' | 'email' | 'errors';
export interface Check { ok: boolean; detail: string; ms?: number }
export interface Probe {
    site: Check;
    database: Check;
    email: Check;
    errors: Check & { count: number; threshold: number; connected: boolean; paths: Record<string, number> };
}

export const LABEL: Record<CheckName, string> = {
    site: 'The site (www.medsociety.one)',
    database: 'The database (Supabase)',
    email: 'The e-mail path (GoHighLevel)',
    errors: 'Our functions (failed requests)',
};

/** The checks that are failing, in a fixed order. */
export function problemsOf(p: Probe): CheckName[] {
    return (['site', 'database', 'email', 'errors'] as const).filter((k) => !p[k].ok);
}

// ── The checks ──────────────────────────────────────────────────────────────

const UA = 'MedSocietyHealth/1.0 (+https://www.medsociety.one)';

/** The site's own page as a browser gets it (static, from the CDN). */
export async function checkSite(site: string, f: Fetch = fetch, clock: () => number = Date.now): Promise<Check> {
    const t0 = clock();
    try {
        const r = await f(`${site}/`, {
            headers: { 'sec-fetch-dest': 'document', 'user-agent': UA, accept: 'text/html' },
            signal: AbortSignal.timeout(SITE_TIMEOUT_MS),
        });
        const text = await r.text().catch(() => '');
        const ms = clock() - t0;
        if (r.status !== 200) return { ok: false, detail: `answered ${r.status}`, ms };
        if (!/id="root"/.test(text)) return { ok: false, detail: 'answered 200 but not with the app page', ms };
        return { ok: true, detail: 'ok', ms };
    } catch (e) {
        return { ok: false, detail: timeoutOr(e, SITE_TIMEOUT_MS), ms: clock() - t0 };
    }
}

/** One tiny read with the anon key, the same key the public pages use. */
export async function checkDatabase(url: string, anonKey: string, f: Fetch = fetch, clock: () => number = Date.now): Promise<Check> {
    if (!url || !anonKey) return { ok: false, detail: 'not configured (VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY missing)' };
    const t0 = clock();
    try {
        const r = await f(`${url}/rest/v1/directory_snapshot?select=part&limit=1`, {
            headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, Accept: 'application/json' },
            signal: AbortSignal.timeout(DB_TIMEOUT_MS),
        });
        const text = await r.text().catch(() => '');
        const ms = clock() - t0;
        if (!r.ok) return { ok: false, detail: `answered ${r.status}`, ms };
        let rows: unknown;
        try { rows = JSON.parse(text); } catch { rows = null; }
        if (!Array.isArray(rows)) return { ok: false, detail: 'answered without rows', ms };
        if (ms > DB_SLOW_MS) return { ok: false, detail: `answered, but took ${(ms / 1000).toFixed(1)} s`, ms };
        return { ok: true, detail: 'ok', ms };
    } catch (e) {
        return { ok: false, detail: timeoutOr(e, DB_TIMEOUT_MS), ms: clock() - t0 };
    }
}

/**
 * The e-mail path: the settings are there and, when `askGhl`, GHL accepts the token
 * (a read; nothing is sent). Only an outright 401 counts as rejected, as in
 * ghlTokenRejected.
 */
export async function checkEmail(env: Env, askGhl: boolean, f: Fetch = fetch): Promise<Check> {
    const cfg = ghlMailConfig(env);
    const to = teamRecipients(env, 'HEALTH_NOTIFY_TO');
    if (!cfg) return { ok: false, detail: 'GHL_PIT_MEDSOCIETY is not set' };
    if (to.length === 0) return { ok: false, detail: 'TEAM_NOTIFY_TO is not set' };
    if (askGhl && (await ghlTokenRejected(cfg, f))) return { ok: false, detail: 'GHL rejected the token (401)' };
    return { ok: true, detail: 'ok' };
}

function timeoutOr(e: unknown, ms: number): string {
    const name = (e as Error)?.name ?? '';
    if (name === 'TimeoutError' || name === 'AbortError') return `no answer within ${ms / 1000} s`;
    return `could not connect (${String((e as Error)?.message ?? e).slice(0, 120)})`;
}

// ── Runtime errors from the log drain ───────────────────────────────────────

/** One entry of a Vercel log drain (JSON or NDJSON), the fields we read. */
export interface DrainEntry {
    id?: string;
    requestId?: string;
    source?: string;
    level?: string;
    statusCode?: number;
    path?: string;
    environment?: string;
    projectId?: string;
    proxy?: { statusCode?: number; path?: string };
}

/** Sources that are our own code running (not the build, not static files). */
const OWN_SOURCES = new Set(['lambda', 'serverless', 'edge', 'edge-function', 'edge-middleware', 'function']);

/**
 * Failed requests of our own functions in one drain batch: an error or fatal log
 * line, or an answer of 500 or more. One request counts once however many lines it
 * logged. This function's own requests are left out, so the watcher cannot raise its
 * own alarm. Entries of another project are left out when `projectId` is given.
 */
export function countFailures(entries: DrainEntry[], projectId?: string): { count: number; paths: Record<string, number> } {
    const seen = new Set<string>();
    const paths: Record<string, number> = {};
    for (const e of entries) {
        if (!e || typeof e !== 'object') continue;
        if (e.environment && e.environment !== 'production') continue;
        if (projectId && e.projectId && e.projectId !== projectId) continue;
        if (!OWN_SOURCES.has(String(e.source ?? ''))) continue;
        const path = String(e.path ?? e.proxy?.path ?? '').split('?')[0] || '(unknown)';
        if (path.startsWith('/api/health')) continue;
        const status = Number(e.statusCode ?? e.proxy?.statusCode ?? 0);
        const failed = e.level === 'error' || e.level === 'fatal' || status >= 500;
        if (!failed) continue;
        const key = e.requestId || e.id || `${path}:${seen.size}`;
        if (seen.has(key)) continue;
        seen.add(key);
        paths[path] = (paths[path] ?? 0) + 1;
    }
    return { count: seen.size, paths };
}

/** A drain body, JSON array or NDJSON, into entries. Lines that do not parse are skipped. */
export function parseDrainBody(text: string): DrainEntry[] {
    const t = text.trim();
    if (!t) return [];
    if (t.startsWith('[')) {
        try { const v = JSON.parse(t); return Array.isArray(v) ? v : []; } catch { return []; }
    }
    const out: DrainEntry[] = [];
    for (const line of t.split('\n')) {
        try { const v = JSON.parse(line); if (v && typeof v === 'object') out.push(v); } catch { /* skip */ }
    }
    return out;
}

/** HMAC-SHA1 of the raw body with the drain's secret, as Vercel signs it. */
export function drainSignatureOk(raw: Buffer, secret: string, header: string | undefined): boolean {
    if (!secret || !header) return false;
    const want = Buffer.from(createHmac('sha1', secret).update(raw).digest('hex'));
    const got = Buffer.from(header.trim().toLowerCase());
    return want.length === got.length && timingSafeEqual(want, got);
}

export interface Bucket { count: number; paths: Record<string, number> }
export const bucketOf = (ms: number) => Math.floor(ms / BUCKET_MS);

/** Adds a batch to a bucket (a lost update under concurrency only undercounts a little). */
export function addToBucket(b: Bucket | null, add: { count: number; paths: Record<string, number> }): Bucket {
    const out: Bucket = { count: (b?.count ?? 0) + add.count, paths: { ...(b?.paths ?? {}) } };
    for (const [p, n] of Object.entries(add.paths)) out.paths[p] = (out.paths[p] ?? 0) + n;
    return out;
}

/** The errors check from the last WINDOW_BUCKETS buckets. */
export function errorsCheck(
    buckets: (Bucket | null)[], threshold: number, lastDrainAt: number | null, now: number,
): Probe['errors'] {
    const connected = lastDrainAt !== null && now - lastDrainAt < DRAIN_FRESH_MS;
    let count = 0;
    const paths: Record<string, number> = {};
    for (const b of buckets) {
        if (!b) continue;
        count += b.count;
        for (const [p, n] of Object.entries(b.paths)) paths[p] = (paths[p] ?? 0) + n;
    }
    if (!connected) return { ok: true, detail: 'not connected (no log drain yet)', count, threshold, connected, paths };
    const ok = count < threshold;
    return { ok, detail: ok ? `${count} in 15 minutes` : `${count} failed requests in 15 minutes (limit ${threshold})`, count, threshold, connected, paths };
}

// ── The watcher's memory and what it decides ────────────────────────────────

export interface WatchState {
    status: 'ok' | 'down';
    badRuns: number;
    goodRuns: number;
    /** When the first failing run of this outage was seen. */
    since: number | null;
    /** Every check that failed during this outage, for the "recovered" e-mail. */
    seen: CheckName[];
    /** A "down" e-mail went out for this outage. */
    alerted: boolean;
    updatedAt: number;
}

export const FRESH: WatchState = { status: 'ok', badRuns: 0, goodRuns: 0, since: null, seen: [], alerted: false, updatedAt: 0 };

export type Send = null | 'down' | 'recovered';

/**
 * One run of the watcher: the next state, and which e-mail to send, if any.
 * One outage sends at most one "down" and one "recovered". A failed send is retried
 * by the next run (see afterSend). An outage that ends before anyone was told ends
 * quietly.
 */
export function decide(prev: WatchState | null, problems: CheckName[], now: number): { next: WatchState; send: Send } {
    const s = prev ?? FRESH;
    if (problems.length > 0) {
        const next: WatchState = {
            ...s,
            badRuns: s.badRuns + 1,
            goodRuns: 0,
            since: s.since ?? now,
            seen: [...new Set([...s.seen, ...problems])],
            updatedAt: now,
        };
        if (next.status === 'ok' && next.badRuns >= DOWN_AFTER) next.status = 'down';
        if (next.status === 'down' && !next.alerted) return { next: { ...next, alerted: true }, send: 'down' };
        return { next, send: null };
    }
    if (s.status === 'down') {
        const goodRuns = s.goodRuns + 1;
        if (goodRuns < UP_AFTER) return { next: { ...s, goodRuns, badRuns: 0, updatedAt: now }, send: null };
        const next: WatchState = { ...FRESH, updatedAt: now };
        return { next, send: s.alerted ? 'recovered' : null };
    }
    // A single failing run that cleared up: forget it.
    return { next: { ...FRESH, updatedAt: now }, send: null };
}

/** After trying to send: a failed "down" is tried again next run, and so is a failed "recovered". */
export function afterSend(prev: WatchState | null, next: WatchState, send: Send, ok: boolean): WatchState {
    if (ok || !send) return next;
    if (send === 'down') return { ...next, alerted: false };
    // Stay "down" and one good run short of recovery, so the next good run sends it again.
    const s = prev ?? FRESH;
    return { ...s, goodRuns: UP_AFTER - 1, badRuns: 0, updatedAt: next.updatedAt };
}

// ── The e-mail ──────────────────────────────────────────────────────────────

const when = (ms: number) => {
    const d = new Date(ms);
    const utc = d.toISOString().slice(0, 16).replace('T', ' ');
    const tj = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Tijuana', hour: 'numeric', minute: '2-digit', weekday: 'short' }).format(d);
    return `${utc} UTC (${tj} Tijuana time)`;
};

export function duration(ms: number): string {
    const min = Math.max(1, Math.round(ms / 60_000));
    if (min < 60) return `${min} min`;
    const h = Math.floor(min / 60), m = min % 60;
    return m ? `${h} h ${m} min` : `${h} h`;
}

const SUPABASE_DASHBOARD = 'https://supabase.com/dashboard/project/gbfbsecjgjmqoznebwwb';
const VERCEL_DASHBOARD = 'https://vercel.com/dropdevs-projects-25301cf7/medsociety-marketplace';

/** Subject and HTML for an alert. Nothing secret goes in: checks say what failed, not with which key. */
export function renderAlert(send: 'down' | 'recovered', state: WatchState, probe: Probe, now: number, site: string): { subject: string; html: string } {
    const failing = problemsOf(probe);
    if (send === 'down') {
        const names = failing.map((k) => k === 'errors' ? 'function errors' : k).join(', ');
        const lines = [
            `Our health check has found a problem since ${when(state.since ?? now)}.`,
            '',
            ...(['site', 'database', 'email', 'errors'] as const).map((k) =>
                `${probe[k].ok ? 'OK' : 'FAILING'}: ${LABEL[k]}: ${probe[k].detail}${probe[k].ms !== undefined ? ` (${probe[k].ms} ms)` : ''}`),
            ...(probe.errors.count && !probe.errors.ok
                ? ['', 'Where the failed requests were: ' + Object.entries(probe.errors.paths).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([p, n]) => `${p} (${n})`).join(', ')]
                : []),
            '',
            'This is the only e-mail for this problem. The next one says when it is fixed.',
            `Database: ${SUPABASE_DASHBOARD}`,
            `Functions and logs: ${VERCEL_DASHBOARD}`,
            `Health check: ${site}/api/health`,
        ];
        return { subject: `MedSociety alert: ${names} failing`, html: htmlFromLines(lines) };
    }
    const lasted = state.since ? duration(now - state.since) : 'a short while';
    const lines = [
        `Everything our health check looks at is working again, at ${when(now)}.`,
        `It lasted about ${lasted}${state.since ? `, from ${when(state.since)}` : ''}.`,
        `What failed during that time: ${state.seen.map((k) => LABEL[k]).join('; ') || 'not recorded'}.`,
        '',
        `If you do not know why it happened, the logs are here for a day: ${VERCEL_DASHBOARD} and ${SUPABASE_DASHBOARD}`,
    ];
    return { subject: `MedSociety recovered: back after ${lasted}`, html: htmlFromLines(lines) };
}

// ── Storage (Vercel Runtime Cache) ──────────────────────────────────────────

export interface Store {
    get<T>(key: string): Promise<T | null>;
    set(key: string, value: unknown, ttlS: number): Promise<void>;
}

const STATE_KEY = 'health:watch:v1';
const DRAIN_LAST_KEY = 'health:drain:last:v1';
const bucketKey = (b: number) => `health:errors:v1:${b}`;

function runtimeStore(): Store {
    const cache = getCache();
    return {
        async get<T>(key: string) {
            try { return ((await cache.get(key)) ?? null) as T | null; } catch { return null; }
        },
        async set(key, value, ttlS) {
            try { await cache.set(key, value, { ttl: ttlS, name: key }); } catch (e) { console.error('[health] cache write failed', (e as Error).message); }
        },
    };
}

// ── Runs ────────────────────────────────────────────────────────────────────

export interface Deps { env: Env; fetch: Fetch; store: Store; now: () => number }

const siteOf = (env: Env) => (env.PUBLIC_SITE_URL || 'https://www.medsociety.one').replace(/\/$/, '');
const dbOf = (env: Env) => ({
    url: (env.VITE_SUPABASE_URL || env.SUPABASE_URL || '').replace(/\/$/, ''),
    key: env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY || '',
});

/** Everything the watcher looks at. */
export async function probeAll(d: Deps): Promise<Probe> {
    const db = dbOf(d.env);
    const now = d.now();
    const b = bucketOf(now);
    const [site, database, email, lastDrainAt, ...buckets] = await Promise.all([
        checkSite(siteOf(d.env), d.fetch, d.now),
        checkDatabase(db.url, db.key, d.fetch, d.now),
        checkEmail(d.env, true, d.fetch),
        d.store.get<number>(DRAIN_LAST_KEY),
        ...Array.from({ length: WINDOW_BUCKETS }, (_, i) => d.store.get<Bucket>(bucketKey(b - i))),
    ]);
    const threshold = Math.max(1, Number(d.env.HEALTH_ERROR_THRESHOLD) || DEFAULT_ERROR_THRESHOLD);
    return {
        site: site as Check,
        database: database as Check,
        email: email as Check,
        errors: errorsCheck(buckets as (Bucket | null)[], threshold, (lastDrainAt as number | null) ?? null, now),
    };
}

/** One watcher run: probe, decide, maybe e-mail, remember. */
export async function watch(d: Deps): Promise<{ probe: Probe; problems: CheckName[]; state: WatchState; sent: Send; sendError: string | null }> {
    const probe = await probeAll(d);
    const problems = problemsOf(probe);
    const prev = await d.store.get<WatchState>(STATE_KEY);
    const now = d.now();
    const { next, send } = decide(prev, problems, now);
    let ok = true, sendError: string | null = null;
    if (send) {
        const cfg = ghlMailConfig(d.env);
        const to = teamRecipients(d.env, 'HEALTH_NOTIFY_TO');
        if (!cfg || to.length === 0) {
            ok = false; sendError = 'e-mail not configured';
        } else {
            const mail = renderAlert(send, send === 'down' ? next : (prev ?? next), probe, now, siteOf(d.env));
            const r = await sendToTeam(cfg, to, { ...mail, source: 'MedSociety team alert' }, d.fetch);
            ok = r.sent > 0;
            if (!ok) sendError = r.error ?? 'send failed';
        }
    }
    const state = afterSend(prev, next, send, ok);
    // 14 days: long enough to outlast any outage, short enough to forget a stale one.
    await d.store.set(STATE_KEY, state, 14 * 86_400);
    return { probe, problems, state, sent: ok ? send : null, sendError };
}

/** One drain batch: verify, count, add to the current bucket. */
export async function receiveDrain(d: Deps, raw: Buffer, headers: IncomingMessage['headers']): Promise<{ status: number; body: unknown }> {
    const secret = d.env.HEALTH_DRAIN_SECRET ?? '';
    if (!secret) return { status: 503, body: { error: 'not_configured' } };
    const sig = headers['x-vercel-signature'];
    if (!drainSignatureOk(raw, secret, Array.isArray(sig) ? sig[0] : sig)) return { status: 403, body: { code: 'invalid_signature' } };
    let text: string;
    try {
        text = /gzip/i.test(String(headers['content-encoding'] ?? '')) ? gunzipSync(raw).toString('utf-8') : raw.toString('utf-8');
    } catch {
        return { status: 400, body: { error: 'bad_body' } };
    }
    const entries = parseDrainBody(text);
    const add = countFailures(entries, d.env.HEALTH_PROJECT_ID || undefined);
    const now = d.now();
    await d.store.set(DRAIN_LAST_KEY, now, 2 * 86_400);
    if (add.count > 0) {
        const key = bucketKey(bucketOf(now));
        const cur = await d.store.get<Bucket>(key);
        await d.store.set(key, addToBucket(cur, add), 3600);
    }
    return { status: 200, body: { ok: true, entries: entries.length, failed: add.count } };
}

/** The public answer: ok or fail per check, nothing else. */
export async function publicHealth(d: Deps): Promise<{ status: number; body: { ok: boolean; database: 'ok' | 'fail'; email: 'ok' | 'fail'; checkedAt: string } }> {
    const db = dbOf(d.env);
    const [database, email] = await Promise.all([checkDatabase(db.url, db.key, d.fetch, d.now), checkEmail(d.env, false, d.fetch)]);
    const ok = database.ok && email.ok;
    if (!ok) console.error(`[health] public check failing: database ${database.detail}; email ${email.detail}`);
    return {
        status: ok ? 200 : 503,
        body: { ok, database: database.ok ? 'ok' : 'fail', email: email.ok ? 'ok' : 'fail', checkedAt: new Date(d.now()).toISOString() },
    };
}

async function readRaw(req: Req): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
    if (chunks.length) return Buffer.concat(chunks);
    // Some runtimes have read the stream already and left the bytes on req.body.
    const b = req.body;
    if (Buffer.isBuffer(b)) return b;
    if (typeof b === 'string') return Buffer.from(b);
    return Buffer.alloc(0);
}

export default async function handler(req: Req, res: Res) {
    const url = new URL(req.url ?? '/', 'http://x');
    const job = url.searchParams.get('job') ?? '';
    const d: Deps = { env: process.env, fetch, store: runtimeStore(), now: Date.now };

    if (job === 'drain') {
        if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'method_not_allowed' }); }
        const out = await receiveDrain(d, await readRaw(req), req.headers);
        return res.status(out.status).json(out.body);
    }

    if (job === 'watch') {
        const secret = process.env.CRON_SECRET;
        if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: 'unauthorized' });
        try {
            const out = await watch(d);
            if (out.problems.length) console.error(`[health] failing: ${out.problems.map((k) => `${k} (${out.probe[k].detail})`).join('; ')}`);
            if (out.sent) console.log(`[health] e-mailed the team: ${out.sent}`);
            if (out.sendError) console.error(`[health] could not e-mail the team: ${out.sendError}`);
            res.setHeader('Cache-Control', 'no-store');
            return res.status(200).json({ ok: out.problems.length === 0, problems: out.problems, probe: out.probe, status: out.state.status, sent: out.sent, sendError: out.sendError });
        } catch (e) {
            console.error('[health] watch failed', (e as Error).message);
            return res.status(500).json({ error: 'watch_failed' });
        }
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') { res.setHeader('Allow', 'GET, HEAD'); return res.status(405).json({ error: 'method_not_allowed' }); }
    const out = await publicHealth(d);
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=30');
    return res.status(out.status).json(out.body);
}
