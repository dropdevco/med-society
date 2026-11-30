# AI trip planner

Status: **built, not deployed** (30 November 2026). The code is on branch `feat/ai-trip-planner` and not merged. **Migration 0066 is applied to production** (30 November 2026). `TRIP_AI=on` and `VITE_TRIP_AI=on` are set in Vercel for production and preview, so they take effect when the branch is deployed. **Account connections are held back** (`TRIP_AI_ACCOUNT` and `VITE_TRIP_AI_ACCOUNT` are not set); see *Account connections* below. The plan was approved by the user on 29 November 2026.

## The rule everything follows

The AI only **proposes**. A proposal is a list of changes: add an item, change one, remove one, or move the trip's dates. The traveller ticks the ones they want and accepts. Nothing is written to a trip until then, and nothing is ever booked or paid for.

Booked items, requested visits and clinic-confirmed visits are never changed or removed by a proposal. `validateProposal` drops such a change, and `apply_trip_proposal` refuses it again in the database.

## On the site (My trips)

- **Plan with AI** appears on `/trips` (for a new trip) and on `/trips/:id` (to plan or change that trip). The traveller writes what they need ("I see Dr. López on March 12 at 10, flying from Denver, 2 nights, my wife comes too"). They can also fill in optional details: city, doctor (picked from their requests), visit day and time, nights, travellers, where they fly from, and which side of the border to stay on.
- Our server (`api/agent.ts`, route `trip-plan`) does the following:
  1. reads the trip with the traveller's own sign-in
  2. gathers public facts
  3. asks the model
  4. keeps only what `validateProposal` accepts
  5. saves the result as a pending proposal
- The proposal is shown grouped by day, each change with a tick box and a short reason. The trip checks (`tripChecks`) run on the trip as it would be with the ticked changes, and the warnings update as boxes are ticked.
- **Add all to my trip** or **Add N to my trip** calls `apply_trip_proposal`. **Not now** dismisses the proposal. **Ask again** returns to the form.
- Accepted items become normal typed-in items labelled **From the AI plan**, and the traveller can edit them like any other.
- Proposals another AI saved through MCP show as cards, "Your AI assistant suggested changes", with **Review**. A link of the form `/trips/:id?proposal=<id>` opens one directly.
- If the model fails, or returns nothing usable, the planner falls back to the rule-built draft (`draftPlan`) and says so.

### What goes where in a plan

| Part | Where it comes from |
|---|---|
| Doctor's visit | The listing the traveller chose, one their trip already has, or a doctor named in the request ("Dr. López") that the directory matches word for word. It stays *Requested* until our team confirms the date. |
| Hotel | Only our curated hotels (`hotels`, published), by id. The name and address are copied from our list, never written by the model. |
| Things to do, meals | Only the published `trip_activities`, by id. A generic meal ("Dinner near the hotel") is allowed, with no name and no address. |
| Flights | Written as `DEN → SAN`, with times only if the traveller gave them. One end must be one of our airports. No airline, flight number or price. |
| Border crossing | One of the region's crossings (`GUIDE_CROSSINGS`). |
| Rides, notes | Short plain text. |

A typed-in flight in the form `DEN → SAN` with a departure and an arrival time now counts as a flight leg for the trip checks. A flight with no times still counts as "a flight home".

## For other AIs (MCP and REST)

**Without an account. No model cost to us, because the calling AI is the model:**

- `plan_trip_draft`, also available as `POST /api/v1/trip-plan/draft`. It returns a rule-built draft, its checks, and the facts used to rework it: nearest hotels with distances, things to do, airports, crossings and the doctor, each with a `ref`.
- `check_trip_plan`, also available as `POST /api/v1/trip-plan/check`. It returns what we would accept, what we would drop and why, and the trip page's warnings.

**The traveller's own trips, at `/mcp/account` (built, held back; see below):**

