import { supabase } from './supabase';

/**
 * Full provider rows (contact fields included) for the pages that need them.
 *
 * Migration 0032 withdrew the browser's table-wide SELECT on `providers`, so
 * `select('*')` no longer works there: one provider's page row comes from
 * `provider_public` (live listings for anyone, throttled per client; pending
 * ones only for the people who manage them) and the owner's dashboard rows from
 * `my_providers`. Anything new that reads providers from the browser must list
 * columns explicitly or go through one of these.
 */

/** One provider's full row, or null when there is none to see. Rejects on any failure (incl. HTTP 429 when throttled). */
export async function fetchProviderRow(id: string): Promise<Record<string, unknown> | null> {
    if (!supabase) return null;
    const { data, error } = await supabase.rpc('provider_public', { p_id: id });
    if (error) throw error;
    return (data as Record<string, unknown> | null) ?? null;
}

/** A profile page in one call: the row as `fetchProviderRow` gives it, and its team and reviews as their own functions do. */
export interface ProviderPageRead {
    provider: Record<string, unknown> | null;
    /** Null: not answered here (a listing that isn't live, or the fallback below); the page asks for it itself. */
    team: unknown;
    reviews: unknown[] | null;
}

/** An id that is not a uuid, and too many reads: answers, which asking another way would not change. */
const FINAL = new Set(['22P02', 'PT429']);

/**
 * One provider's row, team and newest reviews together (`provider_page`, migration 0101): it reads through
 * `provider_public`, with the same throttle. If the whole can't be had (its reviews were too slow, say, or the
 * function isn't there), the row alone still opens the profile. Rejects as `fetchProviderRow` does.
 */
export async function fetchProviderPage(id: string, reviews: number): Promise<ProviderPageRead> {
    if (!supabase) return { provider: null, team: null, reviews: null };
    const { data, error } = await supabase.rpc('provider_page', { p_id: id, p_reviews: reviews });
    // No code: the request never got an answer.
    if (error && (!error.code || FINAL.has(error.code))) throw error;
    const page = data as { provider?: Record<string, unknown> | null; team?: unknown; reviews?: unknown } | null;
    if (error || !page) return { provider: await fetchProviderRow(id), team: null, reviews: null };
    // Reviews are asked for only with a live listing, and then the team has come too.
    const live = Boolean(page.team);
    return { provider: page.provider ?? null, team: page.team ?? null, reviews: live && Array.isArray(page.reviews) ? page.reviews : null };
}

/** The signed-in user's own listings among `ids`, every column. */
export async function fetchMyProviderRows(ids: string[]): Promise<Record<string, unknown>[]> {
    if (!supabase || ids.length === 0) return [];
    const { data, error } = await supabase.rpc('my_providers', { p_ids: ids });
    if (error) throw error;
    return (data as Record<string, unknown>[] | null) ?? [];
}
