# 0024. Approve the strongest listing claims without a person

Status: Accepted by Carlos on 19 Dec 2026 for the pilot ("Let the rules approve", at most 10 a day), replacing the 18 Dec decision to keep it off. Not switched on yet. Reading IDs with AI stays off · Proposed 17 Dec 2026 · Amends the "nothing is instant" rule of migration `0047` ([claim-verification.md](../claim-verification.md))

## Context

Since `0047` (PR 24) every claim waits for a person, who checks three things: the photo ID shows the legal name, the cédula or NPI is real, and the clinic confirms the claimant on a phone or e-mail **already on the listing**. `0047` replaced an earlier rule that granted a listing at once when the account's e-mail equalled the listing's e-mail. That rule was dropped because listing e-mails are scraped: an old, shared or agency inbox handed the listing to whoever held it, and nobody looked.

The queue is small today (3 claims waiting on 17 Dec), but we plan to invite about 12,000 doctors. A person per claim does not scale.

What we actually hold, checked in production on 17 Dec:

- **Cédulas:** 8,429, every one marked `source_published` (copied from Doctoralia and Star Médica listings). None was checked at SEP. SEP puts a reCAPTCHA on every lookup, so under [ADR 0002](0002-source-access-policy.md) we cannot call it.
- **NPI:** none. We hold no NPI data for US doctors. NPPES is not in the [sources register](../sources/README.md).
- **Listing e-mail:** on 315 of 12,637 live listings. **Website:** on 3,173, many of them Doctoralia, Facebook or a hospital's site shared by dozens of listings.
- Of the 8,424 listings linked to a doctor in our registry, **488** have an e-mail or an own-domain website that is not shared by more than three listings.

A cédula match proves little by itself: the cédula and the name are both public. It ties the claim to the right doctor. Only control of a channel on the listing ties the claimant to that doctor.

## Decision

Auto-approve a claim only when **all** of these hold. Anything else goes to the human queue exactly as today.

| Rule | What must be true |
|---|---|
| doctor | The claimant says they are the doctor. Owner and staff claims always go to a person |
| mexico | The listing is in Mexico. No US doctors are used for now (17 Dec 2026), so a US claim always goes to a person |
| registry | The listing is linked to exactly one doctor in our registry |
| cedula | The claim's cédula is on file for that doctor, and for no other doctor |
| name | Every word of the registry doctor's name is in the claim's legal name (accents, titles, word order ignored; at least two words) |
| channel | The confirmed sign-in e-mail **is** the listing's e-mail, or is on the listing website's own domain. Free mail (Gmail, Hotmail…) never counts for the domain test. Platform hosts (Doctoralia, Facebook, Wix…) never count. An address or domain on more than three live listings never counts (agency inboxes, hospital domains). The domain is counted whole: one hospital with a page per doctor on its own subdomain is one shared domain. It also never counts when someone other than MedSociety could have put the e-mail or website there: the listing was self-listed, is a doctor at a clinic, or has been edited by a person (the same doubts as `0085`, whose fuller record is used once it is applied) |
| documents | A photo ID and a cédula document were uploaded (already required to submit) |
| clean | The listing has no owner, no one else is claiming it, the account has no other open or rejected claim, no admin has undone an auto-approval of this claim, and no person has already rejected it or asked for more (also after it is sent again) |
| idcheck | Only with `CLAIM_DOC_READ=on` (below): Claude read the photo ID and the cédula document, the registry doctor's full name is on both, the claim's cédula number is on the cédula document, and the ID is an original that is not expired and shows no sign of editing |

`channel` does the job of the reviewer's call: it shows the claimant controls something already on the listing. `cedula` and `name` stop someone who controls a channel (a clinic's shared inbox, a colleague at the same domain) from taking a listing that is not theirs.

How it runs:

- **Off by default.** `CLAIM_AUTO_APPROVE` in Vercel: unset or `off` does nothing; `shadow` judges every claim and records the verdict but grants nothing; `on` grants. Turn on `shadow` first and compare its verdicts with the human ones, as [ADR 0012](0012-ai-match-scorer.md) did for the scorer.
- **Capped.** At most `CLAIM_AUTO_DAILY_CAP` (default 10) auto-approvals in any 24 hours. Past the cap a claim stays in the human queue.
- **Recorded.** Every verdict is a row in `claim_auto_decisions`: rule version, the rules that passed, the reasons it was held, the evidence (which channel, which domain, how many name words matched; never an ID number, an address or a document) and the time. The claim's history says `auto_approved` by `auto`.
- **The team hears the result.** One e-mail per claim: "New doctor approved" when the rules approve it, or "Claim needs you" with the reasons when they cannot. The doctor gets "approved", or "we received it" while a person looks.
- **Audited and undoable.** In /admin → Claims, an auto-approved claim shows its evidence, **Mark audited** (after an admin has looked at the ID), and **Undo approval**, which removes the ownership and everything handed on since (co-owners and staff, open invitations, clinic links, a clinic's right to edit), puts the claim back in *To review*, and is never auto-approved again.
- **Independent of the sign-in provider.** The rules are one pure function in `shared/claimRules.ts` over facts keyed on the sign-in e-mail, the cédula and the listing id. Only `claim_auto_facts` (Postgres) reads `auth.users`; moving to Cognito replaces that one function.

### Reading the documents (its own flag, off)

> **Amended 20 Dec 2026 (Carlos): with reading on, the documents are the proof.** Carlos asked for the ID to weigh more than the listing's e-mail: an ID that is the doctor's should be enough. So with `CLAIM_DOC_READ=on`, `idcheck` replaces `channel` instead of adding to it (rule version `claim-auto-v1+claim-docs-v2`). A Mexican doctor's claim is approved when the cédula is the registry doctor's and no one else's, the legal name matches, the sign-in e-mail is confirmed (`confirmed`), nothing is in the way (`clean`), and the AI finds the registry doctor's name on an original, unexpired, unedited photo ID and the claim's cédula number and name on the cédula document. The listing's e-mail no longer has to match; a claim from it still needs a matching ID, and a mismatched ID holds it. The documents are read for every claim that passes all the other rules (`readyForDocuments`), not only for those whose e-mail matched. The evidence records `proof`: `channel`, `documents` or both. Everything else below stands: the daily cap, the audit, undo, and the conditions before turning it on. The claim form shows the AI sentence when `VITE_CLAIM_DOC_READ=on`, so set it together with `CLAIM_DOC_READ` in one deploy. Risk 6 below is what this accepts.


`CLAIM_DOC_READ=on` adds the `idcheck` rule. For a claim that already passes every other rule, `api/_claimDocs.ts` downloads the photo ID and cédula files from the private bucket and sends each one, alone, to Claude (Anthropic API, `claude-opus-5-5`, structured outputs). Claude only reads: document type, the name and cédula number printed, and whether it looks expired, edited or not an original. The comparison is `checkDocuments` in `shared/claimRules.ts`. What Claude read is never stored, logged or e-mailed; the evidence keeps six booleans. HEIC photos, files over the API's 5 MB image limit, anything whose first bytes are not JPEG, PNG, WebP, GIF or PDF, a refusal and any API error all mean the claim goes to a person. A missing `ANTHROPIC_API_KEY` holds every claim. Each submission's files are sent at most once: `claim_auto_reads` notes the start before anything is sent, and a claim whose read was stopped goes to a person.

The call goes straight to Anthropic rather than through OpenRouter (which the site uses for other AI calls), so one company, not two, receives ID photos.

What it adds: a check that the person behind the claim holds an ID in the doctor's name, which `cedula` and `name` (both public facts) cannot give. What it does not: it cannot tell the doctor's own ID from a photo of it someone else has, and it is not a forgery lab. It narrows risk 2 below; it does not replace the audit.

Before turning it on:

- **Privacy.** ID photos would go to a third party. The claim form today says documents go to "a private store that only our verification team can open" (`account.claimDocsPrivacy`); that sentence and the privacy notice must change first (LFPDPPP), and someone must check Anthropic's commercial terms on data use and retention, and whether zero data retention is available to us. Open question E10.
- **Cost.** One request per file, two per claim, only for claims that pass every other rule.

The approval e-mail (bilingual, with the listing, the dashboard and three first steps) goes out the same way whether a person or the rules approved the claim.

## Risk accepted

1. **No person sees the photo ID before ownership is granted.** With `CLAIM_DOC_READ=on` an AI has read it and the name matched, but no person has looked. An auto-approved owner could hold a listing for up to a day before an admin audits it. Mitigated by the team e-mail, the audit list, undo, and the daily cap.
2. **Whoever controls the listing's published e-mail, or a mailbox on its own domain, and knows the doctor's public cédula and full name, gets the listing.** This is the case `0047` closed. The new rule narrows it (the cédula and name must also agree, shared inboxes and domains are excluded) but does not remove it. A former receptionist with the clinic's inbox is the realistic case.
3. **An auto-approval is not a licence check.** It never sets the Verified badge: that takes a named person's check at SEP ([ADR 0005](0005-meaning-of-verified.md), `0086`). Such a doctor manages the listing without the badge until someone records one.
4. **A brand-new account is not held for its age.** Real doctors sign up and claim in the same session (all three pending claims on 17 Dec did). The channel rule carries the weight instead.
5. **Edits made before an undo stay on the listing.** Undo removes access, not what was changed.
6. **With reading on, a photo of the doctor's ID is enough** (amended 20 Dec 2026). Doctors hand copies of their ID and cédula to hospitals, insurers, pharmacies and their own staff. Anyone holding such copies, the public cédula and the doctor's name can now claim a Mexican listing with no owner, from any confirmed e-mail. Before, they also needed the listing's own mailbox. The AI checks the ID is an unedited original in the doctor's name; it cannot tell who is holding it. A selfie with the ID, matched to its photo, would close most of this, but it is biometric data (sensitive under LFPDPPP) and is not built. Mitigated by the daily cap, the team's "New doctor approved" e-mail, the audit and undo.

## What it does not solve

The rule can only ever approve claims on the ~488 listings above, and only when the doctor signs in with that listing's address. **None of the 3 claims waiting on 17 Dec would pass:** two meet every rule except `channel` (Gmail sign-in; the listing has no e-mail and its website is a directory page), and one is on a listing not linked to our registry.

The step that would move most claims off the queue is a **one-time code sent to the listing's published phone** (SMS or WhatsApp, through GHL), which automates the reviewer's call itself. Most listings have a phone. That is a separate decision: provider cost, WhatsApp templates, and what to do when the published number is a hospital switchboard. It would plug into `channel` without changing the rest.

## Alternatives considered

- **Cédula and name only.** Rejected: both are public, so this is the "anyone can look up a doctor on SEP" hole from `0047`.
- **Exact e-mail match only (the pre-`0047` rule).** Rejected as it stood: it trusted scraped and shared inboxes with nothing else agreeing.
- **Check the cédula at SEP automatically.** Not allowed: SEP's lookup sits behind a reCAPTCHA (ADR 0002).
- **Rules in SQL.** Rejected: the rules would be tied to Postgres and to Supabase's `auth.users`, and the self-test could not run without a database.

## Consequences

- Migration `0081_claim_auto_approval.sql`: the audit table, the facts, documents, record and admin functions, two more outbox kinds (`team_auto_approved`, `team_needs_person`), and an undo that tells the team but not the claimant. Not applied.
- `api/claim-notify.ts` judges pending claims before it sends e-mails (it starts no new claim after 20 seconds, so the e-mails still go out), on the browser's ping after a submission and on the daily cron. With `CLAIM_DOC_READ=on` it reads documents through `api/_claimDocs.ts`, which adds `@anthropic-ai/sdk` as a dependency and needs `ANTHROPIC_API_KEY` in Vercel.
- `docs/claim-verification.md` describes both paths.
- The "nothing is instant" sentence in `0047` and `claim-verification.md` is read as "nothing is instant unless ADR 0024's rule passes".
