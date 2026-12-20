# Badge filters: brief for the UI

For Carlos · From Emilio · 30 Nov 2026 · Backend design: [badge-filters.md](badge-filters.md)

Patients should be able to keep only the listings that carry a kind of badge, for example "board-certified" or "has a hospital". The backend is designed and its rules are below. The look is yours. This brief only covers what the UI has to handle.

## What exists already

- **"Hospitals and organizations"** in the filter panel (`FilterBar.tsx`): one checkbox per organization with a count, `?org=` in the URL, a removable chip in `FilterSummary.tsx`. It stays.
- **"Licence published"** (called "Verified credentials" until 18 Dec 2026) under Availability (`verified=1`): this means the cédula is published on a source page. It is not a badge (see question 1).
- The phone layout uses the same panel inside `FilterModal.tsx`.

## The new filter

URL: `?badge=certified&badge=hospital` (repeatable).

| Value | Shows only listings that… | Today: Juárez / Tijuana |
|---|---|---|
| `certified` | hold a CONACEM board certification | 144 / 76 |
| `hospital` | are listed by a hospital (Hospital Ángeles, Star Médica) | 221 / 79 |
| `member` | belong to a medical group or cluster (Baja Health Cluster) | 0 / 50 |
| `facility` | are on a health authority's register (COEPRIS) | 0 / 0 |

**Picking two means both** (certified **and** hospital). This is unlike the other checkbox lists, where two picks mean either. Organizations stay "either".

## What the backend gives the UI

- `filters.badges`: the selected values, read from and written to the URL like the others.
- `facets.badge`: for each value, the number of results you'd get **if it were added**. For a selected value, that is the current count. The counts update with every other filter.
- `countActiveFilters` includes each selected badge, so the "Filters (n)" button counts them.
- Results are individual doctors (clinics don't inherit their doctors' badges). Order doesn't change; the filter only removes listings.

## States to design

| State | Notes |
|---|---|
| Nothing selected | Default. Options with count 0 in this region are hidden (today: `facility` everywhere, `member` in Juárez). If all are 0, hide the section, as the organizations section does |
| One selected | Chip in the summary row, removable |
| Several selected | One chip each. Counts on the remaining options can drop to 0; show them disabled or hide them, your call |
| Zero results | Likely: only 3–6% of listings have any badge. Say which filter to remove ("Remove *Hospital*"), not just "no results" |
| Loading | Counts arrive with the other facets. Nothing separate |
| Phone width | Inside the existing filter sheet; chips may wrap |
| Both languages | Spanish labels run about 30% longer |
| Shared link with an unknown value | Ignored silently |
| Expired certification | Disappears from results the same day it leaves the card. Nothing to design |

## Copy keys (proposed, edit freely)

| Key | EN | ES |
|---|---|---|
| `filters.badgeGroup` | Credentials and affiliations | Credenciales y afiliaciones |
| `filters.badge.certified` | Board-certified | Certificado por consejo |
| `filters.badge.hospital` | Has a hospital | Con hospital |
| `filters.badge.member` | Member of a medical group | Miembro de un grupo médico |
| `filters.badge.facility` | Registered facility | Establecimiento registrado |
| `filters.badgeHelp.certified` | Certified in a specialty by CONACEM | Certificado en una especialidad por CONACEM |
| `filters.badgeHelp.hospital` | Listed by a hospital where they practise | Aparece en el directorio de un hospital donde atiende |
| `filters.badgeHelp.member` | Listed by a medical association or cluster | Aparece en una asociación o clúster médico |
| `filters.badgeHelp.facility` | On a health authority's register | En el registro de una autoridad sanitaria |
| `filters.badgeEmpty` | No listings have all of these. Try removing one. | Ningún perfil tiene todas. Prueba quitar una. |

Existing keys stay: `filters.orgGroup`, `filters.verified` ("Licence published", "Cédula publicada" in Spanish).

## Open questions for you

1. **"Licence published" next to "Board-certified".** Patients may read them as the same thing. Should they sit in one section? Please don't call the new filter "Verified": that word means a person checked the licence ([ADR 0005](adr/0005-meaning-of-verified.md)).
2. **Badges and organizations:** one section with two parts, or two sections?
3. **Should options show the badge tile's colour or logo** (`--accent`, `--affil`, `--facility`), so they match the cards?
4. **A home-page shortcut** such as "Board-certified specialists" as a browse row: wanted?
