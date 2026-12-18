# Adding a doctor by telling Claude: design

Status: **built, not deployed; migration 0071 not applied** (5 December 2026). Design approved 5 December. Builds on [add-doctor.md](add-doctor.md).

## What the person does

They tell Claude the doctor's name, contact details and Doctoralia link. Claude
asks for what is missing, reads the summary back, and on a yes creates the
listing (or opens the existing one) and answers with the profile link. Nothing to
install, no repository: it is a custom connector added once in Claude.

## Recommendation: a key per admin, good only for adding doctors

1. An admin opens **/admin → Added doctors → Claude connection** and presses
   *Create key*. The key (`msd_…`, 256 random bits) is shown once.
2. In Claude they add a custom connector: URL `https://www.medsociety.one/mcp/admin`,
   request header `Authorization: Bearer <key>`.
3. Every call acts as that admin. The database stores only the key's hash.

| Requirement | How |
|---|---|
| Acts as a named admin | the key belongs to one admin; listings and requests record them |
| Good only for these actions | it is not a sign-in token; only two database functions accept it |
| Revocable | *Revoke* on the same screen (any admin can revoke any key); expires after 90 days |
| Loses access with the admin | every call re-checks `app_admins` |
| Limited if leaked | per key, at most 30 new listings a day and 200 lookups an hour; every use logged |

If a key leaks, until it is revoked its holder can search listings (name, city,
status, claimed or not) and publish new listings within that limit. They cannot
edit, hide, e-mail anyone, or reach anything else.

**One condition:** each admin adds the connector in their **own** Claude account
(Free, Pro or Max). On a Claude Team or Enterprise plan an Owner enters the
header once and everyone in the organization uses it
([Claude docs](https://claude.com/docs/connectors/custom/remote-mcp)), so every
member would add doctors under one admin's name.

## Alternatives

| Option | Verdict |
|---|---|
| **Our own sign-in (OAuth) issuing a narrow token.** Press *Connect*, sign in on medsociety.one, press *Allow* | Nicer, no key to paste, and each person signs in even on a Team plan. But we would write and keep an authorization server (registration, consent, PKCE, token rotation). **Choose this if the team uses a shared Team workspace.** |
| Supabase's OAuth server | Refused: its token has the account's full access ([ai-trip-planner](roadmap/ai-trip-planner.md), *Account connections*) |
| Secret inside the connector URL | Refused: URLs end up in server logs |
| Pasting the key into the chat | Refused: it stays in the conversation history |

## The two tools

| Tool | Writes? | What it does |
|---|---|---|
| `check_doctor` | no | takes what is known; returns what is missing (the same rules as `missingFor`), likely existing listings, the summary to read back, and a confirmation code |
| `add_doctor` | yes | needs that code and the same details; creates the listing, or opens an existing one; returns the profile link |

Duplicates: every listing the lookup returns is shown, including a weak name match, and `add_doctor` looks again before it creates anything. A match the person has not ruled out (`existing_provider_id` for the same doctor, `create_anyway` for a different one) stops it. A listing that was taken down (same Doctoralia link) is never created again, even with `create_anyway`; an admin puts it back. Opening a listing that exists needs only its id and the doctor's e-mail, not a specialty or a city.

- Changing any detail changes the code, so Claude has to check and read back
  again. The server **cannot prove a person said yes**: the real gates are
  Claude's approval prompt for `add_doctor` (leave it on "needs approval") and
  the check on `/admin → Added doctors`.
- A possible duplicate stops: same doctor, or create anyway, is asked.
- **Sending stays on the page.** The connector never e-mails the doctor; the new
  entry waits under *To check*.
- **Nothing is read from Doctoralia** ([ADR 0002](adr/0002-source-access-policy.md)).
  The server only matches the link against our own records, and the tool
  instructions tell Claude not to open it.
- The pin goes on the city centre (the page's address geocoding runs in the
  browser). Fix the details on the page if the pin matters.
- The doctor's contact details pass through the Claude conversation.

## What gets built

| Piece | Content |
|---|---|
| `supabase/migrations/0071_admin_connector_keys.sql` | `admin_connector_keys` and a use log, closed to everyone; admin functions to create, list and revoke; `connector_doctor_lookup` and `connector_doctor_submit`, which verify the key, set that admin as the caller for the one transaction, and call the existing `admin_doctor_*` functions, so `is_app_admin()` and every rule in 0068 still apply |
| `api/add-doctor-mcp.ts` | its own small MCP server, apart from the public one in `agent.ts`; uses the anon key only (no service key, no new environment variable); copies the rules it needs from `src/lib/addDoctorRules.ts` |
| `src/components/admin/ClaudeConnection.tsx` | the *Claude connection* box on /admin → Added doctors |
| `vercel.json` | `/mcp/admin` → `api/add-doctor-mcp`; not listed in `llms.txt`, the server card or the OpenAPI file |
| `npm run add-doctor-connector:selftest` | no network: refusals, missing details, the confirm step, the key never shown or logged, and that the copied rules match the page |
| `bash supabase/tests/add-doctor-connector/run.sh` | the SQL (0068 to 0071) in a throwaway Postgres, with made-up people: key hashing, revoke, expiry, losing admin, limits, no leak of the caller, the specialty list. Needs Docker |

## After the listing exists: fill it

The connector only creates the listing from what was said. It cannot read
Doctoralia and does not try. A person running Claude Code on the repository
then fills it with `scripts/doctoralia/one.ts` (see [add-doctor.md](add-doctor.md#fill-it-photo-address-phone-services-insurers-reviews)),
so the claim link opens on a complete page.

## To switch it on

Nothing here has happened yet; each step needs the owner's go-ahead.

1. Apply `0071_admin_connector_keys.sql` to production (rehearse first in a rolled-back transaction, as for 0068).
2. Merge and deploy. The route needs `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`, already set; no new variable.
3. An admin makes a key on /admin → Added doctors → Claude connection and adds the connector in their own Claude account.
4. Try it on a made-up doctor and hide the listing afterwards (*This profile shouldn't be up*).

Not checked: Claude's connector screen against this server (it needs the deployed URL), and the admin box in a browser (it needs an admin session and the migration).

## Open decision: who may use it

The teammate who asked for this **is not an admin**, so as designed the connector
refuses them.

| Choice | Consequence |
|---|---|
| Add them to `app_admins` | they can add doctors by telling Claude, **and all of /admin opens to them**: claim ID documents, billing, analytics, feedback |
| Leave them out | only current admins use it; the teammate sends the details to an admin |

Lending them an admin's key is not a third choice: everything they did would be
recorded as that admin. An "add doctors only" role existed in the first version of
the page and was dropped in favour of admins only; it comes back only if that
decision is reversed.

This choice does not block the connector: it is one row in `app_admins`, added or not
at any time. Tracked as A1 in [open-questions.md](open-questions.md), with A2: whether the team
is on a shared Claude plan.
