# 0027. Appointments that can grow: hours per doctor and service, and a time that can't be given twice

Status: Proposed · Owner: Isaac · 1 Jan 2027 · Replaces [ADR 0025](0025-appointments.md) when the new screens go live, and the one-server part of [ADR 0023](0023-messaging-hosting-on-aws.md) when a second server is added · Keeps [0017](0017-messaging-own-database.md), [0020](0020-messaging-one-conversation.md), [0022](0022-messaging-every-doctor-every-patient.md) and [0026](0026-google-calendar-busy-times.md) · The whole plan: [appointments-architecture-plan.md](../appointments-architecture-plan.md)

## Context

The released appointments (ADR 0025) give each doctor one week, narrowed by service, and work out the free times on every request. Isaac redesigned the screens on 1 Jan 2027 around a calendar, with hours that belong to each doctor for each service, appointments the front desk makes for someone who calls, and patients with no account. It also has to grow to a national booking site by adding servers, not by rewriting.

## Decision

- **New tables beside the released ones** (`0008_visits.sql`). Nothing released changes until the switch. What exists is copied then, and the old tables go in a later release.
- **Hours belong to one person, for one service.** Several stretches a day, so a break is the gap between two. Hours of different services may overlap. One date can have hours of its own. A day off is for one service, several or all, of one person or the whole clinic.
- **Each change to hours, services or days off is saved by itself, at once,** and can be undone. A save from an out-of-date screen is refused. The clinic's team changes anyone's; a doctor their own hours and days off, and can add a service, which is the whole clinic's (`0009_hours_and_services.sql`).
- **A time is held in one place, by person, across clinics** (`held_time`), and the database refuses two that overlap, whatever the code around it does. A doctor booked at one clinic is unavailable at their others, and no clinic can find out why. (Proposed: question 1 of the plan.)
- **One person, one patient at a time.** Something done without a doctor, such as an X-ray, has a calendar of its own: a room. (Proposed: question 3.)
- **Whoever gives or frees a time takes that calendar's turn first.** Without it, many people at once made the database stop some of them as stuck instead of answering "taken".
- **The free times are kept ready, a year ahead,** and worked out again in the same step as each booking. They are for looking only: giving a time checks the hours, the days off and what is held.
- **A patient is a person at one clinic,** with or without an account. Two clinics have a row each and neither learns of the other.
- **The patient asks for a first choice and up to two backups,** each with a doctor or with any. Nothing is held until the clinic confirms one.
- **The clinic can book for a patient,** confirmed at once.
- **Who:** the clinic's team, on anyone's calendar. A doctor only on their own: they confirm, move, cancel and book there, and turn down a request only when it is theirs alone. Every doctor at the clinic sees what is booked, as today. A patient's phone, e-mail and date of birth are for the team, and for a doctor only of those who come to them or are waiting to, who write to the clinic or whom they added. A request that came to nothing gives the doctor nothing.
- **The clinic looks patients up only among its own,** and only when it presses Search, six at a time: whoever it booked or wrote down, and whoever writes to it. A doctor finds only those who are theirs. Nobody learns that somebody uses MedSociety with another clinic. Two with one name are told apart by date of birth, or phone, before booking, and someone typed in as new who seems to be a patient already is pointed out (`0010_calendar.sql`).
- **Who cancels or doesn't come stays on a list, "To book again",** until they have a new date or say they don't want one. A new date is one still ahead, or one they came to since; an earlier one they had all along counts only for the same service.
- **Done is not stored.** A confirmed appointment whose time has passed is done, unless the clinic or the doctor marks it "No show", which can be undone. What is left of its time is then free for somebody else. The patient isn't alerted.
- **Every step is recorded** (`visit_steps`), and who looked at which appointments (`visit_views`): which appointment, what, who and when, never a name or a time. Like the audit log, it stays when a patient's data is deleted.

## What changes from ADR 0025

| ADR 0025 | Here |
|---|---|
| One week per doctor, narrowed by service | Hours for each service |
| A list or a month, not an hourly grid | A calendar |
| A department can see several patients at once | One at a time; two X-ray rooms are two calendars |
| A day off added later doesn't stop the clinic from confirming, if the patient chose that doctor | The clinic can't give a time outside the hours or on a day off. It changes the hours of that day first |
| "Not available" can close the day in the same step | Declining only declines. Days off are set in Hours |
| A doctor's bookings at one clinic don't count at another | They do |

## Consequences

- `0008_visits.sql` installs the Postgres extension `btree_gist`, which AWS supports on our database version and lets our database user install ([list](https://docs.aws.amazon.com/AmazonRDS/latest/PostgreSQLReleaseNotes/postgresql-extensions.html), [trusted extensions](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Concepts.General.FeatureSupport.Extensions.html); read on 1 Jan 2027, not tried on AWS).
- Whoever saves hours, services, days off or people calls `lock_setup()` first, then makes the changes, then has the free times worked out again (`build_openings()`), all in one step. In another order it can get stuck against a booking.
- Google Calendar's busy times are still never stored, so they are not in the free times kept ready. The API asks Google when a day is opened and again when someone asks.
- A patient's copy of their data has to include these appointments before any screen makes one. Deletion already covers them.
- When a doctor's time is split over several databases one day, `held_time` stays whole: it is the one table not filed by clinic.
