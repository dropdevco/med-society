// Who is asking, and which listings and doctor links they hold. This is what the
// database's row-level security works from (see db.ts and 0001_messaging.sql).
//
// From a Supabase sign-in, using only the person's own token and the public anon key:
//   1. GET /auth/v1/user                       -> the user id (a bad or expired token is a 401)
//   2. provider_owners, user_id = theirs        -> listings they run, as owner or front desk (staff)
//   3. clinic_practitioners, active and managed -> doctors' listings one of their clinics manages,
//      counted only for a live clinic and a listing that is one doctor's (managedDoctorListings)
//      (2 and 3 together are app.provider_ids: Supabase's manages_provider(), minus the links
//      that box was never meant to make)
//   4. providers.kind for listings they own     -> which are doctors' listings (kind is null)
//   5. clinic_practitioners, active, on those   -> app.doctor_links 'clinic:doctor' (only while the
//      doctor's listing and the clinic are both live), plus 'L:L'
//      for each doctor's listing L they own, as owner. Front-desk staff on a doctor's listing
//      get the listing (front desk) but not the doctor link, so they never see assessments.
//      A listing that has doctors of its own (it is someone's clinic_id) is a clinic whatever
//      its kind says, so its owner gets no 'L:L': calling a clinic "one doctor" must not
//      open its doctors' assessments. The database refuses the same thing on its own.
// Answers are cached for 60 seconds per token (never longer than the token lives), so a
// removed clinic link or team member stops working within a minute. If Supabase cannot be
// reached the request fails with 503; it is never answered with less checking.
import { createHash } from 'node:crypto';
import { DEMO_PEOPLE } from './demo.js';
import { HttpError, unauthorized, unavailable } from './errors.js';
import { askSupabase, deadline } from './supabase.js';

export interface RequestContext {
    userId: string;
    providerIds: string[];
    doctorLinks: string[];
    source: 'supabase' | 'demo';
    /** The person's own name from their account, put on the messages they send so colleagues see who wrote. */
    name: string | null;
    /** The account's e-mail: where a patient is told the clinic answered. Kept in the messaging database only. */
    email: string | null;
}

export interface ContextResolver {
    /** `anew`: asks again instead of answering with what was heard in the last minute. */
    resolve(authorization: string | undefined, anew?: boolean): Promise<RequestContext>;
    /**
     * Whether whoever signed in is one of MedSociety's admins (Supabase's is_app_admin()). Asked every
     * time, never remembered, so an admin removed there loses this at once. Absent: nobody is (the demo).
     */
    isAdmin?(authorization: string | undefined): Promise<boolean>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

function bearerToken(authorization: string | undefined): string {
    const m = /^Bearer\s+(\S{1,4096})$/i.exec(authorization ?? '');
    if (!m?.[1]) throw unauthorized();
    return m[1];
}

// ---------------------------------------------------------------- demo people

/** LOCAL DEMO ONLY: "Authorization: Bearer demo:<user id>" for the invented people in seed.sql. */
export function demoResolver(): ContextResolver {
    return {
        async resolve(authorization) {
            const token = bearerToken(authorization);
            const id = token.startsWith('demo:') ? token.slice(5) : '';
            const person = DEMO_PEOPLE.find((p) => p.userId === id);
            if (!person) throw unauthorized();
            return { userId: person.userId, providerIds: [...person.providerIds], doctorLinks: [...person.doctorLinks], source: 'demo', name: person.sendsAs ?? person.name, email: person.email ?? null };
        },
    };
}

// ---------------------------------------------------------------- Supabase

export interface SupabaseResolverOptions {
    url: string;
    anonKey: string;
    fetch?: typeof fetch;
    now?: () => number;
    ttlMs?: number;
    /** One try's limit, and the whole sign-in's (supabase.ts has the defaults). */
    timeoutMs?: number;
    questionMs?: number;
    maxEntries?: number;
}

/** When the token itself says it expires, in ms; null if it cannot tell. Not a verification. */
function tokenExpiry(token: string): number | null {
    try {
        const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: unknown };
        return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
    } catch {
        return null;
    }
}

