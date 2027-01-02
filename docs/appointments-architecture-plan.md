# Appointments and messages that can grow: architecture plan

Status: **Agreed by Isaac on 1 Jan 2027; David and Emilio still to review. Steps 1 to 4 (live updates, the new tables, Hours and Services, and the calendar) are built and tested, not released** · Owner: Isaac · 1 Jan 2027 · For review by Isaac, David and Emilio

Its decisions are [ADR 0027](adr/0027-appointments-that-can-grow.md), proposed, which replaces [ADR 0025](adr/0025-appointments.md) (how appointments work) and the one-server part of [ADR 0023](adr/0023-messaging-hosting-on-aws.md). It keeps [ADR 0017](adr/0017-messaging-own-database.md) (health information in its own database), [ADR 0020](adr/0020-messaging-one-conversation.md) and [ADR 0022](adr/0022-messaging-every-doctor-every-patient.md) (who reads what), and [ADR 0026](adr/0026-google-calendar-busy-times.md) (Google is read for busy times only, and those are never stored).

## 1. Goal

Start with thousands of users and grow to a national booking site **by adding servers, not by rewriting**. So:

- what would be expensive to change later is built right from the start: the tables, how screens learn of news, and how a time is protected from double booking;
- what can be added later with no change to the code around it is left out, and each has a measured signal that says when.

| | Now | First target | National site |
|---|---|---|---|
| People a day | 1,000 patients and 50 clinic staff (estimate) | thousands | about 680,000 visitors |
| Bookings | a few a day | hundreds a day | about 7 a second at peak |
| Clinic screens open at once | a few | hundreds | 20,000 |

The last column takes the size Doctoralia México reports (20.4 million users and 2.2 million bookings a month) and assumes peaks of four times the daytime average.

**What this says:** bookings never become the hard part. Two things do: pages that anyone can open, and screens that keep asking "anything new?". With a conversation open, the front desk asks 20 times a minute, about 155 ms of database work on a fast laptop. At 20,000 screens that is 6,700 requests a second.

## 2. Rules every part follows

1. **The database has the last word.** Copies, caches and ready-made lists may be a little old. Only the database decides who gets a time and who may read what.
2. **Nothing that matters lives in one server's memory.** Any API server can answer any request, and one can be replaced in the middle of the day.
3. **Screens are told, they don't ask.** And they are told only that something changed, never what.
4. **Slow or outside work is a job:** e-mail, alerts, WhatsApp, long rebuilds. Nobody waits for it.
5. **Every row of a clinic starts with the clinic's id,** so a clinic can be moved to another database one day. The one exception is a doctor's time (section 4).
6. **Lists come in pages,** and patients only after a search.
7. **One API, in clear modules** (appointments, patients, messages, alerts). No small separate services: they would add work now and solve nothing we have.

## 3. The parts

| Part | First target | Later, when the signal comes (section 9) |
|---|---|---|
| Website and public pages | Vercel and Supabase, as today | profiles served from the page cache |
| Doctor search | the server search we have ([plan](server-search-plan.md)) | a search service of its own |
| API | **two servers** behind a load balancer | more of the same |
| Database | Postgres with a **standby in another zone** | bigger, then a read copy, then split by clinic |
| Live updates | a list of changes in Postgres | the same messages through Valkey (shared memory) |
| Who is online, request limits | a small table in Postgres | Valkey |
| Jobs | a table in Postgres | a queue service |

Postgres does four jobs at first because each is small, and it means no new service to secure and pay for. Each sits behind one module of the API, as `presence.ts` does today, so replacing it changes that module only.

## 4. What is stored

New tables, in new migrations from `0007` on. `0001` to `0006` are in production and are not edited.

| Table | One row is | Notes |
|---|---|---|
| `patients` | one person **at one clinic** | name, phone, e-mail, date of birth, and the account if they have one. Two clinics have two rows and neither learns of the other |
| `patient_links` | one link sent to a patient | only a fingerprint of the link is kept; works once, and sending another ends it. Comes with step 6 |
| `schedules` | one clinic | its clock, whether patients can ask online, how soon and how far ahead |
| `calendars` | someone whose time can be booked at a clinic | a doctor, or a room with a name |
| `services` | something the clinic offers | name, minutes, gap, walk-in or by appointment |
| `service_calendars` | a doctor or room that does a service | |
| `calendar_hours` | one stretch of hours of one of them, for one service, on a weekday or on one date | several a day, so a lunch break is a gap between two |
| `days_off` | dates someone, or the whole clinic, is away | for one service, several or all |
| `visits` | one appointment | points to the patient, service and doctor. Status: requested, confirmed, cancelled, declined, no-show. "Done" is not stored: a confirmed one whose time has passed is done |
| `visit_choices` | a time a patient asked for | a first choice and up to two backups, each with a doctor or any |
| `visit_steps` | a step someone took with an appointment | ids only: who and when |
| `visit_views` | one person looking at a screen of appointments | ids only: who, which and when |
| `held_time` | one doctor's taken time | **what prevents double booking** |
| `openings` | the free times of one doctor, for one service, on one day | ready-made, can always be built again |
| `changes` | "something changed here" | ids only, kept an hour |
| `presence` | who has what open, and who is typing | seconds old, never kept |
| `jobs` | work to do | ids only, never a patient's words |

