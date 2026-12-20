# Data sources and permissions register

Status: living document · Owner: Emilio · Last updated 18 Dec 2026

Every outside source the pipeline in `scripts/sources/` reads, or plans to read, is listed here. A source is built only when its access is **open** or **permission** is recorded below ([ADR 0002](../adr/0002-source-access-policy.md)). Signed letters are kept in the team vault, never in this repository; this table records only what they allow.

## Register

| Source | Slug | Kind | Access | Permission / basis | Reader | Cédula | Cadence | Status |
|---|---|---|---|---|---|---|---|---|
| Hospital Ángeles (Tijuana, Ciudad Juárez) | `hospital-angeles` | hospital | permission | Letter received 30 Oct 2026: scrape, store and display, on condition we keep it up to date. Signed by two Hospital Ángeles officials; copy in the team vault. Logo use authorized, see below | A, static HTML | No | Weekly | **Building** (phase 1) |
| Star Médica (Ciudad Juárez only) | `starmedica` | hospital | permission | Received 4 Nov 2026: scrape, store and display the doctor directory. Copy in the team vault. Logo use authorized, see below | D, real browser (identifies as MedSocietyBot) | Yes | Weekly | **Built** (4 Nov) |
| Centro Médico de Especialidades (Juárez) | — | hospital | unknown | Not researched yet | — | — | — | Research |
| Padrón Estatal de Salud (`bajahealthtourism.com`, Secretaría de Turismo) | `padron-salud-bc` | regulator register | open | robots.txt blocks only `/admin`, `/portal`, `/login`; no terms published | A | Register no. | Weekly | Built (residences only) |
| COEPRIS BC REPSSABI | `coepris-bc` | regulator (facilities) | open | robots.txt allows all; public JSON feed | B, JSON | Register no. | Weekly | Built (recovery residences only) |
| CMCPER (plastic surgery board) | — | consejo | open | robots.txt allows the directory pages | — | — | — | **Dropped** 21 Nov 2026: certifications come from CONACEM ([ADR 0015](../adr/0015-certifications-from-conacem-only.md)) |
| CLUES | — | regulator (facilities) | open | "No existen restricciones para su uso" | C, file | Facilities | Monthly | Planned |
| CCPERBC | — | colegio | open | robots.txt blocks only `/wp-admin/` | — | — | — | **Dropped** 21 Nov 2026: no colegios ([ADR 0015](../adr/0015-certifications-from-conacem-only.md)) |
| Baja Health Cluster | `baja-health-cluster` | cluster | open | robots.txt blocks only `/wp-admin/`; ask for cédulas | A | No | Weekly | Built (recovery centers) |
| Baja Health Cluster doctors and dentists | `baja-health-cluster-doctors` | cluster | open | Same site and robots.txt as above | A, list pages plus one profile page per member | Rarely (5 of 106 on 16 Nov 2026) | Weekly | **Built** (16 Nov), dry run only until reviewed |
| CONACEM | `conacem` | consejo umbrella | permission | Received 4 Nov 2026: display the certified-specialist data, obtained by whatever means works (CONACEM will not change its site or add an API). **Waives:** robots.txt (unreadable, 403) and the firewall's refusal of our bot, so a real browser with a standard identity is used; it still sends an `X-Client: MedSocietyBot` header. Copy in the team vault | Lookup through a real browser (by surname pair, all consejos) | No (certificate no. and validity dates) | Weekly | **Built** (4 Nov) |
| SEP (cédula registry) | — | government | permission needed | reCAPTCHA on every call; also file a transparency request | E, assisted | Yes | Per claim | Letter to send |
| CMGO | — | consejo | permission needed | Directory moved behind a doctor login. Its certifications are also in CONACEM | — | — | — | **Dropped** 21 Nov 2026: covered by CONACEM ([ADR 0015](../adr/0015-certifications-from-conacem-only.md)) |
| CMRI (radiology consejo) | — | consejo | unknown | `cmri.org.mx/radCertificados.php`. Its certifications are also in CONACEM | — | — | — | **Dropped** 21 Nov 2026: covered by CONACEM ([ADR 0015](../adr/0015-certifications-from-conacem-only.md)) |
| ADM dental council | — | consejo | permission needed | robots.txt bars AI agents. Dental boards are, as far as we know, **not** in CONACEM | — | — | — | **Dropped** 21 Nov 2026: dentists have no certification source now ([ADR 0015](../adr/0015-certifications-from-conacem-only.md)) |
| JCI (Joint Commission International), worldwide | `jci` | accreditor | permission | Letter of 21 Nov 2026 in the team vault: scrape, store and display until the API exists, finding a way in meanwhile. **Waives:** the Cloudflare block, so a real browser with a standard identity opens the page (still sends `X-Client: MedSocietyBot`). robots.txt allows us and is still read. Logo use authorized, see below. See [jci.md](jci.md) | D, real browser for the page; B, JSON for the search | No | Weekly | **Built** (21 Nov; 1,087 organizations on 22 Nov) |
| ACERBAC | — | association | export | Site down, no public list | F, export | ? | Monthly | Ask for list |
| GHA (Global Healthcare Accreditation), worldwide | `gha` | accreditor | permission | Letter of 21 Nov 2026 in the team vault: scrape, store and display the accredited and certified organizations until GHA's API exists. Waives nothing. Logo use authorized, see below. See [gha.md](gha.md) | A, static HTML | No | Weekly | **Built** (21 Nov) |
| bajahealthtourism.com.mx catalogue, **watch only** | `bajahealthtourism-watch` | regulator | open | The site's public JSON API; robots.txt allows all. Flags new doctors, hospitals, clinics and hotels; makes no badges. The API exposes personal data we never keep. See [bajahealthtourism-watch.md](bajahealthtourism-watch.md) | B, JSON | No | Daily | **Built** (21 Nov) |
| Google Places, hotels near the clinics | `google-places-hotels` | licensed API (lodging, not doctors) | licensed | Google Maps Platform terms, the same key and basis as the provider sweeps in `scripts/doctoralia/`. Only the place ID may be kept indefinitely; like providers, we also keep name, address, coordinates and rating. Photos are never stored (served through `/api/place-photo`). Not run by `scripts/sources/`: `scripts/hotels/find.ts`, see [docs/hotels.md](../hotels.md) | B, JSON | No | By hand | **Built** (19 Nov 2026) |
| LiteAPI hotel records (facilities) | `liteapi-hotels` | licensed API (lodging, not doctors) | licensed | LiteAPI (Nuitee) API key and its terms; whether storing facilities is covered is [open question B5](../open-questions.md). Not run by `scripts/sources/`: `scripts/hotels/amenities.ts`, see [docs/hotels.md](../hotels.md#amenities) | B, JSON | No | By hand | **Built** (29 Nov 2026) |
| Juárez Med Travel (Clúster de Salud y Turismo Médico de Ciudad Juárez), `juarezmedtravel.org` | `juarez-med-travel` | cluster | permission | Written permission on paper, **granted to DropDev; the paper copy is kept by DropDev** (recorded 30 Nov 2026): scrape, store, show a badge, logo use; no conditions. **Waives** robots.txt and access blocks, but neither is used: robots.txt allows the directory, so the adapter reads it and identifies as `MedSocietyBot`. The letter's date is not recorded. Logo use authorized, see below. See [juarez-med-travel.md](juarez-med-travel.md) | A, 14 specialty pages | No | Weekly | **Built** (30 Nov) |
| Doctoralia (Juárez and Tijuana profiles) | — | commercial directory | permission needed | No permission recorded, and its terms prohibit automated extraction. **No automated reads, single or bulk, until Doctoralia agrees in writing** (decided 18 Dec 2026). Most listings came from earlier runs of `scripts/doctoralia/`, before this register; one more profile was read on 17 Dec 2026 as a one-off. A licence number printed there may set `licensed` only, never `verified` ([ADR 0005](../adr/0005-meaning-of-verified.md)) | — | Printed on some profiles, not checked | None | **Stopped** (18 Dec 2026) |
| CMMI | — | consejo | export | Statute clause 18.4 promises the directory on request. Its certifications are also in CONACEM | — | — | — | **Dropped** 21 Nov 2026: covered by CONACEM ([ADR 0015](../adr/0015-certifications-from-conacem-only.md)) |

Records outside our two regions are stored too (with no region, never matched to a listing): GHA and JCI are read worldwide. Consejos and colegios other than CONACEM were dropped on 21 Nov 2026 ([ADR 0015](../adr/0015-certifications-from-conacem-only.md)).

Reader types: **A** static HTML · **B** JSON feed · **C** bulk file · **D** real browser · **E** assisted human lookup · **F** export or shared sheet.

Permissions received on 4 Nov 2026 (Star Médica, CONACEM) are recorded from the team's account of the letters; check the wording against the signed copies. A permission that lets us past a control says so in the adapter's `permission.waives` (`robots`, `block`), and nothing else may skip robots.txt or use a non-bot identity.


## Logo use

Authorization to show the logo on medsociety.one, recorded 6 Nov 2026 for the first six organizations below (migration 0045), 30 Nov 2026 for Juárez Med Travel (migration 0067), and 18 Dec 2026 for GHA and JCI (migration 0088). A logo shows only when `organizations.logo_permission_at` is set. Any new organization starts without one.

| Organization | Slug | File | Note |
|---|---|---|---|
| Hospital Ángeles | `hospital-angeles` | `hospital-angeles.png` | |
| Star Médica | `starmedica` | `starmedica.png` | |
| CONACEM | `conacem` | `conacem.png` | |
| COEPRIS Baja California | `coepris-bc` | `coepris-bc.png` | Their logo has white lettering, so we placed it on their site's burgundy (`#6a1c32`) to read on a white tile |
| Padrón Estatal de Salud | `padron-salud-bc` | `padron-salud-bc.png` | The logo of the Secretaría de Turismo, which runs the site |
| Baja Health Cluster | `baja-health-cluster` | `baja-health-cluster.png` | |
| Juárez Med Travel | `juarez-med-travel` | `juarez-med-travel.png` | Recorded 30 Nov 2026 with the source's permission, migration 0067. The cluster's horizontal logo (300×72), as its site serves it |
| Global Healthcare Accreditation | `gha` | `gha.png` | Confirmed by Emilio 18 Dec 2026, migration 0088; the date and place of the written OK are still to be added. The badge shows the seal of its program, `gha/<seal>.png`, as GHA's page does; `gha.png` is the fallback. See [gha.md](gha.md) |
| Joint Commission International | `jci` | `jci.png` | Confirmed by Emilio 18 Dec 2026, migration 0088; the date and place of the written OK are still to be added. The badge shows JCI's Gold Seal, `jci/accredited.png` or `jci/certified.png`; `jci.png`, its logo, is the fallback. See [jci.md](jci.md) |

The date is when we recorded the authorization. Each organization's own date and the location of its written OK are still to be added here.

## What a permission letter must say

1. Signed by someone with authority, on letterhead or from the organization's official domain.
2. Who we are (DropDev / MedSociety) and the purpose: verifying doctors' affiliations and certification for patient safety.
3. The control it permits, named: automated access despite a CAPTCHA, robots.txt rule or access block, if any.
4. Scope: which pages or data, how often, maximum request rate, how our reader identifies itself.
5. What we may do with the data: store it, show a badge, link back, show it publicly. Logo use, separately.
6. That the data is public, or that they may share it (Mexico's LFPDPPP).
7. Duration, how to revoke it, and a contact person.

## Adding a source

1. Add a row here with access and basis. If permission is needed, stop until the letter is recorded.
2. Write `docs/sources/<slug>.md` (what it is, fields, quirks, how to run).
3. Write the adapter in `scripts/sources/adapters/` and its self-test cases. See [`scripts/sources/README.md`](../../scripts/sources/README.md).
