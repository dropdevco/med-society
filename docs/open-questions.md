# Open questions

Decisions and checks that are waiting on someone.

Questions are answered on the private Open Questions page; this file mirrors it. Answered ones move to [Settled](#settled) with the date. Some follow-ups for leadership are in a separate private doc (the leadership follow-ups doc).

When work raises a new question that isn't answered right away, it's added here in the same format.

This repository is public: no keys, personal data or security details here.

Last updated 17 December 2026.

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

## My trips

## Hotel amenities

## Adding doctors

### A1 · Who may add doctors by telling Claude?
The teammate who asked for this is not an admin, so the connector refuses them. Adding them to `app_admins` lets them do it, and also opens all of /admin to them: claim ID documents, billing, analytics, feedback. Leaving them out means only current admins use it, and the teammate sends the details to an admin. Never lend an admin's key: what they did would be recorded as that admin. See [add-doctor-claude.md](add-doctor-claude.md). *Since 4 Dec.*

**Answer:** 

### A2 · Is the team on a shared Claude plan?
A Claude Team or Enterprise plan gives every member the same connector credential, so every member would add doctors as one admin. If the team is on one, each admin needs a personal Claude account for this, or the connector needs its own sign-in instead of a key. *Since 5 Dec.*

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

### E9 · Claim auto-approval
Do we approve the strongest claims without a person? [ADR 0024](adr/0024-claim-auto-approval.md) proposes a narrow rule (cédula on file, full name, and the sign-in e-mail is the listing's e-mail or on its own website domain), off by default, with a shadow mode, a daily cap, an audit list and undo. It reverses part of the "every claim is reviewed" rule of `0047`, and accepts that no one sees the photo ID before the listing is handed over. It would only ever cover a few hundred listings; the bigger step is a one-time code to the listing's published phone, which needs its own decision.
*Why it matters:* the claim queue grows with every doctor we invite. *Since 17 Dec.*
*19 Dec, answered (Carlos):* yes, the rules approve clear cases, at most 10 a day. AI reading of IDs (E10) stays off. Not switched on yet.

**Answer:** 

### E10 · May an AI read the claim ID photos?
Built, off: with `CLAIM_DOC_READ=on`, Claude (Anthropic API) reads the photo ID and cédula document of a claim that already passes every other auto-approval rule, and the claim is held unless the name and cédula number match ([ADR 0024](adr/0024-claim-auto-approval.md#reading-the-documents-its-own-flag-off)). Nothing read off a document is stored. To turn it on: change the claim form's sentence that only our team opens the documents, update the privacy notice (LFPDPPP), check Anthropic's commercial terms on data use and retention (and zero data retention), and add `ANTHROPIC_API_KEY` in Vercel.
*Why it matters:* it is the only automatic check that the claimant holds an ID in the doctor's name. *Since 17 Dec.*
*17 Dec, direction:* Anthropic should not keep the documents. Ask Anthropic for zero data retention (ZDR) and switch reading on only once it is approved; then remove the model fallback so a refused document goes to a person. Our own copies are deleted 90 days after a claim stops needing them ([claim-verification.md](claim-verification.md#document-retention)). Still open: who asks Anthropic, and the lawyer's check of the privacy text.

**Answer:** 

## Settled

| # | Question | Answer | Date |
|---|---|---|---|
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
| E3 | What does "Verified" mean? | A named person checked the doctor's licence at the official registry, on a recorded date. Free, never sold. CONACEM counts only when a person has confirmed it is the same doctor; payment and copied numbers never set it. [ADR 0005](adr/0005-meaning-of-verified.md) lists what is built and what is left | 18 Dec |
