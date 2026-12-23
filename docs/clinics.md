# Clinics, their teams and their doctors

How a clinic brings its people and its doctors onto MedSociety, end to end. The decision record is [ADR 0013](adr/0013-clinic-listings.md). The database is `supabase/migrations/0020b_clinic_teams.sql` (production since 10 Oct 2026) plus `0049_clinic_listings.sql`, `0078_clinic_link_owner_only.sql`, `0095_doctor_takes_back_control.sql` and `0097_unreviewed_listings.sql`.

## The pieces

| What | Where |
|---|---|
| Who runs a listing (owner, or staff = front desk) | `provider_owners.role` |
| Which doctors practise at a clinic | `clinic_practitioners` (`status` active/pending, `managed`) |
| E-mail invitations (token shown once, stored hashed) | `provider_invites` |
| Doctors a source says work at a clinic | `clinic_practitioner_suggestions` (team-only) |
| Clinic or doctor | `providers.kind` (`'clinic'`, `'stay'`, or null for one doctor) |
| Public roster | `provider_team(id)` RPC, anon |

## Dashboard, Team tab (`ClinicTeamPanel`)

- **People.** Invite by e-mail as staff, or as owner (owners only). Change roles, remove people, leave. Every invite comes back as a link with Copy and WhatsApp buttons, even when the e-mail could not be sent.
- **Doctors.**
  - Search the directory first (`bh_match_providers`), then "Add". If the doctor already runs their listing, the link waits for them (pending); otherwise it shows at once.
  - Linking never gives the clinic editing rights.
  - "Create profile" makes a new listing at the clinic's address. The clinic can edit it (`managed`), and it gets a `doctors` row.
  - "Invite the doctor" sends a claim invite; see below.
  - When a doctor becomes the first owner of their listing (any approved claim), every clinic stops editing it (`managed` goes off, a trigger in 0095). The clinic still lists them. The doctor can let a clinic edit again. A clinic that still has the form open is told nothing was saved.
