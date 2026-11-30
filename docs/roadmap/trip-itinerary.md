# My trips: one itinerary for the doctor's visit, hotel, flights and the rest

Status: **T1–T4 built (T3 without reminders), not live** (29 November 2026), behind `VITE_TRIPS=on`, at the user's request after the conflict with D9 below was raised. Migration `0062_trips.sql` is written and tested but not applied to production, and it needs 0061 first. T2–T4 are not built.

## The idea in one paragraph

A patient's trip is a container with a city and dates. Everything they do for it, whether booked through MedSociety or not, lands in it as an item on a day-by-day timeline: the doctor's visit, the hotel, the flights, crossing the border, rides, meals and activities. Each item keeps its own rules. Moving the appointment never touches the hotel booking, and cancelling a flight never cancels the hotel. The site's job is to **notice when the pieces no longer fit**, for example "your hotel ends the night before your new appointment date", and offer the fix. None of the products we studied does that.

## What we learned from others

Researched 29 November 2026, from public pages only.

| Product | What we copy | What we avoid |
|---|---|---|
| **Airbnb** (May 2025 Trips redesign, 2026 map and shared itinerary) | A trip is made automatically from the first booking. Instructions arrive shortly before they are needed (check-in about 48 h before). A map of the trip with travel times from your stay. Per-reservation invites that expire after the stay and can be revoked. | Guests couldn't find check-in instructions after the redesign, so the next important thing must be pinned at the top. Every co-traveller needs an account. |
| **TripIt** | A trip can exist with only dates and a place. Items join a trip by overlapping dates. Manual "plans" with a type, time, address and confirmation code. Read-only share links that need no account. "Go now" reminders. | Automatic import that guesses wrong. We show where each item came from and whether it is confirmed. |
| **Expedia** | An empty trip with just a name, which you fill later. "Manage booking" on each item. | Packages that lock parts together: changing one part means phone calls and losing the discount. |
| **Google Trips** | Nothing: it was retired in May 2023. | Building on someone else's trip feature. We own the data. |

None of them warns about gaps or conflicts between items. That is our addition, and it matters more for a medical trip, where the appointment date often moves.

## How it works for the patient

### Where it lives

The hamburger menu gets **My trips**, which replaces **My reservations**. Reservations become items inside trips, and a second tab, *All bookings*, keeps today's flat list for people who just want their tickets.

### Three ways a trip starts

1. **From the doctor.** After a patient sends an inquiry, the confirmation offers "Plan your trip to Tijuana". The trip is created with the clinic as its anchor and the appointment marked *Requested*.
2. **From a booking.** A hotel or flight booking creates a trip, or joins one whose dates and city overlap. If two trips could fit, we ask the patient; we never guess silently.
3. **By hand.** "New trip": a city and dates, nothing else required. This covers the patient whose appointment wasn't made through MedSociety, or who has no appointment yet.

A trip is named after its city and dates ("Tijuana, 12–15 Mar") and can be renamed.

### What an item is

| Kind | Where it can come from | What the patient can do |
|---|---|---|
| Doctor's visit | An inquiry through us (*Requested*, later *Confirmed by the clinic*), or added by hand ("I have an appointment with…") | Change the date or time. For a visit through us, this sends the clinic a message rather than silently changing it |
| Hotel | Booked on MedSociety (live status, cancel within the rate's rules), or added by hand (a Booking.com stay, a relative's house) | Manage or cancel a booking made with us; edit a hand-added one freely |
| Flight | The same as a hotel | The same as a hotel |
| Getting there | Border crossing (San Ysidro, PedWest, Bridge of the Americas), ride or car | Edit freely |
| Activity, meal or note | By hand now; picked from a curated list later | Edit freely |

Every item shows a small label for where it came from: **Booked on MedSociety**, **Requested**, **Confirmed by clinic** or **Added by you**. This means nobody mistakes a note for a confirmed booking.

### The trip page

- **Next up**, pinned at the top: the next thing to do with its time, address and one main button (directions, ticket, check-in details).
- **A day-by-day timeline** between the trip's dates. The appointment day is highlighted, and days with nothing planned say so.
- **Checks**, shown as gentle cards and never as blocks:
  - the hotel doesn't cover the night before or after the appointment
  - the flight lands after the appointment starts, or leaves before it ends
  - the appointment moved outside the trip's dates ("Move the trip to 14–17 Mar?")
  - no way back booked
  - a procedure with a recovery time is followed by a flight too soon. This one comes later and needs medical wording reviewed.
