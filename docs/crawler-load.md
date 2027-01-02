# Crawler load on profile pages

What a crawler's visit to a profile costs the database, what we found after the 18 December 2026 outage, and what was changed (24 December 2026). The outage timeline is in [health-alerts.md](health-alerts.md) and open question K3.

## How a crawler gets a profile

`/providers/:id` without a `Sec-Fetch-Dest` header (crawlers, link previews, `curl`, agents) is rewritten to `api/agent.ts` (`vercel.json`), which builds a readable copy of the page ([agent-integration.md](agent-integration.md)). People's browsers send the header and get the app, which reads Supabase itself; nothing here changes what people see.

The API's provider lookup (`/api/v1/providers/:id`, MCP `get_provider`) reads the same data. Doctor sites (`<sub>.medsociety.one`) read it too, but fresh.

## What we found

All numbers come from Supabase's logs and `pg_stat_statements` (read-only), on 24 December. Vercel keeps runtime logs for one day and does not log the user agent of a request, so the visitor itself could not be read (see below).

**Before this change one profile page cost three API requests** to Supabase: `provider_public`, `provider_team`, and `provider_reviews` (two when the listing is not live). The CDN kept a page for 10 minutes, so a crawler walking many different profiles missed the cache every time, and every deploy emptied it.

| | 18 Dec, 02:00–16:00 UTC | 23–24 Dec, busy hours |
|---|---|---|
| Profile pages built (`provider_public` calls) | 4,703, about 336 an hour | 59–168 an hour |
| Requests to Supabase for them | 12,091 (public 4,703, team 4,650, reviews 2,738) | about 3 per page |
| Pages for listings that are not live (no reviews call) | about 1,950 (42%) | almost none |
| Average answer time at Supabase's gateway | 384–507 ms | 404–769 ms |

