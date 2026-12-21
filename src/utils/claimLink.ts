/**
 * Whether a profile should invite a claim ("Is this your clinic? Claim it").
 *
 * `hasTeam` comes from useListingHasTeam: undefined while asking (show nothing,
 * so an owned listing never flashes the link), null when the database gave no
 * answer (the plan decides, as it did before migration 0091), else the answer.
 */
export function showClaimLink(hasTeam: boolean | null | undefined, tier: string | undefined): boolean {
    if (hasTeam === undefined) return false;
    if (hasTeam === null) return tier === 'basic';
    return !hasTeam;
}