- **A map** of the trip's places, locked to the city as every map is (the maps rule), with the drive time from the hotel to the clinic.
- **The day before** the appointment: the clinic's address and arrival notes, plus crossing tips for that border port.

### Sharing with family

- A read-only link that needs no account, which the owner can switch off. It stops working a week after the trip ends.
- By default the link **hides the medical part**: the appointment shows as "Appointment, 10:00, Zona Río", without the doctor or specialty. The owner can choose to show it. Health details are not shared by accident; see the HIPAA note under D7.
- Companions who can edit come later. They need accounts.

## Data

This needs a new migration, about 0062. It depends on 0061 (travel_bookings) being applied first.

```
trips        id, user_id, name, region, starts_on, ends_on, share_token (null = not shared),
             share_medical bool, created_at, updated_at
trip_items   id, trip_id, kind (visit|hotel|flight|crossing|ride|activity|meal|note),
             source (booked|requested|manual), booking_id → travel_bookings,
             inquiry_id → patient_inquiries, provider_id, hotel_id,
             starts_at, ends_at, title, place, lat, lng, confirmation, notes, status
```

- Trips need a signed-in owner. A booking made as a guest already reaches the account through its confirmed e-mail (as `my_travel_bookings()` does), and joins a trip the first time the owner opens My trips.
- RLS: the owner reads and writes their own trips. The share link reads through one `security definer` function that removes medical fields unless `share_medical` is set.
- Hand-added items are typed by the patient, so they are kept to plain text with length limits.

## Phases

### What T1 is, as built

- `/trips` lists trips (coming up, past) with an *All bookings* tab, which is the old My reservations list. `/trips/:id` is the day-by-day timeline. The menu shows **My trips** instead of **My reservations** when the flag is on.
- When My trips loads, a reservation that isn't in a trip joins one in the same city whose dates it touches (a day either side counts, and the trip grows to fit, up to 60 days). If there is no such trip, it starts one; if it fits two, the traveller picks. This is `placeBookings` in `src/utils/itinerary.ts`, and `npx tsx scripts/trips-selftest.ts` checks it.
- Typed-in items are visit, hotel, flight, crossing, ride, activity, meal and note, each with a day, time, place, confirmation number and notes. A hand-added hotel can have a check-out day and then shows on every night.
- A booked item is never copied: the ticket is read live from `my_travel_bookings()`, so a cancellation shows. "Remove from trip" leaves the booking as it is.
- On the trip page: "Next up", a note when there is no doctor's visit, and a note listing anything outside the trip's dates with a button to stretch the trip.
- Not in T1: inquiries becoming visits automatically, conflict checks between items, the map, sharing, reminders.

### What T2 adds, as built (29 November 2026, not committed when written)

- Migration `0063_trip_requests.sql`: `my_patient_inquiries()` lists the signed-in person's own questions to clinics (who, when, status; never the message or contact), and a requested visit may have no date yet.
- After sending a question to a clinic, the patient is offered "Plan your trip to {city}" (`/trips?plan=<provider id>`). My trips lists questions from the last 120 days that aren't in a trip, each with "Add to {trip}" and "New trip for this visit". In the trip it shows under *Waiting for a date* until the patient sets one; the clinic is not told.
- Checks (`tripChecks` in `src/utils/itinerary.ts`), each with a fix and a hide button that remembers per trip in the browser:
  - the flight lands too close to a visit (60 minutes from TIJ or CJS, 150 from SAN or ELP for the border)
  - the flight home leaves before a visit is likely done (about two hours for a timed visit; any time that day for an untimed one)
  - a booking in the trip was cancelled
  - no place to stay, or the first run of nights without one
  - a flight in but none home
- Still not built: the clinic confirming a date (T4), the map, sharing and reminders (T3).

### What T3 adds, as built (29 November 2026)

