// Settings, all from the environment. Nothing here is ever logged.
//
//   MESSAGING_DATABASE_URL  the messaging Postgres as the API login (default: local Docker)
//   SUPABASE_URL            Supabase project URL, used only to check sign-ins
//   SUPABASE_ANON_KEY       Supabase public (anon) key; never the service-role key
//   MESSAGING_DEMO          "1": accept the invented demo people instead of Supabase sign-ins.
//                           Refused unless the server listens on loopback and NODE_ENV is not production.
//   MESSAGING_DEV           "1": development against this computer's database with real Supabase
//                           sign-ins (npm run messaging:dev). Alerts go only to the test recipients,
//                           and dev-roles.json may lend accounts a clinic role here. Refused, like the
//                           demo, unless on loopback, with a local database, outside production.
//   MESSAGING_HOST, MESSAGING_PORT   where the server listens (default 127.0.0.1:5190)
//   MESSAGING_PAUSED        "on": messaging is paused. Every request, health included, answers
//                           503 {"error":"paused"} and the site says messages are temporarily
//                           unavailable; the hourly sweeps still run (deletions stay on time).
//                           On AWS: messaging/infra/pause.sh and resume.sh.
//
// On AWS (ADR 0023; the server's systemd unit sets these):
//   MESSAGING_DB_IAM        "on": sign in to the database with the server's AWS identity (IAM
//                           database auth), no password. Needs MESSAGING_DB_CA and AWS_REGION.
//   MESSAGING_DB_CA         the RDS certificate bundle: the connection is encrypted and checked
//   AWS_REGION              the database's region
//   MESSAGING_ALLOWED_ORIGINS  comma-separated site origins browsers may call the API from (CORS)
//
// Sending alerts (off unless MESSAGING_ALERTS_SEND=on; without it alerts are only recorded):
//   GHL_PIT_MEDSOCIETY                  the GHL private integration token (secret), the one the site uses
//   GHL_LOCATION_MEDSOCIETY             the GHL sub-account id (defaults to the MedSociety one)
//   MESSAGING_ALERTS_TO                 who hears what is meant for a clinic: "team" (one e-mail to
//                                       MESSAGING_ALERTS_TEAM_EMAIL) or "clinic" (its own alert contacts,
//                                       else its listing's phone and e-mail). Patients are always told
//                                       themselves. Required once alerts are live (no test recipient).
//   MESSAGING_ALERTS_TEAM_EMAIL         the team's address; required with MESSAGING_ALERTS_TO=team
//   MESSAGING_ALERTS_TEST_EMAIL         every e-mail alert goes here instead of where it was meant for
//   MESSAGING_ALERTS_TEST_PHONE         every phone alert goes here instead (with country code)
//   MESSAGING_ALERTS_WHATSAPP_TEMPLATE  GHL's id of the approved WhatsApp template; without it phone alerts are not sent
//   MESSAGING_SITE_URL                  where an alert's link leads (default https://medsociety.one)
//
// Reading busy times from Google Calendars, a clinic's or a doctor's own (ADR 0026; off without a client, except the
// demo, which then has invented calendars):
//   MESSAGING_GOOGLE_CLIENT_ID          the Google project's web client
//   MESSAGING_GOOGLE_CLIENT_SECRET      its secret
//   MESSAGING_GOOGLE_KEY                32 random bytes, base64 (openssl rand -base64 32): seals each
//                                       connection. Losing or changing it means every clinic connects
//                                       again. In the demo and development it can be left out.
//   MESSAGING_GOOGLE_RETURN_URL         the site's /appointments/google, exactly as the Google project
//                                       lists it (the demo and development know theirs)
// In demo mode a channel is sent only if it has a test recipient: the demo's own are invented.
//
// For local runs these can sit in messaging/api/.env.local (ignored by git); the two GHL
// values are also picked up from the site's own .env.local. See loadLocalEnv().
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

export interface Config {
    databaseUrl: string;
    supabaseUrl: string | null;
    supabaseAnonKey: string | null;
    demo: boolean;
    /** Development: local database, real sign-ins, alerts only to test recipients (MESSAGING_DEV=1). */
    dev: boolean;
    host: string;
    port: number;
    /** How to reach the database on AWS: IAM sign-in (region) and the CA that signs its certificate. */
    database: { iamRegion: string | null; caFile: string | null };
    /** Origins a browser may call the API from (the site, when it is on another address). */
    allowedOrigins: string[];
    /** Messaging is paused: every request answers 503 paused (MESSAGING_PAUSED=on). */
    paused: boolean;
    /** null: nobody can connect a Google Calendar. `client` null (demo only): invented calendars. */
    google: { client: { clientId: string; clientSecret: string } | null; key: Buffer; returnUrl: string } | null;
    /** null: alerts are recorded and nothing is sent. */
    alerts: {
        ghlToken: string;
        ghlLocation: string;
        testEmail: string | null;
        testPhone: string | null;
        /** Alerts meant for a clinic go here instead (MESSAGING_ALERTS_TO=team); null: to the clinic. */
        teamEmail: string | null;
        whatsappTemplate: string | null;
        siteUrl: string;
    } | null;
}

