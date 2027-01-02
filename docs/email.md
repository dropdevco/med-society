# E-mail

Every e-mail the site sends goes through **GoHighLevel (GHL)**, with one shared helper, `api/_ghlMail.ts`. Resend is not used. Two are the exception: Supabase Auth sends the sign-up confirmation and the password reset itself, so their one-time links never pass through GoHighLevel. Their wording lives in the Supabase dashboard (Authentication → Email Templates); the reset one is kept in [`supabase/templates/reset-password.html`](../supabase/templates/reset-password.html), subject "Elige una contraseña nueva · Choose a new password (MedSociety)". "Forgot your password?" is on /login and lands on `/reset-password`, which has to be on Supabase's redirect list (without it the link lands on the home page and the app moves the person on).

## Settings (Vercel and `.env.local`)

| Setting | What it does |
|---|---|
| `GHL_PIT_MEDSOCIETY` | The GHL private-integration token. Scopes: `contacts.write`, `conversations/message.write`. GHL answers 401 when it is wrong or revoked, and then nothing sends. |
| `GHL_LOCATION_MEDSOCIETY` | The GHL location. Defaults to the MedSociety one. |
| `TEAM_NOTIFY_TO` | Where every team alert goes (comma-separated for several). Currently `hello@medsociety.one`. |
| `EMAIL_FROM` | Optional sender, `MedSociety <address>`. Unset: GHL's default sender (`hello@medsociety.one`). |
| `CLAIM_NOTIFY_TO`, `REVIEW_ALERT_TO`, `FEEDBACK_NOTIFY_TO`, `REVIEW_NOTIFY_TO` (patient reviews; `REVIEW_ALERT_TO` is the AI claim-match report), `LEAD_NOTIFY_TO`, `CLAIM_EMAIL_FROM`, `PATIENT_EMAIL_FROM` | Optional overrides for one job. Not needed. |

A change in Vercel only reaches new deployments: redeploy after changing one.

## What sends what

