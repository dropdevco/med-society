# Patient reviews

Patients write a review of a doctor or clinic on MedSociety, the team checks it, it appears on the profile, and the doctor is told and can reply.

**Merged switched off (20 Dec 2026).** Two flags, both unset in production:

- `VITE_REVIEWS=on` (the page): without it nothing new renders or fetches. No route for `/providers/:id/review` or `/my-reviews`, no menu entry, no reviews bar on the profile, no Dashboard or Admin tab, no call to the review functions or to `api/review-notify`.
- `REVIEWS=on` (the server): without it `api/review-notify.ts` answers every GET and POST with 200 `{ off: true }` before reading any setting, calling the database or sending anything.

Needs migration `0080_visit_outcome.sql`, then `0090_patient_reviews.sql` (numbered 0085 until 20 Dec; main's 0085 is `claims_and_contacts`). Neither is applied by merging. The daily cron is not in `vercel.json` while the feature is off.

## Rules

| Question | Rule |
|---|---|
| Who may write | Any signed-in account with a confirmed e-mail. One review per listing. Not for a listing the account owns (`provider_owners`). At most 5 new reviews per account in 24 hours |
| "Visit confirmed" | Shown when the same account has a question to that listing (`provider_id` or `practitioner_id`) with an `appointment_on` that is today or earlier, unless the team marked that date as a no-show or moved (0080). Computed on read. Never called "Verified" (ADR 0005) |
| When it shows | After an admin approves it. An edit goes back to the queue and leaves the profile until approved again; the form says so |
| What an admin may do | Publish, or not publish with one of the fixed reasons. Never edit the text. A low rating is never a reason |
| Doctor's reply | One per review, by an owner (staff can read and report, not reply), also checked first: a reply can reveal that someone was a patient or why |
| Edited after a reply | The reply stays and is marked "Written before the patient edited this review"; the owner sees a note on the dashboard (no e-mail) |
| Star rating | Our average and count show beside the imported rating. Cards, search order and JSON-LD keep the imported number |
| Name | The writer types a name; the database hands out "Maria G.", or nothing when they chose not to show it |
| Removal | The writer can delete their review at any time. Deleting the account deletes it |
| E-mail text | No e-mail ever carries the review or reply text: e-mail goes through GoHighLevel, where medical details must not go. Stars, listing name and a link only |

Different from `visit_feedback` (issue #90, PR #98): that one is private to the team.

## Screens

1. **Profile.** The reviews section always shows when the feature is on: our average and count when there are any, a **Write a review** button, our reviews merged into the one list (latest first) with "Visit confirmed" and the doctor's reply. With no reviews from any source, a short invitation.
2. **Write a review**, `/providers/:providerId/review`. Signed out: sign in, then back here. Stars, text (20–2,000), month of visit (optional), name, "don't show my name", consent. Says what not to include and that a person checks it. Editing loads the saved review. After sending: what happens next.
3. **My reviews**, `/my-reviews`. Each with its status, the reason when not published, the doctor's reply, edit and delete. In the menu when signed in.
4. **Dashboard → Reviews** (`/dashboard?tab=reviews`), for owners and staff, not managed listings. Published reviews, reply, report, and a link to copy and send to patients.
5. **Admin → Reviews** (`/admin?tab=reviews`). Waiting reviews and replies, reported reviews, recent decisions, failed e-mails. Count on the tab and in Needs attention.

## E-mails

`review_emails` is an outbox filled in the same transaction as the change, as `claim_emails` (0048) is. `api/review-notify.ts` sends it through `api/_ghlMail.ts` (GoHighLevel, like every e-mail the site sends; [email.md](email.md)): POST right after a change by any signed-in user (it only sends what is queued), GET by the daily cron. Nothing runs unless `REVIEWS=on`.

| Kind | To | When |
|---|---|---|
| `team_waiting` | `teamRecipients(env, 'REVIEW_NOTIFY_TO')`: `REVIEW_NOTIFY_TO` if set, else `TEAM_NOTIFY_TO`, else `LEAD_NOTIFY_TO` | A review or reply starts waiting. At most one unsent at a time |
| `writer_published` | Writer | Published |
| `writer_rejected` | Writer | Not published: the reason, and a link to edit it |
| `writer_reply` | Writer | The doctor's reply is published |
| `owner_new_review` | Every owner of the listing | First time the review is published |
| `owner_reply_rejected` | Every owner | Their reply was not published: the reason |
| `review_request` | Patient | The cron, 1 to 14 days after `appointment_on`, once per question, unless they already reviewed the listing or the visit was marked a no-show or moved |

Writer and patient e-mails are in their own language. Owner e-mails are in both, Spanish first unless the listing is in the US. Unclaimed doctors get no e-mail. The GHL token must be valid. A row that went stale before sending (edited, taken down, repeated) is dropped, not mailed.

## Database contract (0090)

All tables: RLS on, no policies, all grants revoked from `public, anon, authenticated`; `grant all` to `service_role`. Every function: `security definer`, `set search_path = ''`, execute revoked from `public, anon, authenticated` and granted only as listed. Re-runnable.

`patient_reviews`: `id`, `provider_id` → providers on delete cascade, `user_id` → auth.users on delete cascade, unique (provider_id, user_id), `rating` 1–5, `body` 20–2000, `author_name` 1–80, `show_name` bool, `visit_month` date null (first of a month), `language` en|es, `status` pending|published|rejected, `reject_reason`, `decided_by`, `decided_at`, `published_at`, `first_published_at`, `reply_body` 2–1500 null, `reply_by`, `reply_status` pending|published|rejected null, `reply_reject_reason`, `reply_at`, `reply_decided_by`, `reply_decided_at`, `created_at`, `updated_at`.
Reasons: `private_info`, `insult`, `not_a_visit`, `advert`, `unreadable`, `other_person`.
`patient_review_reports`: `id`, `review_id` cascade, `user_id` cascade, unique (review_id, user_id), `reason` (`private_info`,`insult`,`not_a_patient`,`advert`,`other`), `note` ≤500 null, `created_at`, `resolved_at`, `resolved_by`.
`review_emails`: `id`, `kind`, `review_id` cascade null, `inquiry_id` → patient_inquiries cascade null, plus the lease/attempts/sent columns of `claim_emails`. Also `user_id` (the owner an owner e-mail is for) and `skipped_at` (went stale, not sent). Exactly one of review_id or inquiry_id. Unique: `owner_new_review` per review and owner; `review_request` per inquiry.
`patient_review_submissions`: one row per new review, kept when the review is deleted, so the daily limit can't be reset.

| Function | Role | Returns |
|---|---|---|
| `patient_reviews_public(p_provider uuid, p_limit int = 20)` | anon, authenticated | rows `id, author_label, rating, body, language, published_at, visit_month, visit_confirmed, reply_body, reply_at, reply_outdated`; published reviews of a live listing, newest first, limit 1–50 |
| `patient_reviews_summary(p_provider uuid)` | anon, authenticated | one row `average numeric(2,1) (null when none), review_count int` |
| `my_review(p_provider uuid)` | authenticated | 0–1 row `id, rating, body, author_name, show_name, visit_month, language, status, reject_reason, updated_at` |
| `submit_patient_review(p_provider uuid, p_rating int, p_body text, p_author_name text, p_show_name bool, p_visit_month date, p_language text)` | authenticated | uuid; inserts or edits, status back to `pending`. An edit keeps the reply but hides it with the review |
| `delete_my_review(p_id uuid)` | authenticated | boolean |
| `my_reviews()` | authenticated | `id, provider_id, provider_name, rating, body, visit_month, status, reject_reason, published_at, updated_at, reply_body, reply_at` (reply only when published) |
| `owner_reviews(p_provider uuid)` | authenticated, `owns_provider` (owners and staff) | `id, author_label, rating, body, language, visit_month, visit_confirmed, published_at, reply_body, reply_status, reply_reject_reason, reply_at, reported bool, reply_outdated bool`; published only |
| `owner_review_reply(p_id uuid, p_body text)` | authenticated, owner | void; null or blank body removes the reply |
| `report_review(p_id uuid, p_reason text, p_note text)` | authenticated | void; published reviews only, repeat overwrites |
| `admin_reviews(p_view text = 'waiting', p_limit int = 200)` | admin | jsonb `{counts:{waiting,replies,reported,failed_emails}, rows:[…]}`; views `waiting`, `replies`, `reported`, `all` |
| `admin_review_decide(p_id uuid, p_decision text, p_reason text, p_seen timestamptz = null)` | admin | void; `publish`, `reject`. `p_seen` is the `updated_at` the admin loaded; if the writer edited since, it raises `changed` |
| `admin_review_reply_decide(p_id uuid, p_decision text, p_reason text, p_seen timestamptz = null)` | admin | void; `p_seen` is the `reply_at` |
| `admin_review_reports_resolve(p_id uuid)` | admin | void; closes the open reports on a review |
| `review_emails_take(p_limit int = 20)`, `review_emails_done(p_id, p_ok, p_message_id, p_error)`, `review_requests_enqueue()` | service_role | as 0048; enqueue returns the count |

Admin rows: `id, provider_id, provider_name, provider_city, author_name, show_name, rating, body, language, visit_month, visit_confirmed, status, reject_reason, created_at, updated_at, published_at, reply_body, reply_status, reply_reject_reason, reply_at, writer_account_created_at, writer_reviews (count), reports:[{reason,note,created_at}]`. Never the writer's e-mail.

Errors the page reads, raised as the exception message: `sign_in`, `confirm_email`, `not_found`, `own_listing`, `too_many`, `bad_rating`, `bad_body`, `bad_name`, `bad_month`, `bad_language`, `bad_reason`, `not_owner`, `admins_only`, `changed`, `bad_decision`, `bad_view`. A listing or review that isn't the caller's gives `not_found`.

## Analytics

Nothing is sent to PostHog from `/providers/:id/review` or `/my-reviews` (only the sign-in bookkeeping, without the address), click capture ignores them, and elsewhere a write-a-review address is cut back to `/review`, so analytics never learns who reviewed which listing. See `src/lib/analyticsPrivacy.ts`; `scripts/analytics-privacy-selftest.ts` checks it. Session replay is off site-wide (PR 127).

## Turning it on

All of these, in this order:

1. **The decisions.** A moderator is named for **Admin → Reviews**, with how often they check (R1 in [open-questions.md](open-questions.md)). The review rules are confirmed (R2: who may write, "Visit confirmed", team approval of every review, e-mail only to claimed doctors, our stars beside the imported rating without changing search order). A lawyer has read the consent text on the write page (R3; `patientReviews.write.consent` in both locale files).
2. **The database, on Carlos's yes, after the AWS move.** Check production's `schema_migrations` first. Apply `0080_visit_outcome.sql`, then `0090_patient_reviews.sql`. Run `bash supabase/tests/patient-reviews/run.sh` before.
3. **E-mail.** Check that the GHL token works (`GHL_PIT_MEDSOCIETY`), and that `TEAM_NOTIFY_TO` (or `REVIEW_NOTIFY_TO`) holds the moderator's address.
4. **The cron.** Add back to `crons` in `vercel.json`: `{ "path": "/api/review-notify?job=drain", "schedule": "45 13 * * *" }`.
5. **The flags.** Set `REVIEWS=on` and `VITE_REVIEWS=on` in Vercel and redeploy.

## Not built

- Symptom search and `/api/v1` don't read these reviews; they still use the imported ones.
- No translation of our own reviews; each shows in the language it was written in.
- No photos in reviews.
- No e-mail to the doctor when a patient edits a review that was already published.
