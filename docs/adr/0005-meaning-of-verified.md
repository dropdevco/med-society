# 0005. What "Verified" means

Status: Accepted by Carlos, 18 Dec 2026 (proposed 2 Nov 2026) · Owner: Emilio · Built, see "What is done"

## Context

Two records disagreed:

- **The code** made Verified a paid-plan badge: migration `0002_provider_tiers.sql` sets `verified = (tier <> 'basic')`, `0029_plan_billing.sql` turns it on when a plan is paid, and `api/agent.ts` tells AI tools the badge "is part of a paid plan". The Doctoralia importer also set it for any profile that printed a licence number.
- **The delegation plan, decision D5**, says Verified is free for any doctor confirmed on CONACEM or SEP, and that a paid plan does not buy it.

The site's `verified=1` filter never read `verified`. It reads `licensed`: a licence number (cédula) is printed on the source profile.

## Decision

Follow D5. **Verified means a named person checked this doctor's licence at the official registry (SEP), on a recorded date.**

- It is free and never sold. Paying never sets it; paid plans keep their own marks, Promoted and Featured.
- A CONACEM certification counts only when a person has confirmed it belongs to the same doctor. A badge linked by the AI scorer ([0014](0014-ai-auto-link-live.md)) does not count.
- A licence number copied from another site never sets it. That fact is `licensed`, shown as **"Licence published"** ("Cédula publicada"), with a different icon.

## Alternatives considered

- **Keep Verified as paid and call the credential something else** ("Credentials checked"). Avoids touching billing, but contradicts D5, and a patient reads "Verified" as a credential, not a purchase.
- **Show both under one badge.** The ambiguity is the problem being fixed.
- **Let a source that confirmed the cédula set it** (in the first draft of this record). Rejected: nobody has checked the number against the registry.

## What is done

Done with this record:

- The importer (`scripts/doctoralia/load.ts`) no longer sets `verified`.
- The plan page no longer offers a Verified badge.
- `licensed` reads "Licence published" on cards, profiles and the search filter, with its own icon (`IconLicence`). The URL parameter is still `verified=1` and the API's is still `licensed_only`, so old links keep working.

- The 3,962 free listings that showed a badge nobody had earned were cleared on 19 Dec 2026 (migration `0084`).

Built, and live once its two migrations are applied ([order](../licence-checks.md#going-live-in-this-order)):

- Each check is stored: who, when, which registry, the result (`0086`). Only a stored check sets `verified`; `recompute_provider_plan` no longer writes it.
- The check counts for the name it was made for, so renaming a listing takes the badge off.
- Approving a doctor's claim saves the check the reviewer ticked.
- The profile shows the date, the forum shows the badge only for a checked doctor, and the text for AI tools says what it means.
- `0087` removes any badge left without a check. Paying customers are checked, or told, first.

Emilio makes the checks, with Carlos as backup (19 Dec 2026).

## Consequences

- Very few listings will be Verified at first. That is the point of the word.
- Paying customers who show Verified today lose it unless they pass a check.
- Clinics have no cédula of their own, so this badge is for doctors. What a clinic can show is a separate question.
