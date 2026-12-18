// Whether a listing exists and can receive messages, before a patient opens a thread
// with it, and the phone and e-mail on its public page, for alerts to a listing that has
// set up no alert contacts of its own. Listings live in Supabase. The check reads only
// the public id and kind; the contact comes from provider_public(), the one door to a
// single listing's contact (throttled per caller), so it is asked for only when an alert
// has nowhere else to go, and kept for 10 minutes. Hotels (kind 'stay') take no messages.
import { DEMO_LISTINGS, DEMO_LISTING_CONTACTS } from './demo.js';
import { unavailable } from './errors.js';

export type ListingCheck = 'ok' | 'missing' | 'not_messageable';

export interface ListingContact { channel: 'phone' | 'email'; value: string }

export interface ListingDirectory {
    check(listingId: string): Promise<ListingCheck>;
    /** The phone and e-mail on the listing's public page; empty if it has neither, null if it can't be read now. */
    contacts(listingId: string): Promise<ListingContact[] | null>;
}

export function demoListings(): ListingDirectory {
    return {
        async check(id) { return id in DEMO_LISTINGS ? 'ok' : 'missing'; },
        async contacts(id) { return [...(DEMO_LISTING_CONTACTS[id] ?? [])]; },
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
    return {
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
            let res: Response;
            try {
                res = await doFetch(`${opts.url}/rest/v1/providers?select=id,kind&id=eq.${id}`, {
                    headers: { apikey: opts.anonKey, Authorization: `Bearer ${opts.anonKey}`, Accept: 'application/json' },
                    signal: AbortSignal.timeout(5_000),
                });
            } catch {
                throw unavailable('Supabase');
            }
            if (!res.ok) throw unavailable('Supabase');
            const rows = (await res.json().catch(() => null)) as { kind?: unknown }[] | null;
            if (!Array.isArray(rows)) throw unavailable('Supabase');
            const result: ListingCheck = rows.length === 0 ? 'missing' : rows[0]?.kind === 'stay' ? 'not_messageable' : 'ok';
            cache.set(id, { result, expires: Date.now() + ttlMs });
            if (cache.size > 20_000) cache.clear();
            return result;
        },
    };
}
