/**
 * Admin → Directory, "What we know about each live clinic": which counts the
 * card shows for the Region filter's choice.
 *
 * admin_site_overview (0026) counts filled-in fields across every region at
 * once. admin_completeness_by_region (0102) answers the same counts per region,
 * plus `prices` and `licensed`. Until 0102 is applied (or when it fails), the
 * card falls back to 0026's figures and `scope` says they are for all regions,
 * so a chosen region never shows the whole directory's numbers as its own.
 */

/** One row of admin_completeness_by_region: `region`, `live`, then one count per field. */
export type RegionCompleteness = { region: string; live: number } & Record<string, number | string>;

export interface CompletenessView {
    /** Live listings the counts are out of. */
    live: number;
    /** Field key → listings with it filled in. `live` is not a field. */
    counts: Record<string, number>;
    /** 'region': for the chosen region (or every region, summed). 'all': 0026's whole-directory figures. */
    scope: 'region' | 'all';
}

/**
 * @param region the Region filter's value ('all' or a region key)
 * @param overall 0026's `providers.completeness` (has `live` among the keys)
 * @param byRegion 0102's rows, or null when they are not available
 */
export function completenessView(region: string, overall: Record<string, number>, byRegion: RegionCompleteness[] | null): CompletenessView {
    if (byRegion) {
        const rows = region === 'all' ? byRegion : byRegion.filter((r) => r.region === region);
        const counts: Record<string, number> = {};
        let live = 0;
        for (const row of rows) {
            live += Number(row.live) || 0;
            for (const [k, v] of Object.entries(row)) {
                if (k === 'region' || k === 'live' || typeof v !== 'number') continue;
                counts[k] = (counts[k] ?? 0) + v;
            }
        }
        return { live, counts, scope: 'region' };
    }
    const { live = 0, ...counts } = overall;
    return { live, counts, scope: 'all' };
}

/** Why 0102's rows are not there: still asking, the function is not in the database, or the call failed. */
export type ByRegionGap = 'loading' | 'missing' | 'failed';

/** PostgREST's answer when a function is not in the database (PGRST202), or Postgres's own. */
export function isMissingFunction(message: string): boolean {
    return /PGRST202|could not find the function|function .* does not exist/i.test(message);
}

/** The card's hint: what the bars are a share of, and for which region. */
export function completenessHint(view: CompletenessView, region: string, regionName: (r: string) => string, gap?: ByRegionGap): string {
    const share = 'share of live listings with the field filled in';
    if (view.scope === 'region') return `${share}, ${region === 'all' ? 'all regions' : regionName(region)}`;
    if (region === 'all') return share;
    const why = gap === 'missing' ? 'per-region counts need migration 0102'
        : gap === 'loading' ? 'per-region counts are loading'
            : 'per-region counts did not load';
    return `${share}, all regions: ${why}, so the Region filter does not apply here`;
}
