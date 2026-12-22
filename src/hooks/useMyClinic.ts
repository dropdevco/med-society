import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Provider } from '../types/provider';
import { supabase } from '../lib/supabase';
import { fetchMyProviderRows } from '../lib/providerRead';
import { normalizeProvider } from '../utils/normalizeProvider';

export interface ClaimRow {
    id: string;
    provider_id: string;
    status: 'incomplete' | 'pending' | 'needs_info' | 'approved' | 'rejected';
    created_at: string;
    /** The reviewer's message to the claimant (needs_info / rejected). */
    review_note: string | null;
    /** The listing's public name and city, for the claims list. Null when it could not be read. */
    provider_name?: string | null;
    provider_city?: string | null;
}

/**
 * How this user comes to manage a listing:
 *   owner    claimed it, or was invited onto the clinic as an owner
 *   staff    front desk / administrator: everything but speaking as it
 *   managed  a doctor's listing a clinic this user is on created, or that the
 *            doctor lets the clinic edit (clinic_practitioners.managed)
 */
export type ListingAccess = 'owner' | 'staff' | 'managed';

/** A clinic asking to list one of this user's own listings as its doctor. */
export interface PendingClinicLink {
    clinic_id: string;
    practitioner_id: string;
    clinic_name: string;
    clinic_city: string | null;
}

/**
 * Set to true in the release that goes with migration 0085, which makes a listing's phone and
 * e-mail its owner's to change. 0085 is held (Isaac, 16 Dec 2026), so until then front desk
 * keeps editing them, as the database allows.
 */
const CONTACTS_OWNER_ONLY: boolean = false;

/**
 * Everything the dashboard needs to know about who this user is to us: the
 * listings they manage and how, clinics waiting on them, and the claims still
 * waiting on a person.
 *
 * All of it comes back from RLS-scoped reads: `provider_owners` and
 * `provider_claims` return the caller's own rows, `clinic_practitioners` the
 * links the caller's listings are party to, and `my_providers` only listings
 * `manages_provider()` allows. There is no filtering here to get wrong.
 */
