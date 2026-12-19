# 0016. Patients filter by badge type; types combine with AND, computed from the badge cache in TypeScript

Status: Proposed, needs David (product) · Owner: Emilio · 30 Nov 2026 · Design: [badge-filters.md](../badge-filters.md)

## Context

Search can already be narrowed to an organization (`?org=`, OR across organizations). Patients ask a different question: "only board-certified", "only doctors with a hospital". About 3–6% of listings carry any badge (production, 30 Nov 2026), so every extra badge filter shrinks results fast.

Three things need deciding: what a patient picks from, how two picks combine, and where the filtering runs.

## Decision

- **A `badge` filter by type:** `certified` (consejo), `hospital`, `member` (colegio, association, cluster, wellness center), `facility` (regulator, accreditor). URL `badge=`, API `badge_type`. Separate from `org=`, which stays.
- **Types combine with AND.** Organizations keep OR. Axes combine with AND, as everywhere else.
- **A badge counts only if the card shows it:** the `providers.badges` cache read through `currentBadges()`. No new table, RPC or migration.
- **Filtering runs in TypeScript** (browser now, `api/agent.ts` after server-search phase 1), in both copies, checked by `agent-selftest`.
- **The word "Verified" is not used** for any of these: it means a person checked the licence ([ADR 0005](0005-meaning-of-verified.md), decided 18 Dec 2026).

## Alternatives considered

- **OR within `badge`, like every other checkbox list.** It is consistent, and its facet counts come from the usual "release your own axis". But "certified or at a hospital" returns the union, which is not what a patient narrowing for trust means. With so few badged listings, the union also hides how little is left once a second requirement applies.
- **Reuse the three display groups (credential / affiliation / facility).** That needs no new mapping, but "affiliation" mixes hospital privileges with a trade cluster's membership list (50 Tijuana listings), which is a weaker signal.
- **Make `certified` the existing "Verified credentials" filter.** That is close to decision D5, but it would settle ADR 0005 through a filter, and it would cut that chip from about 5,700 listings to about 220.
- **A Postgres RPC with a GIN index on `badges`.** It would scale, but it would be a third copy of the filter logic, and it runs against the [server-search decision](../server-search-plan.md#2-decision-where-search-runs) to keep search off the small database.
- **Organizations only (status quo).** Nothing to build, but patients must know which organizations matter.

## Consequences

- Facet counts for `badge` are computed under AND (each option shows the count you would get by adding it). That is a small, separate rule in `buildFacets`.
- Two combined badge picks can often return nothing. The UI needs a zero-results path that offers removing a badge.
- `facility` matches nothing until recovery-center listings exist (ADR 0008). It stays hidden at count 0.
- If ADR 0005 makes Verified mean "CONACEM or SEP confirmed", revisit whether `certified` merges into it.
