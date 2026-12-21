import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MapBox, Provider, ProviderFilters, SortMode, Specialty } from '../types/provider';
import { find, heldAnswer, keepAnswer } from '../lib/findApi';
import type { DiscoverRow } from '../utils/discover';
import type { FacetCounts, SuggestVocabulary } from '../utils/facets';
import { facetParams, findParams } from '../utils/filterParams';
import type { FindFacets, FindMeta, FindPin, RawRow, UiLang } from '../../shared/findEngine.js';
import { normalizeProvider } from '../utils/normalizeProvider';
import { usePostalCentre } from './useProviders';

/** Rows per request; the list asks for the next page as it scrolls near it. */
const PAGE = 30;

interface ResultsAnswer {
    v: string;
    /** The server's rows changed since `v`: this is the first page of the new ones. */
    changed: boolean;
    total: number;
    sort: SortMode;
    rows: RawRow[];
    frame?: MapBox | null;
    pins?: FindPin[];
}

const NO_FACETS: FacetCounts = { specialty: new Map(), insurance: new Map(), language: new Map(), org: new Map(), verified: 0, clinics: 0, withPricing: 0 };
const NO_VOCABULARY: SuggestVocabulary = { specialties: [], services: [], cities: [], postals: [], insurers: [], providers: [] };
const NO_ROWS: DiscoverRow[] = [];
const NO_PINS: Provider[] = [];

/** A pin as the provider the map and the click tracking read. Its own page loads the rest. */
const fromPin = (p: FindPin): Provider => ({
    id: p.id, name: p.name, specialty: p.specialty, country: p.country, city: p.city, address: '',
    lat: p.lat, lng: p.lng, rating: p.rating, reviewCount: p.reviewCount,
    languages: [], languagesConfirmed: false, promoted: p.promoted, verified: false, tier: p.tier, licensed: false,
    source: p.source, clicks: 0,
    ...(p.priceFromMxn !== null ? { priceFromMxn: p.priceFromMxn } : {}),
    ...(p.imageUrl ? { imageUrl: p.imageUrl } : {}),
    ...(p.googlePlaceId ? { googlePlaceId: p.googlePlaceId } : {}),
});

/** The answer for `path`, undefined until it is here. `path` null asks nothing. */
function useFind<T>(path: string | null, onFail: (err: unknown) => void): T | undefined {
    const [got, setGot] = useState<{ path: string; answer: T } | null>(null);
    useEffect(() => {
        if (!path) return;
        let live = true;
        find<T>(path).then(
            (answer) => { if (live) setGot({ path, answer }); },
            (err) => { if (live) onFail(err); },
        );
        return () => { live = false; };
    }, [path, onFail]);
    if (!path) return undefined;
    return got?.path === path ? got.answer : heldAnswer<T>(path);
}

/** `value`, or while there is none yet the last one given for the same `scope`. */
function useLatest<T>(value: T | undefined, scope: string): T | undefined {
    const [last, setLast] = useState<{ value: T; scope: string } | null>(null);
    if (value !== undefined && (last?.value !== value || last.scope !== scope)) setLast({ value, scope });
    return value ?? (last?.scope === scope ? last.value : undefined);
}

export interface ServerDirectoryOptions {
    enabled: boolean;
    ui: UiLang;
    /** True once a search is running; the home page only needs its rows. */
    searching: boolean;
    smartSpecialties: readonly Specialty[];
    /** The server failed: the caller switches to the search in the browser. */
    onFail: (err: unknown) => void;
}

/**
 * The search on the server: holds only the results being looked at.
 *
 * While a new search is on its way the previous list stays on screen, and
 * `settled` is false: counts and empty states are only meant once it is true.
 */
