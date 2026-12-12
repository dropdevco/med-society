/**
 * What the directory shows when loading a region from Supabase fails.
 *
 * The sample clinics in `src/data/providers.ts` are made up (555 phone
 * numbers, "verified" flags) and exist for local development without a
 * Supabase project. They must never reach a patient: on the live site a
 * failed load used to swap the real directory for them in El Paso–Juárez.
 *
 * Kept apart from the hook so scripts/directory-selftest.ts can check it.
 *
 * @param painted rows already on screen from the browser's cache (real rows
 *                from an earlier visit), or null when nothing was painted
 * @param sample  the made-up sample rows for this region
 * @param dev     true only under `vite dev` (import.meta.env.DEV)
 */
export function rowsAfterLoadFailure<T>(painted: readonly T[] | null, sample: readonly T[], dev: boolean): T[] {
    // Real rows from an earlier visit beat anything else: keep them on screen.
    if (painted && painted.length > 0) return [...painted];
    return dev ? [...sample] : [];
}
