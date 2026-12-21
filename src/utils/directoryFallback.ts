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
    /**
     * Paint rows: cached rows, fresh rows, or what a failure leaves on screen.
     * `failed` is true only when the load failed and there is nothing to show:
     * the page then says so and offers a retry, instead of "no results" (an
     * empty region that loaded is a real answer and stays `false`).
     */
    paint: (rows: Row[], failed: boolean) => void;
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
        o.paint(rows, false);
    });

    return o.fetchRows()
        .then((raw) => {
            networkSettled = true;
            const rows = raw.map(o.normalize);
            o.onFetched?.(raw, rows);
            if (o.isMounted()) o.paint(rows, false);
        })
        .catch(async (err) => {
            networkSettled = true;
            o.onError?.(err);
            const cached = await cachedRows;
            const rows = rowsAfterLoadFailure(cached, o.sample(), o.dev);
            if (o.isMounted()) o.paint(rows, rows.length === 0);
        });
}

/**
 * One provider for its own page. The sample clinic with that id stands in
 * only under `vite dev`; on the live site a missing row or a failed read
 * shows nothing (`provider: null`), and `failed` says which of the two it
 * was. Old links to sample ids (`ep-001`…) must not open a made-up clinic.
 *
 * @param fetchRow the row read, or null when no Supabase client is configured
 */
export function loadProvider<Raw, Row extends { id: string }>(
    id: string,
    fetchRow: ((id: string) => Promise<Raw | null>) | null,
    normalize: (raw: Raw) => Row,
    sample: readonly Row[],
    dev: boolean,
): Promise<ProviderLoad<Row>> {
    const fallback = (): Row | null => (dev ? sample.find((p) => p.id === id) ?? null : null);
    if (!fetchRow) return Promise.resolve().then(() => ({ provider: fallback(), failed: false }));
    return fetchRow(id)
        .then((row) => ({ provider: row ? normalize(row) : fallback(), failed: false }))
        .catch((err: unknown) => {
            const provider = fallback();
            // `provider_public(p_id uuid)`: an id that is not a uuid (an old
            // sample link like `ep-001`, a mistyped address) is rejected by
            // Postgres before the function runs. That is an answer, not a
            // failure: no listing can have that id, and retrying never helps.
            if (isNotAUuidError(err)) return { provider, failed: false };
            // The read itself failed (offline, throttled with HTTP 429, a
            // server error): we do not know whether the listing exists, so
            // the page must offer a retry instead of saying "not found".
            return { provider, failed: provider === null };
        });
}

/** Postgres `invalid_text_representation` (22P02), as PostgREST passes it on: the id is not a uuid. */
function isNotAUuidError(err: unknown): boolean {
    return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '22P02';
}

/**
 * `provider` is null when there is nothing to show. `failed` tells the two
 * nulls apart: false = the database answered and there is no such listing
 * (or no client is configured); true = the read failed, try again.
 */
export interface ProviderLoad<Row> {
    provider: Row | null;
    failed: boolean;
}
