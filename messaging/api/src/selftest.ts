// Self-test for step 1: who is signed in, and what the database then lets them see.
//   npm run selftest            needs the local messaging database (bash messaging/db/reset.sh)
//   npm run selftest -- --no-db  only the parts that need no database
// Supabase is never called: its answers come from a fake with invented ids.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { loadConfig } from './config.js';
import { demoResolver, parseDevRoles, supabaseResolver, withDevRoles, type RequestContext } from './context.js';
import { createDb, doctorClinics, withContext, type Db } from './db.js';
import { DEMO_PEOPLE } from './demo.js';
import { HttpError } from './errors.js';
import { demoDoctors, supabaseDoctors } from './doctors.js';
import { demoListings, supabaseListings } from './listings.js';
import { doctorChecks } from './selftest-doctors.js';
import { messageChecks } from './selftest-messages.js';
import { patientChecks, standingChecks } from './selftest-patients.js';
import { summaryTimeChecks } from './selftest-summary-time.js';
import { alertChecks, alertUnitChecks } from './selftest-alerts.js';
import { summaryChecks } from './selftest-summary.js';
import { consentChecks } from './selftest-consent.js';
import { hardeningChecks } from './selftest-hardening.js';
import { liveChecks } from './selftest-live.js';
import { visitChecks } from './selftest-visits.js';
import { setupChecks } from './selftest-setup.js';
import { calendarChecks } from './selftest-calendar.js';
import { appointmentChecks, busyClinicChecks, doctorAlertChecks, confirmationChecks, slotChecks } from './selftest-appointments.js';
import { doctorCalendarChecks, googleChecks, googleUnitChecks } from './selftest-google.js';
import { rightsChecks } from './selftest-rights.js';
import { threadChecks } from './selftest-threads.js';
import { workflowChecks } from './selftest-workflow.js';
import { createApp } from './server.js';
import { reachable } from './sweep.js';

let passed = 0;
async function check(label: string, fn: () => Promise<void> | void): Promise<void> {
    try {
        await fn();
        passed++;
        console.log(`ok   ${label}`);
    } catch (err) {
        console.error(`FAIL ${label}\n     ${err instanceof Error ? err.message : String(err)}`);
        process.exitCode = 1;
    }
}
async function rejectsWith(p: Promise<unknown>, status: number): Promise<void> {
    await assert.rejects(p, (e: unknown) => e instanceof HttpError && e.status === status);
}

// ---------------------------------------------------------------- fake Supabase

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USER = { patient: id(1), clinicOwner: id(2), doctor: id(3), doctorStaff: id(4), hotelOwner: id(5), insider: id(6), unconfirmed: id(7), anonymous: id(8) };
const L = { clinic: id(101), managedDoctor: id(102), doctor: id(103), otherClinic: id(104), hotel: id(105), insiderListing: id(106) };

interface World {
    owners: { user: string; provider_id: string; role: 'owner' | 'staff' }[];
    kinds: Record<string, string | null>;
    /** providers.status; a listing not named here is live. */
    statuses: Record<string, string>;
    links: { clinic_id: string; practitioner_id: string; status: 'active' | 'pending'; managed: boolean }[];
    /** Who is_app_admin() says yes to. */
    admins?: string[];
}
const world = (): World => ({
    owners: [
        { user: USER.clinicOwner, provider_id: L.clinic, role: 'owner' },
        { user: USER.doctor, provider_id: L.doctor, role: 'owner' },
        { user: USER.doctorStaff, provider_id: L.doctor, role: 'staff' },
        { user: USER.hotelOwner, provider_id: L.hotel, role: 'owner' },
    ],
    kinds: { [L.clinic]: 'clinic', [L.managedDoctor]: null, [L.doctor]: null, [L.otherClinic]: 'clinic', [L.hotel]: 'stay' },
    statuses: {},
    links: [
        { clinic_id: L.clinic, practitioner_id: L.managedDoctor, status: 'active', managed: true },
        { clinic_id: L.clinic, practitioner_id: L.doctor, status: 'active', managed: false },
        { clinic_id: L.otherClinic, practitioner_id: L.doctor, status: 'pending', managed: false },
    ],
});

// Tokens are "<user id>" or "<user id>.<exp seconds>" made to look like a JWT.
function token(user: string, expSeconds?: number): string {
    const payload = Buffer.from(JSON.stringify(expSeconds ? { exp: expSeconds } : {})).toString('base64url');
    return `${Buffer.from(user).toString('base64url')}.${payload}.sig`;
}

