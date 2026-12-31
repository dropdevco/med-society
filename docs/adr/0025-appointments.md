# 0025. Appointments stand on their own: the patient picks an open day, the clinic confirms

Status: Proposed · Owner: Isaac · 26 Dec 2026 · Builds on [ADR 0017](0017-messaging-own-database.md) and [ADR 0022](0022-messaging-every-doctor-every-patient.md) · How it works: [messaging/README.md](../../messaging/README.md#appointments), [API reference](../../messaging/api/README.md#appointments)

## Context

Most of our patients travel to the clinic, some from far away, and plan weeks or months ahead. They need to choose the day around their trip. A first version, built on 25 December and never released, had the clinic offer a few times inside the conversation; that fits a patient who lives nearby, and it made a conversation a condition for an appointment.

Clinics also differ. An X-ray may be a walk-in at one and by appointment at another; a check-up may be with one of two doctors, a scan with a department and no doctor at all.

## Decision

- **The clinic manages them in a list or a month, not an hourly grid** (Isaac, 26 Dec). Requests to answer come first in both. A grid with a column per doctor can't be read with 100 doctors or on a phone, and is mostly empty while the clinic keeps its full schedule elsewhere; it is worth another look now that a clinic can connect its Google Calendar ([ADR 0026](0026-google-calendar-busy-times.md)).
- **One doctor's day can be read whole** (Isaac, 30 Dec). A doctor starts on their own appointments; the front desk starts on everyone's and can choose one person. For one person, today in the list and any day of the month also show the free time between visits and when their Google Calendar says they are busy, inside their hours and never why. Free time is named only when it is known: not if the calendar can't be read, nobody has said their hours, or they see several patients at once.
- **An appointment needs no conversation, and makes none.** It has its own pages: *Book an appointment* on a listing, *My appointments* for the patient, *Clinic appointments* for the clinic. They meet in a link, "Ask a question", and in Messages, which show the appointments of the two sides (Isaac, 26 Dec). The patient has a card in the conversation with that clinic, to read, or a line in the list if they never wrote to it. The clinic's team and its doctors have the same card and can confirm, decline or cancel on it. A card is not a message: it is the appointment itself, shown there.
- **Only claimed listings in Mexico take appointments** (Isaac, 26 Dec; in Mexico because all our doctors are, for now). Somebody at the clinic has to answer, and at a listing nobody runs nobody would. Until a clinic is claimed and has set them up there is no booking button on its page, and the API refuses. A doctor is booked at the claimed clinics they work at, or at their own listing if they have claimed it and none of those is. Messages are not limited this way.
- **The patient chooses, from every time the clinic has open,** up to 12 months ahead, with up to two backup times.
- **The clinic confirms.** Nothing is booked until it does, because most clinics keep their real calendar somewhere we can't see, and a patient could travel for a time that was already given by phone. The pages say "Don't book travel until the clinic confirms". When the patient has no preference, the clinic is offered only the doctors who are in and free at the time it picks, and the API refuses anyone else (Isaac, 26 Dec); a time nobody can take can't be confirmed. When the patient chose the doctor, a day off added later doesn't stop the clinic from confirming.
- **"Not available" can close the day** in the same step, so the next patient isn't offered it. When nobody there could take it, the clinic is closed that day; otherwise only those the patient could have seen.
- **Asking for another time keeps the one they have** until the clinic confirms the new one.
- **Each clinic sets up its own rules:**
  - what patients can come for, how long each takes, the time left free after each one, a note for the patient, and whether it needs an appointment or patients just walk in;
  - who each one is with: one or more doctors, a department, or the clinic as a whole;
  - the weekly hours of each doctor and department (or the clinic's), how many patients at once, days off, and extra open days with their own hours. Someone can be in only on extra days, such as a specialist who comes one Saturday a month;
  - how soon and how far ahead patients can ask, and whether it takes requests here at all.
- **A request not answered in 8 of the clinic's working hours is late,** counted as for messages. The clinic sees it marked; the patient is told the clinic hasn't answered yet and that the request still stands. It is on screen only: nothing is sent ([ADR 0021](0021-messaging-status-and-urgent.md)).
- **Nobody can ask until the clinic has set its appointments up** (Isaac, 30 Dec; before, a claimed clinic took requests at once). Being claimed isn't enough: a request nobody at the clinic is expecting is a patient left waiting. Its settings start filled in, with one consultation in the opening hours of its listing, so opening is one look and one button; its own save is the only thing that opens it, and the database refuses anything else. With no hours known, any day can be asked for, and the page says so.
- **The database keeps the promises:** a time is never given to more patients than the clinic said it can see at once, and a save from an out-of-date settings screen is refused.
- **The hours are read on the clock of where the listing is.** If our team corrects that place, the settings follow, and new times are offered on the new clock. What was already asked for or booked keeps its moment and the clock both sides were told it in, which each one names.
- **Who:** the clinic's team and every doctor there see and answer its appointments, as with messages. The team changes the settings, and a doctor those of their own listing.
- **Doctors keep their own hours, days off and extra days** (Isaac, 31 Dec). This changes the first version of this decision, where only the clinic set them: a doctor who can't come on Thursday no longer needs the front desk to say so. On *My hours*, at each clinic they work at, a doctor changes theirs and nothing else. It counts at once, with nobody to approve it. What is already booked stays, and the doctor is told how many are now outside their hours. The clinic's team can still change everyone's, and each side sees what the other changed and when; the last to save wins, but never from an out-of-date screen. What patients can come for, with whom, how soon and how many at once stay the clinic's, so a doctor's hours alone never open appointments with them.
- **Hours for each kind of appointment** (Isaac, 31 Dec): check-ups in the morning, X-rays in the evening. Anyone who does more than one thing, a doctor or a department, can have each offered at any time of their usual week, as before, or only at certain hours of it. Those hours only ever narrow the week: a day someone stops coming is gone from everything they do, without changing each kind. Days off are for everything too, and so is an extra day, with the hours that day has. The doctor sets them on *My hours* and the clinic in its settings, under the same rules as the rest. In the clinic's settings, each thing patients can come for says when each person it is with does it, with a link to change that. We considered a separate calendar for each kind, and didn't: one person can't be in two places, so their appointments of every kind have to fill the same time.
- **Kept in the messaging database,** not Supabase: what someone books says something about their health. The privacy agreement, the audit log, the patient's copy and deletion, and alerts that never say what is waiting all apply.
- **Asking for deletion cancels what is ahead** (Isaac, 30 Dec): when the patient asks, not when the deletion runs 7 days later, so the clinic can still see which appointment it was after its alert. The patient is told before they confirm. Cancelling the deletion doesn't bring appointments back, and none can be asked for meanwhile.

## What this leaves for later

- **Instant booking.** It needs the clinic's real calendar. Google Calendar can be connected, for busy times ([ADR 0026](0026-google-calendar-busy-times.md)); whether the confirm step can then be skipped is open (M32).
- **Telling the medical record.** Appointments live here and the record keeps no calendar (the team, 29 Dec, M32); it is to be told only the day of a consultation or surgery. How the two match a case, a clinic and a doctor is still to agree.
- **Reminders** (M31).
- **My trips** still knows nothing of these appointments (M19).

## Consequences

- A clinic has to answer each request. Until it connects a calendar, the open times are only as right as the hours and days off it keeps here.
- A clinic that hasn't been claimed gets no appointments, so claiming is now worth more to it. Nor does a claimed one until it sets them up, so each has to be told to.
- If a clinic loses its whole team, new requests stop. What was already asked for or booked stays on the patient's page and can still be cancelled.
- Whether a listing is claimed comes from `listing_has_team` in Supabase, which answers yes or no and never who. If it can't be read, no appointment is offered or taken.
- Appointments are off and on together with messaging (`VITE_MESSAGING`), and need its API and database.
- `0002_appointments.sql` has to be applied to the AWS database before the API version that uses it is released, and `0005_doctor_hours.sql` before the one with *My hours*; the API goes before the site.
- A clinic can find a doctor's hours changed without having been asked. It sees that in its settings; nothing is sent.
