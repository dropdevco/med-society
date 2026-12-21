# Star Médica

Status: built 4 Nov 2026 · Owner: Emilio · Adapter: `scripts/sources/adapters/starmedica.ts`

The doctor directory of Star Médica Ciudad Juárez. Star Médica has **no hospital in Tijuana** (its directory lists none, though the site footer names Tijuana). A listed doctor gets an **affiliation** badge, and because every card shows **cédula numbers**, a match can confirm automatically (tier 1, [ADR 0004](../adr/0004-matching-and-freshness.md)).

## Permission

Received 4 Nov 2026: scrape, store and display the doctor directory. The signed copy is in the team vault. Logo use authorized, recorded 6 Nov 2026 (see [Logo use](README.md#logo-use)).

## How it is read

- **Since December 2026 the directory is a WordPress page**, `starmedica.com/directorio-medico/` (Emilio, 21 Dec 2026). The Salesforce site it replaced stopped answering, which turned the weekly run red on 21 Dec.
- The page asks `wp-admin/admin-ajax.php` for `action=filtrar_medicos` with `hospital=ciudad-juarez` and `paged=1, 2, …`. Each answer is 20 doctor cards in HTML; a `#medicos-sentinel` element means another page follows. The adapter sends the same form, paced like every source, as `MedSocietyBot`. No browser, nonce or token is needed; the site's reCAPTCHA guards only its contact forms.
- robots.txt blocks `/wp-admin/` but allows `/wp-admin/admin-ajax.php`.
- 103 doctors in 6 pages on 21 Dec 2026, down from 137 on the old site.
- **A card has no record ID or page of its own.** A doctor is known by the "Ced. Prof." number every card prints; that number is the external ID. A badge links to the directory filtered to the doctor's name, `directorio-medico/?hospital=ciudad-juarez&nombre=<name>`, which the page reads on load.
- The switch changed every external ID. Doctors whose cédula we already hold matched again on their own (73 of the 99 badges); the badge label is unchanged, so their badges renew with the new link. The rest lapse after two runs without them, as for any doctor who leaves the list.

## Fields per doctor

| Field | Where | Notes |
|---|---|---|
| External ID | "Ced. Prof. 3523954" | The general licence number |
| Name | `.personal-info h3` | No title printed |
| Specialty | `.especialidades` | Composite values ("Pediatría / Alergia e Inmunología Clínica") are split |
| Hospital, office | `.personal-info p`, "Consultorio 929" | |
| Cédulas | "Ced. Prof." and "Ced. Esp." | Both kept, labelled on the card now |
| Phone | shown on the card | **Not collected** |

## Run it

```bash
npm run sources -- --source=starmedica
docker compose run --rm sources --source=starmedica
```

About half a minute per run (six paced requests).