- The tools are `list_my_trips`, `get_my_trip`, `propose_trip_changes` and `apply_trip_proposal`. `apply_trip_proposal` is marked destructive, so clients ask the person first.
- `get_my_trip` never returns notes, booking numbers or prices.
- **Sign-in is OAuth 2.1, with Supabase Auth as the authorization server.** Without a valid token, `/mcp/account` answers 401 with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp/account"`. That metadata (RFC 9728) names `<supabase>/auth/v1` as the authorization server.
- The client receives the traveller's own Supabase token. Every database call uses the anon key plus that token, so row level security (`can_edit_trip`) decides access. No service key and no shared key are involved.
- The consent screen is `/oauth/consent`. It lists what the assistant can and cannot do and offers Allow or Don't allow. It is only built with `VITE_TRIP_AI_ACCOUNT=on`.
- **Why not a personal access token?** It would need its own table, and the server would have to act as the user with the service-role key, which bypasses RLS. One bug would then expose every trip. A pasted token also tends to end up in config files.

## Account connections: held back

**Do not turn on `TRIP_AI_ACCOUNT` or `VITE_TRIP_AI_ACCOUNT`, and keep Supabase's OAuth server off** (decided 30 November 2026).

A Supabase OAuth access token has the same access as the traveller's own sign-in. Scopes only affect identity data; the token just carries an extra `client_id` claim ([Supabase docs](https://supabase.com/docs/guides/auth/oauth-server/token-security)). Nothing here checks that claim. An app the traveller allowed could therefore skip the MCP tools, call Supabase directly, and read or change anything that person can: booking numbers, prices, notes, and for an admin or clinic account, their powers too. The consent screen's "cannot see" line would not be true.

Before turning it on:

1. Refuse tokens that have a `client_id` everywhere except what the trip tools need: every table's row level security, every `security definer` function, Storage, Realtime and every `api/` endpoint that accepts a sign-in token. Test each.
2. Check what such a token can do to the account itself through Supabase Auth (e-mail, password, passkeys, sign-in factors). Not checked yet.
3. Or replace the design: our own server issues the assistant a token that only works on `/mcp/account`, and the Supabase token never leaves the server.
4. Make the consent screen's wording match what is enforced.

## The model

- It is called **server-side only**, through OpenRouter, with the existing `OPENROUTER_API_KEY`, the same way `api/ai-search.ts` does.
- The model is set by `TRIP_PLAN_MODEL`. The default is `anthropic/claude-sonnet-5.5`, at $2 per million input tokens and $10 per million output tokens on OpenRouter as of 29 November 2026. `TRIP_PLAN_MODEL=stub` means no model call at all.
- **Cost per proposal, measured** on 30 November 2026 with a real Tijuana-region dentist and a plan for two people over two nights: 2,745 tokens in, 1,998 out, **$0.025**, 15 seconds. All 7 suggestions passed the checks and none were dropped. Every call logs a `[trip-plan] usage` line with the tokens and the cost in dollars. `anthropic/claude-haiku-5.5` ($0.10 / $0.50) would be about $0.003, but it is weaker at laying out a multi-day timeline.
- **Limits:**
  - a signed-in traveller only
  - 8 plans per 10 minutes per person on each server instance
  - **20 proposals a day per person**, enforced by a database trigger and checked before the model is called
  - a 50-second timeout
- **What the model sees:**
  - The traveller's typed request. The form says it goes to an AI service.
  - The trip's dates and region, and each item's kind, day, time and title. Booked items appear only as "(booked hotel)".
  - Public facts: the hotels, things to do and the doctor's listing (name, specialty, area).
  - It never sees notes, confirmation numbers, booking references, prices, e-mail, other travellers or contact fields. `scripts/trips-selftest.ts` and `agent-selftest.ts` check this.
  - The request sets `provider.data_collection: "deny"`. Nothing is sent to GoHighLevel. The typed request is not stored.

## Data: `0066_trip_proposals.sql`

