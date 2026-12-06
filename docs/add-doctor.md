# Adding a doctor and sending them their profile: medsociety.one/add-doctor

For doctors we are reaching out to who have no listing to claim. We have their
Doctoralia link, e-mail, name and specialty. We make sure the listing exists,
check that it is right, and send the doctor the link to it. **Admins only**
(`public.app_admins`).

## The three steps

1. **Is the doctor listed?** Type the name, paste the Doctoralia link and the
   doctor's e-mail. A link match comes first: the link is compared with our own
   import records (`doctoralia_doctors.slug`), including hidden listings. A
   short share link (`doctoralia.com.mx/z/…`) cannot be matched that way, so
   paste the full profile address when you can.
   - **Listed:** press *This is the doctor* and go to step 3.
   - **Not listed:** press *Create their profile*.
2. **Create the profile.** Name, specialty, city and e-mail are needed; address,
   phone, website, Doctoralia link, languages and private notes help. **The
   profile is live at once**, so the doctor has a page to open.
3. **Check, then send.**
   - Open the profile and the doctor's Doctoralia page side by side. *Fix
     details* edits the listing (not once the doctor has claimed it).
   - Tick *the information is right*, then **E-mail the doctor their link**, or
     send it yourself (your e-mail, WhatsApp, copy) and press *I sent it
     myself*. Nothing goes to the doctor before an admin does one of these.

**/admin → Added doctors** lists everyone: *To check*, *Waiting to send* (the
automatic e-mail has not gone; the reason is shown), *Sent*, *Hidden*. Opening
a row gives the same step 3. *This profile shouldn't be up* hides a listing made
here (reason kept); *Put it back live* reverses it.

## What the doctor gets

One e-mail, Spanish first for Mexico and English first for the US: the profile
link, the claim link (`/claim/:id`, with the usual ID check, see
[claim-verification.md](claim-verification.md)), and "reply and we will fix it
or take it down". Subject: *Su perfil en MedSociety · Your MedSociety profile*.

## Rules

| Rule | Where it is enforced |
|---|---|
| Only admins can look up, create, edit, hide or send | every `admin_doctor_*` RPC checks `is_app_admin()` |
| A new doctor needs a name, a specialty, a city and an e-mail | `admin_doctor_submit` |
| The same Doctoralia link, or the same name in that city, stops and asks: same doctor, or create anyway | `admin_doctor_submit` returns `duplicate` |
| Nobody becomes the listing's owner | no `provider_owners` row is inserted |
| A claimed listing is edited only by its owner | `admin_doctor_request_update` |
| Only live listings are ever e-mailed; the same address not twice in 10 minutes | `admin_doctor_request_send`, `doctor_request_emails_take` |
| **Nothing is read from Doctoralia.** The link is matched against our own records and opened by hand | [ADR 0002](adr/0002-source-access-policy.md): no recorded permission |
| The request tables are readable only through the RPCs | RLS on, `revoke all` from anon and authenticated |
| Listings made here have `source = 'outreach'` | `admin_doctor_submit` |

The e-mail typed in step 2 is saved on the listing as its contact e-mail, so it
is shown wherever that listing's contact details are.

The address is geocoded in the browser (same Maps key and approach as the
`/borderhealth` listing form). Without an address, or if geocoding fails, the
pin goes on the city centre. `providers.region` follows from the pin. Editing
the city or address later does not move the pin.

## State

- Migration `0068_admin_add_doctor.sql` **applied to production 4 Dec 2026**,
  after a rolled-back rehearsal there (create, repeat, duplicate, existing
  listing, edit, queue, sent, failed, sent by hand, hide, put back, and refusals
  for non-admins and anon).
- Migration `0069_doctor_lookup_speed.sql` applied the same day: the first real
  lookup timed out on a cold database. Candidates now come from indexes
  (rehearsed on production: 71 ms on average over 25 names, 277 ms at worst).
- E-mails go through `api/claim-notify.ts`: same drain, daily cron and env as
  claim e-mails (`GHL_PIT_MEDSOCIETY`, `SUPABASE_SERVICE_ROLE_KEY`,
  `CRON_SECRET`).
- If GHL rejects the token, step 3 says so; send the link yourself from the same
  screen. Queued e-mails are retried up to five times.
- No real e-mail has been sent through this path yet.

## Who is an admin

Giving someone access means adding them to `app_admins`, which also opens the
rest of /admin: claim documents, billing, analytics, feedback. There is no
narrower "add doctors only" role.

## Files

| File | What |
|---|---|
| `supabase/migrations/0068_admin_add_doctor.sql` | tables, RPCs, outbox |
| `supabase/migrations/0069_doctor_lookup_speed.sql` | faster lookup, short Doctoralia links |
| `src/pages/AddDoctorPage.tsx`, `addDoctor.css` | the page |
| `src/components/admin/DoctorCheck.tsx` | check, fix, send, hide |
| `src/components/admin/DoctorRequestsPanel.tsx` | the admin tab |
| `src/lib/addDoctorRules.ts` | what is missing, the payload, the message (no Supabase, self-tested) |
| `src/lib/addDoctor.ts` | the RPC calls and geocoding |
| `api/claim-notify.ts` | `renderDoctorEmail`, `drainDoctorRequests` |
| `scripts/add-doctor-selftest.ts` | `npm run add-doctor:selftest` |
| `scripts/claim-notify-selftest.ts` | the e-mails |
| `docs/add-doctor-claude.md` | adding a doctor by telling Claude (keys, connector, limits) |

## Tell Claude instead of filling in the form

Built on top of the same functions: an admin makes a key on **/admin → Added doctors → Claude connection**
and adds it to Claude as a custom connector, then tells Claude about a doctor. See
[add-doctor-claude.md](add-doctor-claude.md). It never sends the e-mail; step 3 stays on this page.