export function supabaseResolver(opts: SupabaseResolverOptions): ContextResolver {
    const doFetch = opts.fetch ?? globalThis.fetch;
    const now = opts.now ?? Date.now;
    const ttlMs = opts.ttlMs ?? 60_000;
    const maxEntries = opts.maxEntries ?? 5_000;
    const cache = new Map<string, { ctx: RequestContext; expires: number }>();
    const inflight = new Map<string, Promise<RequestContext>>();

    type Get = (path: string) => Promise<unknown>;
    /** Reads as this person; all of one sign-in's reads share one time limit. */
    function reader(token: string): Get {
        const until = deadline(opts.questionMs);
        const headers = { apikey: opts.anonKey, Authorization: `Bearer ${token}`, Accept: 'application/json' };
        return async (path) => {
            const { status, body } = await askSupabase(`${opts.url}${path}`, { fetch: doFetch, headers, until, tryMs: opts.timeoutMs });
            if (status === 401 || status === 403) throw unauthorized();
            if (status >= 300) throw unavailable('Supabase', `${path.split('?')[0]}: answered ${status}`);
            return body;
        };
    }

    const rows = (v: unknown): Record<string, unknown>[] =>
        Array.isArray(v) ? v.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object') : [];
    const list = (ids: Iterable<string>) => `(${[...ids].join(',')})`;

    /**
     * The doctors' listings a clinic of theirs manages ("let the clinic edit my profile"), whose
     * conversations its team then answers. A managed link only counts when it is what that box
     * is for: a live clinic managing one doctor's own listing. Not a listing that is itself a
     * clinic (its kind says so, or it has doctors of its own), and not from a clinic that is
     * not live (a self-listing still waiting for review). Supabase has let any member of the
     * doctor's listing tick the box; without this, a front-desk member could hand a whole
     * clinic's conversations to a listing they made themselves, and keep them after leaving.
     * The listings' status and kind are read with the person's own token: a pending clinic of
     * theirs is visible to them as pending, and one they can't see counts as not live.
     */
    async function managedDoctorListings(links: Record<string, unknown>[], get: Get): Promise<string[]> {
        const pairs = links.filter((r) => isUuid(r.clinic_id) && isUuid(r.practitioner_id))
            .map((r) => ({ clinic: r.clinic_id as string, doctor: r.practitioner_id as string }));
        if (pairs.length === 0) return [];
        const doctors = new Set(pairs.map((p) => p.doctor));
        const ids = new Set([...doctors, ...pairs.map((p) => p.clinic)]);
        const [listings, ownDoctors] = await Promise.all([
            get(`/rest/v1/providers?select=id,kind,status&id=in.${list(ids)}`),
            get(`/rest/v1/clinic_practitioners?select=clinic_id&clinic_id=in.${list(doctors)}&status=eq.active`),
        ]);
        const byId = new Map(rows(listings).filter((r) => isUuid(r.id)).map((r) => [r.id as string, r]));
        const hasDoctors = new Set(rows(ownDoctors).map((r) => r.clinic_id).filter(isUuid));
        return pairs
            .filter(({ clinic, doctor }) => {
                const c = byId.get(clinic);
                const d = byId.get(doctor);
                return c?.status === 'live' && d !== undefined && d.kind === null && !hasDoctors.has(doctor);
            })
            .map((p) => p.doctor);
    }

    async function lookUp(token: string): Promise<RequestContext> {
        const get = reader(token);
        const user = (await get('/auth/v1/user')) as {
            id?: unknown; email?: unknown; email_confirmed_at?: unknown; is_anonymous?: unknown; user_metadata?: Record<string, unknown>;
        } | null;
        if (!isUuid(user?.id)) throw unauthorized();
        // Messaging needs a real account, as the site's own message box does (api/inquiry.ts,
        // HANDOFF.md): an anonymous sign-in, or an account whose e-mail was never confirmed, costs
        // nothing to make, so letting them in would let anyone get round every per-person limit.
        if (user?.is_anonymous === true || !user?.email_confirmed_at) throw unauthorized();
        // Their own account name (the same fields the web app shows), for colleagues to see on messages.
        const meta = user?.user_metadata ?? {};
        const rawName = typeof meta.full_name === 'string' ? meta.full_name : typeof meta.name === 'string' ? meta.name : '';
        // Editable by its owner in Supabase: control and invisible characters are dropped.
        // eslint-disable-next-line no-control-regex -- removing control characters is the point
        const name = rawName.replace(/[\u0000-\u001F\u007F\p{Cf}\u2028\u2029]/gu, '').trim().normalize('NFC').slice(0, 120) || null;
        // Only an address the person has confirmed is theirs: alerts must not go to someone else's.
        const email = user?.email_confirmed_at && typeof user.email === 'string' && user.email.length <= 254 && user.email.includes('@') ? user.email : null;

        // Asked for by user id as well as limited by Supabase's own rule ("owners read own"):
        // should that rule ever let people see other rows (a clinic's team seeing each other),
        // nobody picks up another person's listings, and with them their patients.
        const userId = user!.id as string;
        const owners = rows(await get(`/rest/v1/provider_owners?select=provider_id,role&user_id=eq.${userId}`))
            .filter((r) => isUuid(r.provider_id));
        const providerIds = new Set(owners.map((r) => r.provider_id as string));
        const owned = owners.filter((r) => r.role === 'owner').map((r) => r.provider_id as string);
        const doctorLinks = new Set<string>();

        if (providerIds.size > 0) {
            const [kinds, managed, links, asClinic] = await Promise.all([
                owned.length
                    ? get(`/rest/v1/providers?select=id,kind,status&id=in.${list(owned)}`)
                    : Promise.resolve([]),
                get(`/rest/v1/clinic_practitioners?select=clinic_id,practitioner_id&clinic_id=in.${list(providerIds)}&status=eq.active&managed=eq.true`),
                owned.length
                    ? get(`/rest/v1/clinic_practitioners?select=clinic_id,practitioner_id&practitioner_id=in.${list(owned)}&status=eq.active`)
                    : Promise.resolve([]),
                // Which of their own listings have doctors: those are clinics.
                owned.length
                    ? get(`/rest/v1/clinic_practitioners?select=clinic_id&clinic_id=in.${list(owned)}&status=eq.active`)
                    : Promise.resolve([]),
            ]);
            const clinics = new Set(rows(asClinic).map((r) => r.clinic_id).filter(isUuid));
            const doctorListings = new Set(
                rows(kinds).filter((r) => isUuid(r.id) && r.kind === null && !clinics.has(r.id)).map((r) => r.id as string),
            );
            // A doctor at a clinic reads every patient there (ADR 0022), so a clinic link counts
            // only while both listings are live: a doctor's listing taken down after review (or
            // never approved) stops being a doctor at the clinic, and so does a clinic taken down.
            const live = new Set(rows(kinds).filter((r) => isUuid(r.id) && r.status === 'live').map((r) => r.id as string));
            const clinicLinks = rows(links).filter((r) => isUuid(r.clinic_id) && isUuid(r.practitioner_id)
                && doctorListings.has(r.practitioner_id as string) && live.has(r.practitioner_id as string));
            const [managedIds, liveClinics] = await Promise.all([
                managedDoctorListings(rows(managed), get),
                clinicLinks.length
                    ? get(`/rest/v1/providers?select=id,status&id=in.${list(new Set(clinicLinks.map((r) => r.clinic_id as string)))}`)
                        .then((v) => new Set(rows(v).filter((r) => isUuid(r.id) && r.status === 'live').map((r) => r.id as string)))
                    : Promise.resolve(new Set<string>()),
            ]);
            for (const p of managedIds) providerIds.add(p);
            for (const l of doctorListings) doctorLinks.add(`${l}:${l}`);
            for (const r of clinicLinks) {
                if (liveClinics.has(r.clinic_id as string)) doctorLinks.add(`${r.clinic_id}:${r.practitioner_id}`);
            }
        }
        return {
            userId,
            providerIds: [...providerIds].sort(),
            doctorLinks: [...doctorLinks].sort(),
            source: 'supabase',
            name,
            email,
        };
    }

    return {
        async resolve(authorization, anew = false) {
            const token = bearerToken(authorization);
            // Not shaped like a sign-in (three dot-separated parts), or already expired by its own
            // word: refused here, so made-up tokens don't each become a call to Supabase.
            const exp = tokenExpiry(token);
            if (token.split('.').length !== 3 || (exp !== null && exp <= now())) throw unauthorized();
            const key = createHash('sha256').update(token).digest('hex');
            const t = now();
            const hit = cache.get(key);
            if (hit && hit.expires > t && !anew) return hit.ctx;
            if (hit && hit.expires <= t) cache.delete(key);

            // Many requests with one token at once (polling) share one lookup.
            let pending = inflight.get(key);
            if (!pending) {
                pending = lookUp(token).finally(() => inflight.delete(key));
                // Refused: what was heard before no longer counts either.
                pending.catch((err: unknown) => { if (err instanceof HttpError && err.status === 401) cache.delete(key); });
                inflight.set(key, pending);
            }
            const ctx = await pending;

            const expires = Math.min(t + ttlMs, exp ?? Infinity);
            if (expires > t) {
                if (cache.size >= maxEntries) {
                    for (const [k, v] of cache) if (v.expires <= t) cache.delete(k);
                    if (cache.size >= maxEntries) cache.delete(cache.keys().next().value as string);
                }
                cache.set(key, { ctx, expires });
            }
            return ctx;
        },
        async isAdmin(authorization) {
            return (await reader(bearerToken(authorization))('/rest/v1/rpc/is_app_admin')) === true;
        },
    };
}