export function useServerDirectory(filters: ProviderFilters, o: ServerDirectoryOptions) {
    const { enabled, ui, searching, smartSpecialties, onFail } = o;
    const { region } = filters;
    const at = `/api/find/${region}`;

    const meta = useFind<FindMeta & { v: string }>(enabled ? `${at}/meta?ui=${ui}` : null, onFail);
    const postalCentroids = useMemo(
        () => (meta ? new Map(meta.vocabulary.postals.map((p) => [p.label, { lat: p.lat, lng: p.lng }])) : null),
        [meta],
    );
    const vocabulary = useMemo<SuggestVocabulary>(
        () => (meta ? { ...meta.vocabulary, providers: [] } : NO_VOCABULARY),
        [meta],
    );
    const { centre, postalPending, postalChoices } = usePostalCentre(filters, postalCentroids);

    // ── Results ─────────────────────────────────────────────────────────────
    const waitingForPlace = filters.postalCode !== '' && (!meta || postalPending);
    // A smart search lists nothing until the AI answer names a specialty.
    const nothingYet = filters.smart && smartSpecialties.length === 0;
    const asks = enabled && searching && !waitingForPlace;
    const geocoded = filters.postalCode && !postalCentroids?.has(filters.postalCode) ? centre : null;

    const query = useMemo(
        () => findParams(filters, { ui, geocoded, smartSpecialties }).toString(),
        [filters, ui, geocoded, smartSpecialties],
    );
    const path = asks && !nothingYet ? `${at}/results?${query}&limit=${PAGE}` : null;
    const answered = useFind<ResultsAnswer>(path, onFail);

    /** The server's rows changed while paging: its new first page replaces ours. */
    const [restarted, setRestarted] = useState<{ path: string; answer: ResultsAnswer } | null>(null);
    const current = restarted && restarted.path === path ? restarted.answer : answered;
    const first = useLatest(nothingYet ? undefined : current, region);
    const settled = asks && (nothingYet || current !== undefined);
    const shown = nothingYet || !enabled || !searching ? undefined : first;
    const shownPath = useLatest(current && path ? path : undefined, region);

    const top = useMemo(() => (shown ? shown.rows.map(normalizeProvider) : NO_PINS), [shown]);

    // ── Further pages ───────────────────────────────────────────────────────
    const [pages, setPages] = useState<{ of: ResultsAnswer; rows: ReadonlyMap<number, Provider[]> } | null>(null);
    const more = pages && pages.of === shown ? pages.rows : undefined;
    const asked = useRef<{ of: ResultsAnswer | undefined; offsets: Set<number> }>({ of: undefined, offsets: new Set() });

    const needRows = useCallback((from: number, to: number) => {
        if (!shown || !shownPath) return;
        if (asked.current.of !== shown) asked.current = { of: shown, offsets: new Set() };
        const { offsets } = asked.current;
        const last = Math.min(to, shown.total - 1);
        for (let offset = Math.max(PAGE, Math.floor(from / PAGE) * PAGE); offset <= last; offset += PAGE) {
            if (offsets.has(offset)) continue;
            offsets.add(offset);
            find<ResultsAnswer>(`${shownPath}&offset=${offset}&v=${shown.v}`).then((page) => {
                if (asked.current.of !== shown) return;
                if (page.changed) {
                    keepAnswer(shownPath, page);
                    setRestarted({ path: shownPath, answer: page });
                    return;
                }
                const rows = page.rows.map(normalizeProvider);
                setPages((prev) => ({ of: shown, rows: new Map(prev?.of === shown ? prev.rows : []).set(offset, rows) }));
            }, onFail);
        }
    }, [shown, shownPath, onFail]);

    const rowAt = useCallback(
        (i: number): Provider | undefined => (i < PAGE ? top[i] : more?.get(Math.floor(i / PAGE) * PAGE)?.[i % PAGE]),
        [top, more],
    );

    // ── Pins ────────────────────────────────────────────────────────────────
    /**
     * The first 400 come with the results. Only when there are more than that,
     * and the map looks somewhere on its own, does it ask for that box's pins.
     */
    const [camera, setCamera] = useState<{ of: ResultsAnswer; box: string } | null>(null);
    const firstPins = shown?.pins;
    const partial = Boolean(shown && firstPins && firstPins.length < shown.total && !filters.mapArea);
    const onCamera = useCallback((b: MapBox) => {
        if (!shown || !partial) return;
        const box = [b.south, b.west, b.north, b.east].map((n) => n.toFixed(4)).join(',');
        setCamera((prev) => (prev?.of === shown && prev.box === box ? prev : { of: shown, box }));
    }, [shown, partial]);
    const boxPath = partial && camera?.of === shown && settled ? `${at}/pins?${query}&box=${camera!.box}` : null;
    const boxPins = useFind<{ pins: FindPin[] }>(boxPath, onFail);
    const held = useMemo(() => {
        const byId = new Map<string, FindPin>();
        for (const p of firstPins ?? []) byId.set(p.id, p);
        for (const p of boxPins?.pins ?? []) byId.set(p.id, p);
        // In result order: the map draws the best ones in view.
        const pins = [...byId.values()].sort((a, b) => a.at - b.at);
        return { pins: pins.length ? pins.map(fromPin) : NO_PINS, at: new Map(pins.map((p) => [p.id, p.at])) };
    }, [firstPins, boxPins]);

    // ── Home rows, filter counts ────────────────────────────────────────────
    const home = useFind<{ rows: (Omit<DiscoverRow, 'providers'> & { providers: RawRow[] })[] }>(enabled && !searching ? `${at}/home` : null, onFail);
    const homeRows = useMemo<DiscoverRow[]>(
        () => (home ? home.rows.map((r) => ({ ...r, providers: r.providers.map(normalizeProvider) })) : NO_ROWS),
        [home],
    );

    const counts = useLatest(useFind<FindFacets>(
        asks ? `${at}/facets?${facetParams(filters, { geocoded })}` : null, onFail), region);
    const facets = useMemo<FacetCounts>(() => (counts ? {
        specialty: new Map(counts.specialty), insurance: new Map(counts.insurance), language: new Map(counts.language),
        org: new Map(counts.org), verified: counts.verified, clinics: counts.clinics ?? 0, withPricing: counts.withPricing,
    } : NO_FACETS), [counts]);

    // ── One provider by id ──────────────────────────────────────────────────
    const [named, setNamed] = useState<ReadonlyMap<string, Provider>>(new Map());
    const fetchRows = useCallback(async (ids: readonly string[]): Promise<Provider[]> => {
        if (ids.length === 0) return [];
        const answer = await find<{ rows: RawRow[] }>(`${at}/rows?ids=${[...ids].sort().join(',')}`);
        const rows = answer.rows.map(normalizeProvider);
        setNamed((prev) => new Map([...prev, ...rows.map((p) => [p.id, p] as const)]));
        return rows;
    }, [at]);

    const byId = useMemo(() => {
        const m = new Map<string, Provider>();
        for (const p of held.pins) m.set(p.id, p);
        for (const r of homeRows) for (const p of r.providers) m.set(p.id, p);
        for (const [id, p] of named) m.set(id, p);
        for (const p of top) m.set(p.id, p);
        for (const rows of more?.values() ?? []) for (const p of rows) m.set(p.id, p);
        return m;
    }, [held, homeRows, named, top, more]);
    const findProvider = useCallback((id: string) => byId.get(id), [byId]);

    const positionOf = useCallback((id: string): number | undefined => {
        const i = top.findIndex((p) => p.id === id);
        if (i >= 0) return i + 1;
        for (const [offset, rows] of more ?? []) {
            const j = rows.findIndex((p) => p.id === id);
            if (j >= 0) return offset + j + 1;
        }
        return held.at.get(id);
    }, [top, more, held]);

    return {
        total: shown?.total ?? 0,
        top, rowAt, needRows, positionOf, findProvider, fetchRows,
        mapProviders: shown ? held.pins : NO_PINS,
        frame: shown?.frame ?? null,
        regionBounds: meta?.bounds ?? null,
        onCamera,
        homeRows, facets, vocabulary,
        /** Nothing to show yet, not even the previous search. */
        loading: searching ? !settled && !shown : !home,
        settled: searching ? settled : home !== undefined,
        postalCentroids, centre, postalPending, postalChoices,
    };
}
