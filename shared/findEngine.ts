/**
 * The directory page's search, answered from one region's rows held in memory.
 *
 * api/agent.ts serves these answers at /api/find/:region/* (docs/server-search-plan.md,
 * section 4). Everything is computed with the modules the page itself uses, in
 * the order src/hooks/useProviders.ts uses them, so the answers are the page's
 * own. scripts/search-parity.ts holds the two together.
 *
 * Pure: rows in, plain JSON-ready answers out. Loading, caching and HTTP stay
 * with the caller.
 */
import type { MapBox, Provider, ProviderFilters, SortMode, Specialty } from './provider.js';
import { buildDiscoverRows, type DiscoverRow } from './discover.js';
import { buildFacets, buildVocabulary, suggestNames, type SuggestVocabulary } from './facets.js';
import { applyFilters, effectiveSort, hasSpecialty, type FilterContext } from './filters.js';
import { boundsOf, framingBoxOf } from './mapBounds.js';
import { normalizeProvider } from './normalizeProvider.js';
import { postalCentroidsOf } from './postalCentroids.js';
import { priorMean } from './rating.js';
import type { RegionId } from './region.js';
import { buildSearchIndex, tokenize, type SearchDoc } from './search.js';

/** A `provider_list` row as the database returns it. */
export type RawRow = Record<string, unknown>;
/** The interface language: it decides which specialty names a text search reads. */
export type UiLang = 'en' | 'es';
type Point = { lat: number; lng: number };

/** Pins sent with the first page of results. The map draws at most 80 of them. */
export const RESULT_PINS = 400;
/** Pins for a camera box: what the map draws (DEFAULT_MAX_PINS in MapView). */
export const BOX_PINS = 80;
/** Names returned for the suggestion box, more than `suggest` ever shows. */
export const NAME_LIMIT = 8;

export interface FindQuery {
    filters: ProviderFilters;
    ui: UiLang;
    /** Where the geocoder put a postal code no listing carries. A code we hold never needs it. */
    geocoded: Point | null;
    /** What the AI answer named, for a smart search. Empty: no answer yet, so nothing is listed. */
    smartSpecialties: readonly Specialty[];
}

/** What a marker, its preview card and a click on it need. */
export interface FindPin extends Point {
    id: string;
    /** 1-based place in the results. */
    at: number;
    name: string;
    country: Provider['country'];
    city: string;
    specialty: Specialty[];
    rating: number;
    reviewCount: number;
    promoted: boolean;
    priceFromMxn: number | null;
    imageUrl: string | null;
    googlePlaceId: string | null;
    tier: Provider['tier'];
    source: Provider['source'];
}

export interface FindFacets {
    specialty: [Specialty, number][];
    insurance: [string, number][];
    language: [string, number][];
    org: [string, { name: string; count: number }][];
    verified: number;
    /** Clinics that would remain with "Clinics only" added. Left out of the answer while CLINIC_FILTER is off (api/agent.ts). */
    clinics?: number;
    withPricing: number;
}

export interface FindMeta {
    rows: number;
    prior: number;
    bounds: MapBox | null;
    /** Everything the suggestion box offers except provider names; postal codes carry their centre. */
    vocabulary: Omit<SuggestVocabulary, 'providers' | 'postals'> & { postals: (SuggestVocabulary['postals'][number] & Point)[] };
}

export interface FindEngine {
    region: RegionId;
    /** Every match, in order, as the page lists them. */
    search(q: FindQuery): { matches: Provider[]; sort: SortMode; centre: Point | null };
    /** The box the map frames the results with; none when the search is itself a map area. */
    frameOf(q: FindQuery, matches: readonly Provider[]): MapBox | null;
    /** The first results with a position, or the first inside `box`. */
    pins(matches: readonly Provider[], limit: number, box?: MapBox | null): FindPin[];
    facets(q: FindQuery): FindFacets;
    names(query: string): SuggestVocabulary['providers'];
    meta(ui: UiLang): FindMeta;
    home(): (Omit<DiscoverRow, 'providers'> & { providers: RawRow[] })[];
    /** The rows exactly as the database returned them, for the page's normalizeProvider. */
    rawOf(list: readonly Provider[]): RawRow[];
    /** Rows by id, for providers a page names without listing them. Unknown ids are left out. */
    byId(ids: readonly string[]): RawRow[];
}

const hasPosition = (p: Provider) => Number.isFinite(p.lat) && Number.isFinite(p.lng);