- Inside Postgres the three calls are cheap: about 56–74 ms each and 580–630 buffer hits, nearly all from memory (`pg_stat_statements` means; 0–0.3 disk reads per call). `provider_public` also writes its throttle counter (0032): about 390 bytes of WAL per call.
- Most of the answer time is outside Postgres: about 770 ms at the gateway against 74 ms inside Postgres for `provider_public`. Each request passes through the gateway, PostgREST, the connection pool and a transaction of its own, on the same small machine (`shared_buffers` 224 MB, `work_mem` 2 MB). So the number of requests matters more than the work in each.
- One statement doing the same three reads, run once in production (read-only, 24 Dec): 1,065 buffer hits and 141 ms, 74 ms of it planning. That is one sample, not a benchmark.
- **The rate matches `Crawl-delay: 10`.** 336 pages an hour is 5.6 a minute; robots.txt asks for at most one request every 10 s (6 a minute). The visitor reads robots.txt and obeys the delay. Google ignores `Crawl-delay`, so this is not Googlebot. Bingbot honours it, and so do several SEO and AI crawlers. Which one it is, is open question K4.
- **Why PR 11 did not stop it.** PR 11 (commit `3cea91a`) refuses four SEO tools by name (AhrefsBot, SemrushBot, MJ12bot, DotBot) and disallows them in robots.txt. This crawler is not one of them: it honours robots.txt, so if it were on the list it would have stopped. PR 11 also read only the part of the User-Agent before the first comma, so a bot whose name comes after `(KHTML, like Gecko)` (GPTBot, ClaudeBot, Googlebot's phone crawler, Bytespider and most modern crawlers) could never have been matched. Fixed here.
- **Postgres did not restart on 18 December.** It has been running since 30 October. The 20:37 UTC event reloaded its settings; what the platform did is still K3.
- **Temporary files.** Postgres has written 412 GB of temporary files since 30 October. About 127 GB of it is the old directory snapshot job, which rebuilt everything every 5 minutes (about 19 MB of temporary files each run) until about 16 December; since then a full rebuild runs once an hour and the 5-minute check takes 0.1 s. On 18 December, while the database was starving, those jobs took 29 s on average (up to 524 s) and 46 runs failed. The rest of the 412 GB is not attributed (older statements have left `pg_stat_statements`).
- **The profile-read limit counts our own server as one caller.** The throttle in `provider_public` (90 a minute, 1,500 an hour per address) keys on the caller's address, and server-side reads all come from a few Vercel addresses. All crawlers share that budget. Open question K7.

## What changed

| | Before | After |
|---|---|---|
| API requests per profile page built | 3 (2 for a listing that is not live) | 1: `provider_page` (migration 0101). Until 0101 is applied, the old 3, then the instance stops trying for 10 minutes |
| API lookup for agents (`/api/v1/providers/:id`, MCP) | 2 | 1 |
| Doctor site page | 3 profile reads, plus its site row | 1, plus its site row (still fresh) |
| CDN, live profile | 10 min, then 1 h stale | 1 day, then 7 days stale while it refreshes in the background |
| CDN, listing not live (404) | 1 min | 1 h |
| After a deploy empties the CDN | every page reaches the database | kept copy in Vercel's Runtime Cache: 12 h for a live profile, 1 h for one that is not live, shared by the region's instances |
| Several crawlers on one profile at the same moment, same instance | one read each | one read |
| Blocked crawlers | 4, matched on the part before the first comma; the 403 said `s-maxage=3600`, so the CDN, which does not vary on User-Agent, may have kept it for other visitors of that page (not verified) | 13, matched on the whole User-Agent, refused before any database call, never cached; same list in robots.txt |
| Database down, crawler asks | the app shell with `200`: nothing tells the crawler to slow down | `503` with `Retry-After: 600`, which search engines obey by slowing down. Anyone else still gets the app shell |
| Who asked | not logged | one log line per profile the function builds: status, kept copy or database, User-Agent |

Since January 2027 the site's own profile (page and pop-up) asks `provider_page` too, so people's browsers make one request where they made three. If that one fails, the row comes from `provider_public` and the rest is asked for apart. `npx tsx scripts/fewer-requests-selftest.ts` checks it.

On the 18 December traffic the same 4,703 page views would have made at most 4,703 requests instead of 12,091 (61% fewer), before counting any cache hit. How many of those were repeat visits the longer cache would have absorbed cannot be read from the logs (the profile id is in the request body).

Checked: `npx tsx scripts/agent-selftest.ts` (one call per page, the fallback without 0101, the kept copy, cache headers, the block list against robots.txt, the 503) and `bash supabase/tests/provider-page/run.sh` (0101 answers exactly what the three functions answer, through the throttle, as the caller).

### What a crawler may see late

A change to a listing reaches crawlers within about 12 hours (kept copy) plus up to a day (CDN). People see changes at once. To refresh one listing for crawlers now (a takedown, a wrong phone number): `vercel cache invalidate --tag provider-<id>` (the provider id). That tag is on both the CDN response and the kept copy; it is not verified on Vercel yet. A day is acceptable and there is no automatic refresh from Admin (K5, settled 26 Dec).

### Search engines

Nothing here stops a search engine or an AI assistant's crawler: they get the same page, cached longer. The block list holds SEO-tool and scraper crawlers only, plus Bytespider, kept blocked (K6, settled 26 Dec).

## Checking it after the deploy

- Vercel runtime logs (kept one day): lines starting `[agent:page] profile`. `"from":"db"` is a database read, `"from":"store"` the kept copy. The `ua` field names the crawler (K4).
- Supabase logs: `provider_page` requests an hour against `provider_public` an hour. Once 0101 is applied, `provider_team` and `provider_reviews` from user agent `node` should almost stop.

### What the deploy did (read 27 December)

PR 218 and migration 0101 went live on 24 December at 08:41 UTC. Supabase edge logs, requests from our server:

| Window (UTC) | `provider_page` | `provider_public` / `_team` / `_reviews` | Refused (429) |
|---|---|---|---|
| 18 Dec, 02:00–16:00 (before) | none | 4,703 / 4,650 / 2,738 | not counted |
| 24 Dec 12:00 – 25 Dec 02:00 | 1,767 | 4 each | 0 |
| 25 Dec 02:00 – 26 Dec 02:00 | 1,325 | 0 | 0 |
| 26 Dec 02:00 – 27 Dec 02:00 | 5 | 12 / 4 / 23 | 0 |

So since the deploy each profile page has made one request, and none was refused. In Postgres (`pg_stat_statements`, 3,182 calls), one `provider_page` call takes 154 ms and reads about 2,100 blocks. The three old calls together took about 189 ms and read about 1,800 blocks. The time saved is mostly the two extra trips through the gateway, at about 770 ms each. The crawl slowed on 25 December and nearly stopped on 26 December. About 3,200 pages were built after the deploy, a quarter of the 12,659 listings.

The crawler of 24–25 December is still not named: Vercel keeps runtime logs one day on this plan, and nobody read them in time. The three lines still kept (26 Dec) are Bingbot (one profile) and Meta's `meta-externalagent` (two, one for a made-up id). Both are welcome. Open question K4.

## If a crawler ignores robots.txt

A Vercel Firewall rule is the next step, and only Carlos sets it: a rate limit on `/providers/*` for requests without `Sec-Fetch-Dest`, per IP (for example 30 a minute, answering 429), leaving verified search-engine bots alone. Not needed for the traffic seen on 24 December, which obeys `Crawl-delay`.
