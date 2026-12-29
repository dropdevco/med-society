# HANDOFF.md

Last rewritten **2026-10-27**. Production (`origin/main`) was at `9cb3e81`; the working branch
`feat/two-border-regions` was at `b921e2a` (7 commits ahead of main, 1 behind). Live counts below came from
the production database on the same day. Check `git log origin/main` and the open PRs before trusting
anything here about "what is deployed".

The planning side (who owns what, decisions, release scoping V1/V2/V3) lives in the **MedSociety Delegation
Plan** page: <https://claude.ai/artifact/41tMqWdGNYi4GLtXfe3sL3>. This file is the engineering side.

## 1. What this is

MedSociety (medsociety.one) is a bilingual (EN/ES) directory and lead marketplace for **cross-border medical
care**, covering two regions:

| Region id | Cities | Live listings (27 Oct) |
|---|---|---|
| `elpaso-juarez` | El Paso, TX and Ciudad Juárez | 4,063 |
| `sandiego-tijuana` | San Diego, CA and Tijuana | 8,550 |

12,613 live listings in total, 1 pending. The region is derived from longitude in the database (west of
-110 is San Diego–Tijuana) and sits in `src/utils/region.ts`.

What exists today:

- **Search-first directory.** Segmented search box over specialty/service/name, side of the border or ZIP,
  insurance; list/map split once a search runs; a "smart search" that describes a symptom and returns doctors
  whose own patient reviews match (`api/ai-search.ts`). Always scoped to one region.
- **Doctor accounts.** Supabase Auth. A doctor claims a listing or publishes a new one (`/borderhealth`
  survey onboarding, `/claim/:id`), then manages it in `/dashboard`: profile, photos, social links, plan,
  team, Insights.
- **Clinics and their doctors.** A listing is marked a clinic (`providers.kind = 'clinic'`, migration 0049)
  and gets its own page layout: focus areas, its doctors (each their own listing, via `clinic_practitioners`),
  and a "which doctor" choice on the message form. A doctor's page shows "Practises at". The dashboard's Team
  tab invites staff, adds or creates doctors, and works through Doctoralia suggestions. Staff
  (`provider_owners.role = 'staff'`) do everything except change roles or add owners, and never act as a
  clinician. Linking never lets a clinic edit a doctor's listing, and a doctor invited to own theirs still goes
  through claim review. See [docs/clinics.md](docs/clinics.md) and ADR 0013. **Database side of 0020b is in
  production; 0049 and the UI are on `feat/clinic-pages`, not applied or deployed.**
- **Paid plans.** Promoted (US$49 / MX$899) and Featured (US$99 / MX$1,799) sold through Stripe Checkout and
  managed in the Stripe customer portal, turned into a listing tier by `api/billing.ts` (migrations `0029`,
  `0053`). GHL stays the CRM. Setup and go-live steps: `docs/stripe-billing.md`.
- **Patient messages.** A signed-in patient sends one-way questions to a clinic (`api/inquiry.ts`). There is
  no conversation, inbox or reply in production yet. 0 messages sent in production so far. Two-way messaging
  is built and not released: see section 14.
- **Forums.** "Ask a Doctor" (patients) and "Med Society" (clinicians only), deployed but unlisted.
- **Admin dashboard** at `/admin` (access is decided by the `app_admins` table): Overview, Form traffic,
  Survey responses, Directory, Accounts & leads, Feedback, Billing, Clinic lookup.
- **Agent surface.** REST, OpenAPI, MCP server, `llms.txt`, prerendered HTML for crawlers (`api/agent.ts`).
- **Survey** at `/borderhealth` and `/research` (UTEP / NSF I-Corps study): 24 responses so far.

Not built yet (see the plan page): e-mail that actually sends in production, conversations between accounts,
appointment booking (ruled out of V1), organization badges, automatic credential checks, doctor websites,
trip planning.

## 2. Release state