// ownersOpen: Supabase's rule on provider_owners has been widened so every row is readable,
// and only the request's own user_id filter keeps a person to their rows.
function fakeSupabase(w: World, mode: 'ok' | 'reject' | 'down' | 'error' = 'ok', ownersOpen = false) {
    const calls: string[] = [];
    const inList = (u: URL, key: string) => (u.searchParams.get(key) ?? '').replace(/^in\.\(|\)$/g, '').split(',');
    const fetch = (async (input: string | URL, init?: RequestInit) => {
        const u = new URL(String(input));
        calls.push(u.pathname);
        if (mode === 'down') throw new TypeError('fetch failed');
        if (mode === 'error') return new Response('{}', { status: 502 });
        const auth = new Headers(init?.headers).get('authorization') ?? '';
        const user = Buffer.from(auth.replace('Bearer ', '').split('.')[0] ?? '', 'base64url').toString();
        if (mode === 'reject' || !Object.values(USER).includes(user)) return new Response('{}', { status: 401 });
        const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
        switch (u.pathname) {
            // A clinic owner has a name on their account; the patient here has none, and is the one
            // with an e-mail. Everyone has confirmed their account, except: one who signed up and
            // never confirmed, and an anonymous sign-in (Supabase's is_anonymous).
            case '/auth/v1/user': return json({
                id: user,
                email_confirmed_at: user === USER.unconfirmed ? null : '2026-12-01T00:00:00Z',
                user_metadata: user === USER.clinicOwner ? { full_name: '  Marta Clínica  ' } : {},
                ...(user === USER.patient ? { email: 'paciente@correo-demo.example' } : {}),
                ...(user === USER.unconfirmed ? { email: 'sin-confirmar@correo-demo.example' } : {}),
                ...(user === USER.anonymous ? { is_anonymous: true } : {}),
            });
            case '/rest/v1/provider_owners': {
                // Row-level security: only your own rows (all rows when ownersOpen), then the
                // request's user_id filter as PostgREST applies it, plus one junk row to be ignored.
                const asked = u.searchParams.get('user_id');
                const visible = w.owners.filter((o) => (ownersOpen || o.user === user) && (asked === null || asked === `eq.${o.user}`));
                return json([...visible.map(({ provider_id, role }) => ({ provider_id, role })), { provider_id: 'junk', role: 'owner' }]);
            }
            case '/rest/v1/providers': {
                const ids = inList(u, 'id');
                return json(ids.filter((i) => i in w.kinds).map((i) => ({ id: i, kind: w.kinds[i], status: w.statuses[i] ?? 'live' })));
            }
            case '/rest/v1/clinic_practitioners': {
                let rows = w.links.filter((l) => l.status === 'active');
                if (u.searchParams.has('clinic_id')) rows = rows.filter((l) => inList(u, 'clinic_id').includes(l.clinic_id));
                if (u.searchParams.has('practitioner_id')) rows = rows.filter((l) => inList(u, 'practitioner_id').includes(l.practitioner_id));
                if (u.searchParams.get('managed') === 'eq.true') rows = rows.filter((l) => l.managed);
                return json(rows);
            }
            // Supabase's own answer to "is this an admin", for whoever's token was sent.
            case '/rest/v1/rpc/is_app_admin': return json(w.admins?.includes(user) ?? false);
            default: return new Response('{}', { status: 404 });
        }
    }) as typeof globalThis.fetch;
    return { fetch, calls };
}

function resolver(w: World, opts: { mode?: 'ok' | 'reject' | 'down' | 'error'; now?: () => number; ownersOpen?: boolean; down?: () => boolean } = {}) {
    const fake = fakeSupabase(w, opts.mode, opts.ownersOpen);
    return { r: supabaseResolver({ url: 'https://supabase.invalid', anonKey: 'anon', now: opts.now,
        fetch: (...a) => (opts.down?.() ? Promise.reject(new TypeError('fetch failed')) : fake.fetch(...a)) }), calls: fake.calls };
}
const bearer = (t: string) => `Bearer ${t}`;

