import { useState, useMemo, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { Provider, ProviderFilters, Specialty } from '../types/provider';
import { parseFilters as parseUrlFilters, serializeFilters } from '../utils/filterParams';
import { supabase } from '../lib/supabase';
import { mockProviders } from '../data/providers';
import { normalizeProvider } from '../utils/normalizeProvider';
import { readProviderCache, writeProviderCache } from '../utils/providerCache';
import { loadRegion } from '../utils/directoryFallback';
import { readAllByKeyset } from '../utils/keysetPages';
import { buildSearchIndex, tokenize } from '../utils/search';
import { buildVocabulary, buildFacets } from '../utils/facets';
import { applyFilters, CLINIC_FILTER_ON, defaultFilters, type FilterContext } from '../utils/filters';
import { priorMean } from '../utils/rating';
import { resolvePostal, type PostalHit } from '../utils/postalGeocode';
import { postalCentroidsOf } from '../utils/postalCentroids';
import {
    isRegionId, readLastRegion, regionOf, writeLastRegion, type RegionId,
} from '../utils/region';

const EMPTY: Provider[] = [];
const EMPTY_INDEX: ReturnType<typeof buildSearchIndex> = new Map();

// ── Provider fetch ──────────────────────────────────────────────────────────

type RawProviderRow = Record<string, unknown>;

/** Distinguishes "no client configured" from a real fetch error, above. */
class NoSupabaseClientError extends Error {}

/**
 * Rows per request. PostgREST builds the JSON inside the statement, so a page's
 * time counts against the anon role's 3 s limit: ~0.6 s for 1,000 rows when the
 * database is idle, and several times that when its CPU is starved (17 Nov 2026:
 * planning one trivial query swung from 1 ms to 58 ms). 500 keeps a page well
 * under the limit; Tijuana takes ~20 requests, eight in flight.
 */
const PAGE_SIZE = 500;

/**
 * The lean directory view (migration 0021): only what cards, the map, search
 * and facet counts read, with `services` reduced to `service_names`. The full
 * row still loads for a provider's own page (useProvider).
 */
const LIST_VIEW = 'provider_list';

/** Postgres "canceling statement due to statement timeout": the anon role stops reads at 3 s. */
const STATEMENT_TIMEOUT = '57014';

/**
 * One border region of the directory, paged from Supabase by id (keyset):
 * each page starts after the last id the previous one returned, so every
 * request reads only its own rows. Paging by offset made the last page of a
 * region read ~9,000 rows to return 1,000, and nine such pages in parallel
 * went past the anon role's 3 s limit together whenever the database was
 * slow (statement timeouts every day before 18 Nov 2026).
 *
 * Two streams run at once, one up from the lowest id and one down from the
 * highest, and stop where they meet; rows both happen to read in the last
 * round are kept once. That is about half the round trips of one stream.
 * A page that times out is asked again once.
 *
 * Only the selected region is fetched (3–6 MB of the lean view).
 */
async function loadRegionFromSupabase(region: RegionId): Promise<RawProviderRow[]> {
    if (!supabase) {
        throw new NoSupabaseClientError('Supabase client not initialized');
    }
    const client = supabase;
    // The view only exposes live rows, so there is no status filter here.
    const page = async (dir: 'up' | 'down', after: string | null, before: string | null): Promise<RawProviderRow[]> => {
        for (let attempt = 0; ; attempt++) {
            let q = client.from(LIST_VIEW).select('*').eq('region', region);
            if (after) q = q.gt('id', after);
            if (before) q = q.lt('id', before);
            const res = await q.order('id', { ascending: dir === 'up' }).limit(PAGE_SIZE);
            if (!res.error) return (res.data ?? []) as RawProviderRow[];
            // Two retries, backing off: a slow spell on the database lasts a few
            // seconds, and one page failing twice blanked the whole region
            // ("0 providers") on 17 Nov 2026 while the same read took 0.6 s a
            // minute later.
            // A gateway error (502/504) in the same slow spell is worth the same retry.
            const transient = res.error.code === STATEMENT_TIMEOUT || res.status >= 500;
            if (!transient || attempt >= 2) throw res.error;
            await new Promise((r) => setTimeout(r, attempt === 0 ? 500 : 1500));
        }
    };

    return readAllByKeyset(page, PAGE_SIZE);
}

/** Keep in step with DIRECTORY_PARTS in api/agent.ts. */
const DIRECTORY_PARTS = 8;
/** A part that has not answered by now is treated as down; the Supabase path takes over. */
const DIRECTORY_TIMEOUT_MS = 15_000;

/**
 * The region from /api/directory: the same `provider_list` rows, split into
 * fixed slices and served from Vercel's shared cache (see api/agent.ts,
 * directoryRoute). One parallel burst of cached responses instead of nine
 * database queries, and the database is no longer read once per visitor.
 *
 * All or nothing: a region with a missing slice would silently lose an
 * eighth of its listings, so any failure throws and the caller falls back.
 */
async function loadRegionFromCache(region: RegionId): Promise<RawProviderRow[]> {
    const parts = await Promise.all(
        Array.from({ length: DIRECTORY_PARTS }, async (_, part) => {
            const res = await fetch(`/api/directory/${region}/${part}`, {
                headers: { Accept: 'application/json' },
                signal: AbortSignal.timeout(DIRECTORY_TIMEOUT_MS),
            });
            if (!res.ok) throw new Error(`directory part ${part}: HTTP ${res.status}`);
            const body = await res.json() as { region?: string; parts?: number; rows?: unknown };
            // A shape we do not expect (an SPA fallback page, a deploy whose part
            // count differs) is a failure, never a partial directory.
            if (body.region !== region || body.parts !== DIRECTORY_PARTS || !Array.isArray(body.rows)) {
                throw new Error(`directory part ${part}: unexpected response`);
            }
            return body.rows as RawProviderRow[];
        }),
    );
    return parts.flat();
}

async function loadRegionFromNetwork(region: RegionId): Promise<RawProviderRow[]> {
    try {
        return await loadRegionFromCache(region);
    } catch (err) {
        console.warn('[directory] cached load failed, reading Supabase directly:', err);
        return loadRegionFromSupabase(region);
    }
}

/**
 * Memoized per region at module scope, so React StrictMode's dev-only double
 * mount awaits one in-flight request instead of firing the paged fetch twice,
 * and switching back to a region already visited costs nothing. A failed
 * fetch clears its entry so a later mount can try again rather than replay
 * the same rejection forever.
 */
const regionPromises = new Map<RegionId, Promise<RawProviderRow[]>>();

function fetchRegionOnce(region: RegionId): Promise<RawProviderRow[]> {
    let promise = regionPromises.get(region);
    if (!promise) {
        promise = loadRegionFromNetwork(region).catch((err) => {
            regionPromises.delete(region);
            throw err;
        });
        regionPromises.set(region, promise);
    }
    return promise;
}

/**
 * Normalised rows of every region fetched from the network this session.
 * Lets a switch back to a region paint synchronously, with no loading flash
 * and no second request.
 */
const loadedRegions = new Map<RegionId, Provider[]>();

/** Mock data is not split by region; keep the requested one. */
const mockFor = (region: RegionId) =>
    mockProviders.filter((p) => (p.region ?? regionOf(p.lng)) === region);

// ── URL ⇄ filters ───────────────────────────────────────────────────────────
//
// The URL is the single source of truth for the filter state. Keeping it there
// rather than in a useState means every search is shareable and bookmarkable,
// and the back button works, without a second copy to keep in sync.

// `clinic=1` means something only while the "Clinics only" filter is switched on.
const parseFilters = (params: URLSearchParams) => parseUrlFilters(params, readLastRegion, { clinics: CLINIC_FILTER_ON });

/** The filters, read from and written to the URL. */
export function useSearchFilters() {
    const [searchParams, setSearchParams] = useSearchParams();
    const filters = useMemo(() => parseFilters(searchParams), [searchParams]);
    const region = filters.region;

    /**
     * A URL without a (valid) region — a bare `/`, an old link, the logo — is
     * resolved once, to the visitor's last region, and then rewritten in place
     * to say so. From then on every history entry names its region, so Back
     * and Forward restore the region each entry showed, and a copied link
     * opens the same region for whoever receives it.
     */
    const urlHasRegion = isRegionId(searchParams.get('region'));
    useEffect(() => {
        if (urlHasRegion) return;
        setSearchParams(serializeFilters(filters), { replace: true });
    }, [urlHasRegion, filters, setSearchParams]);

    useEffect(() => {
        writeLastRegion(region);
    }, [region]);

    const setFilters = useCallback(
        (next: ProviderFilters, replace: boolean) => {
            setSearchParams(serializeFilters(next), { replace });
        },
        [setSearchParams],
    );

    const updateFilter = useCallback(
        <K extends keyof ProviderFilters>(key: K, value: ProviderFilters[K]) => {
            // Typing replaces the history entry; picking a filter pushes one, so
            // Back steps through deliberate choices rather than through keystrokes.
            setFilters({ ...filters, [key]: value }, key === 'search');
        },
        [filters, setFilters],
    );

    /** Several axes at once, as one history entry — e.g. a postal search. */
    const patchFilters = useCallback(
        (patch: Partial<ProviderFilters>, replace = false) => {
            setFilters({ ...filters, ...patch }, replace);
        },
        [filters, setFilters],
    );

    // Clearing filters keeps the region: it is where the visitor is browsing,
    // not one of the things narrowing the list.
    const resetFilters = useCallback(
        () => setFilters({ ...defaultFilters, region: filters.region }, false),
        [filters.region, setFilters],
    );

    return { filters, region, updateFilter, patchFilters, resetFilters };
}

/**
 * Where a postal search is centred, shared by both search engines.
 *
 * @param centres the codes we hold with a trusted centre, or null while unknown
 */
export function usePostalCentre(filters: ProviderFilters, centres: ReadonlyMap<string, { lat: number; lng: number }> | null) {
    const region = filters.region;

    /**
     * A code we hold resolves instantly from our own rows; anything else goes
     * to the geocoder.
     *
     * Keeping the derived centroid in front is not just a cost saving — for a
     * code we have providers in, the average of those providers is a better
     * centre for a radius search than the postal district's geometric middle.
     * The geocoder exists for the other 99.9% of codes on both sides of the
     * border, which is every code a patient is likely to type.
     */
    // Only the geocoder's answer lives in state (set asynchronously). The
    // "no lookup needed" and "still resolving" states are derived from the
    // current filters below, rather than written from inside the effect —
    // which also means a stale answer for a previous code/country can never
    // be mistaken for the current one.
    const [resolvedPostal, setResolvedPostal] = useState<{
        code: string;
        country: ProviderFilters['country'];
        region: RegionId;
        hits: PostalHit[];
    } | null>(null);

    const localCentre = useMemo(
        () => (filters.postalCode ? centres?.get(filters.postalCode) ?? null : null),
        [filters.postalCode, centres],
    );

    const needsRemote = centres !== null && Boolean(filters.postalCode) && !localCentre;

    useEffect(() => {
        if (!needsRemote) return;
        const code = filters.postalCode;
        const country = filters.country;

        let live = true;
        resolvePostal(code, country, region).then((hits) => {
            if (live) setResolvedPostal({ code, country, region, hits });
        });
        return () => { live = false; };
    }, [filters.postalCode, filters.country, region, needsRemote]);

    const remote = useMemo((): {
        code: string;
        state: 'resolving' | 'resolved';
        hits: PostalHit[];
    } | null => {
        if (!needsRemote) return null;
        const code = filters.postalCode;
        if (
            resolvedPostal && resolvedPostal.code === code
            && resolvedPostal.country === filters.country && resolvedPostal.region === region
        ) {
            return { code, state: 'resolved', hits: resolvedPostal.hits };
        }
        return { code, state: 'resolving', hits: [] };
    }, [needsRemote, filters.postalCode, filters.country, region, resolvedPostal]);

    /**
     * The code means two places and the user has not said which side they are
     * on. Offered as a choice rather than guessed — picking the wrong country
     * silently returns an empty page for a code that plainly exists.
     */
    const postalChoices = useMemo(
        () => (remote?.state === 'resolved' && remote.hits.length > 1 ? remote.hits : []),
        [remote],
    );

    /** True while a code is in flight, so the UI can say so instead of "0 results". */
    const postalPending = remote?.state === 'resolving';

    /** Null when no code is active, and also when the code resolves nowhere. */
    const centre = useMemo(() => {
        if (!filters.postalCode) return null;
        if (localCentre) return localCentre;
        if (remote?.state !== 'resolved' || remote.code !== filters.postalCode) return null;
        // With two candidates and no stated side, filtering to either one would
        // be a guess. Hold the results until the user picks.
        if (remote.hits.length !== 1) return null;
        return { lat: remote.hits[0].lat, lng: remote.hits[0].lng };
    }, [filters.postalCode, localCentre, remote]);

    return {
        /** Distance from the searched postal centre, for the result cards. */
        centre,
        /** True while a typed code is being geocoded. */
        postalPending,
        /** Two countries claim this code; the user has to say which. */
        postalChoices,
    };
}

/**
 * The search in the browser: downloads the whole region and answers from it.
 * With `enabled` false it loads nothing and stays empty (the server is searching).
 */
export function useClientDirectory(filters: ProviderFilters, enabled: boolean) {
    const { t } = useTranslation();
    const region = filters.region;

    /**
     * Rows for one region, tagged with it, so a region switch never shows the
     * previous region's rows (or their settled state) as the new one's.
     */
    const [loaded, setLoaded] = useState<{ region: RegionId; providers: Provider[]; failed: boolean } | null>(null);
    /** Bumped by `retry`: the load runs again (a failed fetch already left regionPromises). */
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        // Already fetched this session: painted synchronously below.
        if (!enabled || loadedRegions.has(region)) return;

        let mounted = true;

        // Stale-while-revalidate: an IndexedDB cache read races the network;
        // the network answer always wins. On a failure the cache read is
        // awaited, so a returning visitor keeps their real rows, and the
        // made-up sample clinics appear only under `vite dev`. The order is
        // in loadRegion so scripts/directory-selftest.ts can check it.
        void loadRegion({
            readCache: () => readProviderCache(region),
            fetchRows: () => fetchRegionOnce(region),
            normalize: normalizeProvider,
            sample: () => mockFor(region),
            dev: import.meta.env.DEV,
            isMounted: () => mounted,
            paint: (providers, failed) => setLoaded({ region, providers, failed }),
            onFetched: (data, providers) => {
                // An empty region is a real answer (a region with no sweep yet).
                loadedRegions.set(region, providers);
                // Cache the raw rows (pre-normalize), never sample data.
                if (data.length > 0) void writeProviderCache(region, data);
            },
            onError: (err) => {
                if (err instanceof NoSupabaseClientError) {
                    console.warn('[Supabase] client not initialized. Sample providers in dev only.');
                } else {
                    console.error('[Supabase] Error fetching providers:', err);
                }
            },
        });

        return () => {
            mounted = false;
        };
    }, [region, enabled, attempt]);

    /**
     * The load failed and nothing is on screen (no cached rows from an earlier
     * visit): the page says so and offers `retry`, rather than "no results".
     */
    const failed = enabled && !loadedRegions.has(region) && loaded?.region === region && loaded.failed;

    /** Try the region again: back to the loading skeleton, then a fresh fetch. */
    const retry = useCallback(() => {
        setLoaded(null);
        setAttempt((n) => n + 1);
    }, []);

    const allProviders = useMemo(
        () => !enabled ? EMPTY : loadedRegions.get(region)
            ?? (loaded?.region === region ? loaded.providers : EMPTY),
        // `loaded` is the trigger: loadedRegions is filled in the same tick
        // that sets it.
        [region, loaded, enabled],
    );
    const loading = !loadedRegions.has(region) && loaded?.region !== region;

    /**
     * The folded haystack. Rebuilt only when the directory or the UI language
     * changes — not per keystroke, which is what makes scoring a region's
     * 4–7k rows on every character viable.
     */
    const labelOf = useCallback(
        (s: Specialty) => t(`specialties.${s}`, { defaultValue: s }),
        [t],
    );

    /**
     * The index is only read when there are search terms, and building it is
     * the single most expensive step after a region lands (~180 ms for 8.5k
     * rows in a dev build). So the first paint goes without it: it is built
     * in the next idle moment, or at once if the page opened on a search.
     */
    const needsIndex = !filters.smart && tokenize(filters.search).length > 0;
    const [idleFor, setIdleFor] = useState<readonly Provider[] | null>(null);
    useEffect(() => {
        if (allProviders.length === 0) return;
        const done = () => setIdleFor(allProviders);
        if (typeof requestIdleCallback === 'function') {
            const id = requestIdleCallback(done, { timeout: 1500 });
            return () => cancelIdleCallback(id);
        }
        const id = setTimeout(done, 200);
        return () => clearTimeout(id);
    }, [allProviders]);
    const indexWanted = needsIndex || idleFor === allProviders;

    const searchIndex = useMemo(
        () => (indexWanted ? buildSearchIndex(allProviders, labelOf) : EMPTY_INDEX),
        [allProviders, labelOf, indexWanted],
    );

    const rawVocabulary = useMemo(
        () => buildVocabulary(allProviders, labelOf, region),
        [allProviders, labelOf, region],
    );

    /**
     * Centre point of each postal code, averaged from the providers that sit in
     * it. Derived from data we already hold, so "near this ZIP" costs no
     * geocoding call and stays correct as the directory grows.
     */
    const postalCentroids = useMemo(
        () => postalCentroidsOf(allProviders, region),
        [allProviders, region],
    );

    /**
     * The suggester offers only postal codes with a trusted in-region centre:
     * suggesting a code the region does not contain (a mislabelled row's
     * 22000 while browsing El Paso) invites a search that cannot mean
     * anything here.
     */
    const vocabulary = useMemo(
        () => ({
            ...rawVocabulary,
            postals: rawVocabulary.postals.filter((p) => postalCentroids.has(p.label)),
        }),
        [rawVocabulary, postalCentroids],
    );

    const { centre, postalPending, postalChoices } = usePostalCentre(filters, enabled ? postalCentroids : null);

    /**
     * The directory's own mean rating, computed once per load. It is the prior
     * the confidence-weighted sort shrinks toward, so it has to describe this
     * directory rather than a constant someone guessed.
     */
    const prior = useMemo(() => priorMean(allProviders), [allProviders]);

    const ctx: FilterContext = useMemo(
        // A smart search is a description, not keywords: ANDing every word of
        // "me duele el oído desde ayer" against names and services matches
        // nothing. SearchPage narrows the list from the AI answer instead.
        () => ({ index: searchIndex, terms: filters.smart ? [] : tokenize(filters.search), centre, prior }),
        [searchIndex, filters.search, filters.smart, centre, prior],
    );

    const filtered = useMemo(
        () => applyFilters(allProviders, filters, ctx),
        [allProviders, filters, ctx],
    );

    /**
     * Facet counts describe the *filters*, not the text query — they answer
     * "how many would I get if I ticked this box", which is a question about
     * the other axes. Excluding the query from the dependency list also keeps
     * this region-wide pass off the per-keystroke path.
     */
    const facetCtx: FilterContext = useMemo(
        () => ({ index: searchIndex, terms: [], centre, prior }),
        [searchIndex, centre, prior],
    );

    /**
     * The map viewport is released for the whole facet pass, permanently.
     *
     * buildFacets calls matchesFilters once per axis, so with `mapArea` still
     * applied every chip count would become viewport-relative — and
     * FilterChipRow picks its four specialty shortcuts from `facets.specialty`
     * sorted by count, so those chips would reshuffle under the cursor as the
     * user pans. Chip counts should describe the query, not the camera.
     *
     * Done by nulling the axis in the filters handed to buildFacets rather than
     * by threading an extra skip through facets.ts; matchesFilters' widened
     * `skip` supports either, and this keeps the facet module untouched.
     */
    const facetFilters = useMemo(() => ({ ...filters, mapArea: null }), [filters]);

    const facets = useMemo(
        () => buildFacets(allProviders, facetFilters, facetCtx),
        [allProviders, facetFilters, facetCtx],
    );

    return {
        providers: filtered,
        /** The selected region's providers: everything the directory holds right now. */
        allProviders,
        facets,
        vocabulary,
        loading,
        failed,
        retry,
        /** Lets the UI tell "no providers near 32300" apart from "no such code". */
        postalCentroids,
        postalPending,
        postalChoices,
        centre,
    };
}
