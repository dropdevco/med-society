// Whether a listing exists and can receive messages, before a patient opens a thread
// with it, and the phone and e-mail on its public page, for alerts to a listing that has
// set up no alert contacts of its own. Listings live in Supabase. The check reads only
// the public id and kind; the contact comes from provider_public(), the one door to a
// single listing's contact (throttled per caller), so it is asked for only when an alert
// has nowhere else to go, and kept for 10 minutes. Hotels (kind 'stay') take no messages.
// Appointments are only for listings in Mexico (for now) that somebody runs: listing_has_team() in Supabase says whether,
// never who.
import { DEMO_ADDRESSES, DEMO_LISTINGS, DEMO_LISTING_CONTACTS, DEMO_LISTING_PLACES, DEMO_PEOPLE } from './demo.js';
import { unavailable } from './errors.js';
import { listingHours, type Hours, type TimeZone } from './slots.js';
import { askSupabase, deadline } from './supabase.js';

export type ListingCheck = 'ok' | 'missing' | 'not_messageable';

export interface ListingContact { channel: 'phone' | 'email'; value: string }

/** The clock a listing keeps, the opening hours on its page (null: it states none) and whether it is in Mexico, for appointments. `guessed`: nothing says where it is, so the clock is only the likelier one. */
export interface ListingPlace { timeZone: TimeZone; hours: Hours | null; mexican: boolean; guessed?: true }

/** What its public page calls it and where it says it is; either part of the address can be blank. */
export interface ListingAbout { name: string; address: string; city: string }

export interface ListingDirectory {
    check(listingId: string): Promise<ListingCheck>;
    /** The phone and e-mail on the listing's public page; empty if it has neither, null if it can't be read now. */
    contacts(listingId: string): Promise<ListingContact[] | null>;
    /** Whether somebody runs it (it has been claimed). Throws `unavailable` when that can't be read: never a guess. */
    claimed(listingId: string): Promise<boolean>;
    /** Its clock, opening hours and side of the border. */
    place(listingId: string): Promise<ListingPlace>;
    /** Its name and address, for a confirmation; null if there is no such listing. Throws `unavailable` when it can't be read. */
    about(listingId: string): Promise<ListingAbout | null>;
}

export function demoListings(): ListingDirectory {
    return {
        async check(id) { return id in DEMO_LISTINGS ? 'ok' : 'missing'; },
        async contacts(id) { return [...(DEMO_LISTING_CONTACTS[id] ?? [])]; },
        async claimed(id) { return DEMO_PEOPLE.some((p) => p.providerIds.includes(id) || p.doctorLinks.some((l) => l.split(':')[1] === id)); },
        async place(id) {
            const p = DEMO_LISTING_PLACES[id];
            return { timeZone: p?.timeZone ?? 'America/Denver', hours: listingHours(p?.hours), mexican: true };
        },
        async about(id) { return DEMO_LISTINGS[id] ? { name: DEMO_LISTINGS[id], address: '', city: 'Ciudad Juárez', ...DEMO_ADDRESSES[id] } : null; },
    };
}

/** A phone or e-mail as a listing carries it, tidied; null if it isn't usable. */
function usable(channel: 'phone' | 'email', raw: unknown): ListingContact | null {
    if (typeof raw !== 'string') return null;
    const value = channel === 'phone' ? raw.replace(/[^\d+]/g, '') : raw.trim().toLowerCase();
    const ok = channel === 'phone' ? /^\+?\d{8,15}$/.test(value) : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254;
    return ok ? { channel, value } : null;
}