- Migration `0064_trip_share.sql`. `trip_share_set()` turns a read-only link on or off. Its 64-character random token is regenerated when sharing is turned off and on again. `shared_trip(token)` is the only way in. It never returns booking numbers, prices, e-mail, room or typed-in confirmation numbers. Unless the owner ticks "Show who the appointment is with", it also leaves out the doctor's visit title, place and listing, and every item's notes. The link stops working a week after the trip ends.
- `/share/:token` is the family's page. It is read only, needs no account, is marked `noindex`, and ends with a "Find a doctor" invitation. The owner's Share panel has Copy, Send (the phone's share sheet), See what they see, and Stop sharing.
- A trip map, loaded only when someone presses "Show the trip on a map", because Google bills per map load. It shows hotels (matched by name to our hotels list), clinics (from the visit's listing), our airports, and the region's border crossings. It is locked to the trip's area like every map on the site, and it gives the straight-line distance from the hotel to the clinic. Places typed in by address aren't placed, since that would need a paid geocoding call.
- **Not built: the day-before e-mails.** They wait for open question B14 (GHL sender and permission), and sending real e-mails needs the user's go-ahead.

### What T4 adds, as built (29 November 2026)

Decided with the user the same day: the team confirms dates, activities are our own list, and companions can edit.

- Migration `0065_trip_t4.sql`.
- **Confirmed dates.** The team records the date a clinic gave in Admin → Trip requests, through `admin_request_confirm`. Every trip item linked to that request becomes "Confirmed by the clinic" with that day and time. A trigger keeps it so: a patient can't move a confirmed date or type a confirmed one. Any note for the patient ("bring your X-rays") shows on the visit. Clinics still don't see requests, and nothing is sent to them.
- **Things to do.** `trip_activities` holds a short list per city, written and published in Admin → Things to do. Eight drafts were seeded and must be checked before publishing; they have no map positions yet. The trip page shows the published ones with "+ Add", which opens the add dialog with the name and place filled in.
- **Companions.** The owner makes a one-use invite link under "Who's coming" and sends it themself; no e-mail is sent. The companion opens `/trips/join/:token`, signs in and joins. Companions can add, change and remove items and see the trip's bookings (without price or manage token, via `trip_bookings`). Only the owner can rename the trip, change its dates, share it, invite, or delete it. The owner can remove a companion, and a companion can leave.
- Not built: activities from a supplier, and e-mailing invites (both wait on B14 or a new decision).

### T5: the AI trip planner, as built (29 November 2026, not deployed)

The traveller asks in their own words, the AI proposes the visit, hotel, flights, crossing, rides, meals and things to do, and the traveller ticks what goes in the trip. Nothing is booked or paid for. Other AIs get a draft through MCP without an account. Changing a real trip with the traveller's sign-in (OAuth through Supabase Auth) is built but held back, because such a token is not limited to trips. The trip checks now also see typed-in flights written as `DEN → SAN` with times, and a typed-in flight home with no times. Migration `0066_trip_proposals.sql` is applied to production, and the feature is behind `VITE_TRIP_AI` / `TRIP_AI`. The full design, the model and cost, and what the model sees are in [ai-trip-planner.md](ai-trip-planner.md).

| Phase | What | Depends on |
|---|---|---|
| **T1** | Trips, hand-added items, existing reservations pulled in, the timeline, the My trips menu entry. Hidden behind a flag, like Flights | 0061 applied; the decisions below |
| **T2** | New bookings and inquiries join or create a trip automatically; the checks; "Plan your trip" after an inquiry | T1 |
| **T3** | Share link with the medical part hidden, the map, day-before e-mails through GHL | T2; GHL sender (B14) |
| **T4** | Clinic-confirmed appointment dates, changing the appointment by messaging the clinic, a curated activities list, companions who can edit | Doctor-side scheduling (D2), conversations (D7) |
| **T5** | The AI trip planner on the site and through MCP ([ai-trip-planner.md](ai-trip-planner.md)) | T1–T4; 0066. Account connections for other AIs are held back |

## Decisions this needs

1. **The meeting decisions put the trip layer in V3 (D9) and appointment booking after V1 (D2).** Hotels and flights already went ahead of that, and My trips goes further. Is the team reopening D9, or does My trips wait? T1–T3 don't need appointment booking: the visit comes from an inquiry or is typed by the patient. T4 does need it.
2. **Can a trip be shared with medical details at all?** The proposal hides them by default and lets the owner opt in. This should go through the HIPAA review from D7.
3. **Do activities come from a curated list we own, or from a supplier?** LiteAPI has no activities; Viator and GetYourGuide have affiliate programmes. Hand-added activities only until this is decided.
