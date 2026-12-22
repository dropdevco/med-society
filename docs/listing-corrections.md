# Correcting a listing

Our team fixes a wrong specialty, address or map pin at **Admin → Clinic lookup**, without a developer. Every correction says who made it and when, and can be undone.

## How to

1. Find the clinic or doctor, open it, and press **Correct specialties, address or pin**.
2. Change what is wrong:
   - **Specialties:** the first one is the main one.
   - **Pin:** drag it, click the right spot, or paste coordinates or a long Google Maps link. A short link (`maps.app.goo.gl`) has to be opened first.
3. Say why, if it helps the next person, and save. Their page shows it at once; search results can take about half an hour ([why](server-search-plan.md)).

The listing's own history is below the form. With no listing open, the tab shows the latest corrections on any listing.

## What it does not change

| Not here | Why |
|---|---|
| Phone, e-mail | A claim is checked by calling the phone we hold. |
| Name | A licence check belongs to a name ([licence checks](licence-checks.md)). |
| Published or hidden | Reviewing a new listing is a separate step. |

## Rules (migration 0098)

- Admins only (`app_admins`). The table `listing_corrections` is private; the page reads it through `admin_listing_corrections`.
- The page sends the values the admin was looking at. If somebody changed them since, nothing is saved.
- A pin must fall in one of our two areas: the bounds in `shared/region.ts` plus 0.1 degree.
- **Undo** works only while the corrected values still stand, and is a row in the history too.
- An owner's own changes, and changes made by scripts or migrations, are not in this history.

## Checks

```bash
npx tsx scripts/listing-correction-selftest.ts
bash supabase/tests/listing-corrections/run.sh
```