export function supabaseListings(opts: { url: string; anonKey: string; fetch?: typeof fetch; ttlMs?: number }): ListingDirectory {
    const doFetch = opts.fetch ?? globalThis.fetch;
    const ttlMs = opts.ttlMs ?? 10 * 60_000;
    const cache = new Map<string, { result: ListingCheck; expires: number }>();
    const contactCache = new Map<string, { contacts: ListingContact[]; expires: number }>();
    const placeCache = new Map<string, { place: ListingPlace; expires: number }>();
    const claimedCache = new Map<string, { claimed: boolean; expires: number }>();
    return {
        async claimed(id) {
            const hit = claimedCache.get(id);
            if (hit && hit.expires > Date.now()) return hit.claimed;
            const { status, body } = await askSupabase(`${opts.url}/rest/v1/rpc/listing_has_team?p_id=${id}`, {
                fetch: doFetch, until: deadline(), headers: { apikey: opts.anonKey, Authorization: `Bearer ${opts.anonKey}`, Accept: 'application/json' },
            });
            if (typeof body !== 'boolean') throw unavailable('Supabase', `/rest/v1/rpc/listing_has_team: answered ${status}`);
            // A minute only, so a clinic can take appointments right after it is claimed.
            claimedCache.set(id, { claimed: body, expires: Date.now() + Math.min(ttlMs, 60_000) });
            if (claimedCache.size > 20_000) claimedCache.clear();
            return body;
        },
        async place(id) {
            const hit = placeCache.get(id);
            if (hit && hit.expires > Date.now()) return hit.place;
            const { status, body } = await askSupabase(`${opts.url}/rest/v1/providers?select=region,lng,hours,country&id=eq.${id}`, {
                fetch: doFetch, until: deadline(), headers: { apikey: opts.anonKey, Authorization: `Bearer ${opts.anonKey}`, Accept: 'application/json' },
            });
            if (!Array.isArray(body)) throw unavailable('Supabase', `/rest/v1/providers: answered ${status}`);
            const row = body[0] as { region?: unknown; lng?: unknown; hours?: unknown; country?: unknown } | undefined;
            // As shared/region.ts: the region stored, else which side of 110° W the listing is on.
            const stored = row?.region === 'sandiego-tijuana' || row?.region === 'elpaso-juarez';
            const west = stored ? row.region === 'sandiego-tijuana' : typeof row?.lng === 'number' && row.lng < -110;
            const place: ListingPlace = { timeZone: west ? 'America/Tijuana' : 'America/Denver', hours: listingHours(row?.hours), mexican: row?.country === 'MX', ...(stored || typeof row?.lng === 'number' ? {} : { guessed: true as const }) };
            placeCache.set(id, { place, expires: Date.now() + Math.min(ttlMs, 60_000) });
            if (placeCache.size > 20_000) placeCache.clear();
            return place;
        },
        async about(id) {
            // Not the pin: some listings only have the middle of their city.
            const { status, body } = await askSupabase(`${opts.url}/rest/v1/providers?select=name,address,city&id=eq.${id}`, {
                fetch: doFetch, until: deadline(), headers: { apikey: opts.anonKey, Authorization: `Bearer ${opts.anonKey}`, Accept: 'application/json' },
            });
            if (!Array.isArray(body)) throw unavailable('Supabase', `/rest/v1/providers: answered ${status}`);
            const row = body[0] as { name?: unknown; address?: unknown; city?: unknown } | undefined;
            const text = (v: unknown) => (typeof v === 'string' ? v : '');
            return text(row?.name).trim() ? { name: text(row!.name), address: text(row!.address), city: text(row!.city) } : null;
        },
        async contacts(id) {
            const hit = contactCache.get(id);
            if (hit && hit.expires > Date.now()) return hit.contacts;
            let contacts: ListingContact[] = [];
            try {
                const res = await doFetch(`${opts.url}/rest/v1/rpc/provider_public`, {
                    method: 'POST',
                    headers: { apikey: opts.anonKey, Authorization: `Bearer ${opts.anonKey}`, Accept: 'application/json', 'Content-Type': 'application/json' },
                    body: JSON.stringify({ p_id: id }),
                    signal: AbortSignal.timeout(5_000),
                });
                // Refused or throttled: no answer this time (null, never "no contacts"), and nothing
                // remembered, so the next alert asks again.
                if (!res.ok) return null;
                const row = (await res.json().catch(() => null)) as { phone?: unknown; email?: unknown } | null;
                contacts = [usable('phone', row?.phone), usable('email', row?.email)].filter((c): c is ListingContact => c !== null);
            } catch {
                // Supabase unreachable: unknown, not "no contacts". The message itself is safe.
                return null;
            }
            contactCache.set(id, { contacts, expires: Date.now() + ttlMs });
            if (contactCache.size > 20_000) contactCache.clear();
            return contacts;
        },
        async check(id) {
            const hit = cache.get(id);
            if (hit && hit.expires > Date.now()) return hit.result;
            const { status, body } = await askSupabase(`${opts.url}/rest/v1/providers?select=id,kind&id=eq.${id}`, {
                fetch: doFetch, until: deadline(), headers: { apikey: opts.anonKey, Authorization: `Bearer ${opts.anonKey}`, Accept: 'application/json' },
            });
            if (!Array.isArray(body)) throw unavailable('Supabase', `/rest/v1/providers: answered ${status}`);
            const rows = body as { kind?: unknown }[];
            const result: ListingCheck = rows.length === 0 ? 'missing' : rows[0]?.kind === 'stay' ? 'not_messageable' : 'ok';
            cache.set(id, { result, expires: Date.now() + ttlMs });
            if (cache.size > 20_000) cache.clear();
            return result;
        },
    };
}
