# Claim verification: how we decide who owns a listing

Owning a listing means editing what patients read about a doctor and receiving their messages. A wrong approval hands that to an impostor, so every claim is reviewed by a person in **/admin → Claims**. Nothing is granted automatically (migration `0047_claim_verification.sql`), unless auto-approval is switched on: see [Auto-approval](#auto-approval-proposed-off) below.

## What the claimant sends

| Role | Always | Plus |
|---|---|---|
| Doctor, Mexican listing | Legal name, phone, government photo ID | Cédula profesional number + photo of the cédula or the SEP constancia |
| Doctor, US listing | same | NPI (checksum-validated) + state licence number and state + licence document |
| Clinic owner / legal representative | same | Business document in the clinic's name (constancia de situación fiscal, COFEPRIS aviso / licencia sanitaria, business licence); RFC optional |
| Authorised staff | same | Letter signed by the doctor or owner. Approval grants **staff**, not owner |

Documents live in the private `claim-documents` bucket. Only app admins can open them, through five-minute links in the Claims tab. Never download them to shared drives or forward them by email.

## The three checks (the database refuses an approval without them)

1. **The ID is genuine and shows the legal name.** Compare it with the name on the cédula, licence or business document.
2. **The credential is real.**
   - Cédula: search the name at [SEP](https://www.cedulaprofesional.sep.gob.mx/cedula/presidencia/indexAvanzada.action). The number, the name and a medical degree must match.
   - NPI: open the NPPES link in the claim. The name, the specialty and the state must match.
   - Licence: the state board link in the claim (TX, CA, NM, AZ).
   - Business: the document is in the clinic's name and the address matches the listing.
3. **The clinic confirms it.** Call or WhatsApp the phone **already on the listing**, or write to the email already on it. Never use a number the claimant gave you for this. Ask for the person by name.

Why the third check matters: cédulas are public. Anyone can look up a doctor's cédula on SEP and photograph a borrowed ID. Only the clinic's own line ties the person to this listing.

If the listing has no phone or email, or the number is dead, you may approve without check 3. You must then write an internal note (at least 20 characters) saying what you did instead, for example a video call with the doctor holding their cédula, or the clinic's website listing the claimant.

## Signals the queue shows

The database computes these when a claim is submitted, and again when you open it. They are hints, not proof.

- **Strong:** the account email equals the listing email. The account email is on the clinic website's own domain (not Gmail or Hotmail).
- **Useful:** the phone given equals the listing phone. The cédula matches our identity registry for this listing's doctor.
- **Red flags:** the cédula belongs to a *different* doctor in our registry. The listing already has an owner. Several people are claiming the same listing. The account has other claims or earlier rejections. The account is less than a day old. The legal name does not resemble the listing's doctor.

## Decisions

- **Approve:** needs all three checks, or checks 1 and 2 plus a written reason for skipping check 3. The claimant becomes owner (staff, for an authorised manager).
- **Ask for more:** write what you need (for example "a clearer photo of your INE" or "we could not reach the clinic at 656…; when can we call?"). The claimant sees your message on /dashboard and /claim and answers there. Only a claim back in *To review* can be approved.
- **Reject:** write the reason; the claimant reads it. They can submit a new claim after 30 days.

If a listing already has an owner, approving a second claim adds a co-owner. Contact the existing owner first.

## E-mails

Every step is e-mailed through GHL (`api/claim-notify.ts`, migration `0048_claim_emails.sql`). Claimant e-mails are bilingual, with Spanish first for a Mexican listing:

| When | To | Says |
|---|---|---|
| Claim submitted (or answered after "ask for more") | Claimant | We received it; we check your ID, your credential at the registry, and call the clinic at the listing's phone; 1–3 business days; link to the claim's status |
| same | Team (`CLAIM_NOTIFY_TO`) | A claim is waiting, with a link to /admin?tab=claims. Never the documents |
| Ask for more | Claimant | Your message, and a link to answer and upload |
| Approved (by a person or by the rules) | Claimant | Congratulations; links to the listing and the dashboard; first steps: photos, hours, services, plans |
| Every day at 15:00 UTC, if any claim is waiting for review | Team (`CLAIM_NOTIFY_TO`) | Each waiting claim (listing, name, days waiting, the rules' verdict), oldest first; nothing is sent when the queue is empty |
| Auto-approved | Team (`CLAIM_NOTIFY_TO`) | A claim was approved automatically; audit or undo it in /admin?tab=claims |
| Rejected | Claimant | Your reason, and that they may try again after 30 days |

The database queues each e-mail in the same transaction as the decision, so none is lost. The page sends it right away, and a daily cron sends anything left over. Each claim's **E-mails** section in the queue shows what was sent and any GHL error.

## Auto-approval (proposed, off)

[ADR 0024](adr/0024-claim-auto-approval.md), migration `0081_claim_auto_approval.sql` (not applied), rules in `shared/claimRules.ts`.

When every rule passes, the claim is approved without a person: a Mexican doctor's claim whose cédula is the one on file for the listing's registry doctor (and no one else's), whose legal name contains that doctor's full name, and whose confirmed sign-in e-mail **is** the listing's e-mail or is on the listing website's own domain (not Gmail and the like, not Doctoralia or Facebook, not an address or domain shared by more than three listings). Owner and staff claims, US claims and any claim with a red flag always come here.

| `CLAIM_AUTO_APPROVE` | What happens |
|---|---|
| unset or `off` (default) | Nothing. Every claim waits for a person |
| `shadow` | Each submitted claim is judged and the verdict recorded; nothing is granted. The claim shows what the rules would have done |
| `on` | Claims that pass are approved at once, up to `CLAIM_AUTO_DAILY_CAP` (default 10) a day; the rest wait here |

`CLAIM_DOC_READ=on` (separate flag, off) also has Claude read the photo ID and cédula document of a claim that passes every other rule, and holds the claim unless the registry doctor's name is on both, the cédula number matches, and the ID looks like an unedited, unexpired original. Only booleans are kept. It sends ID photos to Anthropic, so the claim form's privacy sentence and the privacy notice must change first (open question E10). Needs `ANTHROPIC_API_KEY`. Details in the ADR.

For an auto-approved claim the team gets a "Claim auto-approved" e-mail and the claim appears under **Auto-approved, to audit**. Open it, look at the photo ID, then **Mark audited**, or **Undo approval** with a reason. Undo removes the claimant's access and puts the claim back in *To review*; it is never auto-approved again, and the claimant hears from you only when you decide it.

Tests: `npx tsx scripts/claim-auto-selftest.ts` (no network) and `bash supabase/tests/claim-auto/run.sh` (throwaway Postgres).

## Not built yet

- Documents are not deleted automatically. Decide on a retention period (for example 90 days after the decision), and confirm the privacy notice covers ID documents (LFPDPPP) before this goes live.
- Nothing calls SEP or NPPES automatically. The reviewer checks by hand.
