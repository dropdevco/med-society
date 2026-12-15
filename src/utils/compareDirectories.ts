import type { Directory } from '../hooks/useDirectory';
import type { ProviderFilters } from '../types/provider';
import { serializeFilters } from './filterParams';

type Side = Omit<Directory, 'namesFrom'>;

const ids = (list: readonly { id: string }[]) => list.map((p) => p.id).join(',');
const counts = (m: ReadonlyMap<string, unknown>) => JSON.stringify([...m].sort(([a], [b]) => (a < b ? -1 : 1)));

/** Where the browser's answer and the server's differ; empty when they agree. */
export function differencesBetween(client: Side, server: Side, searching: boolean): string[] {
    const out: string[] = [];
    if (!searching) {
        const home = (d: Side) => d.homeRows.map((r) => `${r.id}:${ids(r.providers)}`).join('|');
        if (home(client) !== home(server)) out.push('home rows');
        return out;
    }
    if (client.total !== server.total) out.push(`total: ${client.total} in the browser, ${server.total} on the server`);
    const at = server.top.findIndex((p, i) => p.id !== client.top[i]?.id);
    if (at >= 0) out.push(`result ${at + 1}: ${client.top[at]?.id ?? 'none'} in the browser, ${server.top[at].id} on the server`);
    if (ids(server.mapProviders.slice(0, 80)) !== ids(client.mapProviders.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng)).slice(0, 80))) out.push('the first pins');
    // The counts come in their own request and may still be on their way.
    if (server.facets.specialty.size > 0) {
        for (const k of ['specialty', 'insurance', 'language', 'org'] as const) {
            if (counts(client.facets[k]) !== counts(server.facets[k])) out.push(`${k} counts`);
        }
        if (client.facets.verified !== server.facets.verified) out.push('verified count');
        if (client.facets.withPricing !== server.facets.withPricing) out.push('priced count');
    }
    return out;
}

/** `?engine=compare`: says in the console whether the two engines agree on this search. */
export function compareDirectories(o: { filters: ProviderFilters; ui: string; searching: boolean; client: Side; server: Side }): void {
    const differences = differencesBetween(o.client, o.server, o.searching);
    const what = `${o.searching ? 'search' : 'home'} ${serializeFilters(o.filters)} (${o.ui})`;
    if (differences.length) console.error(`[search compare] DIFFERENT ${what}:`, differences);
    else console.info(`[search compare] same ${what}: ${o.client.total} results`);
}