| Piece | State |
|---|---|
| Two regions, account-gated messages | In production (PR #1) |
| Paid plans + PostHog analytics | In production (PRs #4, #5); payments in test mode |
| Contact lockdown (migrations 0032, 0033) | In production, migrations applied (PRs #6, #7) |
| Survey state dropdown | In production (`9cb3e81`) |
| Doctor analytics (Insights, report e-mails) and the agent surface | In production (PR #8 merged 27 Oct). Migrations 0031 and 0048 (`0048_stats_collecting_since`) applied. **Collecting real events only since 17 Nov 2026**: until PR #27 the `/ingest` proxy dropped PostHog's slash-ending calls, so nothing from the live site reached PostHog. Nightly sync verified end to end on 17 Nov. See `docs/doctor-analytics.md` |
| `/research` defaults to the Spanish provider survey | Open **PR #9** |
| Feedback widget + admin tab | Committed on `feat/feedback-widget`; the files also sit uncommitted in this working tree. Migration 0030 is applied. Not deployed |
| Feedback auto-fix (draft PRs) | Built on `claude/relaxed-raman-6cb1a4`, migration numbered `0033_feedback_autofix.sql`, **not applied**. It clashes with the existing `0033_providers_grant_hardening.sql`, so renumber it before merging. Off until `FEEDBACK_AUTOFIX=on`. See `docs/feedback-autofix.md` on that branch |
| GHL custom fields for survey answers | Open **PR #2** |

Deploys go through GitHub: a push creates a Vercel Preview, a merge to `main` is Production (project
`medsociety-marketplace`, team `dropdevs-projects-25301cf7`, domain `medsociety.one`, canonical host `www`).
The Vercel MCP has no access to this project here; use `gh api repos/dropdevco/med-society/deployments`
to watch a deploy.

## 3. Stack

- React 19, React Router 7, Vite 8, TypeScript 5.9. Plain CSS with custom properties; no CSS framework.
- Supabase (project `gbfbsecjgjmqoznebwwb`): Postgres + RLS, Auth, Storage (`clinic-photos`), pgvector for
  review embeddings. Client `@supabase/supabase-js`.
- Vercel: static app + serverless functions in `api/`. **11 of the 12 functions the Hobby plan allows are
  used**, which is why `api/agent.ts` is one 2.7k-line file. Four crons in `vercel.json`.
- Google Maps JS API, Places and Geocoding. i18next (EN/ES). `@tanstack/react-virtual` for the list.
- PostHog (product analytics, proxied through `/ingest`; session recording off; nothing is sent from the
  messaging pages, see `src/lib/analyticsPrivacy.ts`). No screen-recording tool: Contentsquare and Microsoft
  Clarity were removed on 7 Dec 2026.
- GoHighLevel (LeadConnector) for the CRM, billing and **all e-mail**. Every sender goes through
  `api/_ghlMail.ts`; Resend is gone and must not come back (`scripts/email-selftest.ts` fails if it does).
  See `docs/email.md`.
- OpenRouter / OpenAI embeddings and Claude Haiku for smart search and feedback triage.
- No test framework. Each area has a runnable self-test instead (section 8).

## 4. Setup

```bash
npm install
cp .env.example .env.local   # fill in values, see section 7
npm run dev                  # Vite on port 5174, on this computer only (`-- --host` opens it to the network)
npm run build                # tsc -b && vite build
npm run lint                 # eslint .; has known errors, see section 10
```

Scripts run with `npx tsx --env-file=.env.local scripts/<name>.ts`. A demo clinic account can be recreated with
`scripts/seed-demo-clinic.ts`; read the script for the login it creates rather than copying credentials from
documents.

## 5. Where things are

```
src/
  App.tsx, main.tsx          routes; entry (i18n, PostHog, client error recorder)
  pages/                     SearchPage, ProviderPage, PricingPage, ContactPage, LoginPage, ClaimPage,
                             DashboardPage, ForumPage, ForumThreadPage, BorderhealthPage, AdminPage
  components/search|discover|map|provider   the directory UI (search box, filters, list, map, profile)
  components/account/        dashboard: profile form, photos, plan panel, StatsPanel (Insights), team
  components/borderhealth/   survey runner, onboarding (claim/publish), tracking
  components/forum/          forum UI and clinician gate
  components/admin/          admin tabs (Billing, Feedback, Directory, Forms, Clinic lookup)
  components/feedback/       the Feedback widget
  hooks/useDirectory.ts      the search results, from the browser's engine or the server's (VITE_SEARCH_ENGINE)
  hooks/useProviders.ts      filters as URL params; the browser's engine: loads one region, search index and facets
  hooks/useServerDirectory.ts  the server's engine: pages of results from /api/find
  lib/                       supabase, auth, billing (Stripe checkout/portal), inquiries, forum, providerRead,
                             adminApi, posthog, clientErrors, webmcp
  utils/                     region, search, filters, facets, rating, images, searchTerms (analytics
                             dictionary), structuredData, profileCompleteness
api/                         see section 6
supabase/migrations/         0001..0033, applied by hand to production
scripts/                     doctoralia/ (scrape + load), reviews/ (embeddings), self-tests, one-off tools
docs/                        agent-integration, doctor-analytics, ghl-billing-workflows,
                             privacy-policy-analytics-brief
```

### Search and the region model

The server searches by default (`/api/find`, hooks/useServerDirectory.ts; docs/server-search-plan.md). When it fails, or with
`VITE_SEARCH_ENGINE=client`, `useClientDirectory` (hooks/useProviders.ts) loads **one region** from the lean view `provider_list` and keeps `?region=` in the URL.
Picking a place in the other region switches immediately. The rows arrive in 8 parts from `/api/directory/:region/:part`
(Vercel's CDN cache, 5 minutes). On a cache miss the function reads `directory_snapshot`, a ready-made copy of each part
that pg_cron refreshes every 5 minutes when a listing changed, and in full every hour (migrations 0057, 0079; after changing
`provider_list`, run `select refresh_directory_snapshot(true)`), and pages `provider_list` only when that copy is missing or has
not been confirmed for 20 minutes. Every deploy empties the CDN cache, so the miss path is the one first visitors see. Heavy Doctoralia fields live in `provider_details`
(migration 0020), reviews come from `provider_reviews()` (0027, names abbreviated in SQL). Filters live in the
URL (`parseFilters` / `serializeFilters`), which decides discover-versus-results mode and makes searches
shareable; do not add a parallel filter state.

Smart search is region-scoped: `match_reviews(query_embedding, p_region, match_count)` (0022, made faster in 0077), so a Tijuana
review can never rank for a Juárez query. The API requires `region` and answers 400 `bad_region` otherwise.
New cities need an entry in `REGIONS`, a `regionOf` rule and postal prefixes.

### Contact data is not in bulk reads

Migration 0032 revokes anon `SELECT` on `providers.email`, `phone`, `phone_norm`, `website`, `socials`,
`updated_by` and on `provider_details.phones`. One provider's full row comes from the `SECURITY DEFINER`
function `provider_public(p_id)` (per-IP throttle 90/min and 1,500/h, HTTP 429); owners read theirs with
`my_providers(p_ids)`. The client path is `src/lib/providerRead.ts`. Any new read that needs contact fields must
go through these, never `select *`.

### Provider data comes from several paths

All write into `providers` (`source` = `google | manual | doctoralia`, plus self-listings):

- `scripts/seed-providers.ts`: the original Google Places seeder (Juárez).
- `scripts/doctoralia/`: scrape, stage, dedupe, promote for Doctoralia (Juárez and `--city=tijuana`), plus
  backfills for postal code, services, media and extras. **Read `scripts/doctoralia/README.md` first**; it
  documents the robots.txt / ToS / personal-data (LFPDPPP) limits.
- `scripts/doctoralia/sweep.ts` and `promote-google.ts --target=san-diego`: Google Places sweep for the San Diego
  side (about US$42 for the list). San Diego listings have no reviews, so smart search there only
  recommends Tijuana doctors.
- Self-listings from `/borderhealth` arrive as `status = 'pending'` and are approved by hand (section 9).
- Reviews are embedded by `scripts/reviews/enrich.ts` into `review_embeddings`.

## 6. Serverless functions (`api/`)

Files here cannot import from `src/`. `api/agent.ts` takes the search, rating, filter and region rules from
`shared/`, which the site uses too. Everything else that exists in both places is a copy (specialty names,
languages, badges and JSON-LD in `api/agent.ts`; helpers repeated per file): when you change the one, change the
other and run the self-test.

| File | What it does | Needs |
|---|---|---|
| `agent.ts` | REST `/api/v1/*`, OpenAPI, MCP `/mcp`, `llms.txt`, sitemaps, prerendered HTML for `/`, `/providers/:id`, `/pricing`, `/contact` (only for requests without `Sec-Fetch-Dest`). Docs: `docs/agent-integration.md` | anon Supabase key, `AGENT_API_KEYS` optional |
| `ai-search.ts` | Symptom search: embed, `match_reviews`, one Claude Haiku call to filter, rank | embeddings + LLM keys |
| `billing.ts` | GHL payment webhook, daily sync cron, tier computation edge | `BILLING_WEBHOOK_SECRET`, `GHL_PIT_*`, `CRON_SECRET` |
| `borderhealth-lead.ts` | Survey respondent into GHL as a tagged contact | `GHL_PIT_MEDSOCIETY` |
| `feedback.ts` | Feedback widget intake, evidence-checked triage, e-mail only when corroborated | service role, optional OpenRouter |
| `form-event.ts` | Survey form analytics into `form_events` | service role, `FORM_EVENT_SALT` |
| `forum-notify.ts` | Forum e-mails, daily digest cron, unsubscribe | `CRON_SECRET`, sender |
| `inquiry.ts` | Patient message to a clinic; account required, 5 per 10 min | service role, sender |
| `health.ts` | Health check (public `GET /api/health`), the 5-minute watcher that e-mails the team once when the site, database, e-mail path or our functions fail and again when they recover, and a log-drain receiver. Docs: `docs/health-alerts.md` | anon Supabase key, `GHL_PIT_MEDSOCIETY`, `TEAM_NOTIFY_TO`, `CRON_SECRET`, `HEALTH_DRAIN_SECRET` optional |
| `lead-notify.ts` | E-mails the team about each new row in `leads` (drains the table; no webhook; cron 14:45 + browser ping) | `TEAM_NOTIFY_TO`, `GHL_PIT_MEDSOCIETY`, migration 0083 |
| `place-photo.ts` | Redirect proxy for a Google Place cover photo | Maps key |
| `stats.ts` | PostHog to `provider_stats_daily`, then report e-mails (crons 10:00 and 15:00 UTC) | PostHog keys, `CRON_SECRET` |

Crons (`vercel.json`): forum digest 15:00, billing sync 09:00, stats sync 10:00, stats reports 15:00 (UTC). All
four refuse to run without `CRON_SECRET`.

## 7. Environment

`.env.example` lists the names. Server-only values go in Vercel as well as `.env.local`. Anything with a
`VITE_` prefix is bundled into the browser on purpose; `SUPABASE_SERVICE_ROLE_KEY` has no prefix and must never
reach client code (`src/lib/supabase.ts` throws in dev if the anon key decodes to a service role).

**E-mail settings:** `GHL_PIT_MEDSOCIETY` (a valid token: GHL answers 401 otherwise), `TEAM_NOTIFY_TO` (where
every team alert goes) and optionally `EMAIL_FROM`. Nothing else is needed; `RESEND_API_KEY`, `LEAD_NOTIFY_*`,
`FORUM_NOTIFY_FROM` and `STATS_NOTIFY_FROM` are no longer read. Full list and the checks: `docs/email.md`.
Re-check what is set in production before assuming anything.

Secrets (GHL tokens, service role) are kept in the team password vault. Never paste them into chat, issues or
this file.

## 8. Self-tests

Run these after touching the area they cover:

```bash
npx tsx scripts/agent-selftest.ts       # api/agent.ts vs src/utils drift
npm run badges:selftest                 # all six organization badges, end to end
npx tsx scripts/billing-selftest.ts     # tier maths, matching, replay safety
npx tsx scripts/feedback-selftest.ts    # escalation rules
npx tsx scripts/stats-selftest.ts       # roll-up and report e-mails (not the PostHog queries)
npx tsx scripts/inquiry-selftest.ts
npx tsx scripts/images-selftest.ts
npx tsx scripts/analytics-privacy-selftest.ts   # nothing from messaging reaches analytics; no screen recorder
npx tsx scripts/working-hours-selftest.ts       # messaging: "no answer yet" after 8 working hours
npx tsx scripts/messaging-consent-selftest.ts   # messaging: the privacy notice's words match its date
npx tsx scripts/idle-signout-selftest.ts        # messaging: sign-out after 75 minutes without activity
```

## 9. Operations you will actually do

- **Publish or decline a pending listing:** Admin → New listings ([docs/new-listings.md](docs/new-listings.md)). It tells the sender and keeps a record; a hand-typed `update` does neither.
- **Approve a claim by hand:** read `provider_claims where status = 'pending'`, then
  `insert into provider_owners (provider_id, user_id) values (...)`. A claim is granted instantly only when the
  confirmed account e-mail equals the listing's e-mail; a phone match is only evidence and goes to review. This
  depends on Supabase Auth "Confirm email" staying ON.
- **Read leads:** `npx tsx --env-file=.env.local scripts/list-leads.ts [status]`.
- **Survey numbers:** `npx tsx --env-file=.env.local scripts/form-stats.ts [daily|sources|audience|visitors|events]`,
  or the `form_*` views in the Supabase SQL editor.
- **Billing:** the admin Billing tab shows plans and unmatched payments. Stripe setup, webhook and go-live order
  are in `docs/stripe-billing.md`; the old GHL payment workflows in `docs/ghl-billing-workflows.md`.
- **Probe a deploy safely:** POST `{}` to `/api/inquiry`; the new code answers 401, old code 400 `bad_name`.
  Never POST a valid body to production: it stores a real message and e-mails the team.

## 10. Rules and gotchas

- **Plan access is computed, not event-driven.** Access is `paid_through + 4 days > now`; tier columns are
  written only by `recompute_provider_plan`. A lost cancel webhook cannot leave anyone on a plan. Matching
  normalises e-mail (gmail dots and `+tags`) and phone (last 10 digits). Unmatched payments go to an admin
  queue. Read the header of `api/billing.ts` and migration `0029` before touching tiers.
- **GHL tags on a paid contact:** `tier-promoted` or `tier-featured`, `medsociety-plan-active` or `-lapsed`,
  `medsociety-market-us` or `-mx`. The plan decided to drop the `medsociety-` prefix on new tags.
- **Messaging requires an account.** `api/inquiry.ts` verifies the Supabase token with Auth, refuses anonymous
  and unconfirmed accounts (401 `auth_required`), and stores `patient_inquiries.user_id`. The patient's draft is
  kept in localStorage for 48 hours across sign-up.
- **Feedback escalation is deliberately strict.** A report is only e-mailed when backed by evidence
  from other senders (two or more reports on that page in 24 h, an identical earlier one, or one other report
  on that page plus an error the browser recorded there). Browser errors alone never count, since the browser
  sends them and they can be faked. Alerts are capped at 10 an hour overall and 1 an hour per sender. A lone
  report is stored and queued in `/admin`. "Sender" means IP hash, so people behind one shared address (an office,
  a clinic network, a mobile carrier) count as one sender. Without corroboration, a model's severity is capped at
  `medium` unless the wording alone earns `high` (`modelSeverity`). Change it in `shouldEscalate` / `corroborated`
  and the matching self-test.
- **Insights stay hidden** until a listing clears `stats_settings` (50 views in 30 days and 7 days of data), or
  has a `provider_stats_overrides` row. The search-term dictionary (`src/utils/searchTerms.ts`) holds services
  only: no conditions, nothing reproductive, sexual or mental-health. The public profile still shows a
  placeholder view count from `profileViews()`.
- **Postgres lowercases unquoted column names.** `normalizeProvider` re-maps `googleplaceid`, `reviewcount`,
  `imageurl`, `postalcode`, `pricefrommxn`. A new camelCase field needs a fallback there.
- **Supabase caps a select at 1,000 rows;** the direct fallback in `useProviders` pages by id (keyset), never by offset.
- **Silent fallback to mock data** when Supabase is unreachable or empty (console warning only).
- **Photos are filtered.** Use `portraitUrl()`; a shared Doctoralia "no photo" banner is rejected there. Legacy
  Doctoralia S3 paths have `_small` at 68 px, so `src/utils/images.ts` serves larger files only to 2x screens.
- **The list unmounts, not hides, while the map has the screen** (a hidden virtualized list previously caused a
  "Maximum update depth" loop). Read the comment in `SearchPage.tsx` before changing the toggle.
- **Leads fall back to `mailto:`** on any insert failure with only a `console.warn`. After touching RLS, submit a
  test lead and confirm a row appears.
- **Migration numbering is untidy:** two files share `0015`, `0016`, `0017` and `0026`. All are applied. Check
  `supabase_migrations.schema_migrations` in production for what really ran, and renumber the pending
  auto-fix migration (section 2).
- **The Supabase project holds unrelated tables** (`clients`, `generations`, `approved_images`, `ha_meetings`,
  an empty `feedback`). Do not touch them. The widget table is `site_feedback` for that reason.
- **Four names, one product:** MedSociety (brand), `medsociety-marketplace` (npm and Vercel), `med-society`
  (the GitHub repo, renamed from `medora-marketplace` — the old URL still redirects, but update any remote
  or `gh` command that uses it), `medora-marketplace` (local folder only). The repository is public on
  GitHub; the team keeps a private working copy (plan task A4) because making it private breaks Claude
  tooling on non-enterprise accounts.
- **Known debt:** `npm run lint` reports errors (mostly `react-hooks/set-state-in-effect` in data hooks);
  `SearchBar.tsx` is unreferenced; `estimatedViews.ts` is modelled, not measured; the directory has duplicate
  rows; `doctoralia_doctors.google_rating` was never enriched, and `enrich.ts` no longer writes it (Google's
  terms allow storing only the place ID); the main bundle is over 500 kB; no automated UI
  tests.

## 11. Survey links and analytics

Six forms = 3 audiences × 2 languages, all on this site:

```
https://medsociety.one/borderhealth?seg=employer|employee|provider&lang=en|es
https://medsociety.one/research?seg=employer|employee|provider&lang=en|es    (co-branded UTEP / NSF I-Corps)
```

Optional: `&by=<name>` (who shared it), `&utm_source=...&utm_campaign=...`, `&session=test` (dry run, excluded
from every number). Tracking goes `track.ts` to `api/form-event.ts` to `form_events` (migrations 0010–0012; every
view has a `form_slug` column, `research` or `borderhealth`). Finished submissions stay in `bh_responses`
(`answers.utm`, `form_version = 'v2'`, `answers.variant`). The old standalone site at borderhealth.dropdev.co was
left running on purpose and writes to the same `bh_responses` table.

Provider respondents flow into onboarding through RPCs `bh_match_providers`, `bh_claim_provider` and
`bh_submit_listing` (migration 0005). Email-confirmation resume needs `/borderhealth?resume=1` in the Supabase
Auth redirect allowlist.

## 12. Fast orientation for an AI agent

```bash
export PATH="$HOME/.local/bin:$PATH"
graphify query "How does a provider listing get from the database to the search page?"
graphify update .        # after changing code
```

The knowledge graph in `graphify-out/` (about 2,300 nodes) is rebuilt from the AST at no API cost. Good first
questions: what depends on the `Provider` type (`src/types/provider.ts`, the highest-degree node), and what calls
`applyFilters` / `buildFacets` (`src/utils/filters.ts`, `facets.ts`).

## 13. Organization badges and the source pipeline

Plan streams E (verification) and J (organization badges), owned by Emilio. Recurring reads of outside directories (hospitals, consejos, colegios, regulators) live in `scripts/sources/`, separate from the Doctoralia importer, and run as one Docker image (`docker compose run --rm sources --source=<slug>`).

- Roadmap and phase status: [`docs/roadmap/verification-and-badges.md`](docs/roadmap/verification-and-badges.md)
- Decisions: [`docs/adr/`](docs/adr/README.md), including what "Verified" means (0005, accepted 18 Dec 2026; how checks are made: [`docs/licence-checks.md`](docs/licence-checks.md))
- Which sources we may read, and on what basis: [`docs/sources/README.md`](docs/sources/README.md)
- How to run or add a source: [`scripts/sources/README.md`](scripts/sources/README.md)

## 14. Patient–clinic messaging (built, not released)

Two-way conversations between patients and clinics, in `messaging/`. The code is on `main`, switched off; its API is
not deployed. It is off unless `VITE_MESSAGING=on`. Owned by Isaac.

- What it is, how to run it and how access works: [`messaging/README.md`](messaging/README.md)
- Every endpoint, with examples and errors: [`messaging/api/README.md`](messaging/api/README.md)
- Decisions: [ADR 0017](docs/adr/0017-messaging-own-database.md) (its own Postgres and API; nothing else holds
  message text) [ADR 0018](docs/adr/0018-messaging-threads-and-visibility.md) (front desk first, the append-only
  summary) and [ADR 0020](docs/adr/0020-messaging-one-conversation.md) (one conversation per patient and
  clinic with the care team in it; replaces 0018's private doctor threads) and [ADR 0021](docs/adr/0021-messaging-status-and-urgent.md)
  (status worked out from what happens; urgent flags; the 911 line)
- Still open: [`docs/open-questions.md`](docs/open-questions.md#patientclinic-messaging)

```bash
npm run messaging:demo                   # local demo with invented people (Docker running); Ctrl+C stops it
bash messaging/db/test/run.sh            # access rules, in a throwaway Postgres
(cd messaging/api && npm run selftest)   # API checks; resets the local demo data
```

What a newcomer most needs to know:

- **Messages and summaries are not in Supabase.** They live in a separate Postgres that only `messaging/api`
  talks to. Supabase is used to check who is signed in, with that person's own token.
- **The database decides who sees what**, not the API: the clinic team and the doctors on a patient's care
  team read the one conversation, the patient never sees a team note, and a doctor taken off reads only what
  came before.
- **With the flag on, the listing page's message box writes to messaging** instead of `api/inquiry.ts`, and
  `/messages` and `/messages/patients` exist. With it off, nothing changes.
- **Alerts are recorded, and sent only when switched on.** Who is told and where (a clinic's list, a doctor's own,
  the listing's phone and e-mail) is built, with a settings screen at `/messages/alerts`. Sending through GHL is
  built, off by default, and goes to a test recipient while it is tried out (a first real e-mail went out on 7 Dec).
- **Not built yet:** a WhatsApp template for phone alerts, anywhere to run it in production, attachments, video,
  and a test with a real sign-in.