// ---------------------------------------------------------------- development roles

/**
 * DEVELOPMENT ONLY (MESSAGING_DEV=1, never on AWS: config.ts refuses it there). Lends signed-in
 * test accounts a role at a listing on this computer, so the clinic side can be tried without
 * changing who runs what in Supabase. Read from messaging/api/dev-roles.json (ignored by git;
 * see dev-roles.example.json), keyed by the account's confirmed e-mail:
 *   frontDesk  listings they answer for, as the front desk
 *   doctor     doctor listings they write as, each at a clinic or on its own
 */
export interface DevRole { frontDesk: string[]; doctor: { listing: string; clinic: string | null }[] }
export type DevRoles = Map<string, DevRole>;

export function parseDevRoles(json: unknown): DevRoles {
    const roles: DevRoles = new Map();
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('dev-roles.json: expected an object keyed by e-mail');
    for (const [email, raw] of Object.entries(json as Record<string, unknown>)) {
        if (email.startsWith('_')) continue;
        if (!email.includes('@') || !raw || typeof raw !== 'object') throw new Error(`dev-roles.json: "${email}" is not an e-mail with a role`);
        const r = raw as { frontDesk?: unknown; doctor?: unknown };
        const frontDesk = Array.isArray(r.frontDesk) ? r.frontDesk : r.frontDesk === undefined ? [] : null;
        const doctor = Array.isArray(r.doctor) ? r.doctor : r.doctor === undefined ? [] : null;
        if (!frontDesk || !frontDesk.every(isUuid)) throw new Error(`dev-roles.json: ${email}: frontDesk must be a list of listing ids`);
        if (!doctor || !doctor.every((d) => d && typeof d === 'object' && isUuid((d as { listing?: unknown }).listing)
            && ((d as { clinic?: unknown }).clinic === undefined || isUuid((d as { clinic?: unknown }).clinic)))) {
            throw new Error(`dev-roles.json: ${email}: doctor must be a list of { "listing": id, "clinic": id (optional) }`);
        }
        roles.set(email.trim().toLowerCase(), {
            frontDesk: (frontDesk as string[]).map((id) => id.toLowerCase()),
            doctor: (doctor as { listing: string; clinic?: string }[]).map((d) => ({ listing: d.listing.toLowerCase(), clinic: d.clinic?.toLowerCase() ?? null })),
        });
    }
    return roles;
}

/** Adds the lent roles to whoever signs in with a confirmed e-mail named in the file. */
export function withDevRoles(inner: ContextResolver, roles: DevRoles): ContextResolver {
    return {
        isAdmin: async (authorization) => (await inner.isAdmin?.(authorization)) ?? false,
        async resolve(authorization, anew) {
            const ctx = await inner.resolve(authorization, anew);
            const role = ctx.email ? roles.get(ctx.email.toLowerCase()) : undefined;
            if (!role) return ctx;
            const providerIds = new Set(ctx.providerIds);
            const doctorLinks = new Set(ctx.doctorLinks);
            for (const id of role.frontDesk) providerIds.add(id);
            for (const d of role.doctor) {
                // As Supabase gives a doctor who owns their listing: the listing, the doctor on it,
                // and the link to the clinic they work at.
                providerIds.add(d.listing);
                doctorLinks.add(`${d.listing}:${d.listing}`);
                if (d.clinic) doctorLinks.add(`${d.clinic}:${d.listing}`);
            }
            return { ...ctx, providerIds: [...providerIds].sort(), doctorLinks: [...doctorLinks].sort() };
        },
    };
}