- **Suggestions.** "Doctors we think work here" come from Doctoralia doctor pages that name the clinic exactly. Each one has Add or Not here.
- **Clinics where you practise** (on a doctor's own listing): accept or decline a clinic, let it edit the profile, or leave. Accepting and letting a clinic edit take an owner of the doctor's listing (0078); staff can decline or untick, and the screens show staff who can. A clinic edits only one doctor's own listing, never another clinic's, and only once it is live. Letting a clinic edit also makes its team answer the listing's patient messages.
- **Rules that decide who reads patients** (0078; every doctor at a clinic reads every patient there, ADR 0022): adding a listing you run yourself as one of the clinic's doctors takes an owner of the clinic; removing someone from the team also removes, as a doctor, a listing only they own, and cancels the team invitations they sent; only an owner sets whether a listing is a clinic or one doctor. The messaging API counts a clinic link only while both listings are live.

A doctor with a pending clinic link also sees a banner with Accept / Decline on their Overview. They get an e-mail too, if GHL is configured.

The **Profile** tab starts with "This listing is: a clinic / one doctor" (`set_listing_kind`).

The same form edits opening hours, insurers and the description, columns owners could already write:

- **Hours** (`HoursEditor`, rules in `src/utils/openingHours.ts`): one or two shifts a day, stored in `providers.hours` as `{"mon": [["09:00","14:00"]], "sun": []}`. An empty list is closed; a missing day was never stated. The contact card shows them (`OpeningHours`). Shifts past midnight are not supported.
- **Insurers** (`InsurancePicker`, names in `src/utils/insurerNames.ts`): saved in the directory's own spelling ("AXA" becomes "AXA Seguros"), because the insurance filter matches names exactly. Others are kept as typed.
- **About the practice** (`providers.description`): shown on the public profile under the badges (`AboutText`, tidied by `src/utils/aboutText.ts`), as plain text in the language it was written in. Past 560 characters or six lines it is folded behind "Read more".
- Hours and insurers are each sent only when they changed, and `scripts/doctoralia/backfill-extras.ts` skips owned listings, so an import never replaces a clinic's own list.

## A hospital with many doctors

The Team tab adds doctors one at a time, up to 100. A hospital sends us its list and an admin loads it in **Admin → Hospital lists**, up to 400: see [hospital-lists.md](hospital-lists.md).

## A listing we have not published

Whoever submits a new listing owns it at once, so until our team publishes it (`status` `live`) it gives nobody a voice (0097):

- **No invitations** in its name, and no doctors added to it (`clinic_not_live`). A clinic we hide later: its open invitations read as withdrawn until it is published again.
- **No forum as a doctor**: `is_clinician()` and `speaks_as_provider()` count live listings only, so its owner neither reads the doctors' forum, nor answers patients, nor gets its e-mails.
- **Still theirs to fill in.** The dashboard says the profile isn't public and shows no invite or add-doctor form.

## Invitations

`/invite/:token` (`InvitePage`) shows what the invite is for, then asks you to sign up or sign in with the invited address.

- **A team invite** adds a `provider_owners` row when accepted.
- **A doctor's claim invite** opens an incomplete claim instead, with "invited by clinic X" in its history, and sends the doctor to `/claim/:id`. From there it is an ordinary claim: ID, cédula or NPI, and a person approves it in `/admin?tab=claims`.

E-mail: `api/team-invite.ts` sends through GHL, the same direct send as `api/claim-notify.ts`. It needs `GHL_PIT_MEDSOCIETY`, plus `SUPABASE_SERVICE_ROLE_KEY` for link notices, and optionally `TEAM_EMAIL_FROM`.

## Public pages

`ProviderView` switches on `kind`.

**A clinic** (`ClinicView`) shows, in order:
1. Header: "N doctors · M specialties".
2. "What we treat": specialty chips, which filter the doctors list.
3. "Our doctors": cards linking to each doctor's own page, in one grid (a heading per specialty once there are more than 12).
4. The message form, with an optional doctor choice saved as `patient_inquiries.practitioner_id`.
5. "Treatments our doctors offer".
6. Photos, insurance and reviews.

**A doctor** gets their usual page, plus a "Practises at" card in the sidebar.

Crawlers and agents get the same split from `api/agent.ts`:
- JSON-LD: `MedicalClinic` with `member` for a clinic, `memberOf` for a doctor.
- A "Doctors at this clinic" section.
- `doctors` / `practises_at` in `/api/v1/providers/{id}`.

## Two people editing one profile

A doctor and the front desk, or two receptionists, can have the Profile tab open at once. Every save is a compare-and-set on `providers.updated_at` (`src/utils/staleSave.ts`, used by `ClinicProfileForm`): the update only applies if the listing still has the version the form was read at. Before this, the second save silently undid the first.

- **Someone saved fields this form edits** (name, contact, website, address, description, languages, services and prices, insurers, hours, social links): nothing is saved, and a notice says so, with the time of their save and the fields both people changed. The typed changes stay in the boxes. "Load the latest and keep my changes" takes their version and puts the person's changes back on top (social links merge one network at a time); they then press Save. "Load the latest, drop my changes" asks first (`confirmDialog`).
- **Someone changed only things this form does not edit** (the profile picture, the listing kind): the form takes the new version and saves, without asking.
- **The listing is no longer theirs** (a doctor claimed it): the existing "no longer edit this profile" message.
- **Photo order:** each photo moves only if it is still where this copy showed it (`.eq('sort', from)`); otherwise the gallery is read again and the notice says someone else changed the photos.

Every dashboard write to a listing sets `updated_at` (the form, the social links, the profile picture, `set_listing_kind`), and so does Admin → Correct a listing (0098). No database change. Not covered: the profile picture itself (last one wins; it is one picture) and the Website tab (`update_my_site`).

## Tests

```bash
bash supabase/tests/clinic-teams/run.sh   # 0020b, 0049, 0078, 0095, 0096 in a throwaway Postgres: roles, links, invites, roster, backfill, who may edit, hospital lists
npx tsx scripts/agent-selftest.ts         # includes clinic JSON-LD, server and client
npx tsx scripts/stale-save-selftest.ts    # two people editing one profile: the second save from an old copy is refused, merge rules
```
