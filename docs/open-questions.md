# Open questions

Decisions and checks that are waiting on someone.

Questions are answered on the private Open Questions page; this file mirrors it. Answered ones move to [Settled](#settled) with the date. Some follow-ups for leadership are in a separate private doc (the leadership follow-ups doc).

When work raises a new question that isn't answered right away, it's added here in the same format.

This repository is public: no keys, personal data or security details here.

Last updated 30 December 2026.

## Patient reviews

Merged switched off on 20 Dec (PR 158): `VITE_REVIEWS` and `REVIEWS` unset, migrations 0080 and 0090 not applied, no cron. The full list for turning it on is in [patient-reviews.md](patient-reviews.md#turning-it-on).

### R1 · Who checks reviews
Who reads **Admin → Reviews**, and how often? Nothing shows on a profile until someone approves it ([patient-reviews.md](patient-reviews.md)).
*Why it matters:* patients are told a person will read their review. *Since 15 Dec.*

**Answer:** 

### R2 · The review rules
Are these right? Anyone with a confirmed e-mail may review, with "Visit confirmed" when we recorded the appointment; the team approves every review before it shows; only claimed doctors get e-mail; our stars show beside the imported rating and don't change search order.
*Why it matters:* they were chosen as defaults, not confirmed. *Since 15 Dec.*

**Answer:** 

### R3 · The consent text on the write page
Has a lawyer read the box a patient ticks before sending a review ("I wrote this review myself, about my own visit...", `patientReviews.write.consent` in both languages)? A published review says the writer was a patient of that listing.
*Why it matters:* it is the patient's only agreement to publishing health-related information about themselves. *Since 20 Dec.*

**Answer:** 

## Hotel and flight booking

### B1 · Hotel margin
What percentage do we add on top of LiteAPI's net room price? We decide it; the traveller pays that price and we keep the difference. 15% is a placeholder (`NUITEE_MARGIN_PERCENT`); many sites use 10-20%; prices never go below LiteAPI's suggested selling price, but above Booking.com's price people book there instead.
*Why it matters:* it is our revenue per booking; with no margin most sandbox offers were under the public selling price. *Since 28 Nov.*

**Answer:** 

### B2 · Flight margin
What do we add per flight, as a percentage or a flat amount? Unset means 0 (`NUITEE_FLIGHT_MARGIN_PERCENT`), so we earn nothing today. Flight margins are usually small (a few dollars or 1-5%).
*Why it matters:* the same as B1. *Since 29 Nov.*

**Answer:** 

### B6 · Affiliate sign-ups
When do we apply, and who does it? CJ (Commission Junction) is the affiliate network Booking.com uses; Travelpayouts does the same for flights. Steps are in [booking-affiliate.md](booking-affiliate.md); both need the legal entity's tax and bank details.
*Why it matters:* both can earn without any booking code. *Since 23 Nov.*

**Answer:** 

### B7 · Live LiteAPI key
Do we have LiteAPI's production key? The key in `.env.local` is the sandbox key (it starts with `sand_`); the live one is under Production in the LiteAPI dashboard. Flights may also need LiteAPI to switch them on.
*Why it matters:* sandbox prices are not real. *Since 29 Nov.*

**Answer:** 

### B10 · Missing airlines
Is a link out to southwest.com and vivaaerobus.com (or an affiliate link) OK for those two? There is no Google Flights API (shut in 2018); Southwest sells only through its site and appointed agencies, Viva through Sabre and Amadeus. LiteAPI is asked in the e-mail draft whether it has them.
*Why it matters:* both matter for these routes. *Since 29 Nov.*

**Answer:** 

## Patient–clinic messaging

Live for the public since 30 Dec 2026; see [ADR 0017](adr/0017-messaging-own-database.md), [0018](adr/0018-messaging-threads-and-visibility.md) and [0020](adr/0020-messaging-one-conversation.md) (one conversation per patient and clinic, from 10 Dec).

### M1 · First contact with a doctor who hasn't signed up
A patient's message to an unclaimed listing waits there. WhatsApp needs the doctor's opt-in before we may write first, so the first contact is by e-mail for now. Do we set up a MedSociety WhatsApp Business account, and through GHL or on its own?
*Why it matters:* most listings are unclaimed; without a way to reach the doctor the patient's message is never read. *Since 4 Dec.*

**Answer:** An unclaimed listing is told on the phone we have for it, and by e-mail if we have one (Isaac, 7 Dec). Built as recorded alerts; nothing is sent yet. Still open: whether the phone means SMS or WhatsApp. On 4 Dec the first contact was to be by e-mail because WhatsApp needs the doctor's opt-in first, so until that is settled the phone alert is SMS at most. Also open: the wording for someone who hasn't claimed their listing, and how many reminders.

### M2 · When nobody answers
After how long is a patient offered other doctors, and how (a message from us, a suggestion on the page)?
*Why it matters:* agreed in principle on 4 Dec; nothing is built, so a patient can wait with no next step. *Since 4 Dec.*

**Answer:** After 8 working hours without an answer (8am to 5pm on the clinic's clock), the patient's conversation shows a note with a link to other doctors of the same specialty in the same city. Nothing is sent and the clinic isn't told. Built. (Isaac, 7 Dec.) Still open: working days are taken as Monday to Friday; should Saturday count, or each listing's own opening hours?

### M3 · Alerts
Who is told that a message is waiting (patient, front desk, each doctor), by which channel, and how often? Alerts carry no message text and go through GHL.
*Why it matters:* without alerts nobody knows to open their inbox. *Since 3 Dec.*

**Answer:** Changed on 10 Dec with one conversation per patient and clinic ([ADR 0020](adr/0020-messaging-one-conversation.md)): a patient message goes to the front desk, or to whoever the patient asked for; a mention tells that person; a doctor added to a patient is told. What follows is the 7 Dec answer, still true for where alerts go. Who is told: the person the conversation belongs to. A doctor's thread goes to that doctor; the front desk's goes to the clinic's list, which the clinic team manages and can hold several numbers and addresses; a doctor manages their own. A claimed listing with nothing set up is told on the one phone or e-mail we have. The patient is told by e-mail when the clinic answers. One alert per conversation until it is opened, none to someone looking at it. (Isaac, 7 Dec.) Built, with a settings screen at /messages/alerts. Sending goes through GHL, off by default, and to a test recipient while it is tried out (e-mail, and WhatsApp for phones: Isaac, 7 Dec). Still open: the WhatsApp template has to be created in GHL and its id set; a first real e-mail alert reached the test recipient on 7 Dec, and no WhatsApp alert has gone out yet; the wording for an unclaimed listing; opt-in before a first WhatsApp; retries and reminders.

### M4 · Where it runs
The messaging database and API need a home (Postgres on the company's AWS account is the plan). Which services, and who approves the cost before anything is switched on?
*Why it matters:* nothing can be released until this exists. *Since 3 Dec.*

**Answer:** Cost agreed: about $28–31 a month for the pilot (David, 15 Dec; [ADR 0023](adr/0023-messaging-hosting-on-aws.md)), aiming to have it running by Friday 18 Dec. Still open: which AWS account (Carlos asked that the team can reach it through DropDev's shared Google sign-in). David is setting up a call with the team's AWS representative to check the services chosen, and Isaac sends David the steps to accept AWS's business associate agreement (free).

### M5 · How long messages are kept
How long do we keep messages and summaries, and what happens when a patient or a clinic asks for theirs to be removed? Entries are never edited, and are deleted only when the patient asks for their messages to be deleted (built 15 Dec, M13 point 2). Nothing is deleted for age yet, and a clinic can't remove a patient's data.
Periods to set (15 Dec privacy review), each then deleted by the hourly sweep:
- **Messages and summaries** of patients who never ask for deletion. The notice gives no period today.
- **The audit log, consent records and finished deletion requests.** Kept with no end; the notice names the first two without a period.
- **A clinic's alert contacts and staff names on messages** after the clinic or a staff member leaves (messaging isn't told when that happens in Supabase).
- **The final database snapshot** if the AWS stack is ever deleted (the AWS README says to delete it within 7 days).
- **What a patient's copy should add for an ARCO access request:** the record of who opened their information, and the conversation's status and the clinic's closing reason.
Alerts are now forgotten after 30 days, read or not (they hold e-mails and phone numbers).
*Why it matters:* it is health information; the answer shapes backups and any delete path. *Since 3 Dec.*

**Answer:** Not yet. Deletion on request is M13 point 2 (15 Dec). Clinics may have to keep a record of care for 5 to 7 years, so the periods wait on that check.

### M6 · A summary screen for patients
Should a patient see their own summary (what the clinic has written down, read-only), and may they add to it? The API allows both; no screen exists.
*Why it matters:* the patient is the best check on their own allergies and medication. *Since 5 Dec.*

**Answer:** No. Patients don't get a summary screen. (Isaac, 7 Dec.) Patients can't add to the summary either: only the front desk and the patient's doctors write it, enforced in the database. The API still lets a patient read theirs; nothing in the site uses it.

### M7 · What patients see about status
Archiving and reopening are hidden from patients. "Resolved" still shows. Should it?
*Why it matters:* "resolved" can read as "we are done with you". *Since 5 Dec.*

**Answer:** No. "Resolved" is hidden from patients like archiving is: to them a conversation is always open. Built. (Isaac, 7 Dec.)

### M8 · What doctors check from the Patients list
Doctors can mark summary entries checked on a patient's page. Should the Patients list show which patients have entries waiting for a check, or let a doctor check from the list?
*Why it matters:* raised on 6 Dec and left open. *Since 6 Dec.*

**Answer:** The list shows a doctor how many summary entries of each patient wait for their check, with a "To check" filter. Only what the front desk wrote needs a check; a doctor's entry doesn't. Checking itself stays on the patient's page. Built. (Isaac, 7 Dec.)

### M11 · Before alerts go live
Alerts are being tried locally: every alert goes to a test recipient, and its link leads to the local demo. Before messaging is released, the alert settings need changing: remove the test recipients (on AWS, run `settings.sh`, leave both test answers blank and type `live` to confirm; `status.sh` shows test mode), let the link lead to the live site (`MESSAGING_SITE_URL` unset, or the live address), set the WhatsApp template id, and give the deployed API the GHL token. WhatsApp itself waits on a decision (Isaac is taking it to the team): the steps to turn it on are in the API reference under "Turning WhatsApp on". Who does this, and when?
*Why it matters:* left as they are, real alerts would go to the test inbox, or link to a page that only exists on a developer's computer. *Since 7 Dec.*

**Answer:** 

### M12 · Who is the doctor on a one-doctor listing
Today the owner of a listing set to "one doctor" is treated as that doctor (and reads assessments there), unless the listing has doctors of its own, in which case it is a clinic. Should being the doctor need more than owning the listing, such as an approved claim as that doctor? And when a clinic manages a doctor's listing, should the clinic's team keep that doctor's alert numbers, as it does now?
*Why it matters:* it decides who may read and write clinical assessments. *Since 7 Dec.*

**Answer:** 

### M13 · What the privacy laws ask of the product
Checked on 7 Dec against HIPAA's safeguards and Mexico's LFPDPPP. In place: each person signs in as themselves and sees only what their role allows; every read, write and refused request is recorded; nothing is edited or deleted silently; alerts and analytics carry no message content. Not built, and each needs a decision before release:
1. **Consent and privacy notice.** *Built on 8 Dec ([ADR 0019](adr/0019-messaging-consent.md)):* a patient agrees to a privacy notice for messages before their first message, the agreement is recorded, and they can take it back. Still open:
   - **Counsel hasn't reviewed the wording.** Since 30 Dec 2026 the release doesn't wait for it (Isaac). Who reviews it, in both languages? It is in `messaging.consent` in the translation files; edits go out as [an update of the terms](../messaging/README.md#updating-the-terms).
   - **Who is responsible for the data?** The notice names the company and address from the site's general privacy policy. Is that right for messages, or is each clinic responsible for what its patients tell it?
   - **The general privacy policy disagrees with messaging.** It is in English only, written for US state law, and tells people not to send health information. It needs updating before release.
   - **One agreement per account or one per clinic?** Built per account.
   - **What else should taking it back do?** Today the patient can no longer write and keeps reading; the clinic is not told and can still answer. (Removal of what was sent is point 2.)
   - **Adults only?** Nothing checks age.
2. **A person's rights over their data.** A patient may ask to see, correct or remove what is held about them (20 business days to answer in Mexico). *Built on 15 Dec:* a patient downloads a copy of everything messaging holds about them as a patient, and can ask for all of it to be deleted, at every clinic, 7 days later and cancellable until then ([messaging README](../messaging/README.md#a-patients-copy-and-deletion)). Still open, for counsel:
   - **May a patient's deletion remove what the clinic wrote?** It deletes the whole conversation, team notes and the clinic's summaries and assessments included. A clinic may have to keep its own record of care: should those stay with the clinic instead, and for how long?
   - **What is kept:** the record of their agreement and the audit log (ids only, no text). Is keeping them right, and should a patient's copy include the audit log's rows about them (who read their information)?
   - **Correction** is done by the clinic (a new entry replaces the old); the patient can't change an entry. Is asking the clinic in the conversation enough?
   - **Requests by other means** (e-mail, a clinic passing one on): who answers them?
   - **Backups** keep deleted data until they expire (7 days). The notice now says so: is that acceptable?
   - **GHL keeps the patient's e-mail.** Sending an alert makes a GHL contact for the address, in the same GHL account used for marketing, and GHL keeps its record of the alerts sent (no message text; since the notice of 31 Dec, the place, time, doctor and number of confirmed appointments). Deletion doesn't reach it; the notice now says the address is kept. Should deletion also remove the GHL contact, even if the same person is a marketing contact there? (Ties to point 4.)
3. **Signing out after inactivity.** *Built on 8 Dec:* a clinic's team or doctor is signed out of that browser after 15 minutes without activity, with a minute's warning, on every page of the site. Patients are not. Still open: is 15 minutes right, and should patients be signed out too (after longer)?
4. **Agreements with the companies that handle the data** (AWS, Supabase, GHL): who signs them? Alerts currently create contacts in the same GHL account used for marketing: should alerts use a separate one?
5. **A named privacy contact and a plan for a breach.**
*Why it matters:* these are the parts the laws ask for that code alone does not settle. *Since 7 Dec.*

**Answer:** Point 2, in part (David, 15 Dec): MedSociety holds a copy of the record, not the original. A patient's deletion removes MedSociety's copy. What the clinic wrote may be the clinic's record of care, which it may have to keep for 5 to 7 years: check the rules for clinics in Mexico and the US first. If a clinic's record may be removed, that is a separate choice, where the patient asks that clinic to remove its record. Today's build deletes everything, the clinic's notes and assessments included, so it changes once that check is done. The other points are still open.

### M14 · Can a clinic hide its doctors' messages from the front desk?
Since 10 Dec the front desk reads the whole conversation, doctors' messages included (David, 8 Dec: "for right now"). Should a clinic be able to switch that off in its settings, and what does the front desk then see of a conversation where a doctor is talking with the patient?
*Why it matters:* some clinics may not want the front desk reading clinical detail; the privacy notice would have to say which applies. *Since 10 Dec.*

**Answer:** 

### M15 · Being told about every message
Staff are alerted only when asked for (a mention), or the front desk when a patient asks for nobody. Should someone be able to choose to hear about every message in their patients' conversations?
*Why it matters:* a doctor following a patient closely may miss a message not addressed to them. *Since 10 Dec.*

**Answer:** 

### M16 · Status worked out from what happens
David (8 Dec) wants "resolved" and "archived" replaced by a status the system works out: whose turn it is, suggested follow-ups (after 3 days waiting on the patient), "not a good fit", and later the journey checkpoints (consult, payment, travel, procedure, home, follow-ups). Which signals count, and what does a clinic still mark by hand?
*Why it matters:* a status nobody updates leaves patients floating in the middle of the funnel. *Since 10 Dec.*

**Answer:** Built ([ADR 0021](adr/0021-messaging-status-and-urgent.md), Isaac, 11 Dec): open or closed with a reason (care finished, not a good fit); whose turn it is, Follow up after 3 days and No response after 7 are worked out, never stored; a colleague's ask is a to-do until someone marks it done (replying doesn't end it). A conversation closes by itself as no response after 30 days without an answer, and the clinic is offered Close: care finished once every reason in the summary is marked done (Isaac, 11 Dec). Still open: whether 3, 7 and 30 days suit every specialty, and the journey checkpoints that will tell "care finished" on their own.

### M17 · The text of a message taken back
A message taken back within 10 minutes disappears for everyone, but its text is kept in the messaging database, out of reach of the API, as the clinic's record. Is that right, and for how long? It belongs with removal on request (M13). In the 12 Dec meeting, David and Emilio asked for an internal record of messages taken back. The text is kept already, and each take-back is in the audit log; what's open is how long it is kept and whether anyone (an admin) can ever read it.
*Why it matters:* a message sent by mistake (a team note sent to the patient) may hold something nobody should keep. *Since 10 Dec.*

**Answer:** 

### M18 · A faster Patients list for doctors at a large clinic
On invented data at 1,000 patients and 44,000 messages (11 Dec), the Patients list takes 0.40 s for the front desk and 0.65 s for a doctor; it refreshes every 20 seconds while open. Everything inside a conversation stays at a few milliseconds. The doctor's list is slower because the database's check that a doctor may read a message also looks at the care team, once per message. When should that check be made cheaper, and should the Patients list then work out only the page it shows? A first attempt (11 Dec) made some screens faster and others slower, so it needs its own careful change, measured before and after on the same data.
*Why it matters:* at pilot size every list is under a quarter of a second; past about 300 patients at one clinic, a doctor's list starts to feel slow. *Since 11 Dec.*

*14 Dec:* with ADR 0022 the check no longer looks at the care team: a doctor's clinics are kept like the front desk's listings. Same data, measured before and after: a doctor's Patients list 0.65 s to 0.46 s (now listing all 907 open patients, not 555), their inbox 66 ms to 26 ms, the front desk's Patients list 0.41 s to 0.38 s. Still open: whether the Patients list should work out only the page it shows, which is what remains of the 0.4 s.

**Answer:** 

### M19 · Old inquiries and trips once messaging is on
The first audit of Supabase ([supabase-health-data-audit.md](supabase-health-data-audit.md), 12 Dec) found that `patient_inquiries` (patient name, contact, the question's text, appointment notes) is the same kind of data messaging holds, and My trips points requested visits at it. When messaging replaces the inquiry form: what happens to the rows already there (keep for a set time, delete, or copy into the first message of a conversation), and what does a requested visit in a trip point to instead? The Resend e-mail that carries the text should stop at the same time. Also open: whether My trips needs a line in the privacy notice and a "no health details" hint on its notes.
*Why it matters:* otherwise health text stays in the shared database after the switch. *Since 12 Dec.*
*26 Dec:* appointments are kept in the messaging database, not Supabase ([ADR 0025](adr/0025-appointments.md), proposed), so a trip can't read them from Supabase either. Still open: what a trip points to.

**Answer:** 

### M21 · The team note sits next to the reply to the patient
Carlos (12 Dec): "Note to team" is right beside "Message to the patient", so a note about a patient could be sent to the patient by mistake. He suggests moving team notes to the summary panel. Another option is a clearer switch, with a confirmation the first time a note is written. Taking a message back within 10 minutes is the safety net today.
*Why it matters:* a note meant for colleagues that reaches the patient can't be unseen once read. *Since 12 Dec.*

**Answer:** Moved (Isaac, 17 Dec). The reply box only ever writes to the patient; the Message / Team note switch is gone. Team notes are written in their own box in the patient panel beside the conversation, and on the patient's page, with their own Notify. "Write a team note" under the reply box opens the panel at it. Notes still show in the conversation, marked as notes. Carlos to confirm it answers his concern.

### M22 · Editing a message
David (12 Dec): people should be able to edit and delete their messages the way other chat apps allow. Today a message can be taken back within 10 minutes, but not edited. If editing comes: how long after sending, does the other side see that it was edited, and are earlier versions kept for the record (like taken-back text, M17)?
*Why it matters:* an edit changes what a patient or doctor already read, in a conversation that is part of someone's care. *Since 12 Dec.*

**Answer:** 

### M23 · The patient summary and the EMR
Emilio's record plan (12 Dec) keeps intake, symptoms and pain scores in Medplum, never copied to messaging. The messaging patient summary today keeps the reason, symptoms, history, medication, allergies and a doctor's assessment. Where does the line go: does the summary stay as the clinic's quick view and point at the EMR once a patient has a record, move into Medplum, or feed it?
*Why it matters:* the same health facts in two places drift apart, and the privacy notice has to say where each lives. *Since 12 Dec.*

**Answer:** Not yet. *15 Dec:* Emilio's EMR is on AWS (S3 now, a relational database once patient data comes in). He asked where the messaging schema is, to save the audit log and conversations in the CRM. Message text stays in the messaging database ([ADR 0017](adr/0017-messaging-own-database.md)): GHL and other CRMs get none. Still open: what the EMR or CRM receives instead (ids and events only, or a link back to the conversation).

### M24 · Choosing doctors with the clinic and group IDs
Emilio (12 Dec): clinic and group IDs already exist in production, are unique once claimed, and can scope which doctors a front desk may add. Today the doctors offered come from the clinic's team (`clinic_practitioners`). Do the group IDs add something the clinic team doesn't (groups of clinics, departments), and should messaging use them?
*Why it matters:* it decides which doctors can be brought onto a patient, and with ADR 0022, which doctors can read. *Since 12 Dec.*

**Answer:** 

### M25 · How long a clinic account stays signed in
Clinic accounts on the messaging pages are signed out after 15 minutes without activity. For records, Emilio's plan asks for a second sign-in step within the last 15 minutes, and David suggested about 75 minutes so a doctor isn't signed out during a consultation (12 Dec). Should messaging and records use the same rule, and which?
*Why it matters:* too short interrupts care; too long leaves health information open on an unattended screen. *Since 12 Dec.*

**Answer:** Not yet. *15 Dec:* Emilio's EMR has its second sign-in step built: a gate that is the only way into records, with the 15-minute rule. *20 Dec:* PR #166 sets the messaging sign-out to 75 minutes, pending this answer.

### M26 · What to build next for release
Listed on 15 Dec to look over; none is started. Which, and in what order?
1. **A second sign-in step for clinic accounts.** Front desk, doctors and owners enter a code from an authenticator app (Supabase app codes, free) before they read patients' messages; the API refuses a clinic request without it. Patients sign in as now. The biggest security gap left that needs no counsel. Ties to M25.
2. **Adults only.** Nothing checks age (M13 point 1). The cheap form is "I am 18 or older" at the consent step; it changes the notice, so it waits for counsel's wording.
3. **Deleting for age.** A daily job that deletes messages and summaries past a set age, built on today's deletion. The period is counsel's call (M5).
4. ~~**`docs/supabase-health-data-audit.md`** is not committed.~~ Done 15 Dec: read for anything that should stay out of a public repository, then committed.
5. **The PostHog fix on main** waits as its own task.
6. **Security items from the December reviews that are not fixed yet** (decisions on analytics text, alert limits, watching failed deletions, the site's content policy, signing patients out, and small database points). The details are in the private review notes, not in this public repository: ask Isaac.

*Why it matters:* these are what is left before release that code can settle. *Since 15 Dec.*

**Answer:** Item 5, done 15 Dec (Isaac, asked by David): main is merged into the messaging branch, with Carlos's per-account drafts. No patient text reaches PostHog: PostHog never records what is typed in a text box, the messaging pages send nothing, and the listing page's sent message (which shows the patient's words) is now out of click capture whether messaging is on or off. Signing out takes every kept draft. `scripts/analytics-privacy-selftest.ts` and `scripts/inquiry-draft-selftest.ts` check it. The others are not decided yet.

### M27 · Who may add doctors to a clinic
Since ADR 0022 a doctor at a clinic reads every patient there, assessments included, so adding a doctor gives that access. Who on a clinic's team should be able to add doctors (owners only, or staff too)? When a doctor claims their listing, should they confirm each clinic they are linked to? Should a clinic stop editing a doctor's listing once the doctor claims it? These are Supabase changes on main. A proposal with the details is in the private review notes (ask Isaac).
*Why it matters:* who is a doctor decides who reads assessments. *Since 15 Dec.*

**Answer:** Direction (David and Carlos, 15 Dec): the person who claims a clinic becomes its **admin**, not its owner, since it is often an administrator, not the owner, who signs in. An admin can make others admins, so a clinic can have several, and a doctor can be an admin too (likely at most clinics). Admin and doctor are separate roles: managing the team does not by itself make someone a doctor. If the wrong person claims a clinic, the right one asks through support, handled case by case. Next: a multi-agent evaluation of the roles (who manages, who reads what, including whether an admin who is not a doctor reads conversations), then the team decides. The Supabase migrations go to Carlos and Emilio for review and never straight to production.

Decided (Isaac, 16 Dec): it doesn't matter who claims a clinic (owner, administrator or front desk). The first person approved becomes the clinic's admin (stored as owner until the admin role exists). Claim review checks that the person is really at the clinic, not their job title. Only that person claims: everyone else joins by the admin's invite, and reviewers answer later claims by sending them to the admin (a reviewer rule in claim-verification.md, not enforced in the database). Still open, and where the protection has to be: who may add doctors, since each doctor reads every patient at the clinic. Later claims are handled by the reviewer rule; holding them in the database (a refused claim, or 0085's existing-owner agreement) waits.

Related, from the 15 Dec security review: `supabase/migrations/0078_clinic_link_owner_only.sql` (applied 21 Dec) makes accepting a clinic and "let the clinic edit my profile" owner-only, refuses it on a clinic's own listing or from a clinic that isn't live, makes adding a listing you run yourself as a doctor take a clinic owner, and on removal from a team takes away their listings as doctors and revokes their open team invites. See M29.

What that leaves to this decision (re-test, 15 Dec): who adds a doctor still decides who reads every patient, and 0078 alone doesn't settle it. Suggested as part of this answer: a clinic owner (admin) adds, or confirms, every doctor at the clinic. The details are in the private review notes (ask Isaac).

Answered in code (22 Dec, the "Safer clinic links" item on the pilot map): yes, a clinic stops editing a doctor's listing once the doctor claims it, unless the doctor lets it. `0095_doctor_takes_back_control.sql`, applied 21 Dec with 0078. Whether the doctor should also confirm each clinic that already lists them, and who may add doctors, are still open.

More weight on it since 21 Dec: an admin can load a hospital's whole list ([hospital-lists.md](hospital-lists.md)). With messaging on, every one of those 100 to 400 doctors who claims their profile would read every patient conversation at the hospital (ADR 0022). Decide before messaging opens for a hospital: does ADR 0022 hold for a hospital, or only for a small clinic?

### M28 · Patients sharing their data for research
David (15 Dec) would like patients to be able to share their data for studies, by opting in (or out). Who may use it, is it de-identified first, and what does the notice say? Nothing is built; today nothing is used beyond the patient's care.
*Why it matters:* health data is sensitive under the LFPDPPP and protected under HIPAA, and using it for research generally needs the person's express consent, so an opt-out is unlikely to be enough. For counsel. *Since 15 Dec.*

**Answer:** 

### M29 · After the 15 Dec security review
Fixed in the code, then reviewed again the same day and fixed further: one clinic can't silence another's alerts with a few listings (each clinic has its own 90 an hour per number, all clinics together 300, the last 60 kept for urgent alerts; spellings of one number count as one); a large deletion no longer cancels everyone's; a clinic link counts in messaging only for live listings, and "let the clinic edit" only for a live clinic and one doctor's own listing. 0078 makes accepting a clinic, ticking "let it edit", adding your own listing as a doctor and changing a listing's kind owner-only, and removal from a team takes away a listing only that person runs as a doctor. Left to decide or do:
1. **Done:** 0078 applied to production on 21 Dec, on Carlos's yes; Emilio has not reviewed it.
2. **Done, 21 Dec:** the two queries at the end of 0078 both returned nothing.
2b. **Partly decided (Carlos, 21 Dec): the second-owner guard is enforced on its own.** `0093_second_owner_guard.sql` takes 0085's rule alone: approving a claim on a listing that already has someone on its team needs an owner's agreement on record (`existing_owner_consent` and a 20+ character note). If 0085 is ever applied, apply it after 0093. The rest of 0085 stays held as below.

**Held (Isaac, 16 Dec): claim review stays as it is for now.** `0085_claims_and_contacts.sql` is written and tested but not to be applied until decided. The site works with or without it. It was 0081 until 19 Dec; PR 135 uses that number, so it is now 0085. It would make these changes: only a listing's owner changes its phone and email (set `CONTACTS_OWNER_ONLY` in `src/hooks/useMyClinic.ts` to true in the same release; until then front desk edits them as before); check 3 refused through contacts a user set, a self-listing or a clinic-linked listing (video call instead); a claim on an owned listing needs an existing owner's agreement; `verified_doctor()` defines a verified doctor. Admin → Claims shows the new checks. Before doctor access can follow `verified_doctor()`, owners of a listing (self-listed doctors, owners from before claim review) need a way to ask to be verified as its doctor: `claim_submit` answers "owner" for them today.
3. Should a clinic confirm an alert contact (a code sent to it) before alerts go there? Contacts are typed in and not confirmed, so the hourly limits on unconfirmed numbers have to trade protecting a number from too many alerts against never holding back an urgent one. Confirming contacts removes that trade-off. The details are in the private review notes (ask Isaac).
4. Should a clinic see in its alert settings when an alert was held back by the ceiling? Today only the API's log says so.
5. Is "Confirm email" on, and anonymous sign-in off, in the production Supabase project? Messaging now refuses anonymous accounts and accounts whose e-mail isn't confirmed (as the site's message box does); with auto-confirm on, every new account counts as confirmed and that check stops nothing. Someone with access to Supabase's Auth settings checks (16 Dec).

*Why it matters:* 1 and 2 close a path to every patient conversation at a clinic; 3 and 4 decide whether alerts can be misused or lost unseen. *Since 15 Dec.*

**Answer:** 5: "Confirm email" is on in production (Isaac checked, 16 Dec). A count the same day found 20 accounts, none anonymous and none with an unconfirmed e-mail; 8 of the 10 e-mail accounts were confirmed through the link, not at sign-up. Whether anonymous sign-in is switched off wasn't checked, but no anonymous account exists. 1 to 4 are still open.

### M30 · Closing a conversation while something is urgent
Found rehearsing the demo (16 Dec): a conversation can be closed ("care finished") while a patient message in it is marked urgent and nobody has answered. Closing hides the urgent mark from the lists, and it comes back if the patient writes again. Since 17 Dec there is **Mark resolved** for the whole conversation. Should closing ask to resolve first, resolve on its own, or be refused while something is urgent?
*Why it matters:* a worrying message could be filed away unanswered. *Since 17 Dec.*

**Answer:** 

### M31 · Reminders before an appointment
Patients can now have confirmed appointments ([ADR 0025](adr/0025-appointments.md), proposed), so a reminder could go out before one. ADR 0021 says nothing is sent automatically. Should reminders be an exception? If so: how long before, by e-mail or WhatsApp too, and may a clinic turn them off? A reminder would say that there is an appointment to look at, never the clinic, the doctor or the reason.
*Why it matters:* a patient who booked months ahead is the one most likely to forget, and it changes a decision already made. *Since 25 Dec.*

**Answer:** 

### M32 · One calendar for each doctor
Each doctor's hours and days off for appointments are kept here, set by the clinic or by the doctor in My hours (Isaac, 31 Dec; [ADR 0025](adr/0025-appointments.md), proposed), and the medical record being built had a doctor's calendar too. Which one holds the doctor's time?

**Answer (29 Dec 2026, the team):** this one. Appointments and scheduling live in MedSociety, on AWS, and Isaac builds them; the medical record has no calendar of its own and is only told the day of a consultation or a surgery.

Still to agree with Emilio before the record can be told anything:
- how an appointment here knows which of the record's cases it belongs to;
- how the same clinic, doctor and patient are matched between the two;
- which types here (check-up, X-ray, surgery) count as a consultation or a surgery there.

Also open: whether a clinic with a connected calendar can skip the confirm step ([ADR 0026](adr/0026-google-calendar-busy-times.md)).

Open since 30 Dec: a doctor's Google Calendar now counts at every clinic they are at, but an appointment booked here at one clinic doesn't close that time at another, and nothing of ours is written to Google. Should it, without telling the second clinic where they are?
*Why it matters:* with two calendars, a doctor can be given to two patients at once. *Since 25 Dec.*

### M33 · The privacy notice for messages and appointments
A patient who asks for an appointment agrees to the privacy notice for messages first, because what they book is health information too. The notice and the agreement talk about "what I write" and "messages", not appointments. Should they name appointments before this is released? A change of wording needs a new date, and everyone who agreed to the old one is asked again.
**30 Dec, draft for the lawyer:** one notice and one agreement for messages and appointments, written in both languages with the questions for the lawyer (Isaac has it). It is in the appointments branch under the date 2026-12-30, so merging that branch publishes it ([release steps](../messaging/infra/README.md#releasing-appointments-once)). **30 Dec, decision (Isaac):** the release doesn't wait for the lawyer. Everyone who agreed to the earlier notice is shown what changed and asked to agree again, and the lawyer's edits go out the same way, as [an update](../messaging/README.md#updating-the-terms). Still open: the lawyer's review, and whether appointment details go to a separate medical record system during the pilot, which would need an update first. **31 Dec, a second notice (Isaac):** dated 2026-12-31, it says that the e-mail about a confirmed appointment has its place, time, doctor and number, and that the e-mail company receives and keeps them. The lawyer's review covers this one too, and so does point 4 of M13 (who signs with GHL).
*Why it matters:* the agreement should cover what we keep. For whoever answers M13. *Since 26 Dec.*

**Answer:** 

### M34 · Do our clinics keep their schedule in Google Calendar?
A clinic, and each doctor their own, can now connect one ([ADR 0026](adr/0026-google-calendar-busy-times.md), proposed), so patients aren't offered times when someone is busy there. Before clinics can use it we have to publish the Google app, and Google may review it first (home page, privacy policy, a video, proof that the domain is ours). Ask one or two clinics what they use before doing that. Whose Google Cloud account should own the app? Until it is published, only accounts on its list can connect, and each connects again every seven days: for the pilot, one or two doctors. The live site needs a Google project of its own, apart from the test one ([steps](../messaging/infra/README.md#google-calendar)). Google says its check can take up to 10 days, so it may not be done by 6 January.
*Why it matters:* the work with Google is only worth it if clinics use Google Calendar. *Since 28 Dec.*

**Answer:** 

### M10 · What Clarity recorded
Contentsquare and Microsoft Clarity were removed from the site on 7 Dec (they record the screen, and the site now shows conversations). What Clarity already recorded stays in its dashboard for a while. Is there anything in it worth writing down before it expires, and who closes the two accounts?
*Why it matters:* agreed on 4 Dec to review Clarity before letting it go. *Since 7 Dec.*

**Answer:** 

### M9 · A real sign-in test
Messaging has only been run with invented people and a simulated Supabase. Who signs in for a first real test, and against which data?
*Why it matters:* the access rules depend on what Supabase says about a person's listings. *Since 5 Dec.*

**Answer:** 

## My trips

## Hotel amenities

## Adding doctors

### A1 · Who may add doctors by telling Claude?
The teammate who asked for this is not an admin, so the connector refuses them. Adding them to `app_admins` lets them do it, and also opens all of /admin to them: claim ID documents, billing, analytics, feedback. Leaving them out means only current admins use it, and the teammate sends the details to an admin. Never lend an admin's key: what they did would be recorded as that admin. See [add-doctor-claude.md](add-doctor-claude.md). *Since 4 Dec.*

**Answer:** 

### A2 · Is the team on a shared Claude plan?
A Claude Team or Enterprise plan gives every member the same connector credential, so every member would add doctors as one admin. If the team is on one, each admin needs a personal Claude account for this, or the connector needs its own sign-in instead of a key. *Since 5 Dec.*

**Answer:** 

## Keeping it running

### K1 · Outside uptime service
The new health check (`api/health.ts`, [health-alerts.md](health-alerts.md)) runs on Vercel, so it cannot tell anyone when Vercel itself is down. A free outside service (UptimeRobot or Better Stack) calling `/api/health` every few minutes would. Which one, and whose account? Nothing is created until Carlos says so. *Noted 23 Dec.*

**Answer:** 

### K2 · Log drain for our functions' errors
Counting our functions' failed requests needs a Vercel log drain to `/api/health?job=drain` and a `HEALTH_DRAIN_SECRET` in Vercel. Drains are billed by data volume. Set it up? *Noted 23 Dec.*

**Answer:** 

### K3 · Cause of the 18 December database outage
The logs show a steady load of server-side profile reads from about 02:00 UTC and the database starving from 16:45 to 20:37 UTC, then a restart. What the platform did at 20:37 (a restart, a resize) is not in our logs. Ask Supabase support, and should the database be bigger before the pilot? *Noted 23 Dec.* On 24 Dec: Postgres itself has run since 30 October, so 20:37 was not a Postgres restart; it reloaded its settings. Profile reads are now one call each and cached longer ([crawler-load.md](crawler-load.md)).

**Answer:** 

### K4 · Which crawler walks the profiles
On 18 Dec something fetched about 336 profile pages an hour for 14 hours, and it still comes at about a third of that. Its pace matches robots.txt's `Crawl-delay: 10`, so it obeys robots.txt and is not Googlebot; Bingbot is a likely candidate, but our tools could not read its User-Agent (Vercel keeps no request log we can query on this plan). After this change each profile the function builds logs its User-Agent: read the `[agent:page] profile` lines in Vercel's runtime logs within a day of the deploy, or the Firewall's traffic view in the Vercel dashboard. If it is a crawler we do not want, add it to the block list ([crawler-load.md](crawler-load.md)). *Noted 24 Dec.* On 27 Dec: the deploy (24 Dec, 08:41 UTC) built about 3,200 profiles by 26 Dec, then the crawl nearly stopped. Its log lines were past Vercel's one-day retention before anyone read them. The lines still kept show only Bingbot and Meta's `meta-externalagent`, both welcome. Read the logs again the next time `provider_page` requests climb above a few dozen an hour.

**Answer:** 

### K7 · The profile-read limit and our own server
The limit on single-profile reads (90 a minute, 1,500 an hour, migration 0032) counts callers by address. Our own server's reads come from a few shared Vercel addresses, so every crawler and agent shares one budget, and a busy hour could refuse real pages. With the new caching it is far from the limit (about 150 reads an hour on 23 Dec). Leave it, or give the server's reads a limit of their own? *Noted 24 Dec.* On 27 Dec: none of our server's profile reads was refused from 24 to 26 Dec. The busiest six hours after the deploy made about 150 an hour, a tenth of the hourly limit. It becomes a problem only if crawlers and agents together pass 1,500 reads an hour, and crawlers would then get a `503` with "retry later" while people are unaffected (their browsers read with their own address). Suggested: leave it, and look again if any `429` shows in the Supabase logs.

**Answer:** 

## Elsewhere

These come from earlier notes and may be out of date: check before acting.

### E4 · Meta Conversions API
Who provides the token and test code so it can ship? *Noted Nov.*

**Answer:** 

### E5 · ACERBAC site
Contact details and the pending member listings. *Noted Nov.*

**Answer:** 

### E6 · Directory errors
Did the directory's occasional server errors stop after the search fix? *Noted 9 Nov.*

**Answer:** 

### E7 · Pull request 41
Pull request 41 (docs) is still open: merge or close? *Noted 29 Nov.*

**Answer:** 

### E8 · Unsent messages on a shared computer
A message a signed-in patient is writing to a clinic is now kept on their device for up to 48 hours until it is sent, so it survives a reload or a dropped connection. (A signed-out visitor's message is kept only when they choose "Create an account" or "Sign in", as before.) Signing out does not clear it. Should signing out remove unsent messages? That is a change to `src/lib/auth.ts` (sign-in code), so it needs someone to approve it.
*Why it matters:* on a shared or clinic computer, the next person could open the same doctor's page and see the question, signed out or signed in to a different account (where it would sit in their box, ready to send under their name). Whoever sees it can delete it: emptying the box removes it even when signed out. *Noted 10 Dec.*
*Option that needs no sign-in code:* the autosave could store the patient's account id with the message, and the form would bring back an autosaved message only for that same signed-in account (a message saved on the way to "Create an account" / "Sign in" would still come back, as now). Nobody else on the device would see it, and deleting would still work. Choose: (a) this option, (b) clear on sign-out in `src/lib/auth.ts`, (c) both, or (d) accept up to 48 hours' exposure on shared devices. *Added 11 Dec.*

**Answer:** 

### E9 · Supabase or AWS for the rest of the site
David (12 Dec): signing a business associate agreement with Supabase needs its enterprise plan, which is expensive. Should everything move to AWS, where the messaging database is going anyway? Isaac is evaluating it. Moving is more than copying data, because the access rules are written inside Supabase and would be rebuilt. Carlos and David favour doing it sooner, while there is less to rebuild.
*Why it matters:* it decides where patients' profiles and sign-in live, and what a move costs later. *Since 12 Dec.*

**Answer:** For now: keep Supabase and AWS split through the pilot and decide after (Isaac, 15 Dec; the first estimate for a move was about a month). Emilio's EMR is on AWS either way, which argues for moving. Next: Isaac's short recommendation for the 16 Dec standup; Isaac gives Carlos a summary of the AWS setup, Carlos writes Supabase's with an estimate of how long a move takes, and the two cases are argued in a shared page. Carlos asked about vector search: RDS Postgres has the pgvector extension, as Supabase does.

### E11 · Claim auto-approval
Do we approve the strongest claims without a person? [ADR 0024](adr/0024-claim-auto-approval.md) proposes a narrow rule (cédula on file, full name, and the sign-in e-mail is the listing's e-mail or on its own website domain), off by default, with a shadow mode, a daily cap, an audit list and undo. It reverses part of the "every claim is reviewed" rule of `0047`, and accepts that no one sees the photo ID before the listing is handed over. It would only ever cover a few hundred listings; the bigger step is a one-time code to the listing's published phone, which needs its own decision.
*Why it matters:* the claim queue grows with every doctor we invite. *Since 17 Dec.*
*19 Dec, answered (Carlos):* yes, the rules approve clear cases, at most 10 a day. AI reading of IDs (E10) stays off. Not switched on yet.

**Answer:** 

### E10 · May an AI read the claim ID photos?
Built, off: with `CLAIM_DOC_READ=on`, Claude (Anthropic API) reads the photo ID and cédula document of a claim that already passes every other auto-approval rule, and the claim is held unless the name and cédula number match ([ADR 0024](adr/0024-claim-auto-approval.md#reading-the-documents-its-own-flag-off)). Nothing read off a document is stored. To turn it on: change the claim form's sentence that only our team opens the documents, update the privacy notice (LFPDPPP), check Anthropic's commercial terms on data use and retention (and zero data retention), and add `ANTHROPIC_API_KEY` in Vercel.
*Why it matters:* it is the only automatic check that the claimant holds an ID in the doctor's name. *Since 17 Dec.*
*17 Dec, direction:* Anthropic should not keep the documents. Ask Anthropic for zero data retention (ZDR) and switch reading on only once it is approved; then remove the model fallback so a refused document goes to a person. Our own copies are deleted 90 days after a claim stops needing them ([claim-verification.md](claim-verification.md#document-retention)). Still open: who asks Anthropic, and the lawyer's check of the privacy text.
*20 Dec, decision (Carlos):* the ID should weigh more than the listing e-mail, so with reading on a matching ID and cédula document now approve without the listing's e-mail ([ADR 0024](adr/0024-claim-auto-approval.md#reading-the-documents-its-own-flag-off), risk 6). Built on `feat/claim-id-rule`, off. Still needed before turning it on: `ANTHROPIC_API_KEY` in Vercel, the privacy policy paragraph and the lawyer's check, and a decision whether to wait for ZDR as decided on 17 Dec.

**Answer:** 

### E12 · Sign-in: the hourly e-mail limit and the forgotten password
1. How many confirmation e-mails will Supabase send in an hour? Read it, and raise it if low, in the Supabase dashboard under Authentication → Rate Limits. The site now says "wait a few minutes" when the limit is hit.
2. **Decided (Carlos, 21 Dec): the password reset goes through Supabase**, so its link never passes through GoHighLevel. Left: paste `supabase/templates/reset-password.html` into Supabase → Authentication → Email Templates → Reset Password (until then the e-mail is Supabase's plain English one), and check that `https://www.medsociety.one/reset-password` is allowed under Authentication → URL Configuration.

*Why it matters:* a pilot doctor who signs up, or resets a password, in a busy hour is stuck. *Since 21 Dec.*

**Answer:**

### E13 · Search by cédula on the find-and-claim page
/claim lets anyone type a cédula profesional and see which listing belongs to it (exact number only, 30 lookups per address in 10 minutes, public listing fields only; `api/claim-find.ts`). Cédulas are public at SEP and on Doctoralia, and the lookup never gives a cédula for a name. Keep it, or search by name only?
*Why it matters:* doctors know their cédula better than how their listing is spelled; the lookup is new and public. *Since 22 Dec.*

**Answer:**

### E14 · The welcome e-mail
The approval e-mail a doctor gets today already welcomes them, with three first steps, in Spanish only for a Mexican listing (PR 186). A separate welcome e-mail is in the code, switched off (`WELCOME_EMAIL`): it is in Spanish and English and says "<listing> ya es tuyo", against both 21 Dec choices. Keep the e-mail we send today and drop the welcome one, or rework the welcome one?
*Why it matters:* "Welcome and first steps" is the last claim step shown as off. *Since 22 Dec.*

**Answer:** 

## Settled

| # | Question | Answer | Date |
|---|---|---|---|
| K5 | How late may crawlers see a change to a listing? | Up to about a day is fine, as long as it does not affect us: people always see changes at once. No automatic refresh from Admin; refresh one listing by hand with `vercel cache invalidate --tag provider-<id>` when it matters (a takedown, a wrong phone number) | 26 Dec |
| K6 | Keep Bytespider blocked? | Yes. Other AI assistants' crawlers stay welcome | 26 Dec |
| M20 | Every doctor at a clinic manages every patient: the details | Writing to the patient adds a doctor to the care team; a doctor who leaves the clinic keeps nothing there; no clinic setting to limit it for now (with M14 later). [ADR 0022](adr/0022-messaging-every-doctor-every-patient.md) | 14 Dec 2026 |
| B5 | May we store LiteAPI amenities and show them beside a Booking.com link? | Low risk per their public docs (terms page would not load); photos are pulled live, prices never go below the suggested selling price; written confirmation asked in the LiteAPI e-mail | 29 Nov |
| B15 | May travellers go into GoHighLevel as contacts? | Yes: tagged transactional, marketing only with opt-in, no medical details there, privacy policy updated first; setup and lawyer list in the leadership follow-ups doc, section 7 | 29 Nov |
| B17 | What may a wallet pass show? | A branded trip-confirmation pass (not a boarding pass): name, booking numbers, hotel, dates, flight numbers as text; no logos or medical details; ask Google about its healthcare rule before launch | 29 Nov |
| B3 | Which legal entity sells and gets paid, and does a travel lawyer clear it? | Moved to the leadership follow-ups doc, section 1, with the list of what we need from the entity | 29 Nov |
| B4 | Who gets LiteAPI's answers in writing? | Someone with authority e-mails LiteAPI; a draft is in the leadership follow-ups doc, section 2 | 29 Nov |
| B8 | Which Vercel settings do we switch on, and when? | All of them, when we publish | 29 Nov |
| B9 | When does the Flights tab become visible to everyone? | Show it; it goes live when the branch is merged and `VITE_FLIGHTS_TAB` is set in Vercel | 29 Nov |
| B12 | Who owns the remaining work before real bookings? | Being built in a separate session: server-side recording, checkout terms, security-policy hosts, a support contact, recovering a lost booking | 29 Nov |
| B14 | GoHighLevel permission and sender | Sender is hello@medsociety.one; the permission check is a team task in the leadership follow-ups doc, section 4 | 29 Nov |
| B16 | Who signs up for the wallet accounts? | Moved to the leadership follow-ups doc, section 3 | 29 Nov |
| B18 | Should "Wyndham Garden Tijuana" be renamed? | No: that is already its Google Maps name | 29 Nov |
| B20 | May a shared trip link show the doctor and specialty? | The person sharing decides, as built (hidden by default) | 29 Nov |
| T1 | Who checks and publishes the draft things to do? | Admins, in Admin → Things to do | 29 Nov |
| H1 | Who confirms wheelchair access? | Google Maps only; blank where Google has no answer (code change is a follow-up) | 29 Nov |
| H2 | Who confirms medical-trip amenities with hotels? | A per-hotel checklist is in the leadership follow-ups doc, section 6 | 29 Nov |
| H3 | How often should amenities be refreshed? | Weekly, with GitHub Actions (needs the keys as GitHub secrets; workflow is a follow-up) | 29 Nov |
| E1 | Which site e-mails send, and from where? | Everything from hello@medsociety.one; whether it sends is B14 | 29 Nov |
| E2 | Is the plan-billing setup finished? | Moved to the leadership follow-ups doc, section 5, as questions for whoever owns billing | 29 Nov |
| B11 | Contact Hyatt Place Tijuana and Wyndham Garden Tijuana directly, since neither was in LiteAPI? | Not needed: both were found in LiteAPI by street address and phone and matched by hand | 29 Nov |
| B13 | Apply migration 0061 (bookings table) to production? | Applied, with 0062–0065 for My trips | 29 Nov |
| B19 | Is the team reopening D9 (trip layer in V3) to build My trips now? | The user asked to build it now (T1–T4), behind `VITE_TRIPS`, off in production | 29 Nov |
| B21 | Activities on a trip: our own curated list, or a supplier? | Our own curated list per city, written and published by the team in Admin → Things to do. No affiliate for now | 29 Nov |
| T4 | Who confirms a patient's appointment date? Can companions edit a trip? | The MedSociety team, in Admin → Trip requests (clinics still don't see requests). Yes: invite links the owner sends themself, one use each | 29 Nov |
| E3 | What does "Verified" mean? | A named person checked the doctor's licence at the official registry, on a recorded date. Free, never sold. CONACEM counts only when a person has confirmed it is the same doctor; payment and copied numbers never set it. [ADR 0005](adr/0005-meaning-of-verified.md) says what is built; [licence-checks.md](licence-checks.md) says how to check and how it goes live. Emilio checks, Carlos is backup (19 Dec) | 18 Dec |

## Accepted for the pilot: a saved message can be claimed within 6 hours

A patient's unsent message saved before sign-up (`src/lib/inquiryDraft.ts`) can be picked up by another
person who uses the same browser, opens the same listing and signs in within 6 hours, if nobody signed
out in between. The decision council accepted this on 19 Dec 2026 and changed no code. To raise with the
lawyer, since the text can be about health; shortening the window to 1 hour is a one-line change.