**A doctor's time is the exception to "filed by clinic".** `held_time` is filed by doctor, across clinics, because nobody can be in two places. Each clinic just finds the time taken; the row says nothing about the other clinic, and the API never tells. It is small, so it can stay whole if clinics are ever split.

**The link to conversations.** Appointments and conversations meet through the same clinic and the same patient, never through each other's ids. A conversation shows that patient's appointments and an appointment opens that patient's conversation, if there is one. Booking makes no conversation. When a patient without an account follows their link, their account is written on their row at that clinic, and both show from then on. Messages never move from one account to another.

## 5. Openings

Today the free times are worked out on every request, from hours, days off and bookings. That is fine for one clinic's page and impossible for "the next opening" of every doctor in a search.

**Kept ready.** `openings` has one row per doctor, service and day, with that day's free start times, 12 months ahead.

| What happens | What is rebuilt | When |
|---|---|---|
| A time is taken or freed | that doctor's day | in the same step as the booking |
| Hours or days off change | that doctor's year | at once: only the service that changed is worked out again |
| A new day comes into range | that day for everyone | a job each night |

**What reads it**

- a patient's month: which days have something free;
- a day's times, for one doctor or for any;
- "next opening" beside a doctor on the public site: a public address that answers up to 20 doctors at a time, kept 60 seconds in the page cache. It gives dates only and nothing about patients.

**Google Calendar is not in it.** ADR 0026 says busy times are never stored, and they aren't. They are read when someone opens a day, and again when they ask for the time. So a "next opening" in search can be a time that turns out to be busy; the day itself shows it correctly.

## 6. Giving a time to someone

Each step happens in one transaction:

1. Take the doctor's lock, so two people asking for the same doctor go one after the other.
2. Check what the person may do, the hours, and the days off.
3. Hold the time in `held_time`. **The database refuses a row that overlaps another of the same doctor,** whatever the code above it did.
4. Write the visit, rebuild that day's openings, add the change and the jobs.

If it is refused, the person sees "That time was just taken" with the nearest others, and keeps everything else they chose.

A patient's request holds no time until the clinic confirms, as today. If a clinic later confirms by itself, step 3 simply happens when the patient asks.

## 7. Live updates

**How it works.** Each open tab keeps one connection to the API. Whenever something is saved, a row goes into `changes` in the same transaction, so a change is never announced without having happened. Each API server reads the new rows twice a second and tells the tabs they concern.

