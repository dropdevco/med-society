// The messaging database. Every request runs inside one transaction that first sets
// the request context (app.user_id, app.provider_ids, app.doctor_links, app.doctor_clinics) with
// set_config(..., true), so the row-level security in 0001_messaging.sql applies and
// the settings disappear at commit or rollback. A pooled connection never carries
// one person's context into another person's request.
import { readFileSync } from 'node:fs';
import pg from 'pg';
import type { RequestContext } from './context.js';
import { unavailable } from './errors.js';

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

// bigint (messages.seq, counts) as a JS number: safe far beyond any message count we will have.
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number(v));

/**
 * On AWS (ADR 0023): `iamRegion` signs in with the server's AWS identity, a pass valid 15
 * minutes made for each new connection (the pool keeps them open); `caFile` encrypts the
 * connection and checks the database's certificate against it.
 */
export interface DbOptions { iamRegion?: string | null; caFile?: string | null }

export function createDb(databaseUrl: string, options: DbOptions = {}): Db {
    const url = new URL(databaseUrl);
    let signer: { getAuthToken(): Promise<string> } | null = null;
    const iamPassword = options.iamRegion ? async () => {
        if (!signer) {
            const { Signer } = await import('@aws-sdk/rds-signer');
            signer = new Signer({ hostname: url.hostname, port: Number(url.port || 5432), username: decodeURIComponent(url.username), region: options.iamRegion! });
        }
        return signer.getAuthToken();
    } : null;
    const pool = new pg.Pool({
        // With IAM sign-in, the parts of the address one by one: pg lets an address with no
        // password override the password given beside it, and the signed pass would be lost.
        ...(iamPassword ? {
            host: url.hostname, port: Number(url.port || 5432), user: decodeURIComponent(url.username),
            database: decodeURIComponent(url.pathname.slice(1)), password: iamPassword,
        } : { connectionString: databaseUrl }),
        // 20 connections: one sign-in may hold at most 8 (server.ts maxInFlight), so others keep room.
        max: 20, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000,
        ...(options.caFile ? { ssl: { ca: readFileSync(options.caFile, 'utf8'), rejectUnauthorized: true } } : {}),
        // No request holds a connection for long: a slow query or a stalled transaction is ended
        // by the database, so a few bad requests can't take all ten connections.
        statement_timeout: 10_000, idle_in_transaction_session_timeout: 15_000,
    });
    // A dropped idle connection must not crash the server.
    pool.on('error', (err) => console.error('[messaging] idle database connection failed:', err.message));
    return pool;
}

const DOWN = new Set(['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EHOSTUNREACH', 'EPIPE', '57P01', '57P02', '57P03']);

/** The database could not be reached, or dropped the connection (not a refusal or a bad query). */
export function isDatabaseDown(err: unknown): boolean {
    const code = (err as { code?: unknown })?.code;
    if (typeof code === 'string' && (DOWN.has(code) || code.startsWith('08'))) return true;
    return err instanceof Error && /timeout exceeded when trying to connect|Connection terminated|Query read timeout/i.test(err.message);
}

/** The 503 for a database that can't be reached, with the reason for the log: its code, or that it took too long. */
export const databaseUnavailable = (err: unknown) => {
    const code = (err as { code?: unknown })?.code;
    return unavailable('The messaging database', typeof code === 'string' ? code : 'no connection in time, or it was dropped');
};

/** A row-level security or permission refusal from Postgres. */
export const isRefusal = (err: unknown) => (err as { code?: unknown })?.code === '42501';

const pgArray = (items: readonly string[]) => `{${items.join(',')}}`;

/** The clinics in `clinic:doctor` links where the person is a doctor other than the clinic itself ('L:L' left out). */
export const doctorClinics = (links: readonly string[]) =>
    [...new Set(links.map((l) => l.split(':')).filter(([c, d]) => c && d && c !== d).map(([c]) => c!))];

/** Run `work` in one transaction as this person. Commits if it returns, rolls back if it throws. */
export async function withContext<T>(db: Db, ctx: RequestContext, work: (tx: Tx) => Promise<T>): Promise<T> {
    let tx: Tx;
    try {
        tx = await db.connect();
    } catch (err) {
        throw isDatabaseDown(err) ? databaseUnavailable(err) : err;
    }
    try {
        await tx.query('begin');
        await tx.query(
            `select set_config('app.user_id', $1, true),
                    set_config('app.provider_ids', $2, true),
                    set_config('app.doctor_links', $3, true),
                    set_config('app.doctor_clinics', $4, true)`,
            [ctx.userId, pgArray(ctx.providerIds), pgArray(ctx.doctorLinks), pgArray(doctorClinics(ctx.doctorLinks))],
        );
        const result = await work(tx);
        await tx.query('commit');
        return result;
    } catch (err) {
        await tx.query('rollback').catch(() => undefined);
        throw isDatabaseDown(err) ? databaseUnavailable(err) : err;
    } finally {
        tx.release();
    }
}