export function useMyClinic(userId: string | null) {
    const [owned, setOwned] = useState<Provider[]>([]);
    const [access, setAccess] = useState<Record<string, ListingAccess>>({});
    // Doctor listings this user may change the phone and e-mail of as an owner of a clinic
    // that manages them (0085: only owners change contacts, never front desk).
    const [managedByOwner, setManagedByOwner] = useState<Set<string>>(new Set());
    // Listings of this user that visitors can't see: waiting for our review, or hidden by us.
    const [unpublished, setUnpublished] = useState<Set<string>>(new Set());
    const [pendingLinks, setPendingLinks] = useState<PendingClinicLink[]>([]);
    const [claims, setClaims] = useState<ClaimRow[]>([]);
    const [loading, setLoading] = useState(true);
    // A read failed (offline, a server hiccup). The dashboard then says so and offers
    // Try again, instead of telling an approved doctor they have no clinic.
    const [failed, setFailed] = useState(false);

    const reload = useCallback(async () => {
        if (!supabase || !userId) {
            setOwned([]);
            setAccess({});
            setManagedByOwner(new Set());
            setUnpublished(new Set());
            setPendingLinks([]);
            setClaims([]);
            setLoading(false);
            return;
        }

        setLoading(true);
        setFailed(false);
        // Keep what was shown before: a failed reload must not empty the page.
        const fail = () => { setFailed(true); setLoading(false); };

        const [ownerRes, claimRes] = await Promise.all([
            supabase.from('provider_owners').select('provider_id, role'),
            supabase.from('provider_claims').select('id, provider_id, status, created_at, review_note'),
        ]);

        if (ownerRes.error || claimRes.error) { fail(); return; }

        const next: Record<string, ListingAccess> = {};
        for (const row of ownerRes.data ?? []) {
            next[row.provider_id as string] = row.role === 'staff' ? 'staff' : 'owner';
        }

        const mine = Object.keys(next);
        let pending: PendingClinicLink[] = [];
        const byOwner = new Set<string>();
        if (mine.length > 0) {
            const [managedRes, pendingRes] = await Promise.all([
                // Doctors' listings one of this user's clinics may edit.
                supabase.from('clinic_practitioners').select('clinic_id, practitioner_id')
                    .in('clinic_id', mine).eq('status', 'active').eq('managed', true),
                // Clinics asking to list one of this user's own listings.
                supabase.from('clinic_practitioners')
                    .select('clinic_id, practitioner_id, clinic:providers!clinic_practitioners_clinic_id_fkey(name, city)')
                    .in('practitioner_id', mine).eq('status', 'pending'),
            ]);
            if (managedRes.error || pendingRes.error) { fail(); return; }
            for (const l of managedRes.data ?? []) {
                const id = l.practitioner_id as string;
                if (!next[id]) next[id] = 'managed';
                if (next[l.clinic_id as string] === 'owner') byOwner.add(id);
            }
            pending = (pendingRes.data ?? [])
                // Only the doctor's own owners answer for the listing.
                .filter((l) => next[l.practitioner_id as string] === 'owner')
                .map((l) => {
                    const c = (Array.isArray(l.clinic) ? l.clinic[0] : l.clinic) as { name?: string; city?: string } | null;
                    return {
                        clinic_id: l.clinic_id as string,
                        practitioner_id: l.practitioner_id as string,
                        clinic_name: c?.name ?? '',
                        clinic_city: c?.city ?? null,
                    };
                });
        }

        const ids = Object.keys(next);
        if (ids.length > 0) {
            // Own rows only, contact fields included (migration 0032): the
            // table grant no longer lets the browser `select *` providers.
            // my_providers also returns the doctors' listings a clinic manages.
            let rows: Awaited<ReturnType<typeof fetchMyProviderRows>>;
            try { rows = await fetchMyProviderRows(ids); } catch { fail(); return; }
            setUnpublished(new Set(rows.filter((r) => r.status !== 'live').map((r) => r.id as string)));
            // The user's own listings first, then the doctors they run.
            setOwned(rows.map(normalizeProvider).sort((a, b) =>
                Number(next[a.id] === 'managed') - Number(next[b.id] === 'managed')
                || a.name.localeCompare(b.name)));
        } else {
            setOwned([]);
            setUnpublished(new Set());
        }

        setAccess(next);
        setManagedByOwner(byOwner);
        setPendingLinks(pending);
        // Name each claimed listing, so a second claim is recognisable on the dashboard. Public
        // columns only; a failure here just leaves the names out, it never hides a claim.
        const claimRows = (claimRes.data ?? []) as ClaimRow[];
        const claimIds = [...new Set(claimRows.map((c) => c.provider_id))];
        if (claimIds.length > 0) {
            const namesRes = await supabase.from('providers').select('id, name, city').in('id', claimIds);
            const names = new Map((namesRes.data ?? []).map((r) => [r.id as string, r as { name: string | null; city: string | null }]));
            for (const c of claimRows) {
                c.provider_name = names.get(c.provider_id)?.name ?? null;
                c.provider_city = names.get(c.provider_id)?.city ?? null;
            }
        }
        setClaims(claimRows);
        setLoading(false);
    }, [userId]);

    useEffect(() => { void reload(); }, [reload]);

    // The listings this user may sign forum posts with (public.speaks_as_provider).
    const speaksAs = useMemo(() => owned.filter((p) => access[p.id] === 'owner' && !unpublished.has(p.id)), [owned, access, unpublished]);

    /**
     * Whether this user may change a listing's phone and e-mail. Everyone on its team, until
     * 0085 is applied (CONTACTS_OWNER_ONLY); then its owner, or an owner
     * of a clinic that manages it. The database also refuses when a managed listing has an owner
     * of its own, which the browser can't see; the form then says the doctor keeps them.
     */
    const canEditContact = useCallback(
        (id: string) => !CONTACTS_OWNER_ONLY || access[id] === 'owner' || (access[id] === 'managed' && managedByOwner.has(id)),
        [access, managedByOwner],
    );

    return { owned, access, unpublished, canEditContact, speaksAs, pendingLinks, claims, loading, failed, reload };
}
