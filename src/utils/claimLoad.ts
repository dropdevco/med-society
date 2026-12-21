/**
 * What the claim page (/claim/:providerId) reads before it can show anything:
 * the listing, and the signed-in person's own claim on it, if any.
 *
 * A read that fails is `failed`, never "not found" and never "no claim yet".
 * `provider_public` answers an unknown id with null, not an error, so an error
 * means the read itself did not work (offline, throttled, server error).
 * Before, both reads swallowed their errors: a doctor on a weak signal was told
 * the listing "no longer" exists, or, with a claim already in review, was
 * shown an empty claim form as if they had never sent one.
 */
export type ClaimLoad<Row, Claim> =
    | { kind: 'failed' }
    | { kind: 'ready'; row: Row | null; claim: Claim | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Runs both reads side by side and never throws. */
export async function loadClaimPage<Row, Claim>(
    providerId: string,
    fetchRow: (id: string) => Promise<Row | null>,
    fetchClaim: (id: string) => Promise<Claim | null>,
): Promise<ClaimLoad<Row, Claim>> {
    // Listing ids are uuids. Anything else (a mistyped or cut-off link) is a
    // listing we do not have; asking would only fail on the cast and offer a
    // Try again that can never work.
    if (!UUID.test(providerId)) return { kind: 'ready', row: null, claim: null };
    try {
        const [row, claim] = await Promise.all([fetchRow(providerId), fetchClaim(providerId)]);
        return { kind: 'ready', row: row ?? null, claim: claim ?? null };
    } catch {
        return { kind: 'failed' };
    }
}