```
trip_proposals  id, user_id, trip_id (null = for a new trip), via ('site'|'mcp'), region,
                new_trip jsonb, ops jsonb (≤ 60), summary, status ('pending'|'applied'|'dismissed'),
                created_at, applied_at
trip_items      + proposal_id → trip_proposals ("From the AI plan")
my_trip_proposals_today()                today's count for the caller
apply_trip_proposal(p_id, p_ops int[])   security invoker: writes the chosen ops in one transaction
```

- **Row level security:** the person who asked, and everyone who can edit the trip, can read and update its proposals. Inserting needs `can_edit_trip`. Only the person who asked can delete one.
- **The guard trigger:** at most 20 proposals a day; a closed proposal can't be reopened; and only `status`, `applied_at` and the new trip's id ever change.
- **`apply_trip_proposal` rules:**
  - It changes and removes only typed-in (`manual`) items.
  - Changing the trip's dates needs the owner, enforced by the existing `trips_update` policy.
  - A refused change rolls the whole apply back.
- Tested by `bash supabase/tests/trips/run.sh`: `exercise_ai.sql` adds 9 true checks and 11 refusals. The whole run is 48 true and 31 refused.

## Flags (all off by default)

| Flag | Where | What |
|---|---|---|
| `VITE_TRIP_AI=on` | build | The Plan with AI buttons and the proposal cards. Needs `VITE_TRIPS=on` and 0066. When off, My trips doesn't read `proposal_id`, so builds without 0066 keep working. |
| `TRIP_AI=on` | server | `route=trip-plan`, plus `plan_trip_draft` and `check_trip_plan` on `/mcp` and REST. |
| `TRIP_AI_ACCOUNT=on` | server | **Held back.** `/mcp/account` and the protected-resource metadata. Needs Supabase's OAuth server switched on. |
| `VITE_TRIP_AI_ACCOUNT=on` | build | **Held back.** The `/oauth/consent` page. |
| `TRIP_PLAN_MODEL` | server | The OpenRouter model id, or `stub`. |

## Files

- `src/utils/tripPlan.ts`: the rules (`draftPlan`, `validateProposal`, `previewTrip`, `proposalChecks`, `tripForModel`, `toRaw`).
- `src/utils/itinerary.ts`: typed-in flights as legs, and the flight-home check.
- `api/_tripRules.ts`: a **generated** copy of both files, for `api/agent.ts`. The leading underscore keeps Vercel from making it a function. Regenerate it with `npx tsx scripts/trip-rules-sync.ts`; `agent-selftest` fails if it is out of date.
- `api/agent.ts`: the "AI trip planner" section, the MCP tools and the routes.
- `src/lib/tripPlanner.ts`, `src/components/travel/TripPlanner.tsx`, `src/pages/MyTripsPage.tsx`, `src/pages/OAuthConsentPage.tsx`.
- `vercel.json` routes `/mcp/account` and `/.well-known/oauth-protected-resource[/mcp/account]`. `vite.config.ts` does the same in dev and passes the `TRIP_*` variables through.

## Before turning it on (each needs the user's go-ahead)

1. ~~Apply 0066 to production~~: done 30 November 2026, along with revoking execute on the trigger-only `trip_proposals_guard`.
2. ~~Set `TRIP_AI` and `VITE_TRIP_AI` in Vercel~~: done for production and preview. Previews have no `OPENROUTER_API_KEY`, so they use the rules plan.
3. ~~One real model call~~: done, see the cost above. Still to do: set a monthly cost limit on the OpenRouter key.
4. For other AIs with accounts: **held back**, see *Account connections*. Not part of this release.
5. Check on a Vercel preview that `api/_tripRules.ts` is bundled into `api/agent.ts` and not counted as a function.

## Not built

- Live hotel prices or flight fares inside a proposal. Booking is still sandbox-only and off in production.
- The planner taking recovery time into account. It tells the traveller to ask the clinic; medical wording needs review first.
- E-mailing a proposal.
