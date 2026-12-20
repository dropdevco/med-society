import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import type { ProviderService } from '../types/provider';

/** Listing id (`providers.id`) → the services that listing publishes. */
export type TeamServices = Map<string, ProviderService[]>;

/** Ids per request, so a large roster never makes an over-long URL. */
const CHUNK = 100;
// Opening the same clinic twice (modal, then page) reads it once.
const cache = new Map<string, TeamServices>();

/**
 * The published services of the doctors on a clinic's page, with their
 * Spanish and English names kept apart (the roster's `serviceNames` mixes
 * the two). `services` is a public column of live listings (grant in 0032,
 * policy in 0005), the same list each doctor's own profile shows.
 *
 * `services` is null while loading and after a failure; `failed` tells the
 * two apart. Doctors with no row back (not live) simply have no services.
 */
export function useTeamServices(listingIds: string[]) {
    const key = [...new Set(listingIds)].sort().join(',');
    const [state, setState] = useState<{ key: string; services: TeamServices | null; failed: boolean } | null>(null);

    useEffect(() => {
        if (!key || !supabase || cache.has(key)) return;
        const client = supabase;
        let live = true;
        const ids = key.split(',');
        const chunks: string[][] = [];
        for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));
        void Promise.all(chunks.map((c) => client.from('providers').select('id, services').in('id', c)))
            .then((answers) => {
                const failed = answers.some((a) => a.error);
                const services: TeamServices = new Map();
                if (!failed) {
                    for (const a of answers) {
                        for (const row of (a.data ?? []) as { id: string; services: unknown }[]) {
                            services.set(row.id, Array.isArray(row.services) ? row.services as ProviderService[] : []);
                        }
                    }
                    cache.set(key, services);
                }
                if (live) setState({ key, services: failed ? null : services, failed });
            }, () => { if (live) setState({ key, services: null, failed: true }); });
        return () => { live = false; };
    }, [key]);

    if (!key) return { services: new Map() as TeamServices, failed: false };
    if (cache.has(key)) return { services: cache.get(key)!, failed: false };
    if (!supabase) return { services: null, failed: true };
    return state && state.key === key ? { services: state.services, failed: state.failed } : { services: null, failed: false };
}
