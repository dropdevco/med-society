import { useEffect, useState } from 'react';
import { demoClaimed } from '../data/messagingDemo';
import { MESSAGING_DEMO, openForBooking } from '../lib/messaging';
import { supabase } from '../lib/supabase';

interface Result { id: string; hasTeam: boolean | null }

/**
 * Whether anyone runs this listing (an owner or staff on its team), from
 * `listing_has_team` (migration 0091). The profile's "Claim it" links follow
 * this, not the plan: an owned listing on the free plan is not up for claiming.
 *
 * - `true` / `false`: the database answered.
 * - `null`: no answer (0091 not applied yet, offline, or no Supabase). Callers
 *   then fall back to the old plan check, so the site behaves as before.
 * - `undefined`: still asking. Callers show no claim link meanwhile, so an owned
 *   listing never flashes one.
 */
export function useListingHasTeam(providerId: string | undefined): boolean | null | undefined {
    const [result, setResult] = useState<Result | null>(null);

    useEffect(() => {
        if (!providerId || !supabase) return;
        let cancelled = false;
        void supabase
            .rpc('listing_has_team', { p_id: providerId })
            .then(({ data, error }) => {
                if (cancelled) return;
                setResult({ id: providerId, hasTeam: error || typeof data !== 'boolean' ? null : data });
            }, () => { if (!cancelled) setResult({ id: providerId, hasTeam: null }); });
        return () => { cancelled = true; };
    }, [providerId]);

    if (!supabase) return null;
    return result && result.id === providerId ? result.hasTeam : undefined;
}

/**
 * Which of these listings patients can ask for an appointment at: somebody runs it, and its clinic
 * has set its appointments up (the messaging API). Undefined while asking. Unlike the claim link,
 * no answer from either counts as "no": nothing is offered on a guess.
 */
export function useBookableListings(ids: readonly string[]): string[] | undefined {
    const key = [...new Set(ids)].sort().join(',');
    const [result, setResult] = useState<{ key: string; open: string[] } | null>(null);

    useEffect(() => {
        if (!key) return;
        let cancelled = false;
        const ask = async (): Promise<string[]> => {
            const claimed = await claimedOf(key.split(','));
            return claimed.length > 0 ? openForBooking(claimed) : [];
        };
        void ask().catch(() => []).then((open) => { if (!cancelled) setResult({ key, open }); });
        return () => { cancelled = true; };
    }, [key]);

    if (!key) return [];
    return result?.key === key ? result.open : undefined;
}

async function claimedOf(ids: string[]): Promise<string[]> {
    if (MESSAGING_DEMO) return ids.filter(demoClaimed);
    const db = supabase;
    if (!db) return [];
    return (await Promise.all(ids.map(async (id) => {
        const { data, error } = await db.rpc('listing_has_team', { p_id: id });
        return !error && data === true ? [id] : [];
    }))).flat();
}
