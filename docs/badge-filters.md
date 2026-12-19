# Badge filters: backend design

Status: Proposed, not built (except the `org=` fix below) · Owner: Emilio · UI: Carlos ([brief](badge-filters-ui-brief.md)) · 30 Nov 2026

Patients can already narrow search to **one organization** (`?org=starmedica`, "Hospitals and organizations" in the filter panel; [groupings](groupings.md#groups-on-the-site)). Most patients don't know organization names, though. What they ask for is **a kind of badge**: "only board-certified specialists", "only doctors with a hospital". This design adds that second axis and fixes one gap in the first. The decision itself is [ADR 0016](adr/0016-badge-filters.md).

## What exists today

| Piece | Where | Behaviour |
|---|---|---|
| `org=` URL parameter, repeatable | `src/hooks/useProviders.ts` parse/serialize | Slugs, checked against `^[a-z0-9-]+$` |
| Filter | `matchesFilters` in `src/utils/filters.ts` | Listing holds a current badge from **any** chosen org (OR) |
| Counts | `buildFacets` in `src/utils/facets.ts` | Per org, with the org axis released |
| Panel + chip | `FilterBar.tsx`, `FilterSummary.tsx` | Section hidden when no listing in view has a badge |
| Agent API / MCP | `organization` in `api/agent.ts` | Same OR rule; results list `credentials.organizations[]` with `slug` and `kind` |
| "Licence published" (was "Verified credentials") | `verified=1` / `licensed_only` | Reads `licensed` (cédula published on the source profile), **not** a badge. See [ADR 0005](adr/0005-meaning-of-verified.md) |

**Fixed in this PR:** `api/agent.ts` turns the site's own URL into an API query for agents and crawlers that open `/?…` as Markdown (`spaParamsToInput`, `homePage`). It ignored `org=`, so `/?org=hospital-angeles` showed the plain home page. Now it applies the filter and links the same search as `organization=`. `scripts/agent-selftest.ts` has a check that fails without the fix.

## The new axis: badge type

One repeatable URL parameter, `badge`. Each value is a set of organization kinds (`ProviderBadge['kind']`):

| `badge=` | Kinds | Means | Listings today: El Paso–Juárez / San Diego–Tijuana |
|---|---|---|---|
| `certified` | `consejo` | Board-certified in a specialty (CONACEM only, [ADR 0015](adr/0015-certifications-from-conacem-only.md)) | 144 / 76 |
| `hospital` | `hospital` | Practises at a hospital that lists them (Hospital Ángeles, Star Médica) | 221 / 79 |
| `member` | `colegio`, `association`, `cluster`, `wellness_center` | Member of a medical group or cluster (Baja Health Cluster) | 0 / 50 |
| `facility` | `regulator`, `accreditor` | Facility on a health authority's register (COEPRIS, Padrón) | 0 / 0 |

Counts: production `providers.badges`, all rows, read 30 Nov 2026. Region totals are 4,071 and 8,586 listings, so **only 3–6% of listings carry any badge.** Badges combine with other filters into zero results often. The UI has to plan for that ([brief](badge-filters-ui-brief.md)).

These are finer than the three display groups in `src/utils/orgBadges.ts` (credential / affiliation / facility). The display's "affiliation" group lumps hospital privileges together with a trade-cluster membership, and a patient filtering for "has a hospital" would get the cluster's 50 Tijuana members mixed in.

### Rules

- **Within `badge`: AND.** `badge=certified&badge=hospital` means the listing holds both. A trust filter narrows. Nobody picking two badges wants either one.
- **Within `org`: OR**, as today. "Ángeles or Star Médica" is a choice of place.
- **Across axes: AND**, as every other filter. `org=starmedica&badge=certified` is Star Médica doctors with a CONACEM certification.
- **A badge counts only if it shows.** The filter reads the same list the card draws: `providers.badges` after `currentBadges()` (`normalizeProvider` on the site, `organizationsOf` in the API). So:
  - an expired certification (`valid_to` in the past) never matches, even before the nightly rebuild removes it;
  - a lapsed, rejected, waiting-for-review or hand-removed badge is not in the cache, so it never matches;
  - an AI-linked badge ([ADR 0014](adr/0014-ai-auto-link-live.md)) shows, so it matches (open question 2).
- **Listings with no badges** never match any `badge=` value. There is no "no badge" option.
- **Unknown values:** the site drops them silently, as it does bad `org` slugs. The API answers 400 with the allowed list, as it does for an unknown specialty.
- **Doctors, not clinics.** Person badges sit on the doctor's listings (each duplicate listing carries them), and a clinic listing carries only its own facility badges ([ADR 0007](adr/0007-people-and-person-badges.md), [ADR 0008](adr/0008-facility-badges.md)). So `certified`, `hospital` and `member` return individual doctors. Only `facility` would return clinics.
- **Ranking is unchanged.** The filter removes listings and never reorders them. The existing "doctors badged by the organization the query names" tier stays as it is.

### Counts per option

`buildFacets` adds `badge: Map<BadgeType, number>`, computed in the same single pass:

> for each listing that passes every filter except `badge`: if it holds **all** selected types, add one to every type it holds.

For a selected type, that gives the current result count. For an unselected type, it gives the count you would get by adding it. That is the number a checkbox should show under AND. (The OR axes release their own axis instead. That would be wrong here.)

### Where the code changes (when built)

Change both copies together, then run `npx tsx scripts/agent-selftest.ts` (AGENTS.md).

| File | Change |
|---|---|
| `src/types/provider.ts` | `BadgeType = 'certified' \| 'hospital' \| 'member' \| 'facility'`; `ProviderFilters.badges: BadgeType[]` |
| `src/utils/orgBadges.ts` | `BADGE_TYPES`, `badgeTypeOf(kind)`, `badgeTypesOf(badges): Set<BadgeType>` |
| `src/utils/filters.ts` | default `badges: []`; `countActiveFilters` adds `badges.length`; `matchesFilters` requires every selected type |
| `src/utils/facets.ts` | `badge` counts as above |
| `src/hooks/useProviders.ts` | parse `badge` (known values only, deduped), serialize in fixed order after `org` |
| `api/agent.ts` | copy of `badgeTypeOf`; `badge_type` list parameter (enum, AND) in the param table, `parseSearch`, the filter loop, the echoed query, OpenAPI and the MCP search tool; `spaParamsToInput` maps `badge` → `badge_type`; `homePage` treats `badge` as searching; `badge_type` added to each `credentials.organizations[]` entry; glossary entry; the meta tool lists badge types with per-region counts |
| `scripts/agent-selftest.ts` | parity: site and API agree on `badgeTypeOf` and on filtered ids for each type, pairs, and with `org`; expired badge excluded; unknown value 400 |
| `scripts/search-parity/cases.ts` | a few `badge=` cases |
| `src/i18n/locales/{en,es}.json` | keys in the brief |
| `docs/agent-integration.md`, `docs/groupings.md` | the new parameter |

UI (Carlos): the panel section, chips, empty state. See the [brief](badge-filters-ui-brief.md).

## Data, access and performance

- **No new table, view, RPC or migration.** Everything reads `providers.badges`, the cache that `refresh_listing_badges` rebuilds after each run and review. It reaches the browser through `provider_list` and the `/api/directory/:region/:part` slices, and reaches the API through its region snapshot. All of these are anon-readable already.
- **No contact data.** Badges hold organization names, labels, dates and the public source link the card already shows. Nothing here touches `provider_public()` or the revoked contact columns (migration 0032).
- **Runs in memory, not Postgres.** This follows the [server-search plan](server-search-plan.md#2-decision-where-search-runs): filtering happens in TypeScript in the browser today, and in `api/agent.ts` once phase 1 lands. The cost is one walk over a listing's badges (at most a handful) per listing per filter pass, about 8,600 listings in the larger region. That is small next to text scoring. *Estimate, not measured; check it in the parity run.*
- **If search ever moves to Postgres** (plan section 2, past ~50,000 rows): store the types as `text[]` on `providers` during the badge rebuild and add a GIN index on it, rather than querying the jsonb. The expiry check stays in the reader. Not needed now.
- **Server search plan:** its fixed parameter order for `/api/find/:region/*` lists neither `org` nor `badge`. Add both after `lang`, so equal searches still share one cache entry. The facets endpoint returns `badge` counts.

## Edge cases

| Case | Result |
|---|---|
| `badge=facility` today | 0 results everywhere: no recovery center has a listing yet (ADR 0008). The option is hidden while its count is 0 |
| `badge=member` in El Paso–Juárez | 0 today. Hidden |
| Certification expires today | Gone from filter and card the same day (`currentBadges`), before the cache rebuild |
| Badge removed by hand | Not in the cache. Never matches until `restore` |
| Doctor with two listings | Both carry the badge, so both match. Duplicates are a catalog issue, not a filter one |
| `badge=certified` + specialty | Possible mismatch: a CONACEM board in one specialty, listing tagged with another. The filter checks "certified in something", not "certified in this specialty" (open question 3) |
| Region switch | `badge` carries over (it is not region-bound), like specialty |
| `?badge=bogus` | Dropped on the site; 400 from the API |

## Open questions

1. **ADR 0005, "Verified".** Under decision D5 of the delegation plan, "Verified" would mean "confirmed on CONACEM or SEP", and that is close to `badge=certified`. Today "Verified credentials" (`verified=1`) reads `licensed`, a cédula published on a source page: 1,721 and 3,960 listings, against 144 and 76 certified. This design **keeps them separate and does not use the word "Verified"** for the new filter. Should `certified` later fold into Verified, or sit beside it? **Partly answered 18 Dec 2026:** Verified means a person checked the licence at the registry, so `certified` does not fold into it on its own ([ADR 0005](adr/0005-meaning-of-verified.md)).
2. **AI-linked badges.** Should a badge the AI scorer linked (ADR 0014) count for `certified`? It shows on the card, so this design says yes. For Verified the answer is no (ADR 0005).
3. **Certified in what?** Should `certified` combined with a specialty require the board to match that specialty? That needs a consejo-to-specialty map, which doesn't exist yet.
4. **AND within `badge`.** This is a product call (David). The alternative is in ADR 0016.
5. **Facility on its own.** Should `facility` launch hidden, or wait to be built until recovery-center listings exist?