- **Only ids are sent,** such as "visit 123 at this clinic changed". The tab then asks for it in the usual way, so the rules on who reads what stay in one place.
- **A patient isn't told about team notes,** not even that something happened.
- **Permissions are checked when connecting and again every minute.** The connection ends when the sign-in expires.
- **If the connection drops,** the tab connects again after a random few seconds (so that all don't return at once) and asks once for what it is showing. If it can't connect, it asks every 30 seconds.
- **Who is looking** comes from the connection, in place of the question every 4 seconds. That is what holds back alerts, so this has to move in the same release.

**Reading the list needs care.** Two savings can finish in a different order than they began, and "everything newer than the last one I saw" then skips one. The reader follows finished transactions instead (section 11).

## 8. More than one API server

What has to change, because today it is in one server's memory:

| Today | Becomes |
|---|---|
| Who has a conversation open, who is typing | `presence` (built) |
| Limits per person | stay in each server at first, so with two servers a person could reach twice the limit; then Valkey |
| The hourly sweep | a job, taken by one server |
| Listings, doctors and permissions remembered for a moment | stays: each server keeps its own, for the same short time |
| Google busy times remembered for two minutes | stays, in memory only (ADR 0026) |

A release then replaces one server at a time, and nobody notices.

## 9. Stages, signals and cost

For Oregon, always on. The prices of databases, load balancer and Valkey were read from AWS's price list on 1 Jan 2027; API servers, disks, addresses and the load balancer's traffic are estimates, to confirm before anything is created. Traffic to the internet and extra backups are not counted.

| Stage | What is added | Signal to do it | AWS a month |
|---|---|---|---|
| **0. Pilot** | nothing | now | $29–33 |
| **1. Thousands of users** | second API server, load balancer, standby database, database one size up | before clinics depend on it every day, or the database above half busy for an hour a day | about $105–125 |
| **2. Tens of thousands a day** | larger database, a read copy, Valkey, queue, four API servers | the stage 1 database above half busy at its largest small size, or more than 2,000 open screens per server | about $550–600 |
| **3. National** | search service, clinics split over several databases | the largest sensible database above half busy | to be priced then |

- Stage 1 is mostly the standby database ($47), the load balancer (about $20), the servers ($14–26) and the public addresses ($15).
- Supabase and Vercel are apart. Supabase should go up one size (about $5 a month more) before we advertise.
- Every new service holding or passing health information has to be on AWS's list for it, and be checked before it is added.
- **Nothing in stage 1 is created before David agrees to the cost.**

## 10. Order of work

Each step can be released by itself and leaves the site working.

1. **Foundation:** `changes` and `presence`, and live updates for Messages ([built](../messaging/README.md#live-updates), not released). The biggest saving, and it doesn't wait for the new calendar. `jobs` comes with the first step that needs it.
2. **The new tables** and the booking step, with their tests ([built](../messaging/db/migrations/0008_visits.sql), not released). Only the screens of step 3 use them.
3. **Hours and services** screens for clinics and doctors ([built](../messaging/README.md#appointments), not released, and off unless the site is built with `VITE_NEW_APPOINTMENTS=on`). Saving checks that a doctor really works at the clinic before giving them a calendar there: their time is held across clinics, so a clinic could otherwise fill somebody else's.
4. **The calendar** for clinics and doctors, with New appointment, requests and history ([built](../messaging/README.md#appointments), not released, behind the same switch). Until step 5 nobody can send it a request: patients still book through the released pages. Nobody is alerted about these appointments either, patient or clinic. That comes with step 5, in the same words as today.
5. **The patient's side:** booking and My appointments, and the alerts and the confirmation e-mail for both sides. Their copy of their data has to include these appointments before this is released.
6. **Links to patients** by WhatsApp and e-mail. Somebody the clinic wrote down who already has a row with their account there becomes one person, not two.
7. **Switch over:** copy what exists (a department that sees several patients at once becomes as many rooms), turn the old pages off, and remove the old tables in a later release.

Stage 1 of section 9 can be added any time after step 1, because step 1 is what allows a second server (with the hourly sweep taken by one of them, still to do).

**Moving the released version is small for now.** On 1 Jan, of 12 claimed live listings in Mexico only the demo clinic took appointments. Every clinic that starts before the switch makes it bigger, so this is checked again at step 7.

## 11. What was tried

On 1 Jan 2027, on a laptop, with throwaway databases and invented data. They show that the design works, not how fast AWS will be.

| Question | Result |
|---|---|
| 200 people ask for the same doctor and time at once | 1 gets it |
| 200 ask for overlapping times of one doctor, at two clinics | 1 gets it, no overlaps. 70 of the refusals were deadlocks, which is why step 1 of section 6 takes a lock first |
| A year of openings for 1,000 clinics (5,000 doctors, 3 services each) | 3.9 million rows, 844 MB |
| "Next opening" for 20 clinics | 0.7 ms |
| A month for one service with any doctor | 0.5 ms |
| Changing every day of one doctor's year | 3 ms (writing only, not working the times out) |
| Live updates: two servers, 4,000 open tabs, 3,000 changes | every change reached every tab it concerned; half within 0.3 s, all within 0.6 s |
| Memory for 2,000 open tabs | 63 MB more per server |
| Reading the list as "newer than the last one" | would have missed 166 of 3,000, so it isn't done that way |

**With step 2's real tables and functions,** same day, same laptop:

| Question | Result |
|---|---|
| 200 people give the same doctor's time at once; 200 overlapping times at two clinics | 1 gets it each time, 199 are told it was taken, none stuck |
| 800 bookings, moves and cancellations at once, at three clinics sharing four doctors | none stuck, nobody in two places, free times right after: about 2 s in all |
| Booking one doctor, and any of 100 | 4 ms, 10 ms |
| A year of free times for 100 doctors with 5 services each | 4.7 s in all, so a new clinic's year is made a month at a time |
| Saving one doctor's hours for a service; making a service longer for all 100 doctors | 22 ms; 0.64 s. Only that service is worked out again, so no job is needed |
| Postgres's compiling of queries (JIT) | made each booking 100 ms slower or more; off for these functions |

**Not tried yet:** any of it on AWS; the connection through the real load balancer and on phones with a poor signal; how much live updates save with real use. Each step measures its own part before release.

## 12. To decide

| # | Question | Proposed | Who |
|---|---|---|---|
| 1 | Is a doctor booked at one clinic unavailable at their others, without saying why? | yes | Isaac |
| 2 | When does stage 1 start? | after the pilot, before clinics depend on it every day | Isaac, David |
| 3 | Something done without a doctor, such as an X-ray room | it gets a calendar of its own, like a doctor | Isaac |
| 4 | Keeping name, phone and date of birth of someone who hasn't agreed to the notice yet | ask the lawyer before step 6 | Isaac |
| 5 | What the medical record needs to know of a visit | only the day of a consultation or surgery, as agreed on 29 Dec | Isaac, Emilio |