| E-mail | To | Code | Runs when |
|---|---|---|---|
| Claim received, more info needed, approved, rejected | Doctor | `api/claim-notify.ts` | Queue `claim_emails` (0048): drained by a ping after a claim and a daily cron (14:30 UTC) |
| New claim | Team | `api/claim-notify.ts` | Same queue |
| The rules approved a claim, or left it to a person (with the reasons) | Team | `api/claim-notify.ts` | Same queue, only with `CLAIM_AUTO_APPROVE=on` (migration 0081, ADR 0024) |
| Uncertain AI matches near the 80 bar | Team | `api/claim-notify.ts?job=review` | Daily cron, 16:00 UTC; nothing to report, nothing sent |
| Doctor's profile link (`/add-doctor`) | Doctor | `api/claim-notify.ts` | Queue `doctor_request_emails` (0068), same drain |
| New listing request (pricing form) | Team | `api/lead-notify.ts` | Drains `leads` (0083): browser ping after the form, plus a daily cron at 14:45 UTC |
| Patient question: alert | Team | `api/inquiry.ts` | At once, when a patient sends it |
| Patient question: receipt | Patient | `api/inquiry.ts` | At once. The answer to the browser says how both went: `team_alert` and `receipt`, each `sent`, `not_configured` or `failed` (the patient sees "sent" either way) |
| Unanswered patient questions | Team | `api/stats.ts?job=reports` | Daily cron, 15:00 UTC; questions up to 30 days old |
| Appointment details (and the reminder) | Patient | `api/appointment-notify.ts` | An admin presses the button. With `VITE_VISIT_FEEDBACK=on` both end with the question's "How did your visit go?" link (not for a question sent without an account) |
| Appointment confirmed, booked on the site | Patient | `messaging/api/src/confirmation.ts` | The clinic confirms it. Place, time, doctor and confirmation number, never what it is for; only to a patient who agreed to the notice of 31 Dec 2026, else the short alert ([messaging alerts](../messaging/api/README.md#alerts)) |
| Clinic team invite; clinic wants to list a doctor | Invitee, doctor | `api/team-invite.ts` | A clinic owner invites |
| Profile reports (monthly, weekly for Featured) | Doctor | `api/stats.ts` | Cron: 1st of the month and Mondays |
| Forum: team prompt, daily digest | Doctors | `api/forum-notify.ts` | Prompt: when posted; digest: daily cron 15:00 UTC |
| Forum: a doctor answered | Patient | `api/forum-notify.ts` | When the doctor answers |
| Site, database, e-mail path or our functions failing; recovered | Team | `api/health.ts?job=watch` | Cron every 5 minutes; one e-mail per outage and one when it is back ([health-alerts.md](health-alerts.md)) |
| Confirmed bug report | Team | `api/feedback.ts` | A report that passes the evidence checks |
| Plan started, cancelled, lapsed, payment not matched, sync failing | Team | `api/billing.ts` | Webhooks and the billing cron |
| Booking confirmation | Traveller | `api/booking-record.ts` | Only with `BOOKING_EMAIL=on` (sandbox bookings today) |
| Website set-up | Doctor | GHL workflow on the tag `site-brief-invite` (added by `api/billing.ts`) | A Featured payment. The workflow lives in GHL, not here |

### Added with the premium layout

| E-mail | To | Trigger | Code |
|---|---|---|---|
| The clinic answered | the patient | Admin → Inquiries (admins only): asked right after "Clinic replied" or "Update reply" is saved, only when the answer is new or its words changed ("Send e-mail" / "Not now"); or later with "E-mail the patient the answer" on a row with a saved answer. Never sent without an admin confirming | `api/inquiry-answer.ts`, asked by `offerAnswerEmail` in `src/utils/inquiryQueue.ts` |
| How did your visit go? (the feedback form's link) | the patient | Admin → Inquiries → "E-mail the feedback link" (admins only; from the appointment day on the clinic's clock, never when the saved date is marked no-show or rescheduled; a mark left from an earlier date does not block it; never for a question with no account on it, since the form opens only for that account). **Off** unless `VITE_VISIT_FEEDBACK=on`, which the function reads too; no clinic in the subject, never the patient's question | `api/visit-feedback-ask.ts` |
| A patient wrote to you | the doctor who manages the listing (approved claim) | a patient sends a question; no medical content | `notifyDoctor` in `api/inquiry.ts` |
| Plan activated / cancelled / refunded / failed | the payer | the same events that alert the team | `announce` in `api/billing.ts` |
| Every claim waiting for a person (until migration 0081 is applied, only those over 2 days); queued e-mails gave up | the team | daily 16:15 UTC cron `claim-notify?job=waiting` | `watchAlert` in `api/claim-notify.ts` |
| Welcome to MedSociety | a doctor whose claim is approved | automatic on claim approval, **in place of** the plain approval e-mail, only when `WELCOME_EMAIL=on` (off until its look is approved) | `renderWelcome` in `api/_lifecycle.ts` |
| Listing request received | whoever asked for a listing | **built, not wired** | `renderListingRequestReceived` |
| Patient reviews: waiting for a decision (team); published, not published, replied (writer); new review, reply not published (owners); review request after a visit (patient) | team, writer, listing owners, patient | queue `review_emails` (0090) drained after each change and by a daily cron. **Off** until `REVIEWS=on` (the cron is added back to `vercel.json` then); no review or reply text in any e-mail | `api/review-notify.ts`, [patient-reviews.md](patient-reviews.md) |

Every e-mail is made by `api/_mail.ts` (wordmark, a greeting with the person's name, one button, a footer that says why they got it). Words for the lifecycle e-mails are in `api/_lifecycle.ts`. `npx tsx scripts/email-preview.ts <folder>` writes all of them as .html files to look at; it sends nothing. If GHL itself rejects the token the team cannot be told by e-mail; the cron answers 503 `ghl_token_rejected` and Vercel's logs say so.

## Rules the code follows

- **Rate limit.** GHL accepts about ten messages a minute to one contact (HTTP 429), and every team alert goes to the same contact. The queues (`claim_emails`, `doctor_request_emails`, `leads`) stop the batch on a 429 and give the try back (`*_release`, migration 0083), so a burst is sent by the next run instead of being parked. The alerts that are not queued (a bug report, a payment alert) are logged when they fail.
- **A rejected token costs nothing.** Before a queue takes anything, `ghlTokenRejected` asks GHL whether the token is accepted. On a 401 the queue is left alone: each failed send would otherwise use up one of the row's five tries.
- **No address, no loss.** With no team address set, queued team e-mails are not marked as failed; they wait.
- **Reports are not lost.** A profile report whose e-mails all failed gives its period back, so running the job again the same day sends it, and the team is told.
- **No reply-to.** GHL cannot set one, so the address to answer is written in the body of team alerts.
- **No medical content in e-mail.** The patient's question is read in Admin → Inquiries, never copied into an e-mail (team decision of 14 December).

## Checks

```bash
npx tsx scripts/email-selftest.ts      # GHL only, one team address, rate limit, retries, no Resend left
npx tsx scripts/inquiry-selftest.ts
npx tsx scripts/stats-selftest.ts
npx tsx scripts/feedback-selftest.ts
npx tsx scripts/billing-selftest.ts
npx tsx scripts/claim-notify-selftest.ts
npx tsx scripts/email-preview.ts email-preview   # writes every e-mail as .html; sends nothing
```

None of them uses the network. To see a real e-mail arrive, run a handler with the local token and a recipient you own; never POST a valid body to production, it stores a real message and e-mails the team.
