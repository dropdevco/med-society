/**
 * A search as URL parameters, and back. The site keeps its filters in the URL
 * (src/hooks/useProviders.ts) and the server's search (api/agent.ts, /api/find)
 * reads the same parameters with the same code, so a link and a request can
 * never mean different things.
 */
import { SpecialtyLabels, type MapBox, type ProviderFilters, type SortMode, type Specialty } from './provider.js';
import { DEFAULT_RADIUS_KM } from './geo.js';
import { isRegionId, type RegionId } from './region.js';

const SPECIALTY_KEYS = new Set(Object.keys(SpecialtyLabels));
const SORT_MODES = new Set<SortMode>(['relevance', 'rating', 'reviews', 'distance', 'price']);

/** Filters that are built but switched off until their flag is on. */
export interface FilterSwitches {
    /**
     * "Clinics only" (`clinic=1`): VITE_CLINIC_FILTER on the site, CLINIC_FILTER
     * on the server. Off by default, and while off a `clinic=1` in a URL is
     * ignored rather than filtering the results without a visible control.
     */
    clinics?: boolean;
}

export function parseFilters(params: URLSearchParams, lastRegion: () => RegionId, switches: FilterSwitches = {}): ProviderFilters {
    const num = (key: string, fallback: number) => {
        const v = Number(params.get(key));
        return Number.isFinite(v) && params.get(key) !== null ? v : fallback;
    };
    const sort = params.get('sort') as SortMode | null;

    const region = params.get('region');

    return {
        // No region in the URL means "wherever this visitor was last" — but
        // only for the first paint: useProviders immediately rewrites such a
        // URL to carry the region it resolved to, so no history entry is ever
        // left meaning "whatever localStorage says by the time you come back".
        region: isRegionId(region) ? region : lastRegion(),
        browse: params.get('list') === '1',
        search: params.get('q') ?? '',
        smart: params.get('smart') === '1',
        specialty: params.getAll('spec').filter((s) => SPECIALTY_KEYS.has(s)) as Specialty[],
        country: params.get('country') === 'MX' || params.get('country') === 'US'
            ? (params.get('country') as 'MX' | 'US')
            : '',
        minRating: num('rating', 0),
        insurances: params.getAll('ins'),
        languages: params.getAll('lang'),
        orgs: params.getAll('org').filter((o) => /^[a-z0-9-]+$/.test(o)),
        verifiedOnly: params.get('verified') === '1',
        clinicsOnly: switches.clinics === true && params.get('clinic') === '1',
        withPricing: params.get('priced') === '1',
        maxPriceMxn: params.has('max') ? num('max', 0) : null,
        sort: sort && SORT_MODES.has(sort) ? sort : 'relevance',
        postalCode: params.get('near') ?? '',
        radiusKm: num('r', DEFAULT_RADIUS_KM),
        mapArea: parseArea(params.get('area')),
    };
}

/** How many decimals survive into the URL. 4dp ≈ 11 m, finer than any pixel. */
const AREA_DP = 4;

/**
 * `area=south,west,north,east` — one param, four decimal degrees, in the same
 * order Google hands back a LatLngBounds (sw, ne).
 *
 * Parsed strictly: anything that is not exactly four finite numbers forming a
 * non-degenerate box is treated as absent. A hand-edited or truncated param
 * must never throw, and must never survive as a box that filters the whole
 * directory away — an empty result page with no visible cause is worse than
 * silently ignoring the param.
 */
export function parseArea(raw: string | null): MapBox | null {
    if (!raw) return null;
    const parts = raw.split(',');
    if (parts.length !== 4) return null;

    const [south, west, north, east] = parts.map(Number);
    if (![south, west, north, east].every(Number.isFinite)) return null;
    if (south < -90 || north > 90 || west < -180 || east > 180) return null;
    // Strict: a zero-height or zero-width box, and any inverted box (which is
    // what a wrapped or scrambled param looks like), matches nothing.
    if (south >= north || west >= east) return null;

    return { north, south, east, west };
}

function serializeArea(b: MapBox): string {
    const r = (n: number) => Number(n.toFixed(AREA_DP));
    // Rounded on the way out, not on the way in: un-rounded floats churn the
    // URL on every sub-pixel camera settle, which defeats any identity check
    // built on the serialised string and floods the history stack.
    return [r(b.south), r(b.west), r(b.north), r(b.east)].join(',');
}

export function serializeFilters(f: ProviderFilters): URLSearchParams {
    // The region always leads, even when it is the visitor's last one. A URL
    // that omits it means "whatever localStorage says", which changes under a
    // history entry (Back to `/` opened the region you left, not the one that
    // entry showed) and differs per person (a shared `/?spec=dentist` opened
    // El Paso for whoever received it).
    const p = new URLSearchParams({ region: f.region });
    if (f.browse) p.set('list', '1');
    if (f.search) p.set('q', f.search);
    if (f.search && f.smart) p.set('smart', '1');
    for (const s of f.specialty) p.append('spec', s);
    for (const i of f.insurances) p.append('ins', i);
    for (const l of f.languages) p.append('lang', l);
    for (const o of f.orgs) p.append('org', o);
    if (f.country) p.set('country', f.country);
    if (f.minRating > 0) p.set('rating', String(f.minRating));
    if (f.verifiedOnly) p.set('verified', '1');
    if (f.clinicsOnly) p.set('clinic', '1');
    if (f.withPricing) p.set('priced', '1');
    if (f.withPricing && f.maxPriceMxn != null) p.set('max', String(f.maxPriceMxn));
    if (f.sort !== 'relevance') p.set('sort', f.sort);
    if (f.postalCode) {
        p.set('near', f.postalCode);
        if (f.radiusKm !== DEFAULT_RADIUS_KM) p.set('r', String(f.radiusKm));
    }
    if (f.mapArea) p.set('area', serializeArea(f.mapArea));
    return p;
}

/** What a search needs beyond the page's filters. */
export interface FindExtras {
    /** Interface language. */
    ui: 'en' | 'es';
    /** The geocoder's answer, for a postal code no listing carries. */
    geocoded?: { lat: number; lng: number } | null;
    /** What the AI answer named, for a smart search. */
    smartSpecialties?: readonly Specialty[];
}

/**
 * The query for /api/find/:region/results. Parameters always come in the same
 * order, so equal searches share one cached answer.
 */
export function findParams(f: ProviderFilters, x: FindExtras): URLSearchParams {
    const p = serializeFilters(f);
    // The region is in the path, and `list` only says which view the page shows.
    p.delete('region');
    p.delete('list');
    if (f.smart) {
        // The description itself went to the AI; the search only needs its answer.
        p.delete('q');
        p.set('smart', '1');
        if (x.smartSpecialties?.length) p.set('smart_spec', [...x.smartSpecialties].sort().join(','));
    }
    if (f.postalCode && x.geocoded) {
        p.set('near_lat', String(x.geocoded.lat));
        p.set('near_lng', String(x.geocoded.lng));
    }
    // Only words are read differently per language.
    if (f.search && !f.smart) p.set('ui', x.ui);
    return p;
}

/** The query for /api/find/:region/facets: without what the counts ignore, so more searches share an answer. */
export function facetParams(f: ProviderFilters, x: Pick<FindExtras, 'geocoded'>): URLSearchParams {
    return findParams({ ...f, search: '', smart: false, mapArea: null, sort: 'relevance' }, { ui: 'en', geocoded: x.geocoded });
}
