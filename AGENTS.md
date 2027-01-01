# AGENTS.md

Orientation for AI coding agents (and a quick map for people). The full engineering handoff is [`HANDOFF.md`](HANDOFF.md); read its sections 5 and 10 before changing data code.

## What this is

MedSociety (medsociety.one): a bilingual (EN/ES) directory and lead marketplace for cross-border medical care in two regions, El Paso–Ciudad Juárez (`elpaso-juarez`) and San Diego–Tijuana (`sandiego-tijuana`). React 19 + Vite + TypeScript, Supabase (Postgres, RLS, Auth, Storage), Vercel serverless functions in `api/`.

**Doctors are Mexican, for now.** Patients come from the US; the doctors we work with are on the Mexican side (Juárez, Tijuana). No US doctors are used for now (decided 17 Dec 2026): build doctor-side work (claims, verification, onboarding, outreach, badges) for Mexican doctors only. The database still holds US listings; leave them in place unless someone asks.

## Where things are

| Path | What |
|---|---|
| `src/` | The app: pages, components, hooks, `lib/` (Supabase, auth, billing), `utils/` (search, filters, region) |
| `shared/` | Search, filters and their URL parameters, facets, ratings, distances, regions, home rows, row reading and the provider types: one copy, used by the site and by `api/`. `src/utils/*` and `src/types/provider.ts` re-export it. `findEngine.ts` is the server side of the directory search ([plan](docs/server-search-plan.md)) |
| `api/` | Vercel functions. They cannot import from `src/`, only from `shared/`; other shared logic is copied and checked by self-tests |
| `supabase/migrations/` | Applied by hand to production. Check production's `schema_migrations` and open PRs before choosing a number |
| `messaging/` | Patient–clinic messaging, live for the public since 30 Dec 2026 (on with `VITE_MESSAGING=on`; pause it with `messaging/infra/pause.sh`, never stop it): its own Postgres (`db/`), its API (`api/`) and a local demo. Start with its [README](messaging/README.md); decisions are [ADR 0017](docs/adr/0017-messaging-own-database.md), [0020](docs/adr/0020-messaging-one-conversation.md) and [0022](docs/adr/0022-messaging-every-doctor-every-patient.md) |
| `src/pages/*Appointment*.tsx`, `src/components/appointments/` | Appointments, apart from messages and only for claimed listings that have set theirs up: booking, My appointments, the clinic's list and its settings. Same switch, API and database as messaging. [How it works](messaging/README.md#appointments), [ADR 0025](docs/adr/0025-appointments.md). Google Calendar, a doctor's own (My calendar) or a clinic's, is read for busy times only ([ADR 0026](docs/adr/0026-google-calendar-busy-times.md)) |
| `messaging/infra/` | Messaging on AWS for the pilot: one CloudFormation stack (RDS, one API server, CloudTrail, GuardDuty, alerts) and start, stop, migrate and release scripts. Creating it costs money: tell David first. See its [README](messaging/infra/README.md) and [ADR 0023](docs/adr/0023-messaging-hosting-on-aws.md) |
| `scripts/doctoralia/` | One-off listing importer (Doctoralia, Google Places) |
| `scripts/sources/` | Recurring organization-source pipeline for badges and verification. See its [README](scripts/sources/README.md) |
| `docs/adr/` | Architecture decision records |
| `docs/roadmap/` | Roadmaps with phase status |
| `docs/sources/` | Data-source permissions register and one page per source |
| `docs/badges.md` | How organization badges work, end to end |
| `docs/badge-filters.md` | Filtering search by badge type (`badge=`) and organization (`org=`); [UI brief](docs/badge-filters-ui-brief.md) |
| `docs/groupings.md` | Listings, doctors, clinics, organizations, clusters, sources and badges: what each is and how they connect |
| `docs/clinics.md` | Clinics: teams, adding doctors, invites, the clinic page |
| `docs/hospital-lists.md` | Admin → Hospital lists: load the doctors of a hospital from the list it sends, with a dry run and an undo |
| `docs/listing-corrections.md` | Our team corrects a listing's specialties, address or pin from Admin, with a history and undo |
| `docs/new-listings.md` | Our team publishes or declines a new clinic or doctor from Admin; the sender is told |
| `docs/add-doctor.md` | /add-doctor (admins): create or find a doctor's profile, check it, send the doctor its link |
| `docs/add-doctor-claude.md` | The same by telling Claude: per-admin keys, `/mcp/admin`, limits |
| `docs/licence-checks.md` | The Verified badge: how a licence is checked, when the badge shows, going live |
| `docs/hotels.md` | Hotels near the clinics: the Google Places finder, curation, where they show |
| `docs/patient-reviews.md` | Patient reviews (`VITE_REVIEWS`, off by default): rules, screens, e-mails, turning it on |
| `docs/health-alerts.md` | The health check and outage alerts: what is checked, one e-mail per outage and one when it is back, the outside uptime service and log drain still to set up |
| `docs/crawler-load.md` | What a crawler's visit to a profile costs the database, the 18 Dec findings, and the caching and block list that keep crawlers off it |
| `docs/email.md` | Every e-mail the site sends: GHL only, one team address, who triggers what, rate limit, how to check |
| `docs/open-questions.md` | Decisions and checks waiting on someone. Add to it whenever work raises a question that is not answered right away |
| `docs/wallet-passes.md` | What it takes to add a reservation to Apple, Google or Samsung Wallet (researched, not built) |
| `docs/travel-booking.md` | Hotels and flights: affiliate sign-ups, what we can do now, and what it takes to let people book from our site |