async function supabaseChecks(): Promise<void> {
    await check('no Authorization header is a 401', () => rejectsWith(resolver(world()).r.resolve(undefined), 401));
    await check('a header that is not "Bearer <token>" is a 401', () => rejectsWith(resolver(world()).r.resolve('Basic abc'), 401));
    await check('admins: Supabase decides with the person\'s own token, asked every time; a refusal or an outage is never a yes', async () => {
        const w = world();
        w.admins = [USER.patient];
        const { r, calls } = resolver(w);
        const isAdmin = (user: string) => r.isAdmin!(bearer(token(user)));
        assert.deepEqual([await isAdmin(USER.patient), await isAdmin(USER.clinicOwner)], [true, false]);
        w.admins = [];
        assert.equal(await isAdmin(USER.patient), false, 'remembered after being removed');
        assert.deepEqual(calls, Array(3).fill('/rest/v1/rpc/is_app_admin'));
        await rejectsWith(r.isAdmin!(undefined), 401);
        await rejectsWith(resolver(w, { mode: 'reject' }).r.isAdmin!(bearer(token(USER.patient))), 401);
        await rejectsWith(resolver(w, { mode: 'down' }).r.isAdmin!(bearer(token(USER.patient))), 503);
        assert.equal(await withDevRoles(resolver(w).r, new Map()).isAdmin!(bearer(token(USER.patient))), false);
    });
    await check('a token Supabase rejects is a 401', () => rejectsWith(resolver(world(), { mode: 'reject' }).r.resolve(bearer(token(USER.patient))), 401));
    await check('a token not shaped like a sign-in, or already expired, is a 401 without asking Supabase', async () => {
        const { r, calls } = resolver(world());
        await rejectsWith(r.resolve('Bearer not-a-jwt'), 401);
        await rejectsWith(r.resolve(bearer(token(USER.patient, Math.floor(Date.now() / 1000) - 60))), 401);
        assert.equal(calls.length, 0, 'Supabase was asked');
    });
    await check('Supabase unreachable is a 503, never a guess', () => rejectsWith(resolver(world(), { mode: 'down' }).r.resolve(bearer(token(USER.patient))), 503));
    await check('Supabase failing is a 503', () => rejectsWith(resolver(world(), { mode: 'error' }).r.resolve(bearer(token(USER.patient))), 503));

    // Supabase slow for a few seconds (24 Dec 2026, on AWS): the first try got no answer in time.
    const stalling = (stalls: number, onlyPath?: string) => {
        const fake = fakeSupabase(world());
        let left = stalls;
        const tries: string[] = [];
        const slow = (async (input: string | URL, init?: RequestInit) => {
            const path = new URL(String(input)).pathname;
            tries.push(path);
            if (left > 0 && (!onlyPath || path === onlyPath)) {
                left -= 1;
                return new Promise<Response>((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason as Error)));
            }
            return fake.fetch(input, init);
        }) as typeof globalThis.fetch;
        return { slow, tries };
    };
    const heldOpen = async <T>(work: () => Promise<T>): Promise<T> => {
        const hold = setInterval(() => undefined, 1_000); // AbortSignal.timeout alone doesn't keep Node running
        try { return await work(); } finally { clearInterval(hold); }
    };
    const base = { url: 'https://supabase.invalid', anonKey: 'anon' };
    await check('one sign-in read that Supabase leaves hanging is asked again, and the person gets in', () => heldOpen(async () => {
        for (const path of ['/auth/v1/user', '/rest/v1/provider_owners', '/rest/v1/clinic_practitioners']) {
            const { slow, tries } = stalling(1, path);
            const ctx = await supabaseResolver({ ...base, fetch: slow, timeoutMs: 50 }).resolve(bearer(token(USER.clinicOwner)));
            assert.deepEqual(ctx.providerIds, [L.clinic, L.managedDoctor].sort(), path);
            assert.ok(tries.filter((x) => x === path).length >= 2, `${path} was not asked again`);
        }
    }));
    await check('left hanging twice it is a 503 whose reason names the service and path, never the person', () => heldOpen(async () => {
        const { slow, tries } = stalling(99, '/rest/v1/provider_owners');
        const err = await supabaseResolver({ ...base, fetch: slow, timeoutMs: 50 }).resolve(bearer(token(USER.patient))).then(() => null, (e: unknown) => e as HttpError);
        assert.equal(err?.status, 503);
        assert.match(err!.message, /^Supabase is unreachable \(\/rest\/v1\/provider_owners: no answer in time, 2 tries, \d+ms\)$/);
        assert.ok(!err!.message.includes(USER.patient));
        assert.deepEqual([err!.code, err!.extra], ['unavailable', {}], 'the reason would reach the person');
        assert.equal(tries.filter((x) => x === '/rest/v1/provider_owners').length, 2);
    }));
    await check('one sign-in never waits past its overall limit, however many reads are slow', () => heldOpen(async () => {
        const started = Date.now();
        await rejectsWith(supabaseResolver({ ...base, fetch: stalling(99).slow, timeoutMs: 10_000, questionMs: 300 }).resolve(bearer(token(USER.patient))), 503);
        assert.ok(Date.now() - started < 2_000, `waited ${Date.now() - started}ms`);
    }));
    await check('a refused sign-in is not asked twice, and a failing Supabase is, once', async () => {
        const no = resolver(world(), { mode: 'reject' });
        await rejectsWith(no.r.resolve(bearer(token(USER.patient))), 401);
        assert.equal(no.calls.length, 1);
        const bad = resolver(world(), { mode: 'error' });
        await rejectsWith(bad.r.resolve(bearer(token(USER.patient))), 503);
        assert.equal(bad.calls.length, 2);
    });
    await check('the listing check and a clinic\'s doctors survive one failed answer too', async () => {
        const once = (rows: unknown[]) => { let n = 0; return (async () => (n++ === 0 ? new Response('busy', { status: 503 }) : new Response(JSON.stringify(rows)))) as unknown as typeof globalThis.fetch; };
        assert.equal(await supabaseListings({ ...base, fetch: once([{ id: L.clinic, kind: 'clinic' }]) }).check(L.clinic), 'ok');
        assert.deepEqual(await supabaseDoctors({ ...base, fetch: once([]) }).list(L.clinic), []);
        const down = (async () => new Response('busy', { status: 503 })) as unknown as typeof globalThis.fetch;
        await rejectsWith(supabaseListings({ ...base, fetch: down }).check(L.clinic), 503);
        await rejectsWith(supabaseDoctors({ ...base, fetch: down }).list(L.clinic), 503);
    });
    await check('the sweeps wait for a database that is slow to answer at start, and give up after a few tries', async () => {
        const after = (failures: number) => { let n = 0; return { db: { query: async () => { if (n++ < failures) throw new Error('timeout'); } } as unknown as Db, asked: () => n }; };
        const late = after(2);
        assert.deepEqual([await reachable(late.db, 4, 1), late.asked()], [true, 3]);
        const never = after(99);
        assert.deepEqual([await reachable(never.db, 4, 1), never.asked()], [false, 4]);
    });

    await check('a patient gets no listings and no doctor links, in two calls', async () => {
        const { r, calls } = resolver(world());
        const ctx = await r.resolve(bearer(token(USER.patient)));
        assert.deepEqual([ctx.userId, ctx.providerIds, ctx.doctorLinks, ctx.source, ctx.name], [USER.patient, [], [], 'supabase', null]);
        assert.equal(calls.length, 2);
    });
    await check('a clinic owner gets the clinic and the doctor listing it manages, no doctor link', async () => {
        const ctx = await resolver(world()).r.resolve(bearer(token(USER.clinicOwner)));
        assert.deepEqual(ctx.providerIds, [L.clinic, L.managedDoctor].sort());
        assert.deepEqual(ctx.doctorLinks, []);
        assert.equal(ctx.name, 'Marta Clínica', 'their account name, trimmed, for colleagues to see on messages');
    });
    await check('a managed link from a clinic that is not live gives nothing (a self-listing waiting for review)', async () => {
        const w = world();
        w.statuses[L.clinic] = 'pending';
        const ctx = await resolver(w).r.resolve(bearer(token(USER.clinicOwner)));
        assert.deepEqual(ctx.providerIds, [L.clinic], 'a pending clinic picked up the doctor it "manages"');
    });
    await check('a managed link on a listing that is itself a clinic gives nothing', async () => {
        const w = world();
        w.kinds[L.managedDoctor] = 'clinic';
        assert.deepEqual((await resolver(w).r.resolve(bearer(token(USER.clinicOwner)))).providerIds, [L.clinic]);
        // Nor one called "one doctor" that has doctors of its own.
        const v = world();
        v.links.push({ clinic_id: L.managedDoctor, practitioner_id: L.doctor, status: 'active', managed: false });
        assert.deepEqual((await resolver(v).r.resolve(bearer(token(USER.clinicOwner)))).providerIds, [L.clinic]);
    });
    await check('front desk that links a listing of their own to the clinic and ticks "let it edit" gets none of the clinic', async () => {
        // The insider is on the clinic's front desk and owns a listing they made (pending, and a
        // "clinic" since it asked for a doctor); from the clinic's side they accepted and ticked the box.
        const w = world();
        w.owners.push({ user: USER.insider, provider_id: L.insiderListing, role: 'owner' });
        w.kinds[L.insiderListing] = 'clinic';
        w.statuses[L.insiderListing] = 'pending';
        w.links.push({ clinic_id: L.insiderListing, practitioner_id: L.clinic, status: 'active', managed: true });
        const ctx = await resolver(w).r.resolve(bearer(token(USER.insider)));
        assert.deepEqual(ctx.providerIds, [L.insiderListing], 'the insider got the clinic, and with it every patient conversation');
        // Live, it still gets nothing: the clinic is not one doctor's listing.
        w.statuses[L.insiderListing] = 'live';
        assert.deepEqual((await resolver(w).r.resolve(bearer(token(USER.insider)))).providerIds, [L.insiderListing]);
    });
    await check('a clinic link stops counting once the doctor\'s listing is no longer live (taken down after review)', async () => {
        const w = world();
        w.statuses[L.doctor] = 'pending';
        const ctx = await resolver(w).r.resolve(bearer(token(USER.doctor)));
        assert.ok(!ctx.doctorLinks.includes(`${L.clinic}:${L.doctor}`), 'still a doctor at the clinic, reading every patient there');
        assert.deepEqual(ctx.doctorLinks, [`${L.doctor}:${L.doctor}`], 'their own listing\'s conversations stay theirs');
    });
    await check('nor once the clinic is no longer live', async () => {
        const w = world();
        w.statuses[L.clinic] = 'hidden';
        assert.deepEqual((await resolver(w).r.resolve(bearer(token(USER.doctor)))).doctorLinks, [`${L.doctor}:${L.doctor}`]);
    });
    await check('a doctor gets their listing, its active clinic link and their own listing as doctor', async () => {
        const ctx = await resolver(world()).r.resolve(bearer(token(USER.doctor)));
        assert.deepEqual(ctx.providerIds, [L.doctor]);
        assert.deepEqual(ctx.doctorLinks, [`${L.clinic}:${L.doctor}`, `${L.doctor}:${L.doctor}`].sort());
    });
    await check('a clinic\'s owner who sets the listing to "one doctor" does not become its doctor while it has doctors', async () => {
        const w = world();
        w.kinds[L.clinic] = null;
        const ctx = await resolver(w).r.resolve(bearer(token(USER.clinicOwner)));
        assert.deepEqual(ctx.doctorLinks, [], 'calling a clinic a doctor opened its doctors\' assessments');
        assert.ok(ctx.providerIds.includes(L.clinic), 'still its front desk');
        // With no doctors of its own, a listing of that kind is one doctor, and its owner is that doctor.
        w.links = [];
        assert.deepEqual((await resolver(w).r.resolve(bearer(token(USER.clinicOwner)))).doctorLinks, [`${L.clinic}:${L.clinic}`]);
    });
    await check('the alert e-mail is the account\'s own', async () => {
        assert.equal((await resolver(world()).r.resolve(bearer(token(USER.patient)))).email, 'paciente@correo-demo.example');
        assert.equal((await resolver(world()).r.resolve(bearer(token(USER.doctor)))).email, null, 'no e-mail on the account, none made up');
    });
    await check('an account whose e-mail was never confirmed, or an anonymous sign-in, is a 401 (as the site\'s message box answers)', async () => {
        await rejectsWith(resolver(world()).r.resolve(bearer(token(USER.unconfirmed))), 401);
        await rejectsWith(resolver(world()).r.resolve(bearer(token(USER.anonymous))), 401);
    });
    await check('a pending clinic link gives nothing', async () => {
        const ctx = await resolver(world()).r.resolve(bearer(token(USER.doctor)));
        assert.ok(!ctx.doctorLinks.some((l) => l.startsWith(L.otherClinic)));
    });
    await check('front-desk staff on a doctor\'s listing get the listing but not the doctor link (no assessments)', async () => {
        const ctx = await resolver(world()).r.resolve(bearer(token(USER.doctorStaff)));
        assert.deepEqual([ctx.providerIds, ctx.doctorLinks], [[L.doctor], []]);
    });
    await check('owning a hotel listing gives no doctor link', async () => {
        const ctx = await resolver(world()).r.resolve(bearer(token(USER.hotelOwner)));
        assert.deepEqual([ctx.providerIds, ctx.doctorLinks], [[L.hotel], []]);
    });
    await check('listings come only from the person\'s own rows, even if Supabase\'s rule lets them see others', async () => {
        const open = await resolver(world(), { ownersOpen: true }).r.resolve(bearer(token(USER.patient)));
        assert.deepEqual([open.providerIds, open.doctorLinks], [[], []], 'a patient picked up other people\'s listings, and their patients');
        const doctor = await resolver(world(), { ownersOpen: true }).r.resolve(bearer(token(USER.doctor)));
        assert.deepEqual(doctor.providerIds, [L.doctor]);
    });
    await check('ids that are not uuids are ignored', async () => {
        const ctx = await resolver(world()).r.resolve(bearer(token(USER.clinicOwner)));
        assert.ok(!ctx.providerIds.includes('junk'));
    });

    await check('answers are cached for 60 seconds, then looked up again', async () => {
        let t = 1_000_000;
        const w = world();
        const { r, calls } = resolver(w, { now: () => t });
        await r.resolve(bearer(token(USER.doctor)));
        const first = calls.length;
        await r.resolve(bearer(token(USER.doctor)));
        assert.equal(calls.length, first, 'second call within 60 s should hit the cache');
        w.links = w.links.filter((l) => l.practitioner_id !== L.doctor);  // the clinic removes the doctor
        t += 61_000;
        const ctx = await r.resolve(bearer(token(USER.doctor)));
        assert.ok(calls.length > first, 'should look up again after 60 s');
        assert.deepEqual(ctx.doctorLinks, [`${L.doctor}:${L.doctor}`], 'a removed clinic link is gone after the cache expires');
    });
    await check('asked to look anew, it does not answer from the cache, and everyone after gets the new answer; if Supabase is down, the one it had stands', async () => {
        const w = world();
        let down = false;
        const { r, calls } = resolver(w, { down: () => down });
        const who = bearer(token(USER.doctor));
        await r.resolve(who);
        w.links = w.links.filter((l) => l.practitioner_id !== L.doctor);
        down = true;
        await rejectsWith(r.resolve(who, true), 503);
        assert.ok((await r.resolve(who)).doctorLinks.length === 2, 'the answer it had was thrown away');
        down = false;
        const mine = [`${L.doctor}:${L.doctor}`];
        assert.deepEqual((await r.resolve(who, true)).doctorLinks, mine);
        const asked = calls.length;
        assert.deepEqual([(await r.resolve(who)).doctorLinks, calls.length], [mine, asked]);
    });
    await check('the cache never outlives the token: once it has expired it is refused, without asking Supabase', async () => {
        let t = 1_000_000;
        const { r, calls } = resolver(world(), { now: () => t });
        const short = token(USER.patient, Math.floor((t + 10_000) / 1000));
        await r.resolve(bearer(short));
        const asked = calls.length;
        t += 11_000;
        await rejectsWith(r.resolve(bearer(short)), 401);
        assert.equal(calls.length, asked, 'an expired token was served from the cache or sent to Supabase');
    });
    await check('many requests with one token at once share one lookup', async () => {
        const { r, calls } = resolver(world());
        await Promise.all(Array.from({ length: 10 }, () => r.resolve(bearer(token(USER.patient)))));
        assert.equal(calls.filter((c) => c === '/auth/v1/user').length, 1);
    });
}

