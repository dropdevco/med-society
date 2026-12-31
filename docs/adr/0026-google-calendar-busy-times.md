# 0026. Google Calendar, a doctor's own or a clinic's, is read for busy times only

Status: Proposed · Owner: Isaac · 28 Dec 2026, doctors' own added 30 Dec · Builds on [ADR 0025](0025-appointments.md) · How it works: [messaging/README.md](../../messaging/README.md#google-calendar), [API reference](../../messaging/api/README.md#google-calendar)

## Context

A clinic that keeps its schedule in Google Calendar had to copy every busy hour here, or patients were offered times it doesn't have. Our patients plan a trip around the answer.

## Decision

- **We read when someone is busy, and nothing else. We write nothing to Google** (Isaac, 26 Dec). No titles, no patients, no notes. Google gets which calendars and which dates we ask about, never who asks or what for.
- **Two permissions:** `calendar.events.freebusy` (when a calendar is busy) and `calendar.calendarlist.readonly` (the names of the calendars, to choose from). Neither can read an event or change one.
- **Each doctor connects their own** (Isaac, 30 Dec), once, on "My calendar", and ticks which of their calendars count as busy (their main one does from the start). It is used at every clinic they take appointments at, and no longer at one they leave or one whose listing is taken down. Only the doctor can connect it, see its calendars or end it. Managing a doctor's listing isn't enough: the clinic can't do it for them.
- **A clinic can connect one too,** in Appointment settings, for departments and for doctors who haven't. Whoever connects it sees its calendars' names and chooses which is whose. Colleagues who keep the settings see that it is connected and for whom, and can end it or connect theirs in its place; then only the choices they can see too are kept.
- **A doctor's own wins** over what the clinic chose for them. The clinic's choice is kept, unused, and counts again if the doctor disconnects or ticks none. If Google refuses the doctor's, they are "not checked"; the clinic's isn't used in its place without a word.
- **The clinic sees who is connected** (by the doctor, by the clinic, or not at all), never a doctor's calendar names or what they are busy with.
- **Patients just see fewer times.** They aren't told why. The time is checked again when they send the request.
- **The clinic is warned, never stopped.** A request in a busy time says "Busy in Google Calendar", because the front desk may have put it there for that very patient. The confirm step of ADR 0025 stays.
- **The clinic's team and its doctors see when one of them is busy** on that person's day (Isaac, 30 Dec): only inside the hours they keep there, as "Busy in Google Calendar". The settings page says so.
- **When Google can't be read, patients can still ask,** and the clinic is told the calendar wasn't checked. Not known is never shown as free to the clinic.
- **Only for those who see one patient at a time.** "Busy" can't say how many of several places are left.
- **What we keep:** the connection, encrypted with a key the database doesn't have, and whose calendar is which, or which of theirs a doctor ticked. Busy times are held in the API's memory for up to two minutes and never stored or logged.
- **Disconnecting deletes both and tells Google,** unless the same Google account has another connection here: Google would end that one too, so it is told when the last one goes.
- **Connecting another Google account in place of one tells Google to forget the first,** on the same terms. To tell accounts apart we keep a fingerprint of the main calendar's id, made with that same key, never the address. When Google doesn't say which account it is, nothing is forgotten, because it may be the same one.
- **A doctor is alerted** when somebody else books, moves or cancels an appointment with them, because nothing of it shows in their Google Calendar. The alert says only that there is news.

## What this leaves for later

- Outlook; Apple's calendar. Microsoft offers no such reading for personal accounts.
- Putting our appointments in anyone's Google Calendar, even as a plain "Busy". It would tell Google when a patient is seen, so it needs its own decision.
- Skipping the confirm step for a connected clinic.

## Consequences

- While the Google app is in testing, only accounts on its list can connect, and each has to connect again every seven days. Clinics need the app published, and Google's review if it asks for one (M34).
- Google may mark all-day events as "Free", so a vacation may not count until it is set to "Busy" there. The settings page says so.
- If two people here connect the same Google account, one disconnecting ends it for both. The other is told to connect again.
- Losing the key means every clinic and doctor connects again; nothing else is lost.
- A clinic with a hundred doctors may have a hundred connections. Only those that matter for the question are asked, twenty at a time; those not reached in about four seconds are "not checked".
- On AWS it needs `0003_google_calendar.sql`, and the four `MESSAGING_GOOGLE_*` settings, which [`google-calendar.sh`](../../messaging/infra/README.md#google-calendar) saves. Without them it is off and nothing about it shows.
