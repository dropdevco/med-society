# Security headers and the CSP

The headers live in `vercel.json` under the `/(.*)` source. Vercel adds none of
these by default, so everything here is ours to maintain.

The Content-Security-Policy is **enforcing**, not report-only. That means a
missing origin does not warn — it blocks, and the feature simply stops working
for every visitor. Read this before changing it.

## Two things that will break the site

**1. The inline-script hash is load-bearing.**

`index.html` has one inline script: the theme bootstrap (reads `localStorage`
and sets `data-theme` before paint, so there is no flash of the wrong theme).
(There was a second, the Microsoft Clarity loader; it was removed with
Contentsquare on 7 Dec 2026, see "No screen recording" below.) It is allowed by SHA-256 hash rather than
`'unsafe-inline'`, which is what keeps `script-src` meaningful.

A hash covers the script body **byte for byte**. Editing the script — even
reindenting it — invalidates the hash and the script stops executing: the theme
flashes. Nothing in the build warns about this.

After touching the inline script (or adding another), rebuild and recompute:

```bash
node -e '
const {createHash}=require("crypto"), fs=require("fs");
const html=fs.readFileSync("dist/index.html","utf8");
const re=/<script(?![^>]*\bsrc=)(?![^>]*application\/ld\+json)[^>]*>([\s\S]*?)<\/script>/gi;
for(const m of html.matchAll(re))
  console.log("sha256-"+createHash("sha256").update(m[1],"utf8").digest("base64"));
'
```

Then paste both into `script-src`. Generating them in a `prebuild` step would
remove this footgun and is worth doing the next time this file is touched.

**2. A new third-party origin needs a directive entry.**

Adding any script, font, image host, embed or API endpoint means adding its
origin to the right directive. The failure is silent in the sense that the page
still renders — only the new thing is missing — so it is easy to ship.

To check a change before deploying, serve the real build with the real headers
and watch the console:

```bash
npm run build
# scripts/csp-preview.mjs serves dist/ with the headers from vercel.json
```

Testing this way caught a breakage that would otherwise have reached
production: the contact form's `form_embed.js` (the GHL embed loads a script,
not just an iframe).

## What the policy allows, and why

| Directive | Why these origins |
|---|---|
| `script-src` | One inline hash (the theme bootstrap); Google Maps; `links.mylayerone.com` for the GHL contact-form embed |
| `style-src` | Keeps `'unsafe-inline'` — Google Maps injects `<style>` blocks. A known accepted gap, not an oversight |
| `img-src` | Google (maps tiles, place photos via `lh3`), the two S3 buckets, Supabase storage; `data:` and `blob:` for generated images |
| `connect-src` | Supabase over HTTPS and WSS; Maps; the messaging API at `https://messaging-api.medsociety.one` (its own address on AWS, ADR 0023; change both if the address changes). PostHog needs **no** entry — `api_host` is `/ingest` in production, which is same-origin through the rewrites in `vercel.json` |
| `frame-src` | The GHL form, YouTube, Google |
| `frame-ancestors 'none'` | Nothing should embed this site. Paired with `X-Frame-Options: DENY` for older clients |

`Permissions-Policy` denies the device APIs we do not use but **allows
`geolocation=(self)`** — `MapView.tsx` calls `getCurrentPosition` for "near me"
search, and the usual deny-everything baseline would break it.

`X-DNS-Prefetch-Control: off` is deliberately **not** set, even though OWASP
recommends it: `index.html` has intentional `dns-prefetch` hints for S3,
Supabase and Google Fonts, and disabling prefetch would undo that.

## No screen recording

Contentsquare and Microsoft Clarity were removed on 7 Dec 2026: both record what
is on screen, and the site now shows patient–clinic conversations and patient
summaries ([ADR 0017](adr/0017-messaging-own-database.md)). The policy no longer
allows either origin, so adding one back means changing `index.html` **and**
`vercel.json`, which is the point: it should be a deliberate decision.

PostHog stays, with session recording off, and sends nothing from the messaging
pages (`src/lib/analyticsPrivacy.ts`). `npx tsx scripts/analytics-privacy-selftest.ts`
fails if a recorder is back in the page or the policy, or if that guard is unwired.

## Not yet exercised under enforcement

The policy was tested against the home page, `/contact`, `/pricing` and two
provider profiles. These were **not** tested and could hold violations that now
fail closed rather than merely reporting:

- the admin dashboard
- the forums
- the borderhealth onboarding flow
- a live billing checkout against GHL payment links

Worth walking each one with the console open. Adding a `report-uri` pointing at
an `/api/*` route would make any remaining breakage visible instead of silent,
and is the obvious next step — enforcing without reporting means we learn about
gaps from users rather than from telemetry.

## Related

`docs/privacy-policy-analytics-brief.md` covers what the policy needs to say
about analytics. It describes **PostHog only**, which is now accurate:
Microsoft Clarity and Contentsquare, which both did session recording, were
removed on 7 Dec 2026.
