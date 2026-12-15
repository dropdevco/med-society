import { DEFAULT_REGION, isRegionId, type RegionId } from '../../shared/region.js';

export * from '../../shared/region.js';

const LAST_REGION_KEY = 'ms-region';

/**
 * The region this visitor last browsed, so a bare `/` opens where they left
 * off. Read defensively: blocked site data throws on the accessor itself.
 */
export function readLastRegion(): RegionId {
    try {
        const v = localStorage.getItem(LAST_REGION_KEY);
        return isRegionId(v) ? v : DEFAULT_REGION;
    } catch {
        return DEFAULT_REGION;
    }
}

export function writeLastRegion(region: RegionId): void {
    try {
        localStorage.setItem(LAST_REGION_KEY, region);
    } catch {
        // Only the memory of the choice is lost; the URL still carries it.
    }
}
