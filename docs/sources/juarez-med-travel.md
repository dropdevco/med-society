# Juárez Med Travel

Status: built 30 Nov 2026, dry runs only until migration 0067 is applied · Owner: Emilio · Adapter: `scripts/sources/adapters/juarez-med-travel.ts`

Juárez Med Travel (<https://juarezmedtravel.org/en/>) is the site of the **Clúster de Salud y Turismo Médico de Ciudad Juárez**, a medical-tourism cluster of doctors and dentists in Ciudad Juárez. A member matched to one of our listings gets an **affiliation** badge, kind `cluster` like Baja Health Cluster ([groupings](../groupings.md)). This is membership in an industry cluster, not a credential check, and it does not mean "Verified" ([ADR 0005](../adr/0005-meaning-of-verified.md)).

## Access

Permission, on paper. Reported by Emilio on 30 Nov 2026, from the team's account of the letter:

| Item | Recorded |
|---|---|
| Signed by | **to be confirmed** |
| Date of the letter | **to be confirmed** (`data_sources.permission_granted_on` stays null, the adapter says `pending`) |
| Where the written record is kept | a paper copy; **who holds it is to be confirmed** (signed copies go to the team vault, never this repository) |
| Allows | automated reading (scrape), storing the data, showing a badge, logo use |
| Waives | robots.txt and access blocks (Emilio, 30 Nov 2026). **Not used**: robots.txt allows the directory and the site serves `MedSocietyBot`, so the adapter leaves `permission.waives` empty, reads robots.txt every run and identifies as `MedSocietyBot`. If the site ever blocks us, adding `waives` is a decision to make then, not a fallback |
| Conditions | none |

Per [ADR 0002](../adr/0002-source-access-policy.md), permission letters are tracked with date, scope, conditions and where the signed copy is kept. Emilio confirmed on 30 Nov 2026 that we hold the written permission and asked to build with the three missing items marked pending; fill them in here, in the register and in `data_sources` when the paper copy is checked.

Logo use is authorized, but no logo ships yet: a logo shows only once its file is in `public/logos/orgs/juarez-med-travel.png` and `organizations.logo_permission_at` is set ([badges](../badges.md#display)).

## What the site publishes (30 Nov 2026)

- **robots.txt** blocks only `/wp-admin/`. WordPress with the Avada theme, Spanish first; `/en/` is a translation of the same pages.
- **The directory** is one page per specialty under `directorio-salud-turismo-medico-ciudad-juarez/` (medicine and dentistry) and `wellness-salud-turismo-medico-ciudad-juarez/` (alternative therapies, physiotherapy, herbalism). The two overview pages (`/medicina`, `/odontologia`) only link to the specialty pages and are not read.
- **A card** shows a photo, the name with "Dr." or "Dra.", and one or two headings: a degree ("Cirujano Dentista"), a specialty ("Ortodoncista", "Implantes Dentales / Periodoncia") or a post ("Presidente Clúster Médico"). Its "Más Información" button links nowhere.
- **No cédula, no address, no clinic, no phone and no page per member.** The only contact on the site is the cluster's own e-mail, which is not read.
- **Empty template cards** ("Médico / Institución", "Disciplina") fill medicina general and all three wellness pages.
- **Old profile pages** in the sitemap (`…/oftalmologia/dr-javier-ruiz` and about 25 others, April 2024) are not linked from the directory and carry generic names and text that match none of the current cards. They look like the theme's sample content and are not read.
- On 30 Nov 2026: **27 members, 11 doctors (ophthalmology 9, plastic surgery 2) and 16 dentists**, from 42 cards. A member listed on several pages is one record: the cluster's president appears on eight dental pages.

## How it is read

- One `collect()` pass over 14 specialty pages at the usual polite pace (about a minute). The run reports them as one target, `directory`, with the count per page in `detail`: several pages are empty templates today, and an empty page on its own must not turn the run red. A failed page, a block or a drop of more than 30% in the whole directory still does ([ADR 0004](../adr/0004-matching-and-freshness.md)).
- A card is an innermost Avada column with two or more title headings, the first being the name. The breadcrumb, the page title and the template card are skipped.
- **External ID:** the slug of the name, as for GHA. A rename looks like one removal and one addition.
- **Names merged across pages:** the site sometimes drops a surname on one page ("Mario Alberto Torres" beside "Mario Alberto Torres Alvarez"). A name of three or more words that starts exactly one longer name is the same member and takes the longer name.
- Every record carries the run's UUIDv7 `runId` and the `observedAt` of the page it was first seen on.

## Fields

| Field | Where | Notes |
|---|---|---|
| External ID | slug of the name | No ID on the page |
| Name, title | the card's first heading | "Dr ." with a stray space reads as "Dr." |
| Specialties | the other headings | "a / b" is two; a post goes to `extra.role` instead |
| Member | `extra.member` | `doctor`, `dentist` (any dental page) or `wellness` |
| Pages | `extra.pages` | every specialty page that lists the member |
| Link | the first page that lists the member | `data_sources.doctor_links = true`: the page does show the member |
| Label | `Juárez Med Travel` | the organization's own name, so the badge reads the same in English and Spanish |
| Region | `elpaso-juarez` | every record |

## Matching

With no cédula, **a name alone never confirms** ([ADR 0004](../adr/0004-matching-and-freshness.md)): every candidate goes to `/admin` → Verification, where the AI scorer rates it and, with `SCORER_AUTO_LINK_AT=80` as in production, links what it approves at 80 or above ([ADR 0014](../adr/0014-ai-auto-link-live.md)). A read-only preview against production on 30 Nov 2026 (`npm run sources:preview -- --source=juarez-med-travel`): 12 exact-name candidates, 6 similar-name, 9 with no doctor like them, 0 confirmed.

## Run it

```bash
npm run sources -- --source=juarez-med-travel            # dry run: fetch, parse, judge, write to .data/
npm run sources:preview -- --source=juarez-med-travel    # what loading it would decide; reads only
npm run sources -- --source=juarez-med-travel --commit   # scrape and load (needs migration 0067)
```

## To switch it on in production

1. Apply migration `0067_juarez_med_travel.sql` (organization and source rows). **Before** the code reaches `main`: the weekly run loads every source, and a load into a source the database does not know fails and stops the sources after it.
2. Merge. The weekly run (Mondays 06:00 Mexico City) then reads and loads it with the others; or run it once by hand from `dropdevco/med-society-ops` → Actions → Weekly source run, source `juarez-med-travel`.
3. Review the queue in `/admin` → Verification.
4. When the letter's details are known: fill them in here and in the register, and set `data_sources.permission_granted_on` and `permission_ref`.
5. Logo, if wanted: add the file, set `logo_url` and `logo_permission_at`, and rebuild badges as migration 0045 does.
