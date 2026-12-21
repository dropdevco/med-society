import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MapBox, Provider, ProviderFilters, Specialty } from '../types/provider';
import { giveUpOnServer, searchEngine } from '../lib/searchEngine';
import { track } from '../lib/posthog';
import { buildDiscoverRows, type DiscoverRow } from '../utils/discover';
import type { FacetCounts, SuggestVocabulary } from '../utils/facets';
import { hasSpecialty } from '../utils/filters';
import { boundsOf } from '../utils/mapBounds';
import type { PostalHit } from '../utils/postalGeocode';
import type { RegionId } from '../utils/region';
import { compareDirectories } from '../utils/compareDirectories';
import { useClientDirectory } from './useProviders';
import { useServerDirectory } from './useServerDirectory';

/** A search's results, however they were found. */
export interface Directory {
    total: number;
    /** The results from the first on: all of them, or the first page. */
    top: readonly Provider[];
    /** The result at `index` (0-based), undefined while its page is on its way. */
    rowAt: (index: number) => Provider | undefined;
    /** These results are about to be seen. */
    needRows: (from: number, to: number) => void;
    /** 1-based place in the results, when known. */
    positionOf: (id: string) => number | undefined;
    /** A provider this page holds, listed or not. */
    findProvider: (id: string) => Provider | undefined;
    /** Providers by id; afterwards `findProvider` has them too. */
    fetchRows: (ids: readonly string[]) => Promise<Provider[]>;
    /** What the map may draw, best first. */
    mapProviders: Provider[];
    /** The box that frames all the results, null when there is none. Undefined: `mapProviders` has them all. */
    frame: MapBox | null | undefined;
    /** The box around every provider in the region. */
    regionBounds: MapBox | null;
    /** The map settled on this box. */
    onCamera: (box: MapBox) => void;
    homeRows: DiscoverRow[];
    facets: FacetCounts;
    vocabulary: SuggestVocabulary;
    /** Nothing to show yet. */
    loading: boolean;
    /**
     * The directory could not be loaded and nothing is on screen: say so and
     * offer `retry`, never "no results". Only the search in the browser can
     * end here; a server that fails hands over to it (see useDirectory).
     */
    failed?: boolean;
    retry?: () => void;
    /** What is shown answers the current filters (not the search before them). */
    settled: boolean;
    postalCentroids: ReadonlyMap<string, { lat: number; lng: number }> | null;
    centre: { lat: number; lng: number } | null;
    postalPending: boolean;
    postalChoices: PostalHit[];
    /** Ask the server for provider names as the visitor types; null when `vocabulary` has them. */
    namesFrom: RegionId | null;
}

const NO_ROWS: DiscoverRow[] = [];
const NOTHING: Provider[] = [];
const noop = () => {};

/** useClientDirectory, as a Directory. */
function useInBrowser(filters: ProviderFilters, enabled: boolean, searching: boolean, smartSpecialties: readonly Specialty[]): Directory {
    const d = useClientDirectory(filters, enabled);
    const { providers: matched, allProviders } = d;

    /**
     * A smart search ignores the text (see useClientDirectory), so on its own it
     * would list the whole directory; it lists the specialties the answer pointed
     * to instead (any of them), and nothing until it has some.
     */
    const results = useMemo(() => {
        if (!filters.smart) return matched;
        return smartSpecialties.length
            ? matched.filter((p) => smartSpecialties.some((s) => hasSpecialty(p, s)))
            : NOTHING;
    }, [filters.smart, matched, smartSpecialties]);

    const byId = useMemo(() => new Map(allProviders.map((p) => [p.id, p])), [allProviders]);
    const homeRows = useMemo(
        () => (searching ? NO_ROWS : buildDiscoverRows(allProviders, filters.region)),
        [searching, allProviders, filters.region],
    );
    const regionBounds = useMemo(() => boundsOf(allProviders), [allProviders]);

    const rowAt = useCallback((i: number) => results[i] as Provider | undefined, [results]);
    const findProvider = useCallback((id: string) => byId.get(id), [byId]);
    const positionOf = useCallback((id: string) => {
        const i = results.findIndex((p) => p.id === id);
        return i >= 0 ? i + 1 : undefined;
    }, [results]);
    const fetchRows = useCallback(async (ids: readonly string[]) => ids.flatMap((id) => byId.get(id) ?? []), [byId]);

    return {
        total: results.length, top: results, rowAt, needRows: noop, positionOf, findProvider, fetchRows,
        mapProviders: results, frame: undefined, regionBounds, onCamera: noop, homeRows,
        facets: d.facets, vocabulary: d.vocabulary, loading: d.loading, settled: !d.loading, failed: d.failed, retry: d.retry,
        postalCentroids: d.postalCentroids, centre: d.centre, postalPending: d.postalPending, postalChoices: d.postalChoices,
        namesFrom: null,
    };
}

/**
 * The directory's results for the current filters, from the engine chosen in
 * src/lib/searchEngine.ts. If the server fails once, the rest of the visit
 * searches in the browser.
 */
export function useDirectory(filters: ProviderFilters, searching: boolean, smartSpecialties: readonly Specialty[]): Directory {
    const { i18n } = useTranslation();
    const ui = i18n.language?.slice(0, 2) === 'es' ? 'es' : 'en';
    const [engine, setEngine] = useState(searchEngine);

    const onFail = useCallback((err: unknown) => {
        // Requests sent together fail together: one fallback, reported once.
        if (searchEngine() === 'client') return;
        const reason = err instanceof Error ? (err.name === 'TimeoutError' ? 'timeout' : err.message.slice(0, 60)) : 'unknown';
        console.warn('[search] the server did not answer, searching in the browser:', reason);
        if (searchEngine() === 'server') track('search_server_fallback', { reason });
        giveUpOnServer();
        setEngine('client');
    }, []);

    const client = useInBrowser(filters, engine !== 'server', searching, smartSpecialties);
    const server = useServerDirectory(filters, { enabled: engine !== 'client', ui, searching, smartSpecialties, onFail });

    const comparing = engine === 'compare' && client.settled && server.settled && !client.postalPending;
    useEffect(() => {
        if (!comparing) return;
        // The filter counts come in their own request: wait for things to stop changing.
        const timer = setTimeout(() => compareDirectories({ filters, ui, searching, client, server }), 1_000);
        return () => clearTimeout(timer);
        // Compared once both have answered a search, not whenever either object is rebuilt.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [comparing, filters, ui, searching, client.top, server.top, client.homeRows, server.homeRows, server.facets]);

    return engine === 'server' ? { ...server, namesFrom: filters.region } : client;
}
