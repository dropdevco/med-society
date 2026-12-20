# Roadmap: source pipeline, verification and organization badges

Status: in progress · Owner: Emilio (plan streams E and J) · Last updated 9 Nov 2026

MedSociety shows patients which doctors are affiliated with and certified by real institutions, so they can avoid non-compliant providers. This roadmap builds the pipeline that reads those institutions' own directories, matches them to our listings, and shows the result as badges.

Every phase ends with a demo and a go/no-go. Nothing is applied to production, pushed or merged without an explicit yes.

## Status

| Phase | What | Done when | Status |
|---|---|---|---|
| 0 | Decisions and docs: [ADRs](../adr/README.md), [sources register](../sources/README.md) | ADRs approved; Carlos decides [0005](../adr/0005-meaning-of-verified.md) | Identity design approved by Carlos. [0005](../adr/0005-meaning-of-verified.md) accepted 18 Dec 2026, partly built |
| 1 | Pipeline core + Hospital Ángeles reader, Docker | Self-test passes; a dry run finds ~151 + 243 doctors, green, locally and in Docker | **Built 2 Nov**: 151 + 243 = 394, green locally and in Docker, second run +0 −0. Waiting for review |
| 2 | Database tables + matching ([0003](../adr/0003-affiliation-data-model.md), [0004](../adr/0004-matching-and-freshness.md), [0007](../adr/0007-people-and-person-badges.md)) | Dry run reports matched / queued / unmatched; a second run changes nothing | **Built and tested in the local sandbox.** Migration `0035` written, **not applied to production** |
| 3 | Star Médica Juárez reader (Playwright, per-specialty to beat the 100-result cap); **CONACEM** certification lookups | Union of specialty searches > 100 and stable; cédula matches confirm | **Built 4 Nov** (both permissions received 4 Nov). Star Médica: 137 doctors, all with cédulas |
| 4 | Review queue: Verification tab in `/admin` | One click decides a match; reviewer and time stored | **Built**, tested in the sandbox. A Sources panel lives in the local hub for now |
| 5 | Show badges: card, profile, `/api/v1`, JSON-LD ([docs/badges.md](../badges.md)) | A confirmed test affiliation shows everywhere in EN and ES | **Built on the branch**, tested in the sandbox. "Member of" filter not built |
| 6 | Weekly runs on a Hetzner VM ([0006](../adr/0006-pipeline-runtime.md)) | Two unattended weekly runs, green in `/admin` | **Timer and local health dashboard built 2 Nov** (`docker compose up -d scheduler dashboard`); VM not set up yet |
| 7a | Recovery centers in Tijuana: COEPRIS, the Padrón, Baja Health Cluster ([ADR 0008](../adr/0008-facility-badges.md)) | Badges on real listings | Built on the branch; needs listings, and 0042 to 0045 applied |
| 7b | Identity review outcome ([ADR 0009](../adr/0009-identity-review-outcome.md)): identity tables first, disagreeing names reviewed | Local registry gives the same 394 IDs across 7 runs; review sheet and cédula report run | **Built on the branch**, tested in the sandbox |
| 7+ | Next sources: GHA and JCI accreditors worldwide (built 21 Nov 2026; JCI blocked by Cloudflare), bajahealthtourism.com.mx watch (built 21 Nov), CLUES, associations. Consejos and colegios dropped in favour of CONACEM ([ADR 0015](../adr/0015-certifications-from-conacem-only.md)) | Per source | In progress |

## Badge design

Badges are the organizations' own logos, on white rounded tiles, grouped as **Credential** (site accent green), **Affiliation** (indigo) and **Facility** (gray). The search card shows the credential tiles and the first two affiliations, then "+N more"; clicking a logo opens its details: name, type, status, verified on, valid to, source and link. A logo appears on the live site only after that organization's OK is recorded in the register.

## Decisions waiting on others

- **Carlos:** who checks licences for the Verified badge, and their backup ([0005](../adr/0005-meaning-of-verified.md)); service-role database access for the pipeline; the production migration list; a Hetzner account.
- **David / Emilio:** Star Médica letter; the rest in the order in the [register](../sources/README.md).
- **Legal:** confirm our privacy notice covers storing doctors' public directory data (LFPDPPP).
