# Supabase: what is patient-linked

Audit of 12 December 2026. Question: is there anything in Supabase (and the Vercel functions that write to it) that is health information or tied to a patient's care, now that messages and summaries live in their own database ([ADR 0017](adr/0017-messaging-own-database.md))? The answer decides whether anything else should move to AWS, or whether the split stays as it is.

**This is an engineering read, not legal advice.** Whether any of this counts as protected health information depends on who MedSociety is to the clinics and which laws apply (see M13 in [open-questions.md](open-questions.md)).

## How it was done

Read every migration in `supabase/migrations/` (0001 to 0070), the API functions that write to them (`api/inquiry.ts`, `api/forum-notify.ts`, `api/lead-notify.ts`, `api/booking-record.ts`, `api/borderhealth-lead.ts`), the search and analytics rules (`src/utils/searchTerms.ts`, `src/components/borderhealth/track.ts`), and every use of Supabase Storage in `src/`.

**Not done:** production was not queried. Migrations are applied by hand, so the live schema may differ. The survey table `bh_responses` is created outside this repository (`borderhealth-survey/schema.sql` is not here), so its columns are unchecked.

## Result in one line

Most of Supabase is directory, billing and source data with no patient in it. Three areas hold patient-linked information: the old inquiry table, My trips, and the patients' public forum. One more holds doctors' identity documents.

## Patient-linked

| Area | What it holds | Who can read it | Risk | What to do |
|---|---|---|---|---|
| **`patient_inquiries`** (0009, 0026, 0065) | Patient's name, e-mail or phone, free-text question of up to 2,000 characters, which clinic, the signed-in account, and the appointment date, time and note the team fills in. | Service role only (no policies). Admins read a list with patient name, clinic and appointment (not the text) through `admin_trip_requests()`. | **High.** It is the same kind of content messaging was built to hold, today in the shared database. `api/inquiry.ts` also e-mails the full text to the team through Resend. | Messaging replaces it when `VITE_MESSAGING=on`. Decide what happens to rows already written (see M19), and stop the Resend e-mail of message text at the same time. |
| **My trips** (0062 to 0066): `trips`, `trip_items`, `trip_members`, `trip_proposals` | A trip's city and dates, and items such as a doctor's visit (the listing, the day, the confirmation), with free-text notes of up to 1,000 characters. A requested visit points at an inquiry. Proposals made by the assistant carry a summary and a list of changes. | Owner only, through row-level rules. Sharing is by a token or an invited member. | **Medium.** A named person, a doctor and a date is a statement about care, and the notes can hold anything the person types. | Keep in Supabase for now. Name it in the privacy notice; keep clinical detail out of the notes (a hint under the field); decide what a requested visit points to once inquiries stop (see M19). |
| **Patients' forum** (0015, 0017): `forum_threads`, `forum_replies` | Public "Ask a Doctor" questions and answers (title and body of up to 5,000 characters), with the author's account id and the name they chose. | Anyone, by design. | **Medium.** The patient chose to post, but the text is public and the row is tied to an account and an e-mail. People write symptoms. | Keep. The post form should say plainly that it is public. Check that deleting an account removes the posts (the foreign key cascades, so it should). |
| **`travel_bookings`** (0061) | The e-mail, supplier booking numbers and the ticket details (names on the booking, flights, hotel), a token to manage the booking. No birth dates, passports, phones or cards. | Service role, and the owner through `my_travel_bookings()`. | **Low** alone; it becomes care-linked when placed in a trip next to a visit. | Keep. |
| **`site_feedback`** (0030) | Free text of up to 2,000 characters, optional e-mail, account id, the page (no query strings, on purpose). | Service role and admins. | **Low.** Reports can mention health incidentally. | Keep. A line under the feedback box: do not include health details. |
| **`auth.users`** | Patient e-mails and sign-in. | Supabase. | Identity, not health. | Stays: messaging only stores the account id. |

## Not health, but sensitive

| Area | What it holds | Note |
|---|---|---|
| **`claim_documents`** and the `claim-documents` bucket (0047) | Doctors' government ID, cédula, licence, business proof. | Not patient data. Stored privately, opened with a 5-minute signed link. Retention is undecided (see the comms decisions). This is the one thing worth moving to S3 later, with the retention rule. |

## Checked and fine

- **Search and analytics.** Search text never leaves the device: it is matched to a fixed list of services, and only the matching ids are counted (`searchTerms.ts`). The list excludes diagnoses, symptoms, reproductive, sexual and mental health. `market_demand_daily` and `provider_stats_daily` are aggregates.
- **The Border Health form tracking** (`track.ts`, `form_events`): by its own rule it sends no answers or contact details; it holds a browser id, a hashed IP, region and city, and what step was reached.
- **The profile message box's funnel** (`src/lib/inquiryFunnel.ts`, `form_events` under `/inquiry`): opened, started typing, sent to sign up, sent, failed. No text, no length, no clinic, no account, no browser id: only a random id for that one question (kept with its draft), the language, and the region, city and daily IP hash the endpoint adds to every event.
- **PostHog from the inquiry function:** one event with the account id and the clinic id, no text. That pair still says who contacted which clinic. It goes away with the legacy inquiry path.
- **Forum e-mails** carry the question's title and the first 600 characters of its body, but go to doctors (prompts) or the author (answers); the forum is public already.
- **Reviews** (`provider_reviews`, `review_embeddings`): public Google reviews, not tied to an account here.
- **Clinic photos bucket:** public by design.
- **Providers, doctors, badges, sources, hotels, billing, subscriptions, leads from clinics:** no patient in them.

## To check

1. **`bh_responses` columns.** The survey pushes a "health coverage" answer to GHL. If the table also keeps it next to a name or e-mail, that is health-adjacent and belongs in this list.
2. **The live schema.** Compare production's tables and columns to the migrations, in particular anything added by hand.
3. **`patient_inquiries` row count and age.** Needed to decide M19.

## What this means for "move everything to AWS"

Nothing here changes the earlier answer. The one table that is plainly the same kind of data as messaging is `patient_inquiries`, and messaging already replaces it. My trips is the real grey area, and it is a product and privacy-notice question, not a reason to rebuild the data layer. The reasons to revisit a full move still stand: a customer or auditor asking for a single boundary, patient-linked data growing in Supabase, or the record system needing shared sign-in.
