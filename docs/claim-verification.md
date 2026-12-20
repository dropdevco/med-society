# Claim verification: how we decide who owns a listing

Owning a listing means editing what patients read about a doctor and receiving their messages. A wrong approval hands that to an impostor, so every claim is reviewed by a person in **/admin → Claims**. Nothing is granted automatically (migration `0047_claim_verification.sql`).

## What the claimant sends

| Role | Always | Plus |
|---|---|---|
| Doctor, Mexican listing | Legal name, phone, government photo ID | Cédula profesional number + photo of the cédula or the SEP constancia |
| Doctor, US listing | same | NPI (checksum-validated) + state licence number and state + licence document |
| Clinic owner / legal representative | same | Business document in the clinic's name (constancia de situación fiscal, COFEPRIS aviso / licencia sanitaria, business licence); RFC optional |
| Authorised staff | same | Letter signed by the doctor or owner. Approval grants **staff**, not owner |

Documents live in the private `claim-documents` bucket. Only app admins can open them, through five-minute links in the Claims tab. Never download them to shared drives or forward them by email.

**A clinic's first claimant becomes its admin, whatever their job** (Isaac, 16 Dec 2026; open question M27). An owner, an administrator or the front desk may claim it: approve when the checks below show the person is really at that clinic. The job title on the claim doesn't change the decision. Approval makes a "Manager / authorised staff" claim front desk, never owner, so if a manager claims a clinic that has no owner yet, choose Ask for more and have them resubmit as "Owner / legal representative" (any document in the clinic's name works). Only that first person claims: everyone else joins by the admin's invite (below).

## The three checks (the database refuses an approval without them)

1. **The ID is genuine and shows the legal name.** Compare it with the name on the cédula, licence or business document.
2. **The credential is real.**
   - **For a doctor's Mexican listing, approving saves this check under your name and shows Verified** ([licence-checks.md](licence-checks.md), migration 0086). Tick it only if you looked.
   - Cédula: search the name at [SEP](https://www.cedulaprofesional.sep.gob.mx/cedula/presidencia/indexAvanzada.action). The number, the name and a medical degree must match.
   - NPI: open the NPPES link in the claim. The name, the specialty and the state must match.
   - Licence: the state board link in the claim (TX, CA, NM, AZ).
   - Business: the document is in the clinic's name and the address matches the listing.
3. **The clinic confirms it.** Call or WhatsApp the phone **already on the listing**, or write to the email already on it. Never use a number the claimant gave you for this. Ask for the person by name.

Why the third check matters: cédulas are public. Anyone can look up a doctor's cédula on SEP and photograph a borrowed ID. Only the clinic's own line ties the person to this listing.

If the listing has no phone or email, or the number is dead, you may approve without check 3. You must then write an internal note (at least 20 characters) saying what you did instead, for example a video call with the doctor holding their cédula, or the clinic's website listing the claimant.

**Not in effect yet.** Everything from here to the end of this section describes `0085_claims_and_contacts.sql`, which is written and tested but held (Isaac, 16 Dec 2026: claim review stays as it is for now). Until it is applied, claims are reviewed with the three checks above, and the review screen works as before.

**When the listing's own contacts can't confirm a claim** (migration `0085_claims_and_contacts.sql`). The review screen warns, and the database refuses check 3 through them, when someone involved could answer those contacts:
- the phone or email was set or changed by a user rather than our import (a clinic's "Create profile" copies the clinic's phone onto the new doctor listing);
- the listing was self-listed;
- the listing has been a doctor at a clinic, whose staff could answer (it stays marked after the link is removed);
- the listing had already been edited, or had a team, when 0085 was applied, before contact changes were recorded (who changed what wasn't kept).

These marks are kept apart from the listing and nobody can clear them from the site. Then confirm the person on a **video call**, holding the ID and the cédula or licence to the camera, tick that box, and say when and how in the internal note. Clinics keep copies of their doctors' IDs, so a photo alone proves little here.

The marks don't catch everything, especially history from before 0085. When you can't tell who would answer a listing's phone or email, use the video call. Mark clinics as clinics, so a claim on one isn't taken for a doctor's. The reviewers' checklist of what to watch for is in the private review notes (ask Isaac).

**A listing that already has people on it.** Approving adds the claimant to its team, so the database refuses unless you tick that someone already on it (an owner) agreed and say in the internal note who agreed and how (`0085`). This applies whether the team has owners or front desk only. If nobody agrees, reject, or ask support to sort out who should own it.

**Who changes a listing's phone and email** (`0085`). Only an owner of that listing, not its front desk; for a doctor profile a clinic manages and nobody has claimed yet, an owner of that clinic. Our admins and import jobs are not limited, and their changes add no mark. Every change by any other user is recorded, which is what the warning above reads.

**"Verified doctor"** means a claim approved after review, as a doctor, with the credential checked, by someone who is still an owner of that listing, on one doctor's own listing, not a clinic's (`verified_doctor()` in 0085). Claims approved automatically before review existed (2026 onboarding, migration 0005) and owner or manager claims don't count. Nothing grants access by it yet: see the clinic-roles decisions (docs/open-questions.md, M27).

## Signals the queue shows

The database computes these when a claim is submitted, and again when you open it. They are hints, not proof.

- **Strong:** the account email equals the listing email. The account email is on the clinic website's own domain (not Gmail or Hotmail).
- **Useful:** the phone given equals the listing phone. The cédula matches our identity registry for this listing's doctor.
- **Red flags:** the cédula belongs to a *different* doctor in our registry. The listing already has an owner. Several people are claiming the same listing. The account has other claims or earlier rejections. The account is less than a day old. The legal name does not resemble the listing's doctor.

## Decisions

- **Approve:** needs all three checks, or checks 1 and 2 plus a written reason for skipping check 3. The claimant becomes owner (staff, for an authorised manager).
- **Ask for more:** write what you need (for example "a clearer photo of your INE" or "we could not reach the clinic at 656…; when can we call?"). The claimant sees your message on /dashboard and /claim and answers there. Only a claim back in *To review* can be approved.
- **Reject:** write the reason; the claimant reads it. They can submit a new claim after 30 days.

**One claim per listing; the rest are invited** (Isaac, 16 Dec 2026). Once a listing has an owner, nobody else joins it by claiming: its owner (the admin) invites them from Dashboard → Team, as front desk or as another owner. Answer a later claim with **Ask for more**: "This listing is already managed. Ask its admin to invite you from their dashboard." Approve it only when an owner already on it has agreed (write who and how in the internal note), or when support has established that the first claimant was wrong. Nothing in the database enforces this yet: approving would add the person beside the owner.

## E-mails

Every step is e-mailed through GHL (`api/claim-notify.ts`, migration `0048_claim_emails.sql`). Claimant e-mails are bilingual, with Spanish first for a Mexican listing:

| When | To | Says |
|---|---|---|
| Claim submitted (or answered after "ask for more") | Claimant | We received it; we check your ID, your credential at the registry, and call the clinic at the listing's phone; 1–3 business days; link to the claim's status |
| same | Team (`CLAIM_NOTIFY_TO`) | A claim is waiting, with a link to /admin?tab=claims. Never the documents |
| Ask for more | Claimant | Your message, and a link to answer and upload |
| Approved | Claimant | The listing is theirs, with a link to the dashboard |
| Rejected | Claimant | Your reason, and that they may try again after 30 days |

The database queues each e-mail in the same transaction as the decision, so none is lost. The page sends it right away, and a daily cron sends anything left over. Each claim's **E-mails** section in the queue shows what was sent and any GHL error.

## Not built yet

- Documents are not deleted automatically. Decide on a retention period (for example 90 days after the decision), and confirm the privacy notice covers ID documents (LFPDPPP) before this goes live.
- Nothing calls SEP or NPPES automatically. The reviewer checks by hand.