/** What a test recipient must look like (settings.sh checks the same before saving one). */
const TEST_EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const TEST_PHONE = /^\+?\d{8,15}$/;

/** The MedSociety GHL sub-account, as the site's own functions default to it. */
const GHL_LOCATION = 'HkBNfpRezC5hRkWJaeSx';

/**
 * LOCAL RUNS ONLY. Reads `KEY=value` lines from a file into the environment, without
 * replacing anything already set and without logging anything. `only`: take just these
 * keys (the site's .env.local holds much more than the API should see).
 */
export function loadLocalEnv(path: string, only?: readonly string[], env: NodeJS.ProcessEnv = process.env): void {
    if (env.NODE_ENV === 'production' || !existsSync(path)) return;
    for (const line of readFileSync(path, 'utf8').split('\n')) {
        const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
        if (!m || (only && !only.includes(m[1]!))) continue;
        const value = m[2]!.replace(/^(['"])(.*)\1$/, '$2');
        // The two test-recipient keys are kept even when empty: present-but-unusable makes loadConfig
        // refuse to start, while absent would mean "no test recipient" and send live alerts.
        const keepEmpty = m[1] === 'MESSAGING_ALERTS_TEST_EMAIL' || m[1] === 'MESSAGING_ALERTS_TEST_PHONE';
        if ((value || keepEmpty) && env[m[1]!] === undefined) env[m[1]!] = value;
    }
}

const LOCAL_DB = 'postgres://messaging_api:localdev@127.0.0.1:54340/messaging';
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
    const host = env.MESSAGING_HOST || '127.0.0.1';
    const port = Number(env.MESSAGING_PORT || 5190);
    const demo = env.MESSAGING_DEMO === '1';
    const databaseUrl = env.MESSAGING_DATABASE_URL || LOCAL_DB;
    // The demo hands out sign-ins to invented people, so it runs only where nothing real is:
    // on this computer, against a database on this computer, never in production.
    // The host as pg will use it: an address with options (?host=...) could point elsewhere, so the
    // demo and development refuse one.
    const databaseHost = (() => { try { const u = new URL(databaseUrl); return u.search ? '' : u.hostname; } catch { return ''; } })();
    if (demo && (!LOOPBACK.has(host) || !LOOPBACK.has(databaseHost) || env.NODE_ENV === 'production')) {
        throw new Error('MESSAGING_DEMO is only allowed on a loopback address, with a local database, outside production');
    }
    // Development lends roles from a local file and holds test messages: the same rule as the demo,
    // so it can never run against the AWS database or on the server.
    const dev = env.MESSAGING_DEV === '1';
    if (dev && demo) throw new Error('MESSAGING_DEV and MESSAGING_DEMO are not used together');
    if (dev && (!LOOPBACK.has(host) || !LOOPBACK.has(databaseHost) || env.NODE_ENV === 'production')) {
        throw new Error('MESSAGING_DEV is only allowed on a loopback address, with a local database, outside production');
    }
    const supabaseUrl = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').replace(/\/+$/, '') || null;
    const supabaseAnonKey = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || null;
    if (!demo && (!supabaseUrl || !supabaseAnonKey)) {
        throw new Error('SUPABASE_URL and SUPABASE_ANON_KEY are required unless MESSAGING_DEMO=1');
    }
    const text = (key: string) => env[key]?.trim() || null;
    const send = text('MESSAGING_ALERTS_SEND') === 'on';
    const ghlToken = text('GHL_PIT_MEDSOCIETY');
    if (send && !ghlToken) throw new Error('MESSAGING_ALERTS_SEND=on needs GHL_PIT_MEDSOCIETY');
    // A test recipient that is set but isn't a usable address or number must never read as "no
    // test recipient": that would send every alert to real clinics and patients. Refuse to start.
    const testEmail = text('MESSAGING_ALERTS_TEST_EMAIL')?.toLowerCase() ?? null;
    const testPhone = text('MESSAGING_ALERTS_TEST_PHONE')?.replace(/[\s().-]/g, '') ?? null;
    if (send) {
        const set = (key: string) => env[key] !== undefined;
        if (set('MESSAGING_ALERTS_TEST_EMAIL') && !(testEmail && TEST_EMAIL.test(testEmail))) {
            throw new Error('MESSAGING_ALERTS_TEST_EMAIL is set but is not an e-mail address: fix it or remove it (bash messaging/infra/settings.sh)');
        }
        if (set('MESSAGING_ALERTS_TEST_PHONE') && !(testPhone && TEST_PHONE.test(testPhone))) {
            throw new Error('MESSAGING_ALERTS_TEST_PHONE is set but is not a phone number (8 to 15 digits, with country code): fix it or remove it (bash messaging/infra/settings.sh)');
        }
    }
    // Who hears what is meant for a clinic. Live alerts need an explicit choice: a missing setting must
    // not start writing to every clinic, nor leave the team thinking it is told when it isn't.
    const alertsTo = text('MESSAGING_ALERTS_TO');
    const teamEmail = text('MESSAGING_ALERTS_TEAM_EMAIL')?.toLowerCase() ?? null;
    if (send) {
        if (alertsTo !== null && alertsTo !== 'team' && alertsTo !== 'clinic') throw new Error('MESSAGING_ALERTS_TO must be team or clinic');
        if (alertsTo === null && !demo && !dev && !testEmail && !testPhone) {
            throw new Error('MESSAGING_ALERTS_TO is required once alerts are live: team or clinic (bash messaging/infra/settings.sh)');
        }
        if (alertsTo === 'team' && !(teamEmail && TEST_EMAIL.test(teamEmail))) {
            throw new Error('MESSAGING_ALERTS_TO=team needs MESSAGING_ALERTS_TEAM_EMAIL, an e-mail address');
        }
    }
    // IAM sign-in sends a short-lived pass instead of a password: only over a connection whose
    // certificate is checked, so it can't be handed to anything but the real database.
    const iam = text('MESSAGING_DB_IAM') === 'on';
    const caFile = text('MESSAGING_DB_CA');
    const iamRegion = iam ? text('AWS_REGION') : null;
    if (iam && (!caFile || !iamRegion)) throw new Error('MESSAGING_DB_IAM=on needs MESSAGING_DB_CA and AWS_REGION');
    const allowedOrigins = (text('MESSAGING_ALLOWED_ORIGINS') ?? '').split(',').map((o) => o.trim()).filter(Boolean);
    for (const o of allowedOrigins) {
        const ok = (() => { try { const u = new URL(o); return u.origin === o && (u.protocol === 'https:' || LOOPBACK.has(u.hostname)); } catch { return false; } })();
        if (!ok) throw new Error(`MESSAGING_ALLOWED_ORIGINS: "${o}" is not an https origin`);
    }
    return {
        databaseUrl,
        supabaseUrl,
        supabaseAnonKey,
        demo,
        dev,
        host,
        port,
        database: { iamRegion, caFile },
        allowedOrigins,
        paused: text('MESSAGING_PAUSED') === 'on',
        google: googleConfig(text, demo, dev),
        alerts: send && ghlToken ? {
            ghlToken,
            ghlLocation: text('GHL_LOCATION_MEDSOCIETY') ?? GHL_LOCATION,
            testEmail,
            testPhone,
            teamEmail: alertsTo === 'team' ? teamEmail : null,
            whatsappTemplate: text('MESSAGING_ALERTS_WHATSAPP_TEMPLATE'),
            siteUrl: (text('MESSAGING_SITE_URL') ?? 'https://medsociety.one').replace(/\/+$/, ''),
        } : null,
    };
}

/** Google Calendar's settings, all or none: half of them must stop the start, not fail in front of a clinic. */
function googleConfig(text: (key: string) => string | null, demo: boolean, dev: boolean): Config['google'] {
    const [clientId, clientSecret] = [text('MESSAGING_GOOGLE_CLIENT_ID'), text('MESSAGING_GOOGLE_CLIENT_SECRET')];
    const local = demo ? 'http://localhost:5177/appointments/google' : dev ? 'http://localhost:5178/appointments/google' : null;
    const returnUrl = text('MESSAGING_GOOGLE_RETURN_URL') ?? local;
    if (!clientId && !clientSecret) return demo ? { client: null, key: createHash('sha256').update('demo').digest(), returnUrl: returnUrl! } : null;
    if (!clientId || !clientSecret) throw new Error('MESSAGING_GOOGLE_CLIENT_ID and MESSAGING_GOOGLE_CLIENT_SECRET go together');
    const ok = (() => { try { const u = new URL(returnUrl ?? ''); return u.pathname === '/appointments/google' && !u.search && !u.hash && (u.protocol === 'https:' || LOOPBACK.has(u.hostname)); } catch { return false; } })();
    if (!ok) throw new Error('MESSAGING_GOOGLE_RETURN_URL must be the site\'s https address ending in /appointments/google');
    const given = text('MESSAGING_GOOGLE_KEY');
    if (!given && !local) throw new Error('MESSAGING_GOOGLE_KEY is required (openssl rand -base64 32)');
    // On this computer only: made from the secret, so there is one thing less to set up.
    const key = given ? Buffer.from(given, 'base64') : createHash('sha256').update(`local:${clientSecret}`).digest();
    if (key.length !== 32) throw new Error('MESSAGING_GOOGLE_KEY must be 32 bytes in base64 (openssl rand -base64 32)');
    return { client: { clientId, clientSecret }, key, returnUrl: returnUrl! };
}
