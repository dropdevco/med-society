# 0026. A clinic's Google Calendar is read for busy times only

Status: Proposed · Owner: Isaac · 28 Dec 2026 · Builds on [ADR 0025](0025-appointments.md) · How it works: [messaging/README.md](../../messaging/README.md#google-calendar), [API reference](../../messaging/api/README.md#google-calendar)

## Context

A clinic that keeps its schedule in Google Calendar had to copy every busy hour here, or patients were offered times it doesn't have. Our patients plan a trip around the answer.

## Decision

- **We read when someone is busy, and nothing else. We write nothing to Google** (Isaac, 26 Dec). No titles, no patients, no notes. Google gets which calendars and which dates we ask about, never who asks or what for.
- **Two permissions:** `calendar.events.freebusy` (when a calendar is busy) and `calendar.calendarlist.readonly` (the names of the calendars, to choose from). Neither can read an event or change one.
- **One connection per clinic,** made in Appointment settings by whoever keeps those settings. They choose which calendar is whose, one by one. Nobody chosen means nothing asked.
- **Patients just see fewer times.** They aren't told why. The time is checked again when they send the request.
- **The clinic is warned, never stopped.** A request in a busy time says "Busy in Google Calendar", because the front desk may have put it there for that very patient. The confirm step of ADR 0025 stays.
- **The clinic's team and its doctors see when one of them is busy** on that person's day (Isaac, 30 Dec): only inside the hours they keep there, as "Busy in Google Calendar". The settings page says so.
- **When Google can't be read, patients can still ask,** and the clinic is told the calendar wasn't checked. Not known is never shown as free to the clinic.
- **Only for those who see one patient at a time.** "Busy" can't say how many of several places are left.
- **What we keep:** the connection, encrypted with a key the database doesn't have, and whose calendar is which. Busy times are held in the API's memory for up to two minutes and never stored or logged.
- **Disconnecting deletes both and tells Google.**

## What this leaves for later

- Outlook; Apple's calendar. Microsoft offers no such reading for personal accounts.
- Putting our appointments in the clinic's calendar. It would send Google what a patient booked, so it needs its own decision.
- Skipping the confirm step for a connected clinic.

## Consequences

- While the Google app is in testing, only accounts on its list can connect, and each has to connect again every seven days. Clinics need the app published, and Google's review if it asks for one (M34).
- Google may mark all-day events as "Free", so a vacation may not count until it is set to "Busy" there. The settings page says so.
- If two clinics connect the same Google account, one disconnecting ends it for both. The other is told to connect again.
- Losing the key means every clinic connects again; nothing else is lost.
- On AWS it needs `0003_google_calendar.sql`, and the four `MESSAGING_GOOGLE_*` settings, which [`google-calendar.sh`](../../messaging/infra/README.md#google-calendar) saves. Without them it is off and nothing about it shows.
