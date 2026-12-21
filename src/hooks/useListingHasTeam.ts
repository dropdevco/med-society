import { useEffect, useState } from 'react';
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

