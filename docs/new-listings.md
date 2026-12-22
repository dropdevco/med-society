# New listings: publish or decline

A clinic or doctor who registers is saved hidden (`status = 'pending'`). Our team decides in
**Admin → New listings** (`/admin?tab=listings`). Migration 0099.

## What the screen shows

- Everything waiting, oldest first (up to 50): who sent it and when, address, phone, e-mail, website, description.
- Listings that may be the same one: same phone number, or a similar name in the same border area.
- Warnings: a pin that is only the middle of the city, no phone, a sender who never confirmed their e-mail.
- **Fix pin or details** opens the same form as [listing corrections](listing-corrections.md), so it can be put right before publishing.
- The latest 20 decisions, with who made them and whether the e-mail went.

## What deciding does

| | Publish | Decline |
|---|---|---|
| Listing | `live` | `hidden`; nothing is deleted |
| Reason | none | required, and the sender reads it |
| E-mail | to the owner's confirmed sign-in address | the same |
| Owner's dashboard | the "not public" notice goes away | "We didn't publish this profile", with the reason |

- A listing with no owner (one we imported), or whose owner never confirmed their address, is decided without an e-mail. The screen says so before you confirm.
- A decision can be turned round: **Publish after all**, or **Take down** with a reason. A decision replaced before its e-mail went is never sent.
- Only listings that are waiting, or were decided here, can be changed this way.
- Publishing does **not** mark a listing Verified. That comes from licence checks.
- Spanish only for a Mexican listing; a US one gets English and Spanish.

## Open: what proof to ask for

A claim needs ID, a licence check and a call to the listing's phone. A new listing needs none of that yet: whoever
publishes it judges from what is on screen. The readiness map holds this as a team decision.

## Where things are

- `supabase/migrations/0099_listing_reviews.sql`: `listing_reviews`, `admin_listing_queue`, `admin_listing_decide`, the e-mail queue.
- `api/claim-notify.ts`: sends the e-mail (`renderListingReview`), at once when the screen asks and again by the daily run.
- `src/components/admin/NewListings.tsx`, `src/lib/listingReviewRules.ts`.
- Checks: `npx tsx scripts/listing-review-selftest.ts`, `npx tsx scripts/claim-notify-selftest.ts`, `bash supabase/tests/listing-reviews/run.sh`.
