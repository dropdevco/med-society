/**
 * What the directory shows when loading from Supabase fails.
 *
 * The sample clinics in `src/data/providers.ts` are made up (555 phone
 * numbers, "verified" flags) and exist for local development without a
 * Supabase project. They must never reach a patient: on the live site a
 * failed load used to swap the real directory for them in El Paso–Juárez,
 * and a failed provider-page load showed a sample clinic for its id.
 *
 * Kept apart from the hooks so scripts/directory-selftest.ts can check them.
 */

/**
 * @param painted rows from the browser's cache (real rows from an earlier
 *                visit), or null when there were none
 * @param sample  the made-up sample rows for this region
 * @param dev     true only under `vite dev` (import.meta.env.DEV)
 */
export function rowsAfterLoadFailure<T>(painted: readonly T[] | null, sample: readonly T[], dev: boolean): T[] {
    // Real rows from an earlier visit beat anything else: keep them on screen.
    if (painted && painted.length > 0) return [...painted];
    return dev ? [...sample] : [];
}

export interface RegionLoad<Raw, Row> {
    /** The browser cache read (IndexedDB). Resolves null when there is nothing usable. */
    readCache: () => Promise<Raw[] | null>;
    /** The network read of the whole region. */
    fetchRows: () => Promise<Raw[]>;
    normalize: (raw: Raw) => Row;
    /** The made-up sample rows for this region (local dev only). */
    sample: () => Row[];
    dev: boolean;
    /** False once the component is gone; nothing is painted after that. */
    isMounted: () => boolean;
    /** Paint rows: cached rows, fresh rows, or what a failure leaves on screen. */
    paint: (rows: Row[]) => void;
    /** The network answered: store and cache `raw` (called before `paint`). */
    onFetched?: (raw: Raw[], rows: Row[]) => void;
    onError?: (err: unknown) => void;
}

/**
 * One region's load: the cache read races the network (stale-while-
 * revalidate). A cache hit paints at once; the network answer replaces it,
 * never the other way around. If the network fails, the cache read is
 * awaited first, so a returning visitor keeps their real rows even when the
 * network gives up before IndexedDB answers (offline, the requests fail in
 * milliseconds, and a 3–6 MB cache read takes longer).
 */
export function loadRegion<Raw, Row>(o: RegionLoad<Raw, Row>): Promise<void> {
    let networkSettled = false;

    const cachedRows: Promise<Row[] | null> = o.readCache()
        .then((cached) => (cached && cached.length > 0 ? cached.map(o.normalize) : null))
        .catch(() => null);

    void cachedRows.then((rows) => {
        if (!rows || networkSettled || !o.isMounted()) return;
        o.paint(rows);
    });

    return o.fetchRows()
        .then((raw) => {
            networkSettled = true;
            const rows = raw.map(o.normalize);
            o.onFetched?.(raw, rows);
            if (o.isMounted()) o.paint(rows);
        })
        .catch(async (err) => {
            networkSettled = true;
            o.onError?.(err);
            const cached = await cachedRows;
            if (o.isMounted()) o.paint(rowsAfterLoadFailure(cached, o.sample(), o.dev));
        });
}

/** What loading one provider came to. `failed`: the read itself went wrong, so "not found" would be untrue. */
export interface ProviderOutcome<Row> {
    provider: Row | null;
    failed: boolean;
}

/**
 * One provider for its own page. The sample clinic with that id stands in
 * only under `vite dev`; on the live site a missing row is "not found"
 * (null). Old links to sample ids (`ep-001`…) must not open a made-up clinic.
 *
 * A read that fails (offline, a timeout, HTTP 429 from the per-client
 * throttle) is reported as `failed`, not as "not found": the listing may well
 * exist, and the patient should be offered a retry rather than told it is gone.
 * With no Supabase client configured there is nothing to retry, so that stays
 * "not found".
 *
 * @param fetchRow the row read, or null when no Supabase client is configured
 */
export function loadProviderOutcome<Raw, Row extends { id: string }>(
    id: string,
    fetchRow: ((id: string) => Promise<Raw | null>) | null,
    normalize: (raw: Raw) => Row,
    sample: readonly Row[],
    dev: boolean,
): Promise<ProviderOutcome<Row>> {
    const fallback = (): Row | null => (dev ? sample.find((p) => p.id === id) ?? null : null);
    if (!fetchRow) return Promise.resolve().then(() => ({ provider: fallback(), failed: false }));
    return fetchRow(id)
        .then((row) => ({ provider: row ? normalize(row) : fallback(), failed: false }))
        .catch(() => {
            // Under `vite dev` the sample clinic still stands in; otherwise say it failed.
            const provider = fallback();
            return { provider, failed: provider === null };
        });
}

/** The provider alone, `null` for both "not found" and "failed". Kept for callers that don't tell them apart. */
export function loadProvider<Raw, Row extends { id: string }>(
    id: string,
    fetchRow: ((id: string) => Promise<Raw | null>) | null,
    normalize: (raw: Raw) => Row,
    sample: readonly Row[],
    dev: boolean,
): Promise<Row | null> {
    return loadProviderOutcome(id, fetchRow, normalize, sample, dev).then((o) => o.provider);
}
