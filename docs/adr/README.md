# Architecture decision records

One file per decision that had a real alternative. Each has: Context, Decision, Alternatives considered, Consequences, Status.

| # | Decision | Status |
|---|---|---|
| [0001](0001-separate-source-pipeline.md) | Organization data comes in through a separate pipeline in `scripts/sources/` | Proposed |
| [0002](0002-source-access-policy.md) | Read a source only when it is open or we hold written permission; identify honestly; never work around a block | Proposed |
| [0003](0003-affiliation-data-model.md) | Affiliations live in their own tables, not on `providers` | Accepted, revised by 0007 |
| [0004](0004-matching-and-freshness.md) | Cédula confirms, a name alone goes to review; keep the last good result; lapse after two missed runs | Accepted |
| [0005](0005-meaning-of-verified.md) | "Verified" means a person checked the licence at the official registry; free, never sold | Accepted, built (0086, 0087) |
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
| [0017](0017-messaging-own-database.md) | Patient–clinic messages live in their own Postgres behind an API; Supabase is sign-in only; alerts carry no message text | Accepted |
| [0018](0018-messaging-threads-and-visibility.md) | A patient writes to the front desk; each doctor gets a private thread the front desk can't read; the summary is append-only and checked only by doctors | Partly superseded by 0020 |
| [0019](0019-messaging-consent.md) | A patient agrees to a privacy notice for messages, on record, before their first message; they can take it back; new wording asks everyone again | Accepted for development |
| [0020](0020-messaging-one-conversation.md) | One conversation per patient and clinic, with the front desk and the care team's doctors in it; team notes, mentions, taking a message back; supersedes 0018's private doctor threads | Accepted for development; care-team access superseded by 0022 |
| [0021](0021-messaging-status-and-urgent.md) | Status worked out from what happens (open or closed with a reason, follow-up, no response, asks as to-dos); urgent flags and an emergency line | Accepted for development |
| [0022](0022-messaging-every-doctor-every-patient.md) | Every doctor at a clinic can manage every patient there; the care team says who is on the patient (My patients, mentions, alerts), not who may read | Accepted for development; supersedes 0020's care-team access |
| [0023](0023-messaging-hosting-on-aws.md) | Messaging runs on one small server and RDS Postgres in AWS us-west-2; AWS-managed keys, database sign-in by AWS identity, Parameter Store; CloudTrail, GuardDuty and alerts, Prowler monthly; off between tests | Accepted for development |
| [0024](0024-claim-auto-approval.md) | Approve a listing claim without a person only when the cédula, the name and a channel on the listing all agree; off by default, recorded, undoable | Accepted by Carlos 19 Dec; not switched on |
| [0025](0025-appointments.md) | Appointments stand on their own, apart from messages: the patient picks any time the clinic has open, up to a year ahead, and the clinic confirms; only claimed listings that have set theirs up take them; each clinic sets its types, who they are with, hours, days off and extra days; kept in the messaging database | Proposed |
| [0026](0026-google-calendar-busy-times.md) | Each doctor can connect their own Google Calendar, and a clinic one for the rest: read for busy times only, nothing written; patients see fewer times, the clinic is warned and never stopped | Proposed |
| [0027](0027-appointments-that-can-grow.md) | Hours per doctor and service, one patient record per clinic with or without an account, and a doctor's time held once across clinics, refused by the database when it overlaps; replaces 0025 when the new screens go live | Proposed |

Status values: Proposed, Accepted, Superseded by NNNN. A decision that contradicts an accepted one supersedes it explicitly; never edit an accepted record to mean something else.
