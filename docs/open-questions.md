# Open questions

Decisions and checks that are waiting on someone. Add to this list when work raises a question that is not answered right away; when one is settled, move it to [Settled](#settled) with the date and the answer.

This repository is public: no keys, personal data or security details here.

Last updated 29 November 2026.

## Hotel and flight booking

| # | Question | Why it matters | Since |
|---|---|---|---|
| B1 | What margin should hotel prices carry? 15% is a placeholder (`NUITEE_MARGIN_PERCENT`) | It is our revenue per booking; with no margin most sandbox offers were under the public selling price | 28 Nov |
| B2 | What margin should flights carry? Unset means 0 (`NUITEE_FLIGHT_MARGIN_PERCENT`) | Same | 29 Nov |
| B3 | Which legal entity sells and gets paid, and does a travel lawyer clear in-site booking and showing airfare (California seller-of-travel)? | Blocks selling flights to the public, and real hotel bookings | 28 Nov |
| B4 | LiteAPI in writing: refunds, chargebacks, cancellation liability, payouts to a Mexican entity, acting without a travel registration | Needed for B3. See [travel-booking.md](travel-booking.md) | 28 Nov |
| B5 | Do LiteAPI's terms allow us to keep their hotel facilities in our database and show them beside a Booking.com link? | We now store them (migration 0060) | 29 Nov |
| B6 | When do we apply to Booking.com through CJ, and to Travelpayouts for flights? | Both can earn without any booking code | 23 Nov |
| B7 | Do we get a live LiteAPI key, and ask for production flights (a separate activation)? | Sandbox prices are not real | 29 Nov |
| B8 | Which Vercel settings do we switch on, and when? Hotel rates, hotel booking, flight search, flight booking are all off in production | Nothing new is visible to the public until then | 29 Nov |
| B9 | When does the Flights tab become visible (`VITE_FLIGHTS_TAB`)? | Hidden on purpose today | 27 Nov |
| B10 | Southwest and VivaAerobus never appear in sandbox fares. Do they with a live key? If not, where do we get them? | Both matter for these routes | 29 Nov |
| B11 | Contact Hyatt Place Tijuana and Wyndham Garden Tijuana directly? Neither is in LiteAPI | No price or amenities for them | 28 Nov |
| B12 | Real bookings still need: recording on the server inside the booking call, terms at checkout, Content-Security-Policy hosts, someone to answer travellers | Full list in [travel-booking.md](travel-booking.md) | 28 Nov |
| B13 | Apply migration 0061 (bookings table) to production? | My reservations and the confirmation e-mail need it | 29 Nov |
| B14 | Does our GoHighLevel token have permission to add contacts and send e-mail, and which address should confirmations come from? Then switch on `BOOKING_EMAIL` | No confirmation e-mail has been sent yet | 29 Nov |
| B15 | May traveller e-mail addresses go into GoHighLevel as contacts, and does the privacy policy say so? | Sending through GoHighLevel creates a contact | 29 Nov |
| B16 | Who signs up for the Apple Developer Program (US$99 a year) and a Google Wallet issuer account, and under which legal entity? | Wallet passes cannot be built without them. See [wallet-passes.md](wallet-passes.md) | 29 Nov |
| B17 | Does Google allow a traveller's name and booking number on a wallet pass, and do the LiteAPI terms allow airline and hotel names and logos on one? | Decides what the pass can show | 29 Nov |
| B18 | Should the listing "Wyndham Garden Tijuana" be renamed? The booking supplier calls the same property (same phone and street number) "Hotel Palacio Azteca Tijuana, Trademark by Wyndham" | Guests would see one name on our page and may see the other on a voucher | 29 Nov |
| B19 | Is the team reopening D9 (trip layer in V3) to build My trips now? | Decides whether the itinerary (see [roadmap/trip-itinerary.md](roadmap/trip-itinerary.md)) is built before V3 | 29 Nov |
| B20 | May a shared trip link ever show the doctor and specialty, or only "Appointment" and the time? | Health details shared with family; part of the D7 HIPAA review | 29 Nov |

## Hotel amenities

| # | Question | Why it matters | Since |
|---|---|---|---|
| H1 | Who confirms wheelchair access, grab rails and elevators with each hotel? The supplier's list is not verified | A patient may depend on it after surgery | 29 Nov |
| H2 | Who confirms which hotels run a clinic or border shuttle, take recovering patients, have a nurse on call or English-speaking staff, and ticks them in Admin? | The supplier does not report these, so those filters stay empty | 29 Nov |
| H3 | How often should `scripts/hotels/amenities.ts` be re-run? It is run by hand | Amenities change | 29 Nov |

## Elsewhere

These come from earlier notes and may be out of date: check before acting.

| # | Question | Noted |
|---|---|---|
| E1 | Which site e-mails actually send in production, and are they all moved to the agreed sender? | 20 Oct |
| E2 | Is the plan-billing setup finished ([ghl-billing-workflows.md](ghl-billing-workflows.md))? | 17 Oct |
| E3 | What does "Verified" mean ([ADR 0005](adr/0005-meaning-of-verified.md))? | open |
| E4 | Meta Conversions API: who provides the token and test code so it can ship? | Nov |
| E5 | ACERBAC site: contact details and the pending member listings | Nov |
| E6 | Did the directory's occasional server errors stop after the search fix? | 9 Nov |
| E7 | Pull request 41 (docs) is still open: merge or close? | 29 Nov |

## Settled

| # | Question | Answer | Date |
|---|---|---|---|
| B21 | Activities on a trip: our own curated list, or a supplier? | Our own curated list per city, written and published by the team in Admin → Things to do. No affiliate for now | 29 Nov |
| T4 | Who confirms a patient's appointment date? Can companions edit a trip? | The MedSociety team, in Admin → Trip requests (clinics still don't see requests). Yes: invite links the owner sends themself, one use each | 29 Nov |
| | | | |