const pinOf = (p: Provider, at: number): FindPin => ({
    id: p.id, at, name: p.name, lat: p.lat, lng: p.lng, country: p.country, city: p.city, specialty: p.specialty,
    rating: p.rating, reviewCount: p.reviewCount, promoted: p.promoted,
    priceFromMxn: p.priceFromMxn ?? null, imageUrl: p.imageUrl ?? null, googlePlaceId: p.googlePlaceId ?? null,
    tier: p.tier, source: p.source,
});

/** Computes on first use, then keeps the answer. */
function once<T>(make: () => T): () => T {
    let held: { value: T } | null = null;
    return () => (held ??= { value: make() }).value;
}

/**
 * @param rows   One region's rows, ordered by id (the order the page holds them in, which settles ties).
 * @param labelOf The specialty names of each interface language.
 */
export function createFindEngine(
    rows: readonly RawRow[],
    region: RegionId,
    labelOf: (ui: UiLang, s: Specialty) => string,
): FindEngine {
    const providers = rows.map(normalizeProvider);
    const raw = new Map(rows.map((r) => [String(r.id), r]));
    const prior = priorMean(providers);
    const centroids = postalCentroidsOf(providers, region);

    const perLanguage = <T>(make: (ui: UiLang) => T) => {
        const held = { en: once(() => make('en')), es: once(() => make('es')) };
        return (ui: UiLang) => held[ui]();
    };
    const indexOf = perLanguage((ui) => buildSearchIndex(providers, (s) => labelOf(ui, s)));
    const vocabularyOf = perLanguage((ui) => buildVocabulary(providers, (s) => labelOf(ui, s), region));
    const homeRows = once(() => buildDiscoverRows(providers, region));

    const NO_INDEX = new Map<string, SearchDoc>();

    const contextOf = (q: FindQuery): FilterContext => {
        const { postalCode, smart, search } = q.filters;
        // A smart search is a description, not keywords; its text is never matched.
        const terms = smart ? [] : tokenize(search);
        return {
            index: terms.length ? indexOf(q.ui) : NO_INDEX,
            terms,
            centre: postalCode ? centroids.get(postalCode) ?? q.geocoded : null,
            prior,
        };
    };

    const rawOf = (list: readonly Provider[]) => list.map((p) => raw.get(p.id)!);

    return {
        region,
        search(q) {
            const ctx = contextOf(q);
            const matched = applyFilters(providers, q.filters, ctx);
            const matches = q.filters.smart
                ? matched.filter((p) => q.smartSpecialties.some((s) => hasSpecialty(p, s)))
                : matched;
            return { matches, sort: effectiveSort(q.filters, ctx), centre: ctx.centre };
        },
        frameOf: (q, matches) => (q.filters.mapArea ? null : framingBoxOf(matches)),
        pins(matches, limit, box = null) {
            const out: FindPin[] = [];
            for (const [i, p] of matches.entries()) {
                if (out.length >= limit) break;
                if (!hasPosition(p)) continue;
                if (box && (p.lat < box.south || p.lat > box.north || p.lng < box.west || p.lng > box.east)) continue;
                out.push(pinOf(p, i + 1));
            }
            return out;
        },
        facets(q) {
            // Counts describe the filters, not the typed words or the camera (see useProviders).
            const f = buildFacets(providers, { ...q.filters, mapArea: null }, { ...contextOf(q), terms: [] });
            return {
                specialty: [...f.specialty], insurance: [...f.insurance], language: [...f.language], org: [...f.org],
                verified: f.verified, clinics: f.clinics, withPricing: f.withPricing,
            };
        },
        names: (query) => suggestNames(vocabularyOf('en').providers, query, NAME_LIMIT),
        meta(ui) {
            const { providers: _names, postals, ...rest } = vocabularyOf(ui);
            void _names;
            return {
                rows: providers.length,
                prior,
                bounds: boundsOf(providers),
                vocabulary: {
                    ...rest,
                    // Only codes with a trusted centre in this region are offered, as on the page.
                    postals: postals.flatMap((p) => {
                        const c = centroids.get(p.label);
                        return c ? [{ ...p, lat: c.lat, lng: c.lng }] : [];
                    }),
                },
            };
        },
        home: () => homeRows().map((r) => ({ ...r, providers: rawOf(r.providers) })),
        rawOf,
        byId: (ids) => ids.map((id) => raw.get(id)).filter((r) => r !== undefined),
    };
}
