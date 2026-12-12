/**
 * Listings a clinic created itself through the sign-up form (source 'self')
 * are brand new: nobody has seen them yet.
 *
 * This file used to also hold a placeholder public "profile views" count: a
 * number between 100 and 200 made from a hash of the provider id, shown on
 * every card, tile and profile. Nothing measured it, so it was removed.
 * Profiles show no views figure until real counts (PostHog `provider_viewed`,
 * see `trackProviderView`) are ready to show. `scripts/profile-honesty-selftest.ts`
 * fails if a public card or profile brings a views count back.
 */
export function isNewListing(p: { source?: string }): boolean {
    return p.source === 'self';
}