// ---------------------------------------------------------------- demo and config

async function demoAndConfigChecks(): Promise<void> {
    const demo = demoResolver();
    await check('demo: Ana is a patient with no access', async () => {
        const ctx = await demo.resolve('Bearer demo:b1000000-0000-4000-8000-000000000001');
        assert.deepEqual([ctx.providerIds, ctx.doctorLinks, ctx.source], [[], [], 'demo']);
    });
    await check('demo: Dr. López has his Juárez link', async () => {
        const ctx = await demo.resolve('Bearer demo:e1000000-0000-4000-8000-000000000001');
        assert.deepEqual(ctx.doctorLinks, ['c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001']);
    });
    await check('demo: an unknown person is a 401', () => rejectsWith(demo.resolve('Bearer demo:00000000-0000-4000-8000-000000000999'), 401));
    await check('demo: a real-looking token is a 401', () => rejectsWith(demo.resolve(`Bearer ${token(USER.patient)}`), 401));
    await check('demo mode is refused on a non-loopback address', () =>
        assert.throws(() => loadConfig({ MESSAGING_DEMO: '1', MESSAGING_HOST: '0.0.0.0' })));
    await check('demo mode is refused in production', () =>
        assert.throws(() => loadConfig({ MESSAGING_DEMO: '1', NODE_ENV: 'production' })));
    await check('without demo mode, Supabase settings are required', () => assert.throws(() => loadConfig({})));
    await check('AWS: IAM database sign-in needs the CA file and the region; origins must be https', () => {
        const base = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'k' };
        assert.throws(() => loadConfig({ ...base, MESSAGING_DB_IAM: 'on', AWS_REGION: 'us-west-2' }), /MESSAGING_DB_CA/);
        assert.throws(() => loadConfig({ ...base, MESSAGING_DB_IAM: 'on', MESSAGING_DB_CA: '/ca.pem' }), /AWS_REGION/);
        assert.deepEqual(loadConfig({ ...base, MESSAGING_DB_IAM: 'on', MESSAGING_DB_CA: '/ca.pem', AWS_REGION: 'us-west-2' }).database, { iamRegion: 'us-west-2', caFile: '/ca.pem' });
        assert.deepEqual(loadConfig({ ...base }).database, { iamRegion: null, caFile: null }, 'locally: a password and no certificate check');
        assert.deepEqual(loadConfig({ ...base, MESSAGING_ALLOWED_ORIGINS: 'https://medsociety.one, https://www.medsociety.one' }).allowedOrigins, ['https://medsociety.one', 'https://www.medsociety.one']);
        for (const bad of ['http://medsociety.one', 'https://medsociety.one/', '*', 'medsociety.one']) {
            assert.throws(() => loadConfig({ ...base, MESSAGING_ALLOWED_ORIGINS: bad }), /MESSAGING_ALLOWED_ORIGINS/, bad);
        }
    });
    await check('alerts: a test recipient that is set but unusable stops the API, never sends live', () => {
        const on = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'k', MESSAGING_ALERTS_SEND: 'on', GHL_PIT_MEDSOCIETY: 't' };
        for (const bad of ['-', '.', '()', '( )', ' ', ' ', '1234567', '+1 555 01', 'n/a', '5550001x', '1234567890123456']) {
            assert.throws(() => loadConfig({ ...on, MESSAGING_ALERTS_TEST_PHONE: bad }), /MESSAGING_ALERTS_TEST_PHONE/, JSON.stringify(bad));
        }
        for (const bad of ['', ' ', '\r', ' ', 'none', 'a@b', '@x.co', 'a b@x.co']) {
            assert.throws(() => loadConfig({ ...on, MESSAGING_ALERTS_TEST_EMAIL: bad }), /MESSAGING_ALERTS_TEST_EMAIL/, JSON.stringify(bad));
        }
        const ok = loadConfig({ ...on, MESSAGING_ALERTS_TEST_PHONE: '+1 (555) 000-0001', MESSAGING_ALERTS_TEST_EMAIL: ' Tester@Example.org ' }).alerts!;
        assert.equal(ok.testPhone, '+15550000001');
        assert.equal(ok.testEmail, 'tester@example.org');
        const live = loadConfig({ ...on, MESSAGING_ALERTS_TO: 'clinic' }).alerts!;
        assert.equal(live.testEmail, null); assert.equal(live.testPhone, null);
        assert.doesNotThrow(() => loadConfig({ SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'k', MESSAGING_ALERTS_TEST_PHONE: '-' }), 'alerts off: not used');
    });
    await check('development mode runs only on this computer: loopback, a local database, not production, not with the demo', () => {
        const base = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'k', MESSAGING_DEV: '1' };
        assert.equal(loadConfig(base).dev, true);
        assert.equal(loadConfig({ ...base, MESSAGING_DEV: undefined }).dev, false);
        assert.throws(() => loadConfig({ ...base, MESSAGING_HOST: '0.0.0.0' }), /MESSAGING_DEV/);
        assert.throws(() => loadConfig({ ...base, NODE_ENV: 'production' }), /MESSAGING_DEV/);
        assert.throws(() => loadConfig({ ...base, MESSAGING_DATABASE_URL: 'postgres://messaging_api@messaging.abc.us-west-2.rds.amazonaws.com:5432/messaging' }), /MESSAGING_DEV/, 'never against the AWS database');
        assert.throws(() => loadConfig({ ...base, MESSAGING_DEMO: '1' }), /not used together/);
    });
    await check('development roles: lent only to the confirmed e-mail named, on top of what Supabase gives', async () => {
        const roles = parseDevRoles({
            _about: 'ignored',
            'Desk@Test.Example': { frontDesk: [L.clinic] },
            'doc@test.example': { doctor: [{ listing: L.doctor, clinic: L.clinic }] },
        });
        const as = (email: string | null) => withDevRoles({ resolve: async () => ({ userId: USER.patient, providerIds: [L.hotel], doctorLinks: [], source: 'supabase', name: null, email }) }, roles).resolve('Bearer x');
        assert.deepEqual((await as('desk@test.example')).providerIds, [L.clinic, L.hotel].sort(), 'e-mail matched without case');
        const doc = await as('doc@test.example');
        assert.deepEqual([doc.providerIds, doc.doctorLinks], [[L.doctor, L.hotel].sort(), [`${L.clinic}:${L.doctor}`, `${L.doctor}:${L.doctor}`].sort()]);
        assert.deepEqual((await as('someone@test.example')).providerIds, [L.hotel], 'nobody else gets anything');
        assert.deepEqual((await as(null)).providerIds, [L.hotel], 'an unconfirmed e-mail (null) gets nothing');
        for (const bad of [[], { 'x@y.z': { frontDesk: ['not-an-id'] } }, { 'x@y.z': { doctor: [{ clinic: L.clinic }] } }, { 'no-email': { frontDesk: [] } }]) {
            assert.throws(() => parseDevRoles(bad), /dev-roles.json/, JSON.stringify(bad));
        }
    });
    await check('AWS: with IAM sign-in the pool signs each connection with a pass and checks the certificate', async () => {
        const ca = join(mkdtempSync(join(tmpdir(), 'msg-ca-')), 'ca.pem');
        writeFileSync(ca, '-----BEGIN CERTIFICATE-----\ntest\n-----END CERTIFICATE-----\n');
        const pool = createDb('postgres://messaging_api@db.example.invalid:5432/messaging', { iamRegion: 'us-west-2', caFile: ca }) as unknown as pg.Pool & { options: pg.PoolConfig };
        try {
            const client = new pg.Client(pool.options) as pg.Client & { password: unknown; ssl: unknown; host: string; user: string; database: string };
            assert.equal(typeof client.password, 'function', 'the IAM pass was dropped: every connection to RDS would fail');
            assert.deepEqual([client.host, client.user, client.database], ['db.example.invalid', 'messaging_api', 'messaging']);
            assert.equal((client.ssl as unknown as { rejectUnauthorized?: boolean }).rejectUnauthorized, true);
        } finally {
            await pool.end();
        }
    });
    await check('demo mode on loopback starts with the local database', () =>
        assert.equal(loadConfig({ MESSAGING_DEMO: '1' }).databaseUrl.includes('127.0.0.1:54340'), true));
}

