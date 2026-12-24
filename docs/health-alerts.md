# Health check and alerts

Someone is told when the site breaks, and told again when it is back. Code: [`api/health.ts`](../api/health.ts). Self-test: `npx tsx scripts/health-selftest.ts` (no network).

## What is checked

| Check | How | Counts as failing |
|---|---|---|
| The site | `GET https://www.medsociety.one/` as a browser asks for it (the static app page from the CDN) | not 200, not our page, or no answer in 8 s |
| The database | one tiny read with the anon key: `directory_snapshot?select=part&limit=1` | an error, no answer in 6 s, or an answer slower than 4 s (on 18 December reads took 10 s and more before they failed) |
| The e-mail path | `GHL_PIT_MEDSOCIETY` and `TEAM_NOTIFY_TO` are set, and GHL accepts the token (a read; nothing is sent) | a setting missing, or GHL answers 401 |
| Our functions | failed requests (an error logged, or an answer of 500 or more) counted from a Vercel log drain, summed over 15 minutes | 10 or more (`HEALTH_ERROR_THRESHOLD`). Ignored until the drain is set up |

## Who is told, and how often

- The cron `GET /api/health?job=watch` runs **every 5 minutes** (`vercel.json`; the Pro plan allows it, and this is the tenth cron).
- **Two failing runs in a row** e-mail `TEAM_NOTIFY_TO` (or `HEALTH_NOTIFY_TO`) once, through GoHighLevel: what fails, since when (UTC and Tijuana time), and links to the dashboards. One slow answer alone sends nothing.
- While it stays broken, nothing more is sent, however the failing checks change.
- **Two good runs in a row** after that send "recovered", with how long it lasted and what failed.
- If GHL refuses an alert, the next run tries again; nothing is marked sent until it was.
- The watcher's memory is kept in Vercel's Runtime Cache, not in the database, because the database is one of the things that breaks. If the cache drops it, the worst case is one extra e-mail.

If the e-mail path itself is what broke (the GHL token is revoked), the alert cannot go out by e-mail. The run logs it in Vercel, and the public check below answers 503, which is what an outside uptime service would catch.

## The public check

`GET /api/health` needs no secret and answers `{"ok":true,"database":"ok","email":"ok","checkedAt":"…"}` with 200, or 503 when either fails. It says nothing more: no error text, no keys, no addresses. The CDN keeps the answer for 30 seconds, so calling it often cannot load the database. It does not ask GHL.

## What it cannot see, and what needs Carlos

1. **Vercel itself being down.** Then neither the cron nor this function runs. An outside uptime service (UptimeRobot, Better Stack and the like have free plans) calling `https://www.medsociety.one/api/health` every few minutes covers it. That needs an account, so it is not created: see open question K1.
2. **Our functions' errors** need a Vercel log drain sending to `https://www.medsociety.one/api/health?job=drain`, with a signature secret also set as `HEALTH_DRAIN_SECRET` in Vercel. Drains are a paid Vercel feature, billed by data volume. Until it exists the watcher reports "not connected" and leaves this check out. See open question K2.
3. After the merge, run the watcher once by hand to see it answer:

```
curl -H "Authorization: Bearer $CRON_SECRET" "https://www.medsociety.one/api/health?job=watch"
```

## Settings

| Setting | What |
|---|---|
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | the database read (already set) |
| `GHL_PIT_MEDSOCIETY`, `TEAM_NOTIFY_TO` | the alert (already set) |
| `HEALTH_NOTIFY_TO` | optional, a different list for these alerts |
| `CRON_SECRET` | the watch job (already set) |
| `HEALTH_DRAIN_SECRET` | the log drain's signature secret; unset, the drain is refused |
| `HEALTH_ERROR_THRESHOLD` | optional, failed requests in 15 minutes that count (default 10) |
| `HEALTH_PROJECT_ID` | optional, drops drain entries of any other Vercel project |

## Logs only go back so far

Vercel keeps runtime logs for **one day** on the Pro plan; Supabase's logs went back to 18 December when they were read on 23 December. Look the same day.
