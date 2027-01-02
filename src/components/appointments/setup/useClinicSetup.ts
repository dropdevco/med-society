import { useCallback, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { clinicsOf, messagingApi, useListingNames, useMessagingGet, type Me } from '../../../lib/messaging';
import type { ClinicSetup } from '../../../lib/setup';

/** Which clinic's pages are open (`?at=`), when somebody works at several. */
export function useClinicAt(me: Me) {
    const [params, setParams] = useSearchParams();
    const listings = clinicsOf(me);
    const names = useListingNames(listings);
    const at = listings.find((id) => id === params.get('at')) ?? listings[0] ?? null;
    return { at, listings, names, params, setParams };
}

/** What a clinic offers, with whom and when: as read first, then as the last change answered. */
export function useClinicSetup(listingId: string, userId: string) {
    const path = `/listings/${listingId}/setup`;
    const first = useMessagingGet<ClinicSetup>(`${path}?u=${userId}`);
    const [latest, setLatest] = useState<ClinicSetup | null>(null);
    /** Two can be on their way at once; an older answer never replaces a newer one. */
    const asked = useRef(0);
    /** null: something else changed it, so it is read again. */
    const changed = useCallback((s: ClinicSetup | null) => {
        const n = ++asked.current;
        if (s) setLatest(s); else void messagingApi<ClinicSetup>('GET', path).then((now) => { if (n === asked.current) setLatest(now); }).catch(() => { /* What is shown stays; the next save says if it is old. */ });
    }, [path]);
    return { setup: latest ?? first.data, error: first.error, changed };
}