// ---------------------------------------------------------------- database and server

async function databaseChecks(): Promise<void> {
    const db = createDb(loadConfig({ MESSAGING_DEMO: '1' }).databaseUrl);
    try {
        await db.query('select 1');
    } catch {
        console.error('FAIL the local messaging database is not running: bash messaging/db/reset.sh (or pass --no-db)');
        process.exitCode = 1;
        await db.end();
        return;
    }
    const demo = demoResolver();
    const as = (userId: string) => demo.resolve(`Bearer demo:${userId}`);
    const ana = await as('b1000000-0000-4000-8000-000000000001');
    const lopez = await as('e1000000-0000-4000-8000-000000000001');
    const tijuana = await as('f1000000-0000-4000-8000-000000000003');
    const count = (ctx: RequestContext, sql: string) =>
        withContext(db, ctx, async (tx) => Number((await tx.query<{ n: string }>(sql)).rows[0]?.n));

    try {
        await check('database: Ana sees her 2 conversations (one per clinic)', async () =>
            assert.equal(await count(ana, 'select count(*) n from messaging.conversations'), 2));
        await check('database: Dr. López sees every conversation at his clinic (ADR 0022), none elsewhere', async () =>
            assert.equal(await count(lopez, 'select count(*) n from messaging.conversations'), 2));
        await check('database: the clinics a doctor works at leave out their own listing (L:L)', async () => {
            assert.deepEqual(doctorClinics(['c1:d1', 'd3:d3', 'c1:d2', 'c2:d1']), ['c1', 'c2']);
            assert.deepEqual(doctorClinics([]), []);
            assert.equal(await count(lopez, "select count(*) n from unnest(messaging.app_doctor_clinics()) c where c = 'c1000000-0000-4000-8000-000000000001'"), 1);
        });
        await check('database: the context is gone after the transaction', async () => {
            await count(ana, 'select 1 n');
            const tx = await db.connect();
            try {
                const v = (await tx.query<{ v: string | null }>("select current_setting('app.user_id', true) v")).rows[0]?.v;
                assert.ok(!v, 'app.user_id must be empty outside a request');
                assert.equal(Number((await tx.query<{ n: string }>('select count(*) n from messaging.conversations')).rows[0]?.n), 0);
            } finally {
                tx.release();
            }
        });
        await check('database: 40 requests at once from different people never mix', async () => {
            const people = [ana, lopez, tijuana];
            const expected = [2, 2, 1];
            const results = await Promise.all(Array.from({ length: 40 }, (_, i) =>
                count(people[i % 3]!, 'select count(*) n from messaging.conversations').then((n) => [i % 3, n] as const)));
            for (const [who, n] of results) assert.equal(n, expected[who]);
        });
        await check('database: a failed request leaves nothing behind', async () => {
            await assert.rejects(withContext(db, ana, async (tx) => {
                await tx.query(
                    `insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
                     values ('a0000000-0000-4000-8000-000000000002', $1, 'patient', 'rolled back (selftest)')`, [ana.userId]);
                throw new Error('boom');
            }));
            assert.equal(await count(ana, "select count(*) n from messaging.messages where body = 'rolled back (selftest)'"), 0);
        });

        const server = createApp({ db, resolver: demo, listings: demoListings(), doctors: demoDoctors(), demo: true }).listen(0, '127.0.0.1');
        await new Promise((ok) => server.once('listening', ok));
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const get = (path: string, t?: string) => fetch(base + path, t ? { headers: { authorization: `Bearer ${t}` } } : {});
        try {
            await check('server: /v1/health answers', async () => assert.equal((await get('/v1/health')).status, 200));
            await check('server: health asks the database at most once in 2 seconds, so a flood of checks keeps no connection from real requests', async () => {
                let asked = 0;
                const counting = new Proxy(db, {
                    get(target, prop) {
                        if (prop === 'query') return (...args: Parameters<typeof db.query>) => { asked += 1; return (target.query as (...a: unknown[]) => unknown)(...args); };
                        const v = Reflect.get(target, prop);
                        return typeof v === 'function' ? v.bind(target) : v;
                    },
                });
                const one = createApp({ db: counting, resolver: demo, listings: demoListings(), doctors: demoDoctors(), demo: true }).listen(0, '127.0.0.1');
                await new Promise((ok) => one.once('listening', ok));
                try {
                    const at = `http://127.0.0.1:${(one.address() as AddressInfo).port}/v1/health`;
                    for (let i = 0; i < 5; i++) assert.equal((await fetch(at)).status, 200);
                    assert.equal(asked, 1);
                } finally {
                    one.close();
                }
            });
            await check('listings: a listing whose contacts Supabase can\'t give now is unknown (null), never "no contacts"', async () => {
                const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
                const id = '00000000-0000-4000-8000-000000000001';
                assert.equal(await supabaseListings({ url: 'https://x.invalid', anonKey: 'k', fetch: answer(429, {}) }).contacts(id), null);
                assert.equal(await supabaseListings({ url: 'https://x.invalid', anonKey: 'k', fetch: (async () => { throw new Error('down'); }) as unknown as typeof fetch }).contacts(id), null);
                assert.deepEqual(await supabaseListings({ url: 'https://x.invalid', anonKey: 'k', fetch: answer(200, { phone: null, email: null }) }).contacts(id), []);
                assert.deepEqual(await supabaseListings({ url: 'https://x.invalid', anonKey: 'k', fetch: answer(200, { phone: '+52 656 111 2222', email: 'A@Clinica-Demo.example' }) }).contacts(id),
                    [{ channel: 'phone', value: '+526561112222' }, { channel: 'email', value: 'a@clinica-demo.example' }]);
            });
            await check('server: a request whose address can\'t be read is answered 400, and the server keeps running', async () => {
                const port = (server.address() as AddressInfo).port;
                for (const target of ['//a:b', '//a:b/v1/health', 'http://[', '//%5B']) {
                    const first = await new Promise<string>((ok, fail) => {
                        const sock = connect(port, '127.0.0.1', () => sock.end(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`));
                        let data = '';
                        sock.on('data', (c) => { data += c; });
                        sock.on('end', () => ok(data.split('\r\n')[0] ?? ''));
                        sock.on('error', fail);
                    });
                    assert.match(first, /^HTTP\/1\.1 400/, target);
                }
                assert.equal((await get('/v1/health')).status, 200, 'the server went down');
            });
            await check('server: CORS answers the site\'s origin only, without credentials; other origins get no permission', async () => {
                const site = createApp({ db, resolver: demo, listings: demoListings(), doctors: demoDoctors(), demo: true, allowedOrigins: ['https://medsociety.one'] }).listen(0, '127.0.0.1');
                await new Promise((ok) => site.once('listening', ok));
                const at = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
                try {
                    const pre = await fetch(`${at}/v1/threads`, { method: 'OPTIONS', headers: { origin: 'https://medsociety.one', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization, content-type' } });
                    assert.equal(pre.status, 204);
                    assert.equal(pre.headers.get('access-control-allow-origin'), 'https://medsociety.one');
                    assert.match(pre.headers.get('access-control-allow-headers') ?? '', /authorization/);
                    assert.equal(pre.headers.get('access-control-allow-credentials'), null, 'bearer tokens only, never cookies');
                    const evil = await fetch(`${at}/v1/threads`, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' } });
                    assert.deepEqual([evil.status, evil.headers.get('access-control-allow-origin')], [403, null]);
                    const read = await fetch(`${at}/v1/health`, { headers: { origin: 'https://evil.example' } });
                    assert.equal(read.headers.get('access-control-allow-origin'), null, 'a browser on another site cannot read the answer');
                    assert.equal((await fetch(`${at}/v1/health`, { headers: { origin: 'https://medsociety.one' } })).headers.get('access-control-allow-origin'), 'https://medsociety.one');
                    assert.equal((await get('/v1/health')).headers.get('access-control-allow-origin'), null, 'with no origins set, none is allowed');
                } finally {
                    site.close();
                }
            });
            await check('server: paused, every request answers 503 paused, health included; the site\'s origin still reads it', async () => {
                const paused = createApp({ db, resolver: demo, listings: demoListings(), doctors: demoDoctors(), demo: true, allowedOrigins: ['https://medsociety.one'], paused: true }).listen(0, '127.0.0.1');
                await new Promise((ok) => paused.once('listening', ok));
                const at = `http://127.0.0.1:${(paused.address() as AddressInfo).port}`;
                try {
                    const ana = { authorization: 'Bearer demo:b1000000-0000-4000-8000-000000000001', origin: 'https://medsociety.one' };
                    for (const [method, path] of [['GET', '/v1/health'], ['GET', '/v1/threads'], ['GET', '/v1/me'], ['POST', '/v1/threads']] as const) {
                        const res = await fetch(at + path, { method, headers: { ...ana, 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
                        assert.deepEqual([res.status, await res.json()], [503, { error: 'paused' }], `${method} ${path}`);
                        assert.equal(res.headers.get('access-control-allow-origin'), 'https://medsociety.one', 'the site can read that it is paused');
                    }
                } finally {
                    paused.close();
                }
            });
            await check('MESSAGING_PAUSED=on pauses; anything else does not', () => {
                const base = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'k' };
                assert.equal(loadConfig({ ...base, MESSAGING_PAUSED: 'on' }).paused, true);
                for (const v of [undefined, 'off', '', 'yes']) assert.equal(loadConfig({ ...base, MESSAGING_PAUSED: v }).paused, false, String(v));
            });
            await check('server: /v1/me without a sign-in is a 401', async () => assert.equal((await get('/v1/me')).status, 401));
            await check('server: /v1/me for Dra. Soto shows her listing and her own doctor link', async () => {
                const res = await get('/messaging-api/v1/me', 'demo:e1000000-0000-4000-8000-000000000003');
                assert.equal(res.status, 200);
                const body = await res.json() as { userId: string; listings: string[]; doctorAt: { clinicId: string; doctorId: string }[]; demo?: { name: string } };
                assert.equal(body.userId, 'e1000000-0000-4000-8000-000000000003');
                assert.deepEqual(body.listings, ['d1000000-0000-4000-8000-000000000003']);
                assert.deepEqual(body.doctorAt, [{ clinicId: 'd1000000-0000-4000-8000-000000000003', doctorId: 'd1000000-0000-4000-8000-000000000003' }]);
                assert.equal(body.demo?.name, 'Dra. Demo Soto');
            });
            await check('server: the demo picker lists the 9 invented people', async () => {
                const body = await (await get('/v1/demo/people')).json() as { people: unknown[] };
                assert.equal(body.people.length, DEMO_PEOPLE.length);
            });
            await check('server: an unknown path is a 404', async () => assert.equal((await get('/v1/nope')).status, 404));
            await check('server: every answer carries a request id and is never cached', async () => {
                const res = await get('/v1/health');
                assert.ok(res.headers.get('x-request-id'));
                assert.equal(res.headers.get('cache-control'), 'no-store');
            });
        } finally {
            server.close();
        }
        const realServer = createApp({ db, resolver: demo, listings: demoListings(), doctors: demoDoctors(), demo: false }).listen(0, '127.0.0.1');
        await new Promise((ok) => realServer.once('listening', ok));
        await check('server: without demo mode there is no demo picker', async () => {
            const res = await fetch(`http://127.0.0.1:${(realServer.address() as AddressInfo).port}/v1/demo/people`);
            assert.equal(res.status, 404);
        });
        realServer.close();
        await threadChecks(db, check);
        await doctorChecks(db, check);
        await summaryChecks(db, check);
        await patientChecks(db, check);
        await messageChecks(db, check);
        await summaryTimeChecks(db, check);
        await alertChecks(db, check);
        await liveChecks(db, check);
        await visitChecks(db, check);
        await setupChecks(db, check);
        await calendarChecks(db, check);
        await consentChecks(db, check);
        await workflowChecks(db, check);
        await hardeningChecks(db, check);
        // Last: it deletes Ana's conversations.
        await appointmentChecks(db, check);
        await doctorAlertChecks(db, check);
        await confirmationChecks(db, check);
        await busyClinicChecks(db, check);
        await googleChecks(db, check);
        await doctorCalendarChecks(db, check);
        await rightsChecks(db, check);
    } finally {
        await db.end();
    }
}

console.log = ((orig) => (...args: unknown[]) => {
    // Keep the server's request log out of the test output.
    if (typeof args[0] === 'string' && args[0].startsWith('[messaging]')) return;
    orig(...args);
})(console.log);

await supabaseChecks();
await demoAndConfigChecks();
await standingChecks(check);
await alertUnitChecks(check);
await slotChecks(check);
await googleUnitChecks(check);
if (!process.argv.includes('--no-db')) await databaseChecks();
console.info(process.exitCode ? `\nFAILED (${passed} passed)` : `\nall ${passed} checks passed`);