## Hard rules

- **E-mail goes through GoHighLevel only** (`api/_ghlMail.ts`); never Resend or any other sender. Team alerts go to `TEAM_NOTIFY_TO`. `npx tsx scripts/email-selftest.ts` checks it. See [`docs/email.md`](docs/email.md).
- **Contact data never comes from bulk reads.** Provider e-mail, phone, website and socials are revoked from the anon key (migration 0032); read one provider through `provider_public(p_id)` or `src/lib/providerRead.ts`. Never `select *` for contact fields.
- **Message and summary text stays in the messaging database.** Never in Supabase, GHL, PostHog, logs, e-mail or the audit log, and no screen-recording script on the site; alerts say only that something is waiting ([ADR 0017](docs/adr/0017-messaging-own-database.md)). The one exception is a patient's e-mail when their appointment is confirmed (Isaac, 31 Dec 2026): clinic, address, time, doctor and confirmation number, never what it is for, and only if they agreed to the notice that says so ([ADR 0025](docs/adr/0025-appointments.md)). Who may read what is enforced in that database ([ADR 0020](docs/adr/0020-messaging-one-conversation.md), [ADR 0022](docs/adr/0022-messaging-every-doctor-every-patient.md)): one conversation per patient and clinic, read by the clinic team and every doctor at the clinic (the care team says who is on the patient, not who reads); the patient never sees a team note, and a doctor who leaves the clinic reads nothing there. Demo data is invented; never use real patients.
- **Secrets stay out.** `SUPABASE_SERVICE_ROLE_KEY` and anything without a `VITE_` prefix never reach client code or this public repository. Never print a secret's value.
- **Outside sources follow [ADR 0002](docs/adr/0002-source-access-policy.md):** read a source only when it is open or written permission is recorded in [`docs/sources/README.md`](docs/sources/README.md); identify as `MedSocietyBot`; never work around a CAPTCHA, login, robots.txt rule or block.
- **Every source run has a UUIDv7 run ID, and every record it writes carries that ID and a UTC timestamp** (`runId`/`observedAt` in run files, `run_id` columns in the database). See [`scripts/sources/README.md`](scripts/sources/README.md#run-ids).
- **`doctors.id` is internal.** No form, page or message ever asks a doctor for it; doctors are found by cédula or name. Page URLs stay on `providers.id`, which must never change.
- **Doctor data from sources never lands in git.** Run output lives in `scripts/sources/.data/` (ignored). Self-test fixtures are synthetic.
- **LiteAPI calls follow the usage rules** in [`docs/travel-booking.md`](docs/travel-booking.md#liteapi-usage-rules): one search per city side and stay, canonical queries, edge-cached answers, no calls without dates. Flights follow the same rules. `npx tsx scripts/hotels-selftest.ts` and `npx tsx scripts/flights-selftest.ts` check them.
- **Search, rating and filter rules live in `shared/`.** Change them there, then run `npx tsx scripts/agent-selftest.ts`. Files in `shared/` use no browser or Node API and import only each other, and every import in or of `shared/` from `api/` ends in `.js` (without it the function crashes on Vercel). What `api/agent.ts` still copies (specialty names, languages, badges, JSON-LD): change one copy, change the other.
- **Use our own controls, not the browser's:** `Select`, `BirthDateField` and `confirmDialog` in `src/components/form/` instead of `<select>`, date-of-birth pickers and `window.confirm`; `FormNotices` replaces the browser's validation bubbles. Show US-dollar prices with `usd()` from `src/utils/money.ts`, so the currency is named.
- **UI text lives in the language files, and e-mail links carry the e-mail's language.** Every text a person sees on the site (labels, buttons, notices, badges, empty and error states) goes into both `src/i18n/locales/en.json` and `src/i18n/locales/es.json` and is read with `t()`; never write it inline in a component. E-mails are the one exception: `api/` and `messaging/api` cannot import `src/`, so an e-mail's English and Spanish stay side by side in the one function that renders it, never only one of them. Every link to our site in an e-mail, or in the part of a bilingual e-mail in one language, ends with `lng=<that language>` (read first by `src/i18n/index.ts`), so a Spanish e-mail never opens an English page. Before finishing: run `npx tsx scripts/i18n-parity-selftest.ts` (every key in both files, neither side empty, same placeholders); add any new e-mail in `api/` to `scripts/email-lang-links-selftest.ts` and run it (an e-mail from `messaging/api` gets the same check in that folder's self-test); and open each linked page with the phone or browser set to the other language, to see it open in the e-mail's language.
- **Every specialty icon is a 3D render, never a line drawing.** Wherever a specialty is pictured (category rail, filter chips, search suggestions, cards, covers), use `SpecialtyIcon` or `SPECIALTY_ART` in `src/components/icons/categoryArt.ts`; there is no green or line-art fallback. `SPECIALTY_ART` is a complete `Record<Specialty, string>`, so a new `Specialty` without a render fails the build. Make missing renders with `scripts/icons3d/render.py` (clay style, 256px WebP, same look as `src/assets/icons3d/`); never draw an SVG for one.
- **Declare every imported package.** Every package a script or source file imports must be listed in `dependencies` or `devDependencies` of its `package.json` (`messaging/api` has its own). Before finishing, check each new import against `package.json` and add any that are missing; a package that only arrives through another one breaks when that one changes. `npx tsx scripts/deps-selftest.ts` checks it.
- **Stage named paths only** (never `git add -A`); `docs/proposals/` holds third-party logos and screenshots and must not be committed.
- **Every claim in a PR description is checked, and says how.** Each statement about behavior ("the patient now gets an e-mail", "the 500 is gone", "nothing else changes") must be checked by running the code (a self-test, the dev server, a script) or by reading the code path end to end, and must name how it was checked, e.g. "checked: `npx tsx scripts/inquiry-selftest.ts`" or "checked by reading `api/inquiry.ts` → `sendReceipt()`". Remove or reword any claim that was not checked; if it matters, say plainly that it is not verified.
- **Tests run the real code path.** Every test added for a change must call the same entry point production uses (the form, route or handler, not only a helper it calls). If behavior differs by configuration (e.g. AI triage on vs. off), add one test per configuration. Before finishing, name the entry point each test calls, and confirm the test fails when the change is reverted.
- **A decision that contradicts an ADR or the delegation plan is raised, not made quietly.**
- **"Verified" means a named person checked the doctor's licence at the official registry, on a recorded date** ([ADR 0005](docs/adr/0005-meaning-of-verified.md)). Nothing new may set `verified` from a payment, an import or a licence number printed on another site; that last fact is `licensed`, shown as "Licence published". Only a stored check sets it ([licence-checks.md](docs/licence-checks.md), migration 0086); the database overrules any other write.

## Commands

```bash
npm run dev                  # Vite on port 5174, on this computer only; `npm run dev -- --host` opens it to the network (to try it on a phone, trusted Wi-Fi only)
npm run build                # tsc -b && vite build
npm run lint                 # has known errors, see HANDOFF.md section 10
npx tsx scripts/lint-ratchet.ts      # fails if any file gains a lint error vs scripts/lint-baseline.json; `--write` lowers the baseline after a fix or a pure rename
npx tsx scripts/run-selftests.ts   # every self-test in one go; CI runs this plus `npx tsc -b` on every pull request, and every `supabase/tests/<dir>/run.sh` as its own check (.github/workflows/db-tests.yml; a new folder is picked up on its own)
npx tsx scripts/dev-server-selftest.ts # the dev server stays on this computer, and Vite is not a version with the known remote hole
npx tsx scripts/deps-selftest.ts   # every imported package is declared in its package.json
npx tsx scripts/health-selftest.ts # health check and outage alerts: one e-mail per outage, one when back, no network
npm run sources:selftest     # source pipeline checks, no network
npm run badges:selftest      # organization badges: links, card layout, API, both languages
npm run add-doctor-connector:selftest   # add a doctor by telling Claude, no network
bash supabase/tests/add-doctor-connector/run.sh  # its migration in a throwaway Postgres (Docker)
npx tsx scripts/bookings-selftest.ts   # reservations: record rules, e-mail, calendar file, no network
npx tsx scripts/claim-auto-selftest.ts # claim auto-approval rules (ADR 0024) and the approval e-mail, no network
bash supabase/tests/claim-auto/run.sh  # claim auto-approval migration (0081) in a throwaway Postgres
bash supabase/tests/claim-flow/run.sh  # a whole claim through the real functions (0047-0049, 0081, 0086; with and without 0085) in a throwaway Postgres
npx tsx scripts/trips-selftest.ts      # My trips: placing bookings in trips, the timeline, no network
npx tsx scripts/stale-save-selftest.ts # two people editing one profile: a save from an out-of-date copy is refused, no network
bash supabase/tests/licence-checks/run.sh  # licence checks and the Verified badge (0086, 0087) in a throwaway Postgres
bash supabase/tests/listing-corrections/run.sh   # correcting a listing (0098) in a throwaway Postgres
bash supabase/tests/listing-reviews/run.sh       # publish or decline a new listing (0099) in a throwaway Postgres
bash supabase/tests/listing-match/run.sh         # the listing matcher no longer answers on phone or e-mail (0100) in a throwaway Postgres
bash supabase/tests/provider-page/run.sh         # one database call per profile page (0101) in a throwaway Postgres
bash supabase/tests/trips/run.sh       # trips migration (0062) in a throwaway Postgres
npm run reviews:selftest     # patient review e-mails, no network
bash supabase/tests/patient-reviews/run.sh # patient reviews migration (0090; needs 0080) in a throwaway Postgres
bash supabase/tests/review-search/run.sh   # smart search's review lookup (0077) in a throwaway Postgres
npx tsx scripts/search-parity.ts --selftest   # server search answers as the page does (docs/server-search-plan.md), no network
bash supabase/tests/doctors-and-badges/run.sh  # doctor and badge migrations in a throwaway Postgres
npm run sources -- --source=hospital-angeles   # one source, dry run
docker compose up -d scheduler dashboard       # weekly timer + health page on http://localhost:5180
npx tsx scripts/analytics-requests-selftest.ts # what PostHog is really sent: no booking address, no feature-flag request
npx tsx scripts/analytics-privacy-selftest.ts  # analytics gets nothing from messaging; no screen-recording script
npx tsx scripts/working-hours-selftest.ts      # messaging: "no answer yet" after 8 working hours, on the clinic's clock
npx tsx scripts/messaging-infra-selftest.ts    # messaging on AWS: every API setting reaches the server; google-calendar.sh and settings.sh, no AWS
npx tsx scripts/messaging-consent-selftest.ts  # messaging: the privacy notice's words match its date, in both languages
npx tsx scripts/appointments-selftest.ts       # appointments: times on the clinic's clock, the settings form, the calendar file, both languages
npx tsx scripts/appointments-pages-selftest.ts # appointments in a real browser: links to a message, leaving unsaved settings (needs Chrome or Playwright's Chromium)
npx tsx scripts/my-calendar-selftest.ts         # a doctor's own Google Calendar: who is offered it, and its wording in both languages
npx tsx scripts/idle-signout-selftest.ts       # messaging: clinic accounts are signed out after 75 minutes without activity
npm run messaging:demo                         # messaging demo with invented people: resets its data, API on 5190, site on 5177
npm run messaging:dev                          # messaging with real sign-ins against the local Docker database (never AWS): API on 5190, site on 5178
bash messaging/db/test/run.sh                  # messaging access rules in a throwaway Postgres
(cd messaging/api && npm run selftest)         # messaging API checks; RESETS the local demo data
```

A self-test must pass with the plain command `npx tsx scripts/<name>.ts` (the runner and CI use no extra flags), and must not print "all passing" for a part it skipped.

There is no test framework; each area has a runnable self-test in `scripts/*-selftest.ts` (HANDOFF.md section 8).
