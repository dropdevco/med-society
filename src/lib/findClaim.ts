import { supabase } from './supabase';
import { REGION_CITY, queryKind, toListings, type ClaimRegion, type FindResult } from './findClaimRules';

export { queryKind, type ClaimRegion, type FindResult, type ListingToClaim } from './findClaimRules';

/**
 * Finding a listing to claim (/claim): by name through the public matcher, or
 * by cédula through /api/claim-find. Both return only what a listing page
 * already shows; neither returns a phone, an e-mail or a website.
 */
export async function findListingsToClaim(raw: string, region: ClaimRegion): Promise<FindResult> {
    const kind = queryKind(raw);
    if (kind === 'short') return { kind: 'ok', by: 'name', matches: [] };
    try {
        if (kind === 'cedula') {
            const cedula = raw.replace(/[\s.-]/g, '');
            const res = await fetch(`/api/claim-find?cedula=${encodeURIComponent(cedula)}`, { headers: { Accept: 'application/json' } });
            if (res.status === 429) return { kind: 'failed', reason: 'too_many' };
            if (!res.ok) return { kind: 'failed', reason: 'unavailable' };
            const body = (await res.json()) as { matches?: unknown };
            return { kind: 'ok', by: 'cedula', matches: toListings(body.matches) };
        }
        if (!supabase) return { kind: 'failed', reason: 'unavailable' };
        const { data, error } = await supabase.rpc('bh_match_providers', {
            p_name: raw.trim(), p_org: null, p_phone: null, p_email: null, p_city: REGION_CITY[region],
        });
        // A failed search must never read as "you are not listed": that sends a
        // listed doctor off to make a second copy of themselves.
        if (error) return { kind: 'failed', reason: 'unavailable' };
        return { kind: 'ok', by: 'name', matches: toListings(data) };
    } catch {
        return { kind: 'failed', reason: 'unavailable' };
    }
}
