# Architecture decision records

One file per decision that had a real alternative. Each has: Context, Decision, Alternatives considered, Consequences, Status.

| # | Decision | Status |
|---|---|---|
| [0001](0001-separate-source-pipeline.md) | Organization data comes in through a separate pipeline in `scripts/sources/` | Proposed |
| [0002](0002-source-access-policy.md) | Read a source only when it is open or we hold written permission; identify honestly; never work around a block | Proposed |
| [0003](0003-affiliation-data-model.md) | Affiliations live in their own tables, not on `providers` | Accepted, revised by 0007 |
| [0004](0004-matching-and-freshness.md) | Cédula confirms, a name alone goes to review; keep the last good result; lapse after two missed runs | Accepted |
| [0005](0005-meaning-of-verified.md) | "Verified" means a person checked the licence at the official registry; free, never sold | Accepted, partly built |
| [0006](0006-pipeline-runtime.md) | The pipeline ships as one Docker image and runs weekly on a Hetzner VM | Proposed |
| [0007](0007-people-and-person-badges.md) | Badges belong to doctors (a random internal UUID), not listings; revises 0003 | Accepted |
| [0008](0008-facility-badges.md) | Facility badges sit on the listing; a register number is the match key | Proposed |
| [0009](0009-identity-review-outcome.md) | After the identity review: migrations split, disagreeing names reviewed, decisions final | Proposed |
| [0010](0010-badges-changed-by-hand.md) | Badges can be added, changed and removed by hand; a run leaves those alone | Proposed |
| [0011](0011-scheduler-on-private-actions.md) | The weekly run moves to GitHub Actions in a private repository; supersedes 0006's runtime | Accepted |
| [0012](0012-ai-match-scorer.md) | An AI scorer rates name-only matches, in shadow mode first; auto-linking waits for a checked sample | Accepted |
| [0013](0013-clinic-listings.md) | A clinic is a listing marked as one and shows its doctors' own listings; linking never grants editing, owning goes through claim review | Proposed |
| [0014](0014-ai-auto-link-live.md) | AI matches at 80 or above become badges on the site; supersedes the name-only rule of 0004 and the shadow mode of 0012 | Accepted |
| [0015](0015-certifications-from-conacem-only.md) | Specialty certifications come only from CONACEM; other consejos and colegios are dropped | Accepted |
| [0016](0016-badge-filters.md) | Patients filter by badge type (`badge=`); types combine with AND; computed from the badge cache in TypeScript | Proposed, needs David |
| [0024](0024-claim-auto-approval.md) | Approve a listing claim without a person only when the cédula, the name and a channel on the listing all agree; off by default, recorded, undoable | Proposed, needs Carlos |

Status values: Proposed, Accepted, Superseded by NNNN. A decision that contradicts an accepted one supersedes it explicitly; never edit an accepted record to mean something else.
