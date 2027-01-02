# Messaging API reference

Steps 1 to 4 of the build (who is signed in; conversations and messages; the care team and status; patient summary), with consent, alerts, one conversation per patient and listing ([ADR 0020](../../docs/adr/0020-messaging-one-conversation.md)), open or closed conversations with urgent flags ([ADR 0021](../../docs/adr/0021-messaging-status-and-urgent.md)), and every doctor at a clinic managing every patient there ([ADR 0022](../../docs/adr/0022-messaging-every-doctor-every-patient.md)), as of 14 Dec 2026. This file is the copy kept current; update it in the same change as any endpoint.

## Overview

The messaging API has 91 endpoints today. Step 1 answers who is signed in. Step 2 lets patients and clinics list their conversations, read them, write, and keep track of what is unread. Step 3 lets the clinic add doctors to a patient's care team and take them off, close and reopen conversations, mark colleagues' asks done, flag a patient's message urgent and mark the urgent matter resolved, and see where each patient stands. Step 4 is the patient summary: reading it, adding entries and corrections, and doctors marking entries checked.

A patient has **one conversation with each listing**. The clinic team (owner and front desk) and every doctor at the clinic read and write in it; the patient's care team says which doctors are on the patient (whose "My patients" it is, whom the patient can mention, who is told). The clinic side can also write team notes, which the patient never sees, and mention the front desk or a doctor to ask for them. The API and its paths call a conversation a thread.

A conversation is **open or closed**. The clinic closes it with a reason (care finished, or not a good fit), and a message from the patient reopens it. Whose turn it is, and how long the patient has been quiet, are worked out from the messages on each request, never stored. The patient is never told that the clinic closed or flagged anything.

The API sits between the web app and the messaging database, a separate Postgres that holds all patient messages. Supabase is used only to check who is signed in. Every request runs as the signed-in person, and the database's own access rules decide what that person can see.

| Endpoint | Sign-in needed | What it does |
| --- | --- | --- |
| `GET /v1/health` | No | Whether the API can reach its database, and whether messaging is paused |
| `GET /v1/me` | Yes | Who you are and what you can access |
| `GET /v1/demo/people` | No (demo mode only) | The invented people for the "Sign in as" picker |
| `GET /v1/consent` | Yes | Where you stand with the privacy notice for messages, and which notice is in force |
| `POST /v1/consent` | Yes | Record that you agreed to the notice you were shown |
| `POST /v1/consent/withdraw` | Yes | Take your agreement back |
| `GET /v1/me/export` | Yes | A copy of everything messaging holds about you as a patient, as a JSON file |
| `GET /v1/me/erasure` | Yes | Whether you asked for your messages to be deleted, and when that happens |
| `POST /v1/me/erasure` | Yes | Ask for your messages, summaries and appointments to be deleted in 7 days; upcoming appointments are cancelled now |
| `POST /v1/me/erasure/cancel` | Yes | Cancel that, before it happens |
| `GET /v1/threads` | Yes | Your conversations (the inbox), newest first, with filters |
| `GET /v1/live` | Yes | Stays open and says that something changed, as ids only |
| `GET /v1/unread` | Yes | How many conversations hold something unread for you (the badge on the site menu) |
| `POST /v1/threads` | Yes | A patient writes to a listing; opens the conversation the first time |
| `GET /v1/threads/:id` | Yes | One conversation: details, care team, history and messages |
| `GET /v1/threads/:id/messages?after=` | Yes | Messages newer than the last one you have |
| `POST /v1/threads/:id/messages` | Yes | Send a message, a team note, or mention someone |
| `POST /v1/threads/:id/read` | Yes | Mark the conversation read |
| `POST /v1/threads/:id/typing` | Yes | The clinic side is typing a reply; colleagues in the conversation see it, never the patient |
| `GET /v1/listings/:id/doctors` | Yes | The clinic's doctors, for "add a doctor" |
| `POST /v1/threads/:id/care-team` | Yes | Add a doctor to the patient's care team (a doctor at the clinic adds themself to take the patient) |
| `POST /v1/threads/:id/care-team/remove` | Yes | Take a doctor off the care team, or step off yourself |
| `POST /v1/threads/:id/status` | Yes | Close (with a reason) or reopen |
| `POST /v1/threads/:id/asks/done` | Yes | Mark done what was asked of a colleague (the person asked, or whoever asked) |
| `POST /v1/messages/:id/flag` | Yes | Mark a patient's message urgent, or clear the mark; the clinic's urgent contacts are alerted at once |
| `POST /v1/threads/:id/urgent/resolve` | Yes | The urgent matter is handled: clear every urgent mark in the conversation at once |
| `POST /v1/messages/:id/take-back` | Yes | Take your own message back, within 10 minutes |
| `GET /v1/listings/:id/patients` | Yes | The clinic's patients, one row each, with where things stand (its team; a doctor there sees theirs) |
| `GET /v1/listings/:id/patients/:userId` | Yes | One patient at one listing: the conversation, care team, where it stands, and the activity |
| `GET /v1/listings/:id/patients/:userId/summary` | Yes | The patient summary (`?history=true` for every version) |
| `POST /v1/listings/:id/patients/:userId/summary/entries` | Yes | Add entries, corrections and retractions |
| `POST /v1/summary/entries/:id/check` | Yes | A doctor at the clinic checks an entry (and again later: still true) |
| `GET /v1/listings/:id/alerts` | Yes | Where a listing's alerts go (its alert contacts, its listing's own phone and e-mail) and its latest alerts |
| `POST /v1/listings/:id/alert-contacts` | Yes | Add a phone number or e-mail address for alerts |
| `POST /v1/alert-contacts/:id/remove` | Yes | Take one away |
| `POST /v1/alert-contacts/:id/urgent` | Yes | Mark a contact as one told about urgent messages, or not |
| `GET /v1/me/appointments` | Yes | Your own appointments, at every clinic |
| `GET /v1/booking/open` | No | Which of these listings patients can ask for an appointment at |
| `GET /v1/listings/:id/booking` | Yes | What a listing takes appointments for, how long each takes and with whom |
| `GET /v1/listings/:id/booking/times` | Yes | One month's open times |
| `GET /v1/listings/:id/booking/settings` | Yes | The clinic's appointment settings, to change them |
| `POST /v1/listings/:id/booking/settings` | Yes | Save them all |
| `GET /v1/doctors/:id/hours?clinic=` | Yes, that doctor | Their own hours, days off and extra days at one clinic |
| `POST /v1/doctors/:id/hours?clinic=` | Yes, that doctor | Save them |
| `GET /v1/listings/:id/appointments` | Yes | The clinic's appointments: to answer, how many are booked, and the last ones over |
| `GET /v1/listings/:id/appointments/booked` | Yes | The next days of what is booked |
| `GET /v1/listings/:id/appointments/month` | Yes | How many are booked each day of a month, and one day's own |
| `GET /v1/listings/:id/appointments/request` | Yes | One request as it is opened: who can take it, and when |
| `GET /v1/listings/:id/appointments/find` | Yes | Every appointment there that a patient's name or a confirmation number finds |
| `GET /v1/listings/:id/appointments/day` | Yes | One person's day there: hours, busy in Google, free |
| `POST /v1/listings/:id/appointments` | Yes | A patient asks for an appointment, or for another time |
| `POST /v1/appointments/:id/confirm` | Yes | The clinic confirms one of the times |
| `POST /v1/appointments/:id/decline` | Yes | The clinic has none of them |
| `POST /v1/appointments/:id/cancel` | Yes | Either side calls it off |
| `GET /v1/listings/:id/google-calendar` | Yes | The clinic's Google Calendar: connected or not, its calendars, and whose is whose |
| `POST /v1/listings/:id/google-calendar/connect` | Yes | The Google page to send the person to |
| `GET /v1/doctors/:id/google-calendar` | Yes, that doctor | Their own Google Calendar: connected or not, its calendars, and which count as busy |
| `POST /v1/doctors/:id/google-calendar/connect`, `/choose`, `/disconnect` | Yes, that doctor | The same for their own; `choose` ticks or unticks one calendar |
| `POST /v1/google-calendar/finish` | Yes | Ends what `connect` began, with what Google sent back |
| `POST /v1/listings/:id/google-calendar/match` | Yes | Says whose a calendar is, or that someone has none |
| `POST /v1/listings/:id/google-calendar/disconnect` | Yes | Forgets the connection and what was chosen |
| `GET /v1/team/alerts` | Yes, admins | MedSociety's admins: every alert and what became of it, with no patient, conversation or address |

**Base address.** Locally the API listens on `http://127.0.0.1:5190`. Every path also works with a `/messaging-api` prefix (for example `/messaging-api/v1/me`), which is the prefix the web app will use through its development proxy.

**Running it locally** (from the repository root):

```bash
bash messaging/db/reset.sh
cd messaging/api && npm install
MESSAGING_DEMO=1 npm run dev
```

The first line starts the messaging database and loads the invented demo data. The last line starts the API in demo mode, which needs no Supabase.

`npm run selftest` runs the API's 548 automated checks. It resets the demo data before and after, because the checks send messages. `npm run selftest:offline` runs only the 89 that need no database. The database's own access rules have their checks too: `bash messaging/db/test/run.sh` (818 checks that hold, and 518 attempts that must be refused and are).

The code is in `src/`: [`server.ts`](src/server.ts) (endpoints), [`appointment-routes.ts`](src/appointment-routes.ts) (those for appointments and Google Calendar), [`routing.ts`](src/routing.ts) (what every endpoint shares), [`threads.ts`](src/threads.ts) (conversations, messages, team notes, mentions, taking back, the care team, status and urgent flags), [`patients.ts`](src/patients.ts) (the patients list, one patient's overview and activity), [`alerts.ts`](src/alerts.ts) and [`alert-sender.ts`](src/alert-sender.ts) (who is told, and sending), [`live.ts`](src/live.ts) (live updates), [`presence.ts`](src/presence.ts) (who has a conversation open, who is typing), [`consent.ts`](src/consent.ts) (the privacy notice), [`doctors.ts`](src/doctors.ts) (a clinic's doctors), [`summary.ts`](src/summary.ts) (patient summary), [`context.ts`](src/context.ts) (sign-in and access), [`db.ts`](src/db.ts) (database transactions), [`audit.ts`](src/audit.ts) (audit log), [`http.ts`](src/http.ts) (reading requests), [`limits.ts`](src/limits.ts) (rate limit), [`listings.ts`](src/listings.ts) (listing check), [`appointments.ts`](src/appointments.ts) and [`slots.ts`](src/slots.ts) (appointments, a clinic's settings for them, and its open times), [`setup.ts`](src/setup.ts) and [`setup-routes.ts`](src/setup-routes.ts) (a clinic's services and hours in the second version of appointments), [`visits.ts`](src/visits.ts) and [`visit-routes.ts`](src/visit-routes.ts) (its calendar, requests, booking and history), [`busy.ts`](src/busy.ts) and [`google-calendar.ts`](src/google-calendar.ts) (when people are busy in Google Calendar, and connecting one), [`demo.ts`](src/demo.ts) (demo people).

## Signing in

Every endpoint that needs a sign-in reads one header: `Authorization: Bearer <token>`. The word `Bearer` can be any case; the token can be up to 4,096 characters. Nothing else identifies the caller: no cookies, no user ID in the URL or body.

The API runs in one of two modes, chosen when it starts. They never mix.

| Mode | Token | Where it is allowed |
| --- | --- | --- |
| Normal | The person's Supabase sign-in token, the same one the web app already holds | Anywhere |
| Demo (`MESSAGING_DEMO=1`) | `demo:` followed by an invented person's user ID | Only on your own machine (127.0.0.1); refused when `NODE_ENV=production` |

**Normal mode, what the API checks.** It uses the person's own token and Supabase's public key, never the admin key, to read:

1. The user, from Supabase sign-in. A rejected or expired token is a 401, and so is an anonymous sign-in or an account whose e-mail was never confirmed (as the site's own message box, `api/inquiry.ts`): they cost nothing to make, and would get round every per-person limit.
2. The listings they run, as owner or front desk (`provider_owners`).
3. Doctors' listings that one of their clinics manages (active, managed `clinic_practitioners` links), only where the managing clinic is live and the managed listing is one doctor's own (not a clinic, no doctors of its own). Other managed links are ignored, whatever Supabase allowed when they were made.
4. Which of the listings they own are doctors' listings, and the clinics those doctors are actively linked to.

The answer is kept for up to 60 seconds per token, and never longer than the token itself lives. A team member or clinic link removed in Supabase therefore stops working within a minute. If Supabase cannot be reached, the request fails with 503; it is never answered with less checking.

**Demo mode, the invented people.** These match the demo data in [`messaging/db/seed.sql`](../db/seed.sql). Send `Authorization: Bearer demo:<user ID>`.

| Person | User ID | Role |
| --- | --- | --- |
| Ana Prueba | `b1000000-0000-4000-8000-000000000001` | Patient |
| Luis Ejemplo | `b1000000-0000-4000-8000-000000000002` | Patient |
| Marta Nueva | `b1000000-0000-4000-8000-000000000003` | Patient who has not written yet, nor agreed to the privacy notice |
| Front desk, Juárez | `f1000000-0000-4000-8000-000000000001` | Front desk, Clínica Demo Juárez |
| Owner, Juárez | `f1000000-0000-4000-8000-000000000002` | Owner, Clínica Demo Juárez |
| Dr. Demo López | `e1000000-0000-4000-8000-000000000001` | Doctor at Clínica Demo Juárez |
| Dra. Demo Ruiz | `e1000000-0000-4000-8000-000000000002` | Doctor at Clínica Demo Juárez |
| Dra. Demo Soto | `e1000000-0000-4000-8000-000000000003` | Doctor with her own listing |
| Owner, Tijuana | `f1000000-0000-4000-8000-000000000003` | Owner, Dental Demo Tijuana |

## What every answer has in common

Every answer, success or error, is JSON with the same three headers.

| Header | Value | Why |
| --- | --- | --- |
| `content-type` | `application/json; charset=utf-8` | All bodies are JSON, including errors |
| `cache-control` | `no-store` | No browser or proxy may keep a copy; answers can hold patient information |
| `x-request-id` | A new UUID per request | Quote it when reporting a problem; the same ID is in the API's log line |

**IDs.** Every ID is a UUID. Two kinds appear:

- **User IDs** are Supabase sign-in accounts (people).
- **Listing IDs** are MedSociety listings (`providers.id`): a clinic, or a doctor's own listing. The same IDs are in listing page URLs.

In the demo data you can tell them apart at a glance: listing IDs start with `c1` (clinics) or `d1` (doctors' listings); user IDs start with `b1` (patients), `e1` (doctors) or `f1` (clinic staff).

**Requests with a body** (the POSTs) send JSON with `Content-Type: application/json`, at most 16 KB. Unknown fields are ignored. Query parameters not listed for an endpoint are ignored. A method an endpoint doesn't have gets a 404.

**Times** are ISO 8601 in UTC, for example `2026-12-05T03:50:18.852Z`.

**Audit.** Every read or write of a conversation adds a row to the messaging database's audit log, in the same transaction: who, what, which conversation and message, and the request ID, never any text. A request that fails leaves no row of its own; one refused with 403 or 404 to someone signed in adds an `access.refused` row with the route and status. Polling adds a row only when it returns something new.

**Logs** hold the request ID, method, path, status and time, for example `[messaging] c0ec7035-… GET /v1/me 200 20ms`. They never hold a token, a message or a summary.

## GET /v1/health

Tells you whether the API is running and can reach the messaging database. Use it to check a setup before anything else.

**Parameters.** None. No sign-in needed. The database's answer is remembered for 2 seconds (a failure isn't), so a flood of health checks can't take the connections real requests need.

**Result.**

| Field | Type | Meaning |
| --- | --- | --- |
| `ok` | boolean | Always `true` in a 200 answer |

**Example.**

```bash
curl -s http://127.0.0.1:5190/v1/health
```

```json
{"ok":true}
```

**How to read it.** A 200 with `{"ok":true}` means the API is up and its database answered a query. No answer at all (curl prints nothing, or "connection refused") means the API isn't running. A 503 with `{"error":"unavailable"}` means the API is up but the database isn't: run `bash messaging/db/reset.sh`.

**Errors.** 503 `unavailable` when the database can't be reached.

**Paused.** While messaging is paused (`MESSAGING_PAUSED=on`; on AWS `messaging/infra/pause.sh`), every route, this one included, answers 503 `{"error":"paused"}` and reads or writes nothing. The site then shows messages as temporarily unavailable, the same as when the API doesn't answer at all. The hourly sweeps keep running, so a deletion a patient asked for still happens on time. Locally, the preview setup `messaging-api-demo-paused` runs the demo paused.

## GET /v1/me

Tells you who is signed in and what the database will let them do. The web app will call it once after sign-in to decide which inbox to show: a patient's, a clinic's, a doctor's, or more than one.

Before answering, the API asks the database who it thinks the caller is and checks that the two agree. A 200 therefore also proves that this person's access is being applied.

**Parameters.** None. Sign-in required (`Authorization` header).

**Result.**

| Field | Type | Meaning |
| --- | --- | --- |
| `userId` | UUID | The signed-in account |
| `source` | `"supabase"` or `"demo"` | Where the sign-in came from |
| `listings` | array of listing IDs, sorted | Listings this person answers for as owner or front desk, plus doctors' listings one of their clinics manages. Empty for a patient |
| `doctorAt` | array of `{clinicId, doctorId}` | Each clinic where this person is a doctor. `doctorId` is their own doctor listing. Empty if they are not a doctor anywhere |
| `demo` | `{name, role}` | Demo mode only: the invented person's name and role. Absent in normal mode |

**Examples.** The API sends each answer on one line; they are spaced out here to read.

Ana, a patient:

```bash
curl -s -H 'authorization: Bearer demo:b1000000-0000-4000-8000-000000000001' http://127.0.0.1:5190/v1/me
```

```json
{
  "userId": "b1000000-0000-4000-8000-000000000001",
  "source": "demo",
  "listings": [],
  "doctorAt": [],
  "demo": { "name": "Ana Prueba", "role": "Patient" }
}
```

The Juárez front desk:

```bash
curl -s -H 'authorization: Bearer demo:f1000000-0000-4000-8000-000000000001' http://127.0.0.1:5190/v1/me
```

```json
{
  "userId": "f1000000-0000-4000-8000-000000000001",
  "source": "demo",
  "listings": ["c1000000-0000-4000-8000-000000000001"],
  "doctorAt": [],
  "demo": { "name": "Front desk, Juárez", "role": "Front desk · Clínica Demo Juárez" }
}
```

Dr. López, a doctor at the Juárez clinic:

```bash
curl -s -H 'authorization: Bearer demo:e1000000-0000-4000-8000-000000000001' http://127.0.0.1:5190/v1/me
```

```json
{
  "userId": "e1000000-0000-4000-8000-000000000001",
  "source": "demo",
  "listings": [],
  "doctorAt": [
    { "clinicId": "c1000000-0000-4000-8000-000000000001", "doctorId": "d1000000-0000-4000-8000-000000000001" }
  ],
  "demo": { "name": "Dr. Demo López", "role": "Doctor · Clínica Demo Juárez" }
}
```

Dra. Soto, a doctor who runs her own listing:

```bash
curl -s -H 'authorization: Bearer demo:e1000000-0000-4000-8000-000000000003' http://127.0.0.1:5190/v1/me
```

```json
{
  "userId": "e1000000-0000-4000-8000-000000000003",
  "source": "demo",
  "listings": ["d1000000-0000-4000-8000-000000000003"],
  "doctorAt": [
    { "clinicId": "d1000000-0000-4000-8000-000000000003", "doctorId": "d1000000-0000-4000-8000-000000000003" }
  ],
  "demo": { "name": "Dra. Demo Soto", "role": "Doctor with her own listing" }
}
```

**How to read it.** Look at `listings` and `doctorAt` together.

| What you see | Who this is | What they will get in messaging |
| --- | --- | --- |
| Both empty | A patient (any account can message clinics as a patient) | Their own conversations only, without team notes |
| `listings` has IDs | Owner or front desk of those listings | Every conversation at those listings, doctors' messages and team notes included; the patient summary without assessments |
| `doctorAt` has `clinicId` different from `doctorId` | A doctor linked to that clinic | Every conversation at that clinic and every patient's full summary, assessments included (ADR 0022); `scope=mine` lists those whose care team they are on |
| `doctorAt` has `clinicId` equal to `doctorId` | A doctor who runs their own listing | Their listing's conversations as both front desk and doctor; usually that ID is in `listings` too |
| Both have IDs | For example, a doctor who also owns a clinic | Each kind of access, kept separate |

Owner and front desk get the same messaging access, so `listings` does not say which one a person is. In normal mode, a change in Supabase (a team member removed, a clinic link ended) shows here within 60 seconds.

**Errors.** 401 `unauthorized` (no sign-in, or one that is rejected); 503 `unavailable` (Supabase or the database can't be reached); 500 `context_mismatch` (the database saw a different person; should never happen and means a bug).

## GET /v1/demo/people

Lists the invented people for the demo's "Sign in as" picker, with the token to use for each, plus the names of the demo listings. It exists only in demo mode; in normal mode the same path is a 404.

**Parameters.** None. No sign-in needed.

**Result.**

| Field | Type | Meaning |
| --- | --- | --- |
| `people` | array | One entry per demo person, in a fixed order: patients first, then the Juárez team, Dra. Soto, the Tijuana owner |
| `people[].token` | string | Send as `Authorization: Bearer <token>` to act as this person |
| `people[].userId` | UUID | The person's user ID (the token without `demo:`) |
| `people[].name` | string | Name to show in the picker |
| `people[].role` | string | Role to show under the name |
| `listings` | object, listing ID to name | Names for the demo listing IDs. In normal mode listing names come from Supabase instead |

**Example.**

```bash
curl -s http://127.0.0.1:5190/v1/demo/people
```

```json
{
  "people": [
    { "token": "demo:b1000000-0000-4000-8000-000000000001", "userId": "b1000000-0000-4000-8000-000000000001", "name": "Ana Prueba", "role": "Patient" },
    { "token": "demo:b1000000-0000-4000-8000-000000000002", "userId": "b1000000-0000-4000-8000-000000000002", "name": "Luis Ejemplo", "role": "Patient" },
    { "token": "demo:b1000000-0000-4000-8000-000000000003", "userId": "b1000000-0000-4000-8000-000000000003", "name": "Marta Nueva", "role": "Patient · has not written yet" },
    { "token": "demo:f1000000-0000-4000-8000-000000000001", "userId": "f1000000-0000-4000-8000-000000000001", "name": "Front desk, Juárez", "role": "Front desk · Clínica Demo Juárez" },
    { "token": "demo:f1000000-0000-4000-8000-000000000002", "userId": "f1000000-0000-4000-8000-000000000002", "name": "Owner, Juárez", "role": "Owner · Clínica Demo Juárez" },
    { "token": "demo:e1000000-0000-4000-8000-000000000001", "userId": "e1000000-0000-4000-8000-000000000001", "name": "Dr. Demo López", "role": "Doctor · Clínica Demo Juárez" },
    { "token": "demo:e1000000-0000-4000-8000-000000000002", "userId": "e1000000-0000-4000-8000-000000000002", "name": "Dra. Demo Ruiz", "role": "Doctor · Clínica Demo Juárez" },
    { "token": "demo:e1000000-0000-4000-8000-000000000003", "userId": "e1000000-0000-4000-8000-000000000003", "name": "Dra. Demo Soto", "role": "Doctor with her own listing" },
    { "token": "demo:f1000000-0000-4000-8000-000000000003", "userId": "f1000000-0000-4000-8000-000000000003", "name": "Owner, Tijuana", "role": "Owner · Dental Demo Tijuana" }
  ],
  "listings": {
    "c1000000-0000-4000-8000-000000000001": "Clínica Demo Juárez",
    "c1000000-0000-4000-8000-000000000002": "Dental Demo Tijuana",
    "d1000000-0000-4000-8000-000000000001": "Dr. Demo López",
    "d1000000-0000-4000-8000-000000000002": "Dra. Demo Ruiz",
    "d1000000-0000-4000-8000-000000000003": "Dra. Demo Soto"
  }
}
```

**How to read it.** Each entry in `people` is one button in the picker: show `name` and `role`, and on a tap keep `token` and send it with every later request. Use `listings` to turn the listing IDs in other answers (such as `listings` and `doctorAt` from `/v1/me`) into names. The "Dr. Demo López" in `listings` is his doctor listing; the one in `people` is his sign-in account.

**Errors.** 404 `not_found` when the API is not in demo mode.

## The thread object

Every conversation endpoint answers with threads in this shape, as the signed-in person sees them. There is one thread per patient and listing.

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | UUID | The conversation |
| `listingId` | listing ID | The clinic (or a doctor's own listing) the conversation is with. In `mentions`, this ID means its front desk |
| `patient` | `{userId, name}` | The patient and the name they chose to show the clinic |
| `status` | `open` or `closed` | Where the conversation stands, for the clinic side. A closed conversation leaves the clinic's open lists; a patient message reopens it. The patient always gets `open`: closing is how the clinic files its conversations, and the patient is not told |
| `closeReason` | `finished`, `not_a_fit`, `no_response` or null | Clinic side, while closed: care finished or not a good fit (the clinic closed it), or no response (it closed by itself after 30 days without an answer from the patient). null when open, and always null for the patient |
| `careDone` | boolean | Clinic side, while open: every reason in the patient summary is marked done (ended) and none is current, so the site offers Close: care finished. Always false for the patient |
| `quiet` | object or null | Clinic side: how long the patient has been quiet since the clinic last wrote (below). null when the patient wrote last, when the conversation is closed, and always for the patient |
| `askedOf` | array of `{listingId, since, byDoctorId, byMe}` | Clinic side: colleagues asked in a clinic message, not yet marked done (below). `byMe`: you wrote one of the asking messages. Empty when closed, and always empty for the patient |
| `urgent` | boolean | Clinic side: the conversation is open and a patient message here is marked urgent and not cleared. Closing it settles it (reopening shows the mark again). Always false for the patient |
| `needsReply` | boolean | The conversation is open and the patient wrote last. Shared by the whole clinic side. For the patient it ignores how the clinic filed it: they wrote last, so they are still waiting, closed or not |
| `appointmentToAnswer` | boolean | Only in `GET /v1/threads`, clinic side: this patient has an appointment request the clinic hasn't answered ([appointments](#appointments)). Always false for the patient |
| `waitingSince` | time or null | When the patient's wait began: their first message the clinic has not answered (writing again doesn't restart it). null unless `needsReply`. The patient's screen offers other doctors after 8 working hours of it (see `src/lib/workingHours.ts` in the site) |
| `waitingOn` | array of listing IDs | Clinic side: whom the patient is waiting on. The doctors they mentioned since the clinic last wrote, or `listingId` (the front desk) when they mentioned nobody. Empty when no reply is owed, and always empty for the patient |
| `careTeam` | array of `{doctorId, addedAt, removedAt}` | The doctors on the patient's care team, in the order they were added. `doctorId` is the doctor's listing. `removedAt` is set when they were taken off or stepped off; adding them again clears it |
| `createdAt`, `lastMessageAt` | time | When it was opened, and when anyone last wrote. Team notes don't move `lastMessageAt` |
| `lastPatientMessageAt`, `lastClinicMessageAt` | time or null | When each side last wrote, team notes not counted |
| `me.role` | `patient`, `doctor` or `front_desk` | How you stand in this conversation (below) |
| `me.canRead` | boolean | You may read its messages |
| `me.canReply` | boolean | You may write in it now |
| `me.doctorId` | listing ID or null | For a doctor: the listing you write as. null for the front desk and the patient |
| `me.onCareTeam` | boolean | You are a doctor and the doctor you write as is on this patient's care team now (always true on a doctor's own listing): the patient is among your own (`scope=mine`). Off it you still read and answer as a doctor at the clinic; writing to the patient, or taking them, puts you on it |
| `unread` | number or null | Messages from others, that you can read, since you last marked it read. null when you can't read the conversation |
| `lastMessage` | object or null | `{seq, side, mine, at, preview, takenBack, teamOnly, senderDoctorId, senderName}`: the newest message you can read, its first 140 characters. `preview` is null when it was taken back. The other fields are as on the message object. null when it is empty |

**How to read `me.role`.**

| Role | Who | Can read | Can reply |
| --- | --- | --- | --- |
| `patient` | The patient | Everything except team notes | Yes, with an agreement to the privacy notice in force |
| `front_desk` | Owner or front desk of the listing (or a clinic that manages it) | Everything, team notes included | Yes |
| `doctor` | A doctor at the clinic, on the patient's care team or not, or the doctor of their own listing | Everything, including what was said before they were added | Yes, under their own listing (`me.doctorId`) |

A doctor who left the clinic, like another clinic's team, doesn't see the conversation at all: it is a 404 to them.

**Whose turn it is** is worked out from the messages, never stored. When the patient wrote last, the clinic owes the reply: the front desk, or whoever the patient asked for (`needsReply`, `waitingOn`). When the clinic wrote last, the patient does, and `quiet` says for how long.

**How to read `quiet`.** `{since, days, followUp, noResponse}`: `since` is the clinic's latest message (team notes not counted), `days` the whole days since. `followUp` turns true after 3 days: the screen offers a Follow up draft above the reply box. `noResponse` turns true after 7 days: the status reads "No response" and the patient is under that filter in the patients list. Nothing is sent by itself. All of it is worked out on each request from the message times; the database stores none of it.

**How to read `askedOf`.** A clinic message (a reply or a team note) that mentions a colleague asks them for something. Each colleague asked is one item: `listingId` is the one asked (the conversation's `listingId` for its front desk, or a doctor's listing), `since` is the earliest ask still open, and `byDoctorId` is the doctor who asked (null when the front desk asked). The ask stays until someone marks it done with [`POST /v1/threads/:id/asks/done`](#post-v1threadsidasksdone): the one asked, or whoever asked. Writing in the conversation doesn't end it. Asking yourself doesn't count: the front desk mentioning the front desk, or a doctor mentioning themself. A doctor taken off is no longer asked. While asked, the conversation is in that person's `needs_reply` view, and asking the front desk is how a doctor hands a patient back.

## The message object

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | UUID | The message |
| `seq` | number | Its place in order. Higher is newer, even when two messages share a time. Use it for paging and polling |
| `side` | `patient` or `clinic` | Who wrote it. `clinic` is the front desk or a doctor |
| `mine` | boolean | You wrote it |
| `body` | text or null | The message, 1 to 4,000 characters. null once taken back |
| `takenBack`, `takenBackAt` | boolean, time or null | Its writer took it back. Show "Message removed" in its place |
| `teamOnly` | boolean | A team note: the clinic side sees it, the patient never gets it |
| `senderDoctorId` | listing ID or null | Clinic side: the doctor who wrote it (their listing), or null for the front desk. The patient gets it too, so their screen can say "Front desk" or the doctor's name |
| `mentions` | array of listing IDs | Whom the message asks for: the conversation's `listingId` for its front desk, or doctors on the care team. Always `[]` for the patient on a clinic message: whom the clinic asked is the team's business |
| `aboutDoctorId` | listing ID or null | The patient wrote from that doctor's page |
| `senderName` | text or null | Which colleague wrote a clinic message: the name on their account when they sent it. Only for the clinic side (the team and doctors); always null for the patient |
| `clientId` | UUID or null | The ID your app gave the message when sending it. Only on your own messages |
| `createdAt` | time | When it was sent |
| `takeBackUntil` | time or null | Your own message, not taken back: until when you can take it back (10 minutes after sending). A time already past means it is too late. null on others' messages |
| `flaggedAt` | time or null | Clinic side: when this patient message was marked urgent (see [flag](#post-v1messagesidflag)). null when it isn't, and always null for the patient |

## GET /v1/threads

Your inbox: every conversation you can read, newest activity first. A patient gets their own conversations, one per clinic; the clinic team gets every conversation at its listings; a doctor gets every conversation at the clinics they work at, or with `scope=mine` only those whose care team they are on (ADR 0022). A patient's `all` view keeps the conversations the clinic closed: closing only tidies the clinic's lists.

**Parameters** (query string, all optional).

| Parameter | Values | Default | Meaning |
| --- | --- | --- | --- |
| `view` | `all`, `needs_reply`, `closed` | `all` | Which tab of the inbox (below) |
| `listing` | listing ID | none | Only threads of that listing. Useful for someone who runs several |
| `scope` | `all`, `mine` | `all` | `mine`: a doctor's own patients, those whose care team they are on. The clinic team's own are all of its conversations, a patient's are all of theirs. A search ignores it |
| `limit` | 1 to 500 | 50 | How many threads to return. The inbox asks for 50 and then for more ("Show more"), so every row it shows stays current as it refreshes |
| `before` | time | none | Next page: pass the previous answer's `nextBefore` |
| `q`, or the `X-Search` header | text, 1 to 100 characters | none | The site sends the search in the `X-Search` header (URL-encoded) so a patient's name is never part of an address that something in front of the API might log. Search by part of the patient's name, in any case and with or without accents ("lopez" finds "López"). A search looks through every status, closed included, and ignores `view` |

| View | Shows |
| --- | --- |
| `all` | Open conversations (for the patient, all of theirs) |
| `needs_reply` | Open conversations waiting on you. Either the patient wrote last and asked for you: the front desk gets those where the patient mentioned nobody or mentioned the listing, a doctor those where the patient mentioned them. Or a colleague asked you (`askedOf`) and nobody has marked it done. Only conversations you can answer. Empty for a patient |
| `closed` | Conversations the clinic closed (clinic side; empty for a patient) |

**Result.** `{threads, nextBefore}`: a list of thread objects, and the value of `before` for the next page (null when there are no more).

**Example.** The Juárez front desk's inbox (the second of two conversations shown):

```bash
curl -s -H 'authorization: Bearer demo:f1000000-0000-4000-8000-000000000001' 'http://127.0.0.1:5190/v1/threads'
```

```json
{
  "threads": [
    {
      "id": "a0000000-0000-4000-8000-000000000001",
      "listingId": "c1000000-0000-4000-8000-000000000001",
      "patient": { "userId": "b1000000-0000-4000-8000-000000000001", "name": "Ana Prueba" },
      "status": "open",
      "closeReason": null,
      "quiet": null,
      "askedOf": [
        { "listingId": "c1000000-0000-4000-8000-000000000001", "since": "2026-12-08T07:51:14.870Z", "byDoctorId": "d1000000-0000-4000-8000-000000000001" }
      ],
      "urgent": false,
      "needsReply": true,
      "waitingSince": "2026-12-08T08:49:14.870Z",
      "waitingOn": ["d1000000-0000-4000-8000-000000000001"],
      "careTeam": [
        { "doctorId": "d1000000-0000-4000-8000-000000000001", "addedAt": "2026-12-08T06:49:14.869Z", "removedAt": null }
      ],
      "createdAt": "2026-12-07T07:49:14.869Z",
      "lastMessageAt": "2026-12-08T08:49:14.870Z",
      "lastPatientMessageAt": "2026-12-08T08:49:14.870Z",
      "lastClinicMessageAt": "2026-12-08T07:49:14.870Z",
      "me": { "role": "front_desk", "canRead": true, "canReply": true, "doctorId": null, "onCareTeam": false },
      "unread": 3,
      "lastMessage": {
        "seq": 7, "side": "patient", "mine": false, "at": "2026-12-08T08:49:14.870Z",
        "preview": "Sounds good. Can I get the X-ray the same day as the consultation? (Test data.)",
        "takenBack": false, "teamOnly": false, "senderDoctorId": null, "senderName": null
      }
    }
  ],
  "nextBefore": null
}
```

**How to read it.** Ana wrote last and is waiting (`needsReply: true`), but she asked for Dr. López (`waitingOn` holds his listing), so her reply is owed by him: the conversation is in his `needs_reply` view. It is in the front desk's too, for another reason: Dr. López's team note asked the front desk to book her X-ray (`askedOf` holds the listing, `byDoctorId` is him), and nobody has marked it done. The front desk reads the whole conversation: `unread: 3` is Dr. López's reply to Ana, his team note and Ana's last message, all since the front desk last read it. Luis's conversation, the first one, waits on the front desk (`waitingOn` is the listing itself). The inbox is in order of last activity; the patients list is where urgent patients come first.

**Errors.** 400 `invalid_request` with `field` (`view`, `listing`, `limit`, `before` or `q`); 401; 503.

## GET /v1/live

Stays open and says that something changed, so a screen needn't ask every few seconds. Read it with `fetch`: `EventSource` can't send the `Authorization` header.

**Parameters.** Query string: `thread` (optional), the conversation open on the screen. It decides who is told that a colleague is typing, and counts as having it open for [alerts](#alerts). One you can't read is ignored.

**Result.** `text/event-stream`. First `event: ready`; then one `data:` line for each change, and an empty line (`:`) every 5 seconds, so 20 seconds of silence means the connection is dead.

| `kind` | With | Something changed in |
|---|---|---|
| `thread` | `thread` | a conversation you read: a message, its history, the care team, its status or, for the clinic, the patient's summary |
| `read` | `thread` | what you have read, on another screen of yours |
| `typing` | `thread` | the conversation open here: a colleague started a reply (clinic side only; told once, when it starts) |
| `appointment` | `listing`, `patient` | an appointment of yours, or of your clinic |

It never says what changed: ask for it the usual way. A patient gets nothing at all for what only the clinic sees. A new connection repeats what happened in the last 10 seconds.

The server ends it when your sign-in does, when you are no longer at one of your clinics, when nobody has been able to confirm your sign-in for 5 minutes, and when it restarts. Connect again, after a random few seconds.

**Errors.** 401; 429 `rate_limited` with 20 connections of yours open on that server; 503 (paused, or Supabase or the database not answering).

## GET /v1/unread

**What it does.** Counts what is waiting for you: the conversations you can open that hold a message from someone else, that you may read, newer than your read marker. The site menu shows `threads` as a badge. It returns numbers only, so it is not audited (it is asked every half minute).

**Who can call it.** Anyone signed in. Each person has their own count: a colleague reading a conversation does not lower yours. Only messages you can read count, never a team note for the patient, and only in your own conversations: for a doctor, the patients on their care team (`scope=mine`), not every patient at the clinic.

**Example.**

```bash
curl -s -H 'authorization: Bearer demo:f1000000-0000-4000-8000-000000000001' http://127.0.0.1:5190/v1/unread
```

```json
{ "threads": 2, "appointments": { "clinic": true, "mine": false, "toAnswer": 1 } }
```

`appointments`: whether you answer for a clinic, whether you have any of your own, and how many requests wait at your clinics.

**Errors.** 401; 503.

## GET /v1/threads/:id

One conversation, with its care team, its history (doctors added and removed, closed, reopened, messages marked urgent) and its newest messages.

**Parameters.** `:id` is the conversation ID. Query string, optional: `limit` (1 to 200, default 50 messages) and `beforeSeq` (to page back: pass the `seq` of the oldest message you have).

**Result.**

| Field | Type | Meaning |
| --- | --- | --- |
| `thread` | thread object | The conversation as you see it |
| `events` | array of `{id, kind, at, byMe, doctorId}` | The history, oldest first (below). `id` grows with each event; polling uses it to ask only for newer ones. `doctorId` is the doctor added or removed, null for the others. The patient never gets `closed`, `reopened`, `flagged` or `unflagged`: that is how the clinic keeps its lists |
| `messages` | array of message objects | Oldest to newest, up to `limit`, only the ones you may read: no team notes for the patient |
| `hasMore` | boolean | Older messages exist: ask again with `beforeSeq` |

| `kind` | What happened | Extra field |
| --- | --- | --- |
| `connected` | A doctor was added to the care team, took the patient, or joined by writing to the patient (then `byMe` for that doctor) | |
| `disconnected` | A doctor was taken off, or stepped off | `byDoctor`: true when the doctor stepped off themself |
| `reconnected` | A doctor was added again | |
| `closed` | The clinic closed the conversation, or it closed by itself after 30 days without an answer (`byMe` false, nobody behind it) | `reason`: `finished`, `not_a_fit` or `no_response` |
| `reopened` | The clinic reopened it, or the patient wrote in it while closed | |
| `flagged` | A patient message was marked urgent | `messageId`: which message |
| `unflagged` | The urgent mark was cleared | `messageId`: which message |

**Example.** Ana opens her conversation with the Juárez clinic (the newest three messages):

```bash
curl -s -H 'authorization: Bearer demo:b1000000-0000-4000-8000-000000000001' 'http://127.0.0.1:5190/v1/threads/a0000000-0000-4000-8000-000000000001?limit=3'
```

```json
{
  "thread": { "id": "a0000000-0000-4000-8000-000000000001", "status": "open", "needsReply": true, "waitingOn": [], "me": { "role": "patient", "canRead": true, "canReply": true, "doctorId": null, "onCareTeam": false }, "unread": 0 },
  "events": [
    { "id": 1, "kind": "connected", "at": "2026-12-08T06:49:14.870Z", "byMe": false, "doctorId": "d1000000-0000-4000-8000-000000000001" }
  ],
  "messages": [
    { "id": "9e000000-0000-4000-8000-000000000009", "seq": 4, "side": "clinic", "mine": false, "body": "Thank you, Ana. Dr. López has joined our conversation and will write to you here. (Test reply.)", "takenBack": false, "takenBackAt": null, "teamOnly": false, "senderDoctorId": null, "mentions": [], "aboutDoctorId": null, "senderName": null, "clientId": null, "createdAt": "2026-12-08T06:49:14.870Z", "takeBackUntil": null, "flaggedAt": null },
    { "id": "9e000000-0000-4000-8000-000000000004", "seq": 5, "side": "clinic", "mine": false, "body": "Hi Ana, I am Dr. López. I have read your summary. Before planning implants I would like a panoramic X-ray. (Test data.)", "takenBack": false, "takenBackAt": null, "teamOnly": false, "senderDoctorId": "d1000000-0000-4000-8000-000000000001", "mentions": [], "aboutDoctorId": null, "senderName": null, "clientId": null, "createdAt": "2026-12-08T07:49:14.870Z", "takeBackUntil": null, "flaggedAt": null },
    { "id": "9e000000-0000-4000-8000-000000000005", "seq": 7, "side": "patient", "mine": true, "body": "Sounds good. Can I get the X-ray the same day as the consultation? (Test data.)", "takenBack": false, "takenBackAt": null, "teamOnly": false, "senderDoctorId": null, "mentions": ["d1000000-0000-4000-8000-000000000001"], "aboutDoctorId": null, "senderName": null, "clientId": null, "createdAt": "2026-12-08T08:49:14.870Z", "takeBackUntil": "2026-12-08T08:59:14.870Z", "flaggedAt": null }
  ],
  "hasMore": true
}
```

(The `thread` object is shortened here; the API sends every field.)

**How to read it.** Draw `messages` top to bottom; `mine` goes on the right. Label each clinic message "Front desk" when `senderDoctorId` is null, else with that doctor's name. `events` become lines between messages by time ("Dr. López joined the conversation"). There is no seq 6 for Ana: it is Dr. López's team note to the front desk, which she never gets. Opening a conversation doesn't mark it read: call `/read` when the messages are on screen. Dr. López or the front desk opening the same conversation get the team note too, marked `teamOnly: true`, `senderName` on clinic messages, and `flaggedAt` on Ana's messages. For Ana, `flaggedAt` is always null, and in her `thread` `closeReason` and `quiet` are null, `askedOf` is empty and `urgent` is false.

**Errors.** 404 `not_found` when the conversation doesn't exist or you can't see it, including a doctor who left the clinic (never a 403, so nothing is revealed about it); 400 `invalid_request` (`limit`, `beforeSeq`); 401; 503.

## GET /v1/threads/:id/messages

The messages newer than the last one you have, plus the thread's current state. An open conversation screen calls it when [`GET /v1/live`](#get-v1live) says that something changed there.

**Parameters.** `:id` is the thread ID. Query string: `after` (required), the highest `seq` you already have; `0` for everything. `eventsAfter` (optional), the highest event `id` you already have: newer events come back, and those of the last 10 seconds again, so one saved a moment late (two colleagues acting at once) isn't skipped. Without it, the whole history comes.

**Result.** `{thread, messages, events, typing}`: the thread object and the messages after `after` that you may read, oldest first (at most 200). `events` is the history after `eventsAfter` plus the last 10 seconds (usually none), or all of it without that parameter, so a doctor added or taken off by someone else shows on an open screen. Add the events you don't have yet, by `id`. `typing` is for the clinic side only: the colleagues typing a reply in this conversation right now, as `[{name}]` (`name` null when their account has none). It is always `[]` for the patient, who is never told who is typing or that anyone is.

Asking also marks you as having the conversation in view, for whom you answer there (the front desk, or your own doctor listing). An alert for somebody who asked in the last 12 seconds, or had a live connection with it open in the last 25, waits 6 seconds, and is not sent if they ask again in that time.

The answer can also repeat messages that you already have: those from the last 10 seconds, and those taken back in the last 10 minutes. That is deliberate. A message sent at the same moment as another can be saved a fraction later, and repeating the last few seconds means it is never skipped; a message taken back comes again with `takenBack: true`, so an open screen replaces it with "Message removed". Merge by `id`, keeping the newer copy.

**Example.** Dr. López has just replied; Ana's screen asks for anything after seq 7:

```bash
curl -s -H 'authorization: Bearer demo:b1000000-0000-4000-8000-000000000001' 'http://127.0.0.1:5190/v1/threads/a0000000-0000-4000-8000-000000000001/messages?after=7'
```

```json
{
  "thread": { "id": "a0000000-0000-4000-8000-000000000001", "needsReply": false, "waitingSince": null, "unread": 1, "me": { "role": "patient", "canRead": true, "canReply": true, "doctorId": null, "onCareTeam": false } },
  "messages": [
    { "id": "6b9bd951-500a-4ecc-bfde-ddc2f0359249", "seq": 11, "side": "clinic", "mine": false, "body": "Yes, we can take the X-ray the same day. (Test data.)", "takenBack": false, "takenBackAt": null, "teamOnly": false, "senderDoctorId": "d1000000-0000-4000-8000-000000000001", "mentions": [], "aboutDoctorId": null, "senderName": null, "clientId": null, "createdAt": "2026-12-10T07:49:46.525Z", "takeBackUntil": null, "flaggedAt": null }
  ],
  "typing": []
}
```

(The `thread` object is shortened here.)

**How to read it.** Add the new messages, then remember the highest `seq` for the next call. Use `thread` to update the screen: a status change, a doctor added or taken off (`careTeam`), `urgent` or `quiet` changing, or `canReply` turning false. A message marked urgent, or cleared, in the last 10 minutes comes again in `messages` with its new `flaggedAt`, so an open screen outlines it (or stops) without being reopened.

**Errors.** 400 `invalid_request` with `field: "after"` when it is missing; 403 `cannot_read` (you see the conversation but may not read it); 404 (no such conversation for you); 401; 503.

## Consent

A patient agrees to the privacy notice for messages before their first message ([ADR 0019](../../docs/adr/0019-messaging-consent.md)). Asking for an appointment needs an agreement to the notice of 30 December 2026, which covers them, or a newer one. Without an agreement to the notice in force, `POST /v1/threads` and a patient's `POST /v1/threads/:id/messages` answer 403 `consent_needed`, and the database refuses the message too. The clinic side needs none to answer. A notice is named by its date.

### GET /v1/consent

**What it does.** Says where the signed-in person stands and which notice is in force. `?notice=` names the notice your page carries: while the wording changes, the earlier one still counts for messages for a week, and the answer is about yours. An unknown one, or none, is answered with the notice in force.

```bash
curl -s -H 'authorization: Bearer demo:b1000000-0000-4000-8000-000000000003' http://127.0.0.1:5190/v1/consent
```

```json
{ "noticeVersion": "2026-12-31", "state": "none", "since": null, "agreedTo": null }
```

`agreedTo` is the notice they last agreed to, by its date, even if it has changed since or they took it back. The site uses it to show what changed.

| `state` | Meaning |
| --- | --- |
| `agreed` | Agreed to the notice in force. `since` is when. The only state that lets them write as a patient |
| `none` | Never agreed |
| `withdrawn` | Agreed, then took it back. `since` is when they took it back |
| `outdated` | Agreed to an earlier wording; they are asked again |

**How to use it.** Before sending a patient's message, ask; if `state` is not `agreed`, show the notice whose date is `noticeVersion` and ask them to agree. If the site carries a different notice than `noticeVersion`, it is out of date: reload before asking.

**Errors.** 401; 503.

### POST /v1/consent

**Body.** `version`: the date of the notice they were shown. `language`: `en` or `es`, the language they read it in.

**What it does.** Records the agreement and answers like `GET /v1/consent`. Agreeing twice keeps one record.

**Errors.** 409 `notice_outdated` with `noticeVersion` (the notice shown is not the one in force: show the current one and ask again); 400 `invalid_request` (`version`, `language`); 401; 503.

### POST /v1/consent/withdraw

**What it does.** Records that the person takes their agreement back and answers like `GET /v1/consent`. They keep reading their conversations and can no longer write as a patient until they agree again. Nothing they already sent is touched. With nothing to take back it changes nothing.

**Errors.** 401; 503.

Giving and withdrawing are in the audit log (`consent.give`, `consent.withdraw`) under the person they concern.

## Your data

A patient's rights over what messaging holds about them (Mexico's ARCO rights): a copy of it, and its deletion. Only what concerns them as a patient: someone who also works at a clinic gets none of that clinic's other patients here. Each is in the audit log under the person (`patient.export`, `patient.erasure_request`, `patient.erasure_cancel`).

### GET /v1/me/export

**What it does.** Answers with everything the person can already see as a patient, as a file (`content-disposition: attachment`, `medsociety-messages-YYYY-MM-DD.json`):

- `conversations`: each with its listing, the name they gave, their messages and the clinic's (never a team note; a message taken back has `text: null`), and the history they are shown (a doctor joined, left, came back);
- `summaries`: every entry at every clinic, assessments included, with who wrote it (`a doctor` or `the front desk`) and how many times doctors checked it;
- `consents`, `alertContacts`, `alertsSentToYou` and `deletionRequests`.

Clinic staff appear only as listing ids (`doctorListingId`), never by account or name.

**Errors.** 429 `rate_limited` after 5 copies in an hour; 401; 503.

### GET /v1/me/erasure

```json
{ "erasure": { "requestedAt": "2026-12-15T07:40:00.000Z", "dueAt": "2026-12-22T07:40:00.000Z" }, "delayDays": 7 }
```

`erasure` is `null` when nothing is scheduled.

### POST /v1/me/erasure

**What it does.** Schedules the deletion `delayDays` (7) from now and answers like `GET /v1/me/erasure`. Asking again changes nothing. Their appointments still ahead, confirmed or waiting for an answer, are cancelled there and then (audited as `appointment.cancel`), and each clinic with a confirmed one gets one alert; a new one is refused with 409 `deletion_scheduled` until the deletion is done or cancelled. When it is due, the hourly sweep deletes (`erase_one()`, each request in a transaction of its own with a 5-minute limit, so a large one can't undo the others), for every clinic:

- their conversations, with every message (team notes and taken-back texts included), care team, history, read marker and alert;
- their summaries, with every entry and check;
- their appointments;
- their own alert e-mail.

It keeps the record of their agreement to the privacy notice (adding a withdrawal, so writing again asks them to agree again), the audit log (ids only, no text), and the request itself. GHL keeps the contact it made for their e-mail if alerts were sent to them, and backups keep the data until they expire. To the clinic the conversation no longer exists (404).

**Errors.** 401; 503.

### POST /v1/me/erasure/cancel

**What it does.** Cancels a scheduled deletion (appointments it cancelled stay cancelled) and answers `{ "cancelled": true, "erasure": null, "delayDays": 7 }`; `cancelled` is `false` when there was none.

**Errors.** 401; 503.

## POST /v1/threads

A patient writes to a listing. The first time, this opens the patient's conversation there; after that, the message goes into the same conversation. Use it from a listing page's message box. A first message carries no mentions and is never a team note: it goes to the front desk.

**Body.**

| Field | Required | Meaning |
| --- | --- | --- |
| `listingId` | Yes | The listing written to: a clinic, or a doctor's own listing |
| `displayName` | Yes | 1 to 120 characters: the name the clinic will see. Used only when the conversation is new; later the patient's earlier choice stays |
| `body` | Yes | The message, 1 to 4,000 characters after trimming spaces |
| `clientId` | Yes | A new UUID made by your app for this message, so a retry is never stored twice |
| `aboutDoctorId` | No | When writing from a doctor's page inside a clinic: that doctor's listing ID (a doctor who works at the clinic). The message still goes to the front desk, marked as about them |

**Result.** `{created, thread, message}`: whether the conversation is new, the thread object and the message object. Status 201 when the conversation was created, 200 when it already existed.

**Example.** Luis writes to the Tijuana clinic for the first time:

```bash
curl -s -H 'authorization: Bearer demo:b1000000-0000-4000-8000-000000000002' -H 'content-type: application/json' \
  -d '{"listingId":"c1000000-0000-4000-8000-000000000002","displayName":"Luis Ejemplo","body":"Hola, ¿tienen citas el lunes? (Datos de prueba.)","clientId":"3a9d6e21-8c47-4f0b-b5d2-6e1f7a8c9b03"}' \
  http://127.0.0.1:5190/v1/threads
```

Answer, with status 201 (shortened):

```json
{
  "created": true,
  "thread": { "id": "435dadb2-1cad-405c-a09a-124c4d0d40ee", "listingId": "c1000000-0000-4000-8000-000000000002", "status": "open", "needsReply": true, "careTeam": [], "me": { "role": "patient", "canRead": true, "canReply": true, "doctorId": null, "onCareTeam": false } },
  "message": { "id": "1dbe2753-4030-430d-9ca4-4ce008a0a884", "seq": 11, "side": "patient", "mine": true, "body": "Hola, ¿tienen citas el lunes? (Datos de prueba.)", "teamOnly": false, "mentions": [], "clientId": "3a9d6e21-8c47-4f0b-b5d2-6e1f7a8c9b03" }
}
```

**How to read it.** Open the conversation screen on `thread.id`. The conversation now shows in the Tijuana owner's "needs reply" view. A listing nobody has claimed yet still gets the conversation; it waits there until a claim is approved.

**Errors.** 403 `consent_needed` (no agreement to the privacy notice in force: see [Consent](#consent)); 400 `invalid_request` with `field`; 400 `own_listing` (writing to a listing you run, as a patient); 400 `not_messageable` (a hotel listing); 404 `listing_not_found`; 409 `client_id_reused` (the `clientId` was already used for a different thread); 413 `too_large`; 415 `unsupported_media_type`; 429 `rate_limited`; 401; 503.

## POST /v1/threads/:id/messages

Send a message in a conversation you can write in. The API works out which side you are on, and for a doctor, which doctor they write as.

**Who may.** The patient; the clinic team; any doctor at the clinic. A doctor who writes to the patient (not a team note) joins the patient's care team, with a `connected` event (or `reconnected`, after stepping off) by them.

**Body.**

| Field | Required | Meaning |
| --- | --- | --- |
| `body` | Yes | The message, 1 to 4,000 characters after trimming spaces |
| `clientId` | Yes | A new UUID made by your app for this message. Sending again with the same `clientId` (for example after a dropped connection) returns the first message instead of storing a second |
| `teamOnly` | No | `true` for a team note: the clinic side sees it, the patient never does. Clinic side only. Default `false`. A team note doesn't change the conversation's times or whether a reply is owed |
| `mentions` | No | Up to 10 listing IDs, the people this message asks for: the conversation's `listingId` for its front desk, or doctors on the care team now. Repeats count once. Each one mentioned is alerted (see [Alerts](#alerts)). From the patient, they also decide whom the reply is owed by (`waitingOn`). From the clinic side, each colleague mentioned is asked (`askedOf`) until someone marks it done |

**Result.** `{message, thread}`: the stored message and the conversation's new state. Status 201 for a new message, 200 for a retry that matched an earlier one.

**Example.** Dr. López answers Ana:

```bash
curl -s -H 'authorization: Bearer demo:e1000000-0000-4000-8000-000000000001' -H 'content-type: application/json' \
  -d '{"body":"Yes, we can take the X-ray the same day. (Test data.)","clientId":"7c2f4a10-5b3e-4d61-9a8f-2e6b1c0d9f42"}' \
  http://127.0.0.1:5190/v1/threads/a0000000-0000-4000-8000-000000000001/messages
```

Answer, with status 201 (the thread shortened):

```json
{
  "message": { "id": "6b9bd951-500a-4ecc-bfde-ddc2f0359249", "seq": 11, "side": "clinic", "mine": true, "body": "Yes, we can take the X-ray the same day. (Test data.)", "takenBack": false, "takenBackAt": null, "teamOnly": false, "senderDoctorId": "d1000000-0000-4000-8000-000000000001", "mentions": [], "aboutDoctorId": null, "senderName": "Dr. Demo López", "clientId": "7c2f4a10-5b3e-4d61-9a8f-2e6b1c0d9f42", "createdAt": "2026-12-10T07:49:46.525Z", "takeBackUntil": "2026-12-10T07:59:46.525Z", "flaggedAt": null },
  "thread": { "id": "a0000000-0000-4000-8000-000000000001", "status": "open", "quiet": { "since": "2026-12-10T07:49:46.525Z", "days": 0, "followUp": false, "noResponse": false }, "needsReply": false, "waitingSince": null, "waitingOn": [], "lastClinicMessageAt": "2026-12-10T07:49:46.525Z", "me": { "role": "doctor", "canRead": true, "canReply": true, "doctorId": "d1000000-0000-4000-8000-000000000001", "onCareTeam": true } }
}
```

**Example: a team note to the front desk.** Dr. López asks the front desk to book the X-ray. Ana never sees it; the front desk is alerted:

```bash
curl -s -H 'authorization: Bearer demo:e1000000-0000-4000-8000-000000000001' -H 'content-type: application/json' \
  -d '{"body":"Please book her X-ray for the morning of her consultation. (Test team note.)","clientId":"8d3a5b21-6c4f-4e72-8b9a-3f7c2d1e0a53","teamOnly":true,"mentions":["c1000000-0000-4000-8000-000000000001"]}' \
  http://127.0.0.1:5190/v1/threads/a0000000-0000-4000-8000-000000000001/messages
```

The answer (201) holds the note with `"teamOnly": true` and `"mentions": ["c1000000-0000-4000-8000-000000000001"]`. The thread's `lastMessageAt`, `lastClinicMessageAt` and `needsReply` don't change. Its `askedOf` now holds the front desk, asked by Dr. López, so Ana is in the front desk's `needs_reply` view until someone there writes in the conversation.

**How to read it.** Show the message as sent once it comes back, matching it by `clientId` to the one shown while sending. `needsReply` turned false because the clinic side wrote last; any clinic reply ends the wait, whoever it was owed by. Now the patient's turn begins, and `quiet` counts the days from this reply. A patient writing in a closed conversation reopens it.

**Errors.** 403 `consent_needed` (a patient with no agreement to the privacy notice in force: see [Consent](#consent)); 404 (no such conversation for you, including a doctor who left the clinic); 400 `invalid_request` with `field`: `body`, `clientId`, `teamOnly` (not true or false, or a team note from the patient) or `mentions` (not a list of up to 10 IDs, or naming someone not in the conversation now: another listing, a doctor not on the care team or taken off; add them first); 409 `client_id_reused`; 413; 415; 429 `rate_limited`; 401; 503.

## POST /v1/threads/:id/read

Marks the conversation read for you, so `unread` goes to 0. Call it when the messages are on screen. It never moves your read point back. It also clears the alerts that asked you to open it.

**Body.** None: everything so far is read.

**Result.** `{thread}`: the thread with its new `unread`.

**Example.** Ana has read Dr. López's reply:

```bash
curl -s -X POST -H 'authorization: Bearer demo:b1000000-0000-4000-8000-000000000001' http://127.0.0.1:5190/v1/threads/a0000000-0000-4000-8000-000000000001/read
```

```json
{
  "thread": { "id": "a0000000-0000-4000-8000-000000000001", "unread": 0, "me": { "role": "patient", "canRead": true, "canReply": true, "doctorId": null, "onCareTeam": false } }
}
```

(The `thread` object is shortened here.)

**How to read it.** `unread` is per person: Ana reading does not change it for Dr. López or the front desk. The clinic's shared signal is `needsReply`. Ana's read point is her newest message she can read; a team note after it is not hers to read and doesn't count.

**Errors.** 403 `cannot_read` (you see the conversation but may not read it); 404 (no such conversation for you); 401; 503.

## GET /v1/listings/:id/doctors

The doctors who work at a clinic: doctor listings with an active link to the clinic in Supabase. The "add a doctor" picker shows this list.

**Parameters.** `:id` is the clinic's listing ID. Sign-in required. The list is public information (the clinic's page shows the same doctors), so any signed-in person may ask.

**Result.** `{doctors}`: an array of `{doctorId, name}`, in the clinic's own order. `doctorId` is the doctor's listing ID; `name` is the listing's name.

**Example.**

```bash
curl -s -H 'authorization: Bearer demo:f1000000-0000-4000-8000-000000000001' http://127.0.0.1:5190/v1/listings/c1000000-0000-4000-8000-000000000001/doctors
```

```json
{
  "doctors": [
    { "doctorId": "d1000000-0000-4000-8000-000000000001", "name": "Dr. Demo López" },
    { "doctorId": "d1000000-0000-4000-8000-000000000002", "name": "Dra. Demo Ruiz" }
  ]
}
```

**How to read it.** Each entry is one choice in the picker. An empty list means the clinic has no linked doctors, or the listing is a doctor's own (they are the doctor). In normal mode the answer is kept for 60 seconds, so a doctor just linked in Supabase appears within a minute.

**Errors.** 404 when `:id` is not a UUID; 401; 503 (normal mode, Supabase can't be reached).

## POST /v1/threads/:id/care-team

Adds a doctor to the patient's care team at this conversation's clinic: the patient is then among the doctor's own (`scope=mine`), the patient can mention them, and they are told. As a doctor at the clinic they already read and answer everything (ADR 0022). A doctor adds themself to take the patient. Adding a doctor who was taken off puts them back; adding one already on the care team changes nothing.

**Who may.** The clinic's owner or front desk, or any doctor at the clinic (bringing in a colleague, or taking the patient themself). Not the patient. The doctor added must work at the clinic (`/v1/listings/:id/doctors`); the API checks this in Supabase, except for a doctor adding themself, whose link is in their own request.

**Parameters.** `:id` is the conversation. Body: `{"doctorId": "<doctor's listing ID>"}`.

**Result.** `{result, thread}`. `result` is `added`, `readded` (they had been taken off) or `already`. `thread` is the conversation as you see it now, with the doctor in `careTeam`. The doctor is alerted, unless `result` is `already` or they added themself.

**Example.** The Juárez front desk adds Dra. Ruiz to Luis:

```bash
curl -s -H 'authorization: Bearer demo:f1000000-0000-4000-8000-000000000001' -H 'content-type: application/json' \
  -d '{"doctorId":"d1000000-0000-4000-8000-000000000002"}' \
  http://127.0.0.1:5190/v1/threads/a0000000-0000-4000-8000-000000000003/care-team
```

```json
{
  "result": "added",
  "thread": {
    "id": "a0000000-0000-4000-8000-000000000003",
    "careTeam": [
      { "doctorId": "d1000000-0000-4000-8000-000000000002", "addedAt": "2026-12-10T07:50:04.593Z", "removedAt": null }
    ],
    "me": { "role": "front_desk", "canRead": true, "canReply": true, "doctorId": null, "onCareTeam": false }
  }
}
```

(The `thread` object is shortened here.)

**How to read it.** The conversation now shows in Dra. Ruiz's inbox, with Luis's first message and everything after it. Luis sees "Dra. Ruiz joined" from the `connected` event. Sending the same request again answers `"result": "already"` and tells nobody.

**Errors.** 400 `doctor_not_at_clinic` (no active link in Supabase); 400 `invalid_request` with `field: "doctorId"` (missing, or the clinic itself); 403 `cannot_connect` (the patient); 404 (no such conversation for you); 401; 503.

## POST /v1/threads/:id/care-team/remove

Takes a doctor off the patient's care team: the patient leaves the doctor's own (`scope=mine`), and the doctor is no longer mentioned, waited on or told about them. As a doctor at the clinic they still read and answer everything (ADR 0022); writing to the patient, or being added again, puts them back. Removing twice changes nothing.

**Who may.** The clinic's owner or front desk, or the doctor themself (stepping off). A doctor can't take a colleague off.

**Parameters.** `:id` is the conversation. Body: `{"doctorId": "<doctor's listing ID>"}`.

**Result.** `{thread}`: the conversation as you see it now, with `removedAt` set on that doctor in `careTeam`.

**Example.** The front desk takes Dr. López off Ana's care team:

```bash
curl -s -H 'authorization: Bearer demo:f1000000-0000-4000-8000-000000000001' -H 'content-type: application/json' \
  -d '{"doctorId":"d1000000-0000-4000-8000-000000000001"}' \
  http://127.0.0.1:5190/v1/threads/a0000000-0000-4000-8000-000000000001/care-team/remove
```

```json
{
  "thread": {
    "id": "a0000000-0000-4000-8000-000000000001",
    "careTeam": [
      { "doctorId": "d1000000-0000-4000-8000-000000000001", "addedAt": "2026-12-08T06:49:14.869Z", "removedAt": "2026-12-10T07:50:04.654Z" }
    ],
    "me": { "role": "front_desk", "canRead": true, "canReply": true, "doctorId": null, "onCareTeam": false }
  }
}
```

(Shortened.)

**How to read it.** The history gains a `disconnected` event with `byDoctor: false` (the clinic took him off; `true` when a doctor steps off). Dr. López, opening the conversation afterwards, gets `me: {"role": "doctor", "canReply": true, "onCareTeam": false}` and the whole conversation; Ana is no longer among his own (`scope=mine`). The patient can still write, and the front desk still answers.

**Errors.** 403 `cannot_disconnect` (the patient; a doctor taking off a colleague; a `doctorId` that is not on this care team); 400 `invalid_request` with `field: "doctorId"`; 404 (no such conversation for you); 401; 503.

## POST /v1/messages/:id/take-back

Takes back a message you wrote, within 10 minutes of sending it. Everyone who could read it then gets `body: null` and `takenBack: true`, and their screen shows "Message removed" in its place. The text moves to a table the API cannot read (`taken_back_messages`); it is kept for the clinic's record. A team note can be taken back the same way. Taking a message back twice changes nothing.

**Who may.** Only the person who wrote the message: the patient, someone on the front desk, or a doctor.

**Parameters.** `:id` is the message. No body.

**Result.** `{message, thread}`: the message as it now reads, and the conversation. A message taken back no longer counts for who wrote last: take back the clinic's only answer and `thread.needsReply` is true again.

**Example.** Dr. López takes back the reply he just sent Ana:

```bash
curl -s -X POST -H 'authorization: Bearer demo:e1000000-0000-4000-8000-000000000001' \
  http://127.0.0.1:5190/v1/messages/6b9bd951-500a-4ecc-bfde-ddc2f0359249/take-back
```

```json
{
  "message": {
    "id": "6b9bd951-500a-4ecc-bfde-ddc2f0359249", "seq": 11, "side": "clinic", "mine": true,
    "body": null, "takenBack": true, "takenBackAt": "2026-12-10T07:49:53.342Z", "teamOnly": false,
    "senderDoctorId": "d1000000-0000-4000-8000-000000000001", "mentions": [], "aboutDoctorId": null,
    "senderName": "Dr. Demo López", "clientId": "7c2f4a10-5b3e-4d61-9a8f-2e6b1c0d9f42",
    "createdAt": "2026-12-10T07:49:46.525Z", "takeBackUntil": null, "flaggedAt": null
  },
  "thread": { "id": "a0000000-0000-4000-8000-000000000001", "...": "…" }
}
```

**How to read it.** Replace the message with "Message removed". Ana's open screen gets the same message again from polling, with `takenBack: true`; when it is her newest message, her inbox preview becomes null with `takenBack: true`. Use `takeBackUntil` on your own messages to show "Take back" only while it can still work.

**Errors.** 409 `too_late` (more than 10 minutes since it was sent; the message stays); 409 `in_summary` (the clinic has already cited it in the patient's summary; the message stays); 404 (not your message, or no such message); 401; 503.

## POST /v1/threads/:id/status

Closes a conversation, with a reason, or reopens it. A conversation is open or closed; there is nothing else. Closing takes the patient out of the clinic's open lists in one click: care is finished, or the patient is not a good fit. A message from the patient reopens it by itself.

**Who may.** Whoever answers the conversation for the clinic: the clinic team, or any doctor at the clinic. Not the patient.

**Parameters.** `:id` is the conversation. Body:

| Field | Required | Meaning |
| --- | --- | --- |
| `status` | Yes | `closed` or `open` |
| `reason` | With `closed` | `finished` (care finished) or `not_a_fit` (not a good fit). Not allowed with `open` |

**Result.** `{thread}` with the new `status` and `closeReason`. Setting what it already has changes nothing. Closing a closed conversation with another reason changes the reason.

**Example.** The front desk closes Luis's conversation, not a good fit:

```bash
curl -s -H 'authorization: Bearer demo:f1000000-0000-4000-8000-000000000001' -H 'content-type: application/json' \
  -d '{"status":"closed","reason":"not_a_fit"}' \
  http://127.0.0.1:5190/v1/threads/a0000000-0000-4000-8000-000000000003/status
```

```json
{
  "thread": {
    "id": "a0000000-0000-4000-8000-000000000003",
    "status": "closed",
    "closeReason": "not_a_fit",
    "quiet": null,
    "askedOf": [],
    "urgent": false,
    "needsReply": false,
    "waitingSince": null,
    "waitingOn": [],
    "me": { "role": "front_desk", "canRead": true, "canReply": true, "doctorId": null, "onCareTeam": false }
  }
}
```

(Shortened.)

**How to read it.** A closed conversation never needs a reply on the clinic side, has no `quiet` or `askedOf`, and is in the `closed` view and filter only. The history gains a `closed` event with its `reason` (or `reopened`), and the clinic can still write in it. The patient is not told: to them it stays open, and Luis still sees `needsReply: true` because he wrote last. When he writes again, it reopens, `closeReason` goes back to null, and a `reopened` event is added.

**Errors.** 400 `invalid_request` with `field: "status"` (missing, or not `open` or `closed`) or `field: "reason"` (missing when closing, given when reopening, or not one of the two); 403 `cannot_change_status` (the patient); 404 (no such conversation for you, including a doctor who left the clinic); 401; 503.

## POST /v1/threads/:id/asks/done

Marks done what was asked of a colleague in this conversation: a clinic message (a reply or a team note) that mentioned them. Replies don't end an ask ([ADR 0021](../../docs/adr/0021-messaging-status-and-urgent.md)): the front desk answering the patient about something else hasn't done what a doctor asked of it, so an ask stays on the colleague's to-do until someone marks it done here.

**Who may.** The person asked (the clinic team for the front desk, that doctor for a doctor), or whoever wrote the asking message (when it is no longer needed). Anyone else who answers the conversation gets `done: 0` and nothing changes. Not the patient.

**Parameters.** `:id` is the conversation. Body: `{"listingId": "<whose ask>"}`: the conversation's `listingId` for the front desk, or a doctor's listing.

**Result.** `{done, thread}`. `done` is how many asking messages it ended (every open ask of that person here that you may end); `thread.askedOf` no longer holds them. The history gains an `ask_done` event with `doctorId` set to the listing asked. The patient sees none of it.

**Example.** The front desk has booked Ana's X-ray by phone and marks Dr. López's ask done:

```bash
curl -s -H 'authorization: Bearer demo:f1000000-0000-4000-8000-000000000001' -H 'content-type: application/json' \
  -d '{"listingId":"c1000000-0000-4000-8000-000000000001"}' \
  http://127.0.0.1:5190/v1/threads/a0000000-0000-4000-8000-000000000001/asks/done
```

```json
{ "done": 1, "thread": { "id": "a0000000-0000-4000-8000-000000000001", "askedOf": [] } }
```

(Shortened.)

**Errors.** 400 `invalid_request` with `field: "listingId"`; 403 `cannot_mark_done` (you can see the conversation but don't answer it: the patient); 404 (no such conversation for you); 401; 503.

## POST /v1/messages/:id/flag

Marks a patient's message urgent, or clears the mark. It is how a worrying message reaches the clinic's named contacts at once ([ADR 0021](../../docs/adr/0021-messaging-status-and-urgent.md)). The patient can't mark their own messages; wherever they write, the site tells them to call 911 in an emergency.

A new mark does three things:

- the message gets `flaggedAt`, and the conversation `urgent: true` while it is open, so it comes first in every sort of the patients list and at the top of the inbox page the site shows;
- the clinic's urgent contacts are alerted at once (reason `urgent`, see [Alerts](#alerts)), even with another alert already waiting and even while someone has the conversation open; once per conversation in 10 minutes, so marking and clearing again can't flood anyone. The alert says only that a message was marked urgent, never what it says;
- the history gains a `flagged` event with the `messageId`.

The patient is never told: they get no `flaggedAt`, no `urgent` and no `flagged` event.

**Who may.** Whoever answers the conversation for the clinic: the clinic team, or any doctor at the clinic. Not the patient. Only a patient's message that is still there (not taken back) can be marked.

**Parameters.** `:id` is the message. Body: `{"urgent": true}` to mark it, `{"urgent": false}` to clear the mark.

**Result.** `{message, thread}`: the message with its `flaggedAt`, and the conversation with its `urgent`. Marking a message already marked, or clearing one not marked, changes nothing and sends no second alert.

**Example.** The front desk marks Ana's last message urgent:

```bash
curl -s -H 'authorization: Bearer demo:f1000000-0000-4000-8000-000000000001' -H 'content-type: application/json' \
  -d '{"urgent":true}' \
  http://127.0.0.1:5190/v1/messages/9e000000-0000-4000-8000-000000000005/flag
```

```json
{
  "message": {
    "id": "9e000000-0000-4000-8000-000000000005", "seq": 7, "side": "patient", "mine": false,
    "body": "Sounds good. Can I get the X-ray the same day as the consultation? (Test data.)",
    "takenBack": false, "takenBackAt": null, "teamOnly": false, "senderDoctorId": null,
    "mentions": ["d1000000-0000-4000-8000-000000000001"], "aboutDoctorId": null, "senderName": null,
    "clientId": null, "createdAt": "2026-12-08T08:49:14.870Z", "takeBackUntil": null,
    "flaggedAt": "2026-12-10T07:50:38.963Z"
  },
  "thread": { "id": "a0000000-0000-4000-8000-000000000001", "status": "open", "urgent": true, "needsReply": true, "...": "…" }
}
```

(The `thread` object is shortened here.)

**How to read it.** Outline the message in red when `flaggedAt` is set, and show **Urgent** on the conversation while `urgent` is true. The mark stays until someone clears it, or until the patient takes the message back. Clearing it adds an `unflagged` event and sends nothing. The alerts appear in the listing's `recent` alerts with `reason: "urgent"`.

**Errors.** 403 `cannot_flag` (you see the message but may not mark it: the patient, a clinic message, a message taken back); 404 (no such message for you: another clinic's, a doctor who left the clinic, a team note for the patient); 400 `invalid_request` with `field: "urgent"` (missing, or not true or false); 401; 503.

## POST /v1/threads/:id/urgent/resolve

The urgent matter is handled: clears every urgent mark on the patient's messages in this conversation at once, so nobody has to find each marked message (Isaac, 17 Dec). Each is cleared as `POST /v1/messages/:id/flag` with `{"urgent": false}` would: an `unflagged` event with its `messageId` and an audit record each. Nothing is sent, and the patient is never told.

**Who may.** The same as marking: whoever answers the conversation for the clinic (the clinic team, or any doctor at the clinic).

**Parameters.** `:id` is the conversation. No body.

**Result.** `{cleared, thread}`: the ids of the messages it cleared (empty when none was marked; asking again changes nothing), and the conversation with `urgent: false`.

**Example.**

```bash
curl -s -X POST -H 'authorization: Bearer demo:f1000000-0000-4000-8000-000000000001' \
  http://127.0.0.1:5190/v1/threads/a0000000-0000-4000-8000-000000000001/urgent/resolve
```

```json
{ "cleared": ["9e000000-0000-4000-8000-000000000005"], "thread": { "id": "a0000000-0000-4000-8000-000000000001", "urgent": false, "...": "…" } }
```

**Errors.** 403 `cannot_flag` (the patient); 404 (a conversation you can't see); 401; 503.

## GET /v1/listings/:id/patients

The clinic's patients: one row per person who has written to this listing, for the Patients screen. Each row has the reason they gave, where things stand in one line, their care team and when they last wrote. There is no message text in the answer.

Who may ask: the clinic's team and every doctor at the clinic see everyone (ADR 0022); `scope=mine` keeps a doctor's own, the patients whose care team they are on. `needs_reply` means waiting on the person asking (`waitingOnMe`): for the team, the patient asked for nobody or for the front desk; for a doctor, the patient asked for them; and for either, a colleague asked them in a clinic message and they haven't written since (`askedMe`). `to_check` is the doctor's own: patients whose summary holds entries they haven't checked. Urgent patients come first in every sort.

**Parameters.**

| Name | Where | Required | Meaning |
| --- | --- | --- | --- |
| `:id` | path | yes | The listing (the clinic) |
| `filter` | query | no | `all` (default), `needs_reply`, `urgent`, `to_check`, `with_doctor`, `no_doctor`, `no_response` or `closed` (below) |
| `sort` | query | no | `recent` (last contact, default), `waiting` (owed a reply first, longest waiting at the top) or `name`. In each, urgent patients come first |
| `q`, or the `X-Search` header | query or header | no | Part of the patient's name, 1 to 100 characters, any case, with or without accents. A search looks through every patient, closed included, and ignores `filter` |
| `limit` | query | no | Patients per page, 1 to 200, default 25 |
| `offset` | query | no | How many to skip, for the next pages (default 0). `total` and `counts` don't change with it |
| `scope` | query | no | `all` (default) or `mine`: for a doctor, the patients whose care team they are on (the clinic team's are all of them). `counts` and `total` are over the scope; a search ignores it |

**Result.**

| Field | Meaning |
| --- | --- |
| `listingId` | The listing |
| `counts` | How many patients each filter holds, over everyone (not just this page), for the filter chips |
| `total` | How many patients match this filter or search, over all pages |
| `offset` | The page answered. Normally the `offset` asked for; past the end (the last patient on a page was closed since), the last page that has patients |
| `patients` | The rows (below) |

Each row:

| Field | Meaning |
| --- | --- |
| `patient` | `{userId, name}` |
| `reason` | The first current `reason` entry in the patient summary, or null if none was written down |
| `standing` | Where things stand, in one line: `{stage, doctorId, since}` (below), plus `reason` when closed and `followUp` when waiting on the patient |
| `waitingOnMe` | Something here waits on you: the patient (on the front desk for the team, on you for a doctor), or a colleague's ask (`askedMe`). Always false when closed |
| `askedMe` | `{since, byDoctorId}` or null: a colleague asked you in a clinic message and nobody has marked it done. `since` is the earliest such ask; `byDoctorId` is the doctor who asked, null when the front desk did. The screen reads "Dr. López asked you". null when closed |
| `urgent` | The conversation is open and a patient message here is marked urgent and not cleared |
| `doctors` | The care team: `{doctorId, removed}` for each doctor ever added; `removed` when they were taken off or stepped off |
| `toCheck` | For a doctor: how many entries the front desk wrote in this patient's summary, as it stands now, that they have not checked. A doctor's entry (theirs or a colleague's) needs no check. null for the clinic team, who don't check |
| `lastContactAt` | When anyone last wrote in the conversation (team notes not counted) |

`standing.stage` says what is owed, by whom, first match wins:

| `stage` | Meaning | `doctorId` | `since` |
| --- | --- | --- | --- |
| `closed` | The clinic closed the conversation, or it closed by itself after 30 days without an answer. Adds `reason`: `finished`, `not_a_fit` or `no_response` | null | null |
| `waiting_on_doctor` | The patient wrote last and asked for a doctor (a mention) | that doctor | Their first unanswered message |
| `awaiting_first_reply` | The patient wrote and nobody at the clinic, front desk or doctor, has written yet | null | Their first unanswered message |
| `waiting_on_clinic` | The patient wrote last and asked for nobody, or for the front desk, and the clinic has written before | null | Their first unanswered message |
| `no_response` | The clinic wrote last, 7 days ago or more, and the patient hasn't answered | null | The clinic's latest message |
| `waiting_on_patient` | Anything else: the clinic wrote last. Adds `followUp`: true after 3 days, when the screen offers a Follow up draft | null | The clinic's latest message |

`no_response` and `followUp` are worked out from the times of the messages on each request (as `quiet` on the thread object); nothing is stored and nothing is sent.

The filters: `all` is everyone except closed; `needs_reply` is `waitingOnMe`; `urgent` is everyone not closed with `urgent` true; `with_doctor` has at least one doctor not taken off; `no_doctor` has none and is not closed; `no_response` and `closed` are those stages; `to_check` is everyone not closed with `toCheck` above 0 (always empty for the clinic team).

**Example.** The front desk opens Patients:

```bash
curl -s -H 'authorization: Bearer demo:f1000000-0000-4000-8000-000000000001' \
  'http://127.0.0.1:5190/v1/listings/c1000000-0000-4000-8000-000000000001/patients?sort=waiting'
```

```json
{
  "listingId": "c1000000-0000-4000-8000-000000000001",
  "counts": { "all": 2, "needs_reply": 2, "urgent": 1, "to_check": 0, "with_doctor": 1, "no_doctor": 1, "no_response": 0, "closed": 0 },
  "total": 2,
  "offset": 0,
  "patients": [
    {
      "patient": { "userId": "b1000000-0000-4000-8000-000000000001", "name": "Ana Prueba" },
      "reason": "Dental implants, two lower molars",
      "standing": { "stage": "waiting_on_doctor", "doctorId": "d1000000-0000-4000-8000-000000000001", "since": "2026-12-08T08:49:14.870Z" },
      "waitingOnMe": true,
      "askedMe": { "since": "2026-12-08T07:51:14.870Z", "byDoctorId": "d1000000-0000-4000-8000-000000000001" },
      "urgent": true,
      "doctors": [{ "doctorId": "d1000000-0000-4000-8000-000000000001", "onCareTeam": true }],
      "toCheck": null,
      "lastContactAt": "2026-12-08T08:49:14.870Z"
    },
    {
      "patient": { "userId": "b1000000-0000-4000-8000-000000000002", "name": "Luis Ejemplo" },
      "reason": null,
      "standing": { "stage": "awaiting_first_reply", "doctorId": null, "since": "2026-12-10T04:49:14.870Z" },
      "waitingOnMe": true,
      "askedMe": null,
      "urgent": false,
      "doctors": [],
      "toCheck": null,
      "lastContactAt": "2026-12-10T04:49:14.870Z"
    }
  ]
}
```

This is the demo data after the front desk marked Ana's last message urgent.

**How to read it.** Ana's row reads "Urgent · Dental implants, two lower molars · Waiting on Dr. López · 47 h" (hours since `standing.since`), with "Dr. López asked you" under it; Luis's reads "Needs reply · first message". Ana is first because she is urgent, and urgent patients come first whatever the sort; without that, `sort=waiting` would still put her first, as she has waited longest for the clinic, doctors included. Both count in `needs_reply` for the front desk, for different reasons: Luis waits on the front desk, and Ana's reply is owed by Dr. López but he asked the front desk to book her X-ray (`askedMe`).

**Errors.** 403 `not_clinic_team` (neither on the listing's team nor a doctor there: a patient, another clinic's team); 400 `invalid_request` with `field` (`filter`, `sort`, `q`, `limit`, `offset`); 404 (the listing id isn't a UUID); 401; 503.

## GET /v1/listings/:id/patients/:userId

One patient at one listing, for the clinic side: the conversation, its care team, where things stand, and what has happened (who and when, never what was said).

**Who may.** The clinic team and every doctor at the clinic. The patient asking for their own gets 404: this is the clinic's view.

**Parameters.** `:id` is the listing; `:userId` is the patient (`patient.userId` in any thread object).

**Result.**

| Field | Meaning |
| --- | --- |
| `listingId` | The listing |
| `patient` | `{userId, name}` |
| `standing` | Where the patient stands, as in the patients list (`{stage, doctorId, since}`, with `reason` or `followUp`) |
| `firstContact` | `{at, aboutDoctorId}`: when the patient first wrote, and the doctor whose page they wrote from (null if the clinic's own page) |
| `thread` | The conversation, as a thread object, with its care team (`careTeam`) and whom the patient waits on (`waitingOn`, `askedOf`) |
| `activity` | Up to 50 things that happened, newest first (below) |

Each `activity` item is `{at, kind, threadId, doctorId, byMe}`. `doctorId` is the doctor added or removed, null for the other kinds. A `disconnected` item also has `byDoctor`; a `closed` item has `reason`; a `summary_added` item has `sections` and `authorRole`, and `threadId` null.

| `kind` | Meaning |
| --- | --- |
| `patient_wrote`, `clinic_wrote` | The latest message from that side (one each, not every message; team notes not counted) |
| `connected`, `disconnected`, `reconnected` | A doctor was added, taken off or added again; `byMe` if you did it. On `disconnected`, `byDoctor: true` means the doctor stepped off themself, `false` that the clinic team took them off |
| `closed`, `reopened` | The conversation was closed (`reason`: `finished`, `not_a_fit`, or `no_response` when it closed by itself after 30 days) or reopened. It reopens by itself when the patient writes |
| `flagged`, `unflagged` | A patient message was marked urgent, or the mark was cleared. Which message is not in the item: the conversation's `events` have its `messageId` |
| `summary_added` | Entries were saved to the summary in the same minute. Adds `sections` (which sections, never the words) and `authorRole`. Assessments appear only to those who may read them |

The first message is not repeated in `activity`: take it from `firstContact`.

**Example.** The front desk looks at Ana (`thread` shortened):

```bash
curl -s -H 'authorization: Bearer demo:f1000000-0000-4000-8000-000000000001' \
  http://127.0.0.1:5190/v1/listings/c1000000-0000-4000-8000-000000000001/patients/b1000000-0000-4000-8000-000000000001
```

```json
{
  "listingId": "c1000000-0000-4000-8000-000000000001",
  "patient": { "userId": "b1000000-0000-4000-8000-000000000001", "name": "Ana Prueba" },
  "standing": { "stage": "waiting_on_doctor", "doctorId": "d1000000-0000-4000-8000-000000000001", "since": "2026-12-08T08:49:14.870Z" },
  "firstContact": { "at": "2026-12-07T07:49:14.870Z", "aboutDoctorId": "d1000000-0000-4000-8000-000000000001" },
  "thread": { "id": "a0000000-0000-4000-8000-000000000001", "...": "…" },
  "careTeam": [
    { "doctorId": "d1000000-0000-4000-8000-000000000001", "addedAt": "2026-12-08T06:49:14.869Z", "removedAt": null, "waitingOn": true }
  ],
  "activity": [
    { "at": "2026-12-08T08:49:14.870Z", "kind": "patient_wrote", "threadId": "a0000000-0000-4000-8000-000000000001", "doctorId": null, "byMe": false },
    { "at": "2026-12-08T07:49:14.870Z", "kind": "clinic_wrote", "threadId": "a0000000-0000-4000-8000-000000000001", "doctorId": null, "byMe": false },
    { "at": "2026-12-08T06:49:14.870Z", "kind": "connected", "threadId": "a0000000-0000-4000-8000-000000000001", "doctorId": "d1000000-0000-4000-8000-000000000001", "byMe": true },
    { "at": "2026-12-07T09:49:00.000Z", "kind": "summary_added", "threadId": null, "doctorId": null, "byMe": true, "sections": ["allergy", "logistics", "medication", "symptom"], "authorRole": "front_desk" },
    { "at": "2026-12-07T08:49:00.000Z", "kind": "summary_added", "threadId": null, "doctorId": null, "byMe": true, "sections": ["reason"], "authorRole": "front_desk" }
  ]
}
```

**How to read it.** Ana wrote first from Dr. López's page; the front desk added him to her care team, and she is now waiting on him ("Dr. López, waiting since 8 Dec"). Dr. López's assessment is not in the front desk's `activity`: assessments are not shown to the front desk.

**Errors.** 404 when you see no conversation of that patient at that listing (another clinic's patient, a doctor who left the clinic, the patient themself); 401; 503.

## The patient summary

Each clinic keeps one short summary per patient: a starting point the front desk and the patient's doctors share, not a medical record. It is never shared between clinics. Entries are never edited or deleted; a correction or retraction is a new entry that points at the one it replaces, so every version stays.

| Who | Reads | Adds | Assessments | Checks entries |
| --- | --- | --- | --- | --- |
| The patient | Yes | No | Reads, can't write | No |
| Owner and front desk | Yes | Yes | Never sees them | No |
| A doctor at the clinic | Yes | Yes | Reads and writes; corrects only their own | Yes, what the front desk wrote |

**Sections**, always in this order: `reason`, `symptom`, `history`, `medication`, `allergy`, `assessment` (doctors only), `logistics`.

**Kinds of entry.**

| `kind` | Meaning | `body` |
| --- | --- | --- |
| `entry` | Something said or found, one item per entry (one allergy, one medication). It can rest on a message in the conversation (`messageId`) | 1 to 2,000 characters. Required unless the entry rests on a message; then optional, the writer's own words under it |
| `none_reported` | The patient has none. Only for `history`, `medication` and `allergy` | Not allowed |
| `retraction` | The entry it replaces was never true (a mistake) | Optional, a reason |
| `ended` | The entry it replaces was true and has ended: a medication stopped, a symptom resolved, a reason or trip done. Needs `replacesId` and `endedOn`. Only for `reason`, `symptom`, `medication` and `logistics`, and only on a plain `entry` | Optional, a note |

A section with no entries means nobody has asked yet, which is different from `none_reported`.

**Now and history.** The summary answers what is true now (`sections`). What used to be true and ended is in the history (`?history=true`), where the web app lets you search (for example a medication's name) to see when it started and ended. An ended entry comes back with a new `entry` that replaces the `ended` one ("bring back"). Every version stays in `?history=true`. Allergies, history and assessments don't end: they are corrected or retracted.

## The entry object

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | UUID | The entry |
| `section`, `kind` | text | As above |
| `body` | text or null | What was recorded |
| `onset` | date, month or null | When it started: `YYYY-MM-DD`, or `YYYY-MM` when only the month is known. null when nobody said (the app then shows the day it was written down) |
| `endedOn` | month or null | `ended` entries only: the month it ended, `YYYY-MM` |
| `lastCheckedAt` | time | The newer of: when it was written, a doctor's latest check. The app asks a doctor "still taking it?" about a medication not checked for 6 months |
| `author` | `{role, mine}` | `role` is `front_desk` or `doctor` (the clinic writes the summary; the patient only reads it); `mine` is true if you wrote it |
| `replacesId` | UUID or null | The entry this corrects or retracts |
| `message` | object or null | The message this entry rests on: `{id, seq, side, at, body, takenBack, senderDoctorId}`. `body` is null once the message was taken back (`takenBack: true`). Link to it in the conversation by `seq`. null when the entry was written by hand |
| `createdAt` | time | When it was recorded |
| `checks` | `{count, byMe}` | How many doctors have checked it, and whether you have (when any doctor last did: `lastCheckedAt`). A doctor can check the same entry again later ("still true"); each check is kept |

## GET /v1/listings/:id/patients/:userId/summary

The patient's summary at this listing: the current version of every entry, by section.

**Parameters.** `:id` is the listing; `:userId` is the patient. Query string, optional: `history=true` adds every version of every entry.

**Result.**

| Field | Meaning |
| --- | --- |
| `patient` | `{userId, name}` |
| `me` | `{role, canAdd, canSeeAssessments, canCheck}`: how you stand toward this summary. `canAdd` is false for the patient. `canCheck` is true for a doctor at the clinic only |
| `sections` | One array of current entries per section, oldest first. `assessment` is left out for the front desk |
| `history` | With `history=true` only: every entry ever recorded, oldest first, each with `replacedBy` (the entry that corrected or retracted it) |

An entry is current when nothing replaces it and it isn't itself a retraction or an ending. Without `history`, only current entries are read.

**Example.** Ana reads her own summary (two sections shown; the symptom rests on her own message):

```bash
curl -s -H 'authorization: Bearer demo:b1000000-0000-4000-8000-000000000001' \
  http://127.0.0.1:5190/v1/listings/c1000000-0000-4000-8000-000000000001/patients/b1000000-0000-4000-8000-000000000001/summary
```

```json
{
  "patient": { "userId": "b1000000-0000-4000-8000-000000000001", "name": "Ana Prueba" },
  "me": { "role": "patient", "canAdd": false, "canSeeAssessments": true, "canCheck": false },
  "sections": {
    "symptom": [
      {
        "id": "5e000000-0000-4000-8000-000000000002", "section": "symptom", "kind": "entry",
        "body": "Pain when chewing on the left side", "onset": "2026-09-11", "endedOn": null,
        "lastCheckedAt": "2026-12-07T09:49:14.872Z", "author": { "role": "front_desk", "mine": false }, "replacesId": null,
        "message": {
          "id": "9e000000-0000-4000-8000-000000000003", "seq": 3, "side": "patient", "at": "2026-12-07T09:49:14.870Z",
          "body": "About three months. I am allergic to penicillin. (Test data.)", "takenBack": false, "senderDoctorId": null
        },
        "createdAt": "2026-12-07T09:49:14.872Z", "checks": { "count": 0, "byMe": false }
      }
    ],
    "allergy": [
      { "id": "5e000000-0000-4000-8000-000000000003", "section": "allergy", "kind": "entry", "body": "Penicillin", "onset": null, "endedOn": null, "lastCheckedAt": "2026-12-08T07:49:14.873Z", "author": { "role": "front_desk", "mine": false }, "replacesId": null, "message": null, "createdAt": "2026-12-07T09:49:14.872Z", "checks": { "count": 1, "byMe": false } }
    ]
  }
}
```

**How to read it.** Show each section as a heading with its entries. An entry with a `message` shows that message, linked to its place in the conversation, with `body` under it. For `history`, `medication` and `allergy`, an empty array reads "not asked yet" and a `none_reported` entry reads "none reported". `checks.count` of 1 or more reads "checked by a doctor".

**Errors.** 403 `cannot_read_summary` (you see the patient's conversation but not the summary); 404 (you see no conversation of this patient at this listing); 400 `invalid_request` (`history`); 401; 503.

## POST /v1/listings/:id/patients/:userId/summary/entries

Adds one entry, or up to 10 at once. Corrections and retractions are added the same way, with `replacesId`. The first entry creates the summary.

**Body**, one entry:

| Field | Required | Meaning |
| --- | --- | --- |
| `section` | Yes | One of the seven sections. `assessment` only for doctors |
| `kind` | No | `entry` (default), `none_reported`, `retraction` or `ended` |
| `endedOn` | With `ended` | The month it ended, `YYYY-MM`, not in the future |
| `body` | For `entry` | 1 to 2,000 characters. Optional for an `entry` that has `messageId`, and for `retraction`; not allowed for `none_reported` |
| `messageId` | No | `entry` only: the message in this patient's conversation the entry rests on. It must be one the patient can read too (never a team note), not taken back, and one you can read |
| `onset` | No | `YYYY-MM-DD` or `YYYY-MM` (when only the month is known): a real date from 1900, not in the future. It comes back in the form it was given |
| `replacesId` | For `retraction` | The entry this corrects or withdraws: same summary and section; an assessment only by its author |

Several at once: `{"entries": [ {…}, {…} ]}`, 1 to 10. They are saved together or not at all, so one message can become, for example, a reason, a symptom and a logistics note in one step.

**Your role is worked out for you:** a doctor at the clinic writes as `doctor`, the owner or front desk as `front_desk`. The patient can't write to the summary (403 `cannot_add`): they tell the clinic what to change.

**Result.** Status 201, `{summaryId, entries}`: the summary and the new entries, in the order sent.

**Example.** The front desk saves Luis's message as his reason, and notes that he reports no allergies, in one call:

```bash
curl -s -H 'authorization: Bearer demo:f1000000-0000-4000-8000-000000000001' -H 'content-type: application/json' \
  -d '{"entries":[{"section":"reason","body":"Walk-in visit on a Saturday (Test data.)"},{"section":"allergy","kind":"none_reported"}]}' \
  http://127.0.0.1:5190/v1/listings/c1000000-0000-4000-8000-000000000001/patients/b1000000-0000-4000-8000-000000000002/summary/entries
```

```json
{
  "summaryId": "c3034676-eea8-4410-ae5a-54516dfb7021",
  "entries": [
    { "id": "a544a95e-b7c3-44bf-8f8c-6ac757f1c9d4", "section": "reason", "kind": "entry", "body": "Walk-in visit on a Saturday (Test data.)", "onset": null, "author": { "role": "front_desk", "mine": true }, "replacesId": null, "createdAt": "2026-12-05T05:52:36.511Z", "checks": { "count": 0, "byMe": false } },
    { "id": "ea2e5f42-dc2b-4d32-b545-4c334afda25e", "section": "allergy", "kind": "none_reported", "body": null, "onset": null, "author": { "role": "front_desk", "mine": true }, "replacesId": null, "createdAt": "2026-12-05T05:52:36.511Z", "checks": { "count": 0, "byMe": false } }
  ]
}
```

**Example: a correction.** Dr. López corrects his own assessment of Ana; the old one stays in the history, replaced:

```bash
curl -s -H 'authorization: Bearer demo:e1000000-0000-4000-8000-000000000001' -H 'content-type: application/json' \
  -d '{"section":"assessment","body":"Bone loss confirmed on the X-ray; implant possible after a graft (Test data.)","replacesId":"5e000000-0000-4000-8000-000000000005"}' \
  http://127.0.0.1:5190/v1/listings/c1000000-0000-4000-8000-000000000001/patients/b1000000-0000-4000-8000-000000000001/summary/entries
```

The answer (201) holds the new entry with `"replacesId": "5e000000-0000-4000-8000-000000000005"`. With `?history=true`, the old assessment then shows `"current": false, "replacedBy": "<the new entry's id>"`.

**Example: an entry resting on a message.** The front desk records Ana's wish from her own message, with a note under it:

```bash
curl -s -H 'authorization: Bearer demo:f1000000-0000-4000-8000-000000000001' -H 'content-type: application/json' \
  -d '{"section":"logistics","messageId":"9e000000-0000-4000-8000-000000000005","body":"Wants the X-ray on the day of the consultation (Test data.)"}' \
  http://127.0.0.1:5190/v1/listings/c1000000-0000-4000-8000-000000000001/patients/b1000000-0000-4000-8000-000000000001/summary/entries
```

The answer (201) holds the new entry with `"message": {"id": "9e000000-0000-4000-8000-000000000005", "seq": 7, "side": "patient", "body": "Sounds good. Can I get the X-ray the same day as the consultation? (Test data.)", …}`. The same call with Dr. López's team note (`9e000000-0000-4000-8000-000000000010`) is a 400 `cannot_cite`: Ana can't read it.

**How to read it.** To correct an entry that was already corrected, correct the newest version: each entry can be replaced only once, so two people correcting the same entry at the same moment can't both win; the second gets a 409 and should reload.

**Errors.** 400 `invalid_request` with `field` (in a batch, for example `entries[1].section`); 403 `cannot_add` (the patient: the summary is the clinic's to write); 403 `doctors_only` (an assessment by someone who isn't a doctor at the clinic); 403 `cannot_replace` (another summary or section, or someone else's assessment); 400 `cannot_end` (ending something that isn't a plain entry); 400 `cannot_cite` (`messageId` names a team note, a message taken back, another patient's or another clinic's message, or one you can't read); 400 `invalid_entry` (the database refused the entry's shape); 409 `already_replaced`; 403 `cannot_read_summary`; 404; 413; 415; 401; 503. In a batch, these errors add `entry`, the place of the entry that failed.

## POST /v1/summary/entries/:id/check

A doctor at the clinic checks an entry: "I have read this and it is right" when it is new, and again later when it is still true (a medication the patient still takes). Entries never change, so this records who stood behind them and when. Each check is kept with its time; checking again moves the entry's `lastCheckedAt` to now. Checking is a doctor's job: the front desk and the patient can't. Only what the front desk wrote needs a check; a doctor's entry is already a doctor's word, so the app offers "Mark as checked" on front-desk entries only.

**Parameters.** `:id` is the entry. No body.

**Result.** `{entry}`: the entry with its updated `checks` and `lastCheckedAt`.

**Example.** Dr. López checks Ana's symptom:

```bash
curl -s -X POST -H 'authorization: Bearer demo:e1000000-0000-4000-8000-000000000001' \
  http://127.0.0.1:5190/v1/summary/entries/5e000000-0000-4000-8000-000000000002/check
```

```json
{
  "entry": { "id": "5e000000-0000-4000-8000-000000000002", "section": "symptom", "kind": "entry", "body": "Pain when chewing on the left side", "onset": "2026-09-11", "endedOn": null, "lastCheckedAt": "2026-12-10T07:52:36.561Z", "author": { "role": "front_desk", "mine": false }, "replacesId": null, "message": { "id": "9e000000-0000-4000-8000-000000000003", "seq": 3, "side": "patient", "…": "…" }, "createdAt": "2026-12-07T09:49:14.872Z", "checks": { "count": 1, "byMe": true } }
}
```

**How to read it.** `checks.byMe: true` means your check is recorded. Others see the count go up (it counts doctors, not checks).

**Errors.** 403 `cannot_check` (you can see the entry but aren't a doctor at the clinic: the patient, the front desk); 404 (you can't see the entry: another clinic, a doctor who left the clinic, or an assessment for the front desk); 401; 503.

## POST /v1/threads/:id/typing

Says that you are typing a reply, so a colleague about to answer the same patient sees "Sofía is typing…" first. The screen calls it at most every 3 seconds while someone types; it lasts 8 seconds, and stops at once when the message is sent. Only for whoever answers the conversation for the clinic (the team, a doctor at the clinic): 403 `clinic_only` for the patient; 404 if you can't see the conversation. It is kept in `messaging.presence` for those seconds, and colleagues' screens are told when it starts.

## Alerts

An alert tells someone that something is waiting for them. It never carries a message, a summary, a name or who wrote: only that something is waiting (or, for an urgent alert, that a message was marked urgent), on a phone number or an e-mail address. Alerts are always recorded. **They are sent only when sending is switched on** (below); otherwise `sending` is false and `sentAt` stays null.

**Sending** goes through GHL, the same account and calls the site uses for its e-mails ([`src/alert-sender.ts`](src/alert-sender.ts)), after the request has been answered. An e-mail alert is two fixed sentences in English and Spanish, one pair per `reason` (for `urgent`: "A patient message was marked urgent on MedSociety. Please look at it now."), and a link to the inbox (never to one conversation, so what GHL keeps holds no id). The one with details is a patient's confirmed appointment ([`src/confirmation.ts`](src/confirmation.ts)): place, time, doctor and confirmation number, in one language, only if they agreed to the notice of 2026-12-31 (`confirmation_language()`); if anything it needs can't be read, the two fixed sentences go instead. Otherwise GHL is given the address or number and nothing that says what the notice is for. A phone alert is a WhatsApp template (WhatsApp only sends approved templates), so it waits until a template id is set. Each alert records what became of it: `sentAt`, or `sendError` (a short reason such as `no_whatsapp_template` or `ghl_contact_401`), and `sentTest` when it went to the test recipient. A failed alert is not retried.

| Setting | What it does |
| --- | --- |
| `MESSAGING_ALERTS_SEND=on` | Send alerts. Needs `GHL_PIT_MEDSOCIETY` (with `contacts.write` and `conversations/message.write`) |
| `MESSAGING_ALERTS_TO` | Who hears what is meant for a clinic. `team`: MedSociety, one e-mail to `MESSAGING_ALERTS_TEAM_EMAIL` however many contacts the clinic keeps, and also when it has none. `clinic`: the clinic's own alert contacts, else its listing's phone and e-mail. Patients are always told themselves. Required once alerts are live (no test recipient); anything else stops the API |
| `MESSAGING_ALERTS_TEAM_EMAIL` | The team's address, required with `MESSAGING_ALERTS_TO=team` |
| `GHL_LOCATION_MEDSOCIETY` | The GHL sub-account; defaults to the MedSociety one |
| `MESSAGING_ALERTS_TEST_EMAIL`, `MESSAGING_ALERTS_TEST_PHONE` | Test mode (`testing: true`): nothing reaches a real number or address. An alert goes to the test recipient for its kind, and a kind with no test recipient is not sent. The same in demo mode, whose numbers and addresses are invented |
| `MESSAGING_ALERTS_WHATSAPP_TEMPLATE` | GHL's id of the approved template; without it phone alerts are not sent |
| `MESSAGING_SITE_URL` | Where an alert's link leads; defaults to `https://medsociety.one` |

**While the team is told** (`toTeam: true`), its e-mail says that a clinic has a message waiting and links to that clinic's public page; it holds nothing about the patient, but GHL then keeps which clinic was written to. The team can't read or answer the conversation: it contacts the clinic, whose team signs in (or claims the listing) to do that. The alert is recorded with `source: "team"`, and `to` is null so the clinic isn't shown the team's address.

For a local run, put these in `messaging/api/.env.local` (ignored by git). The API also takes the two `GHL_` values from the site's own `.env.local`, and nothing else from it.

**Trying it.** `npm run messaging:alert-test -- email` (or `-- phone`), from the top of the repository, sends one alert to the test recipient and says what became of it, in GHL's own words if GHL refused. It never sends anywhere but the test recipient, and prints neither the recipient nor the token.

**Turning WhatsApp on.** Phone alerts are built and wait for one setting:

1. In GHL, connect WhatsApp on the MedSociety sub-account and create a template: category Utility, Spanish, fixed text with no variables and nothing about a patient (for example "Tienes un mensaje esperando en MedSociety. Inicia sesión para leerlo y responder: https://medsociety.one/messages"). Wait for Meta to approve it.
2. Set `MESSAGING_ALERTS_WHATSAPP_TEMPLATE` to GHL's id of that template.
3. Run `npm run messaging:alert-test -- phone`. If GHL refuses, the command prints why. How GHL wants a template referenced through its API is taken from its documentation and has not been tried, so this step may need an adjustment in [`src/alert-sender.ts`](src/alert-sender.ts) (one call).
4. Restart the API. From then on phone alerts go out, to the test number while one is set.

**Who is told.**

| What happened | Who is told | `reason` |
| --- | --- | --- |
| The patient writes and mentions nobody | The front desk (on a doctor's own listing, that doctor) | `patient_wrote` |
| The patient writes and mentions someone | Each one mentioned (the front desk, a doctor on the care team), and nobody else | `patient_wrote` |
| The clinic side writes, not a team note | The patient, at their account's e-mail | `clinic_wrote` |
| The patient asks for an appointment, or cancels one that was confirmed | The front desk (on a doctor's own listing, that doctor) | `appointment_patient` |
| The clinic confirms, declines or cancels an appointment | The patient, at their account's e-mail | `appointment_clinic` |
| Somebody else confirms, moves or cancels an appointment with a doctor | That doctor, if their listing is claimed and they still work there; never the front desk in their place | `appointment_doctor` |
| The clinic side mentions someone (in a reply or a team note) | Each one mentioned, except the writer themself | `mentioned` |
| A doctor is added to the patient, or added again | That doctor | `connected` |
| Someone at the clinic marks a patient's message urgent | The clinic's urgent contacts (below) | `urgent` |

Nobody else is told: a doctor hears only when mentioned or added, on the care team or not. A doctor named by the patient who has since left the clinic is not told; if Supabase can't say at that moment who is still at the clinic, everyone named is told and the front desk too, so the message is never left with nobody told. A team note never tells the patient, and the patient is never told about an urgent mark. A doctor who needs the front desk writes a team note mentioning it; that replaced passing a patient back.

**Where it goes,** in this order:

1. The recipient's own alert contacts: a clinic's front desk keeps a list (several numbers and addresses, all told), a doctor keeps their own.
2. With none set up, claimed or not: the phone and e-mail on the listing's public page (`source: "listing"`).
3. A doctor with neither: the clinic's alert contacts, then the clinic's listing (`source: "clinic"`), so the patient isn't left waiting.

**Urgent contacts.** An urgent alert goes to the conversation's listing (the clinic, or a doctor's own listing), never to one doctor. Of that listing's alert contacts, it goes to those marked `urgent` (see [`POST /v1/alert-contacts/:id/urgent`](#post-v1alert-contactsidurgent)); until the listing marks any, all of them are told. With no contacts at all, it goes to the phone and e-mail on the listing's public page, as above.

**How often.** One alert per conversation and recipient until they open it; writing again is not a second alert. Opening means marking it read, which the screen does once when a conversation is opened even with nothing unread, or answering in it. No alert while the one it is for has the conversation open in a tab that is in view: for the front desk, someone on the team; for a doctor, that doctor. The front desk looking doesn't stop a mentioned doctor from being told. Adding a doctor who is already on the care team tells nobody. An urgent mark is the exception: it is told at once when a message is newly marked, even with an alert already waiting and even while someone has the conversation open, since whoever is on call may not be the one looking. Once per conversation in 10 minutes: a second mark within them tells nobody again. Marking a message already marked tells nobody.

**How many.** A first message to a listing alerts it, so an account may newly write to at most 10 listings a day (429 `rate_limited`); listings it already writes to are not counted. Whatever happens, one recipient gets at most 60 alerts an hour from one clinic's conversations (urgent alerts are counted apart: at most 30 an hour to one recipient and once per conversation in 10 minutes, so a busy hour of other alerts never stops one); one phone number or e-mail address, however it is written (+52 656…, 0052 656… and 656… are one number; case and a +tag make no other inbox), gets at most 90 an hour from one clinic's conversations, and 300 from all clinics together. The 90 is the clinic's own, so a clinic that types in another clinic's number uses up only its own; urgent alerts don't count against it, and may go on to 360 together, so the last 60 of the hour are kept for them. When a ceiling holds an alert back the API logs it, and says when nobody was told. A clinic's own contacts reaching a ceiling don't send its alerts on to its public listing's phone or e-mail: those are only for a listing that keeps no contacts. When Supabase can't give a listing's phone and e-mail at that moment, nothing is recorded and the API logs that the alert wasn't sent, so the next message tries again. A listing can't keep the same contact twice in two spellings (409 `already_added`). Until contacts are confirmed (open question M29), 300 an hour is the most anyone can be sent through us. Each alert is counted once however many of the recipient's contacts it went to; past that, alerts are not recorded until the hour has gone by, and the API logs that one was held back (by request id only). An alert that failed, or that a restart left unsent, doesn't count as already told, so the next message alerts again. Only the person whose action queued an alert records what became of it.

### GET /v1/listings/:id/alerts

For whoever keeps the listing's alert contacts: its team, or the doctor whose listing it is (403 `not_yours` otherwise; the front desk doesn't keep a doctor's, nor a doctor the clinic's).

```json
{
  "sending": false,
  "testing": false,
  "toTeam": false,
  "contacts": [
    { "id": "…", "channel": "phone", "value": "+12025550101", "label": "Front desk", "urgent": false }
  ],
  "onListing": [{ "channel": "phone", "value": "+12025550100" }, { "channel": "email", "value": "contacto@clinica-demo.example" }],
  "recent": [
    { "id": "…", "at": "2026-12-10T07:50:38.971Z", "reason": "urgent", "channel": "phone", "to": "+12025550101",
      "source": "settings", "forDoctorId": null, "threadId": "a0000000-0000-4000-8000-000000000001", "clearedAt": null,
      "sentAt": null, "sentTest": false, "sendError": null },
    { "id": "…", "at": "2026-12-08T03:12:00.000Z", "reason": "patient_wrote", "channel": "phone", "to": "+12025550101",
      "source": "settings", "forDoctorId": null, "threadId": "a0000000-0000-4000-8000-000000000003", "clearedAt": null,
      "sentAt": null, "sentTest": false, "sendError": null }
  ]
}
```

`contacts[].urgent` is true for a contact marked to get urgent alerts; when none is, all of them get those. `onListing` is where alerts go while `contacts` is empty. `recent` is the latest 30, newest first; `to` is null for a doctor looking at an alert that went to the clinic's list (they are not shown the clinic's numbers); `reason` is `patient_wrote`, `mentioned`, `connected` or `urgent` (`clinic_wrote` alerts go to patients and are not listed here); `forDoctorId` is set when the clinic was told for one of its doctors who has no contact of their own; `clearedAt` is when the conversation was opened. A clinic team that keeps a doctor's listing sees only the alerts from its own clinic's conversations; the doctor sees all of them.

### GET /v1/team/alerts

For MedSociety's admins only (403 `not_admin` for anyone else): the list behind Admin → Message alerts. Supabase's `is_app_admin()` is asked with the person's own token at every request, so an admin removed there loses it at once. It gives access to nothing else: no conversation, and no clinic's alert settings. The demo has no admins.

**Parameters.** `show`: `all` (default), `problems` (failed, or no result after 5 minutes) or `unopened`. `before`: the `id` of the last alert of the page before; 100 to a page, newest first, and `more` says whether there are older ones.

```json
{
  "sending": true, "testing": false, "toTeam": true, "more": false,
  "counts": { "sent": 12, "test": 0, "skipped": 0, "failed": 1, "unrecorded": 0, "unopened": 4 },
  "alerts": [
    { "id": "…", "at": "2026-12-30T19:55:11.000Z", "clinicId": "c1000000-0000-4000-8000-000000000001", "to": "patient",
      "reason": "clinic_wrote", "channel": "email", "result": "failed", "error": "ghl_send_422", "openedAt": null }
  ]
}
```

`to` is a kind (`patient`, `team` or `clinic`), never an address. `result` is `sent`, `test` (went to the test recipient), `skipped` (a kind that can't be sent yet; `error` starts with `no_`), `failed` or `none` (no result recorded). `counts` covers the last 7 days, except `unopened`: every alert kept (30 days) whose conversation hasn't been opened since. An alert that was never made (someone had the conversation open, or the hourly ceiling held it back) isn't listed.

### POST /v1/listings/:id/alert-contacts

Body: `channel` (`phone` or `email`), `value`, and an optional `label` (up to 60 characters, e.g. whose number it is). A phone number is kept as digits with an optional leading `+` (8 to 15 digits; spaces, dashes, dots and brackets are dropped); an e-mail in lower case. A new contact starts with `urgent: false`. 201 with `{contact}`. Errors: 400 `invalid_request` (`channel`, `value`, `label`); 400 `too_many_contacts` (10 per listing); 409 `already_added`; 403 `not_yours`.

### POST /v1/alert-contacts/:id/remove

Removes one. 404 if it doesn't exist or isn't yours to remove.

### POST /v1/alert-contacts/:id/urgent

Marks an alert contact as one told about urgent messages, or takes the mark off. This is the Alerts page's "Urgent alerts" choice: a clinic names who hears at once when a patient's message is marked urgent (for example the on-call phone), instead of everyone on its list.

**Who may.** Whoever keeps the listing's alert contacts: its team, or the doctor whose listing it is. The same people as for adding and removing contacts.

**Parameters.** `:id` is the contact (`contacts[].id` from `GET /v1/listings/:id/alerts`). Body: `{"urgent": true}` or `{"urgent": false}`.

**Result.** `{contact}`: the contact with its new `urgent`. Setting what it already has changes nothing.

**Example.** The Juárez front desk marks its phone as the one for urgent alerts:

```bash
curl -s -H 'authorization: Bearer demo:f1000000-0000-4000-8000-000000000001' -H 'content-type: application/json' \
  -d '{"urgent":true}' \
  http://127.0.0.1:5190/v1/alert-contacts/a321a169-56e3-4f54-817a-11faa0f1a55a/urgent
```

```json
{ "contact": { "id": "a321a169-56e3-4f54-817a-11faa0f1a55a", "channel": "phone", "value": "+12025550101", "label": "Front desk", "urgent": true } }
```

(The contact's id is made when the demo data is loaded; take yours from `GET /v1/listings/:id/alerts`.)

**How to read it.** From now on an urgent alert at this listing goes to this phone only, not to the clinic's e-mail. Every other alert still goes to all the contacts. Take the mark off every contact and urgent alerts go to all of them again.

**Errors.** 404 `not_found` (no such contact, or one you don't keep: another clinic's, or a clinic's for one of its doctors); 400 `invalid_request` with `field: "urgent"` (missing, or not true or false); 401; 503.

## Appointments

Appointments are apart from conversations ([ADR 0025](../../docs/adr/0025-appointments.md)). `:id` in `/v1/listings/:id` is a clinic or a doctor's own listing. Times are ISO 8601; `timeZone` is the clinic's clock.

**Only claimed listings in Mexico take appointments.** At a listing anywhere else, the `booking` endpoints and asking for one answer 400 `not_messageable`. The two `booking` reads and asking for one answer 409 `not_claimed` when nobody runs the listing, and 503 when that can't be checked. The settings, the clinic's list and answering or cancelling don't ask: whoever can reach them already runs the clinic or has an appointment there.

**A calendar** is who or what has the time. Its `ref` is the listing's own ID for the clinic as a whole, the doctor's listing ID for a doctor, and an ID of its own for a department.

**`GET /v1/booking/open?ids=a,b`** (no sign-in; up to 20 listing ids): `open`, those of them that are claimed, in Mexico, set their appointments up, take requests and have something to come for. A clinic's public page shows the booking button by it. It says nothing else about a listing, and answers 503 when Supabase can't say whether one is claimed. Who set theirs up is read from the database at most every 30 seconds, and again after any clinic saves its settings.

**`GET /v1/listings/:id/booking`** (any signed-in person): `accepting`, `timeZone`, `from` and `to` (the first and last day a patient can ask for), `types` (`id`, `kind`, `name`, `minutes`, `needsAppointment`, `note`, `calendars`, and `hours`: by `ref`, when it is offered with whoever doesn't offer it in all of theirs), `calendars` (`ref`, `kind`, `name`, `hours`), `closures` and `openings` as in the settings, `own` when you work there and can't book, and `deleting` while your data is waiting to be deleted, when nothing new can be asked for.

**`GET /v1/listings/:id/booking/times?type=&month=YYYY-MM`** (any signed-in person): `days`, each with its open `times`, and `hoursKnown`. `calendar` narrows it to one; `moves` is your own appointment you are choosing another time for, so its place counts as free.

**`GET` and `POST /v1/listings/:id/booking/settings`** (the clinic's team, or the doctor whose listing it is): `version` (0: never set up, so nobody can ask for anything until the first save; `accepting` is false until then), `accepting`, `noticeDays` (0 to 60), `monthsAhead` (1 to 12), `calendars` (`ref`, `kind`, `name`, `hours`, `capacity`, `typeHours`), `types` (as above, with `gapMinutes`, 0 to 120, left free after each one), `closures` (`ref` or null for everyone, `from`, `to`) and `openings` (`ref` or null, `day`, `spans`: that day's hours, in place of the usual ones). A calendar's `hours` are null for the clinic's, or `{}` for none in a usual week, only on its `openings`. Its `typeHours` are, by a type's id, the hours that type is offered at, only ever inside `hours`; a type that isn't there is offered in all of them. Leave `typeHours` out and the ones there stay. Send all of it, with the `version` you read (`409 settings_changed` if it isn't the latest). The answer adds `changes`: the last three of each doctor's hours, latest first, as `ref`, `what` (`hours`, `types`, `off`, `extra`), `byDoctor` (else somebody at the clinic; never who) and `at`.

**`GET` and `POST /v1/doctors/:id/hours?clinic=`** (that doctor, at a clinic they work at; 403 `not_yours` for anyone else, and for their own listing, which has its settings): `clinicId`, `ref` (the doctor's listing), `stamp`, `timeZone`, `ready` (the clinic has set its appointments up; until then nothing can be saved), `types` (all the clinic offers, each with `hours`, theirs for it or null for all of theirs, and `onlyTheirs`, when nobody else does it), `does` (which of them patients can come to them for), `hours` (as a calendar's above), `clinicHours`, `closures` and `openings` (theirs, and with `ref` null the whole clinic's), `changes` (theirs only) and `bookedOutside` (how many confirmed with them are outside these hours, or for something they no longer do; they stay). Send `stamp` as you read it, `does`, `hours`, `typeHours` (as above, for any of `types`), `closures` and `openings`. Days with `ref` null are ignored, and another person's are refused (400). `409 settings_changed` if any of theirs changed since, if `does` or `typeHours` names something the clinic doesn't offer, or if `does` leaves out an `onlyTheirs`; a change to anything else at the clinic doesn't matter. The clinic holds up to 200 calendars, 2,000 days off and 2,000 extra days in all.

**`POST /v1/listings/:id/appointments`** (a patient who agreed to the privacy notice):

| Field | Meaning |
| --- | --- |
| `typeId` | What for |
| `calendar` | With whom; left out for no preference |
| `times` | One to three open times, the first choice first |
| `movesId` | The confirmed appointment this is to replace, if any |
| `displayName` | The patient's name, as the clinic will see it |
| `clientId` | A UUID made by the screen; the same one again returns the first request (200, not 201) |

**`GET /v1/listings/:id/appointments`** (the clinic's team and its doctors, like the ones below): `requests` (up to 200, oldest first), `booked` (how many are booked and not over, counted up to 50), `over` (the last 50), `people` (everyone who takes appointments there, booked or not, and those who left with some still ahead), `accepting` (false: it hasn't set its appointments up, or stopped taking requests), `timeZone` and `canSet`. What is booked is read by day, so a clinic with thousands ahead loads as fast as any other:

- **`…/booked?calendar=&count=`**: `booked`, the next days, whole, until they hold `count` (1 to 500; 30 if left out), and `later` (there are more after them). A day is only cut in two when it is a very full one (over 200). To show more, ask again with more than came. `calendar`: only with that person.
- **`…/month?month=&day=&calendar=`** (`YYYY-MM` and `YYYY-MM-DD`): `days` (how many each day of that month, never whose), `booked` (that day's own, 200 at most; `more` if there are others) and `next` (the next day with any, or null).
- **`…/request?id=`**: `request`, null once it is answered. With `choices` (who does what it is for), `free` (for each of its times, which of them could take it. With no preference that means in then and with room; with someone the patient chose, with room. An empty list: that time can't be confirmed) and `dayHas` (how many each person has booked on the day of each time).
- **`…/find`** with part of a patient's name in the `X-Search` header, as the inbox does: `requests`, `booked` and `over`, whenever they are or were; the 200 latest, and `more` if there are others.

`?patient=` on the first answers one patient's `requests` (with `choices` and `free`), `booked` and `over`, for their conversation, and marks only that patient's alerts as opened; without it, the clinic's are marked. The others mark none. Each appointment shown is recorded in the audit log.

**`GET /v1/listings/:id/appointments/day?calendar=&day=`** (the clinic's team and its doctors): the rest of one person's day (`YYYY-MM-DD`, from today to 13 months on), as `{from, to}` pairs. `hours`: when they are in (null: nobody has said; empty: not that day). `busy`: busy in Google Calendar inside those hours, less what is booked here; never what with. `free`: what is left, in gaps of 15 minutes or more, or null when it isn't known (no hours, several patients at once, or `googleUnread`: their calendar couldn't be read). `409 appointment_changed` for someone who isn't there.

**`POST /v1/appointments/:id/confirm`** with `time` (one of those asked for) and, when the patient had no preference, `calendar`: it must be somebody in and free then (`409 time_taken` if not), and left out it is the first who is. **`/decline`** with optional `closeDays` (`YYYY-MM-DD`, days no one else should be offered). **`/cancel`** needs no fields.

**An appointment** has `status`: `requested`, `confirmed`, `declined`, `cancelled` (with `cancelledBy`) or `replaced` (a newer request, or the one it was moved to, took its place).

### The second version

Being built ([ADR 0027](../../docs/adr/0027-appointments-that-can-grow.md), proposed), for the clinic's team and its doctors; anyone else gets 403 `not_yours`. All are under `/v1/listings/:id`. A doctor who isn't on the team gets only their own calendar, and asking for another's is 403 `not_yours`. A `day` is `YYYY-MM-DD` and a `minute` counts from midnight, both on the clinic's clock. Lists of free times are short rows, because a large clinic's day has thousands.

| Endpoint | What |
| --- | --- |
| `GET /setup`, `GET /setup/people/:person` | Services, who does each, and one person's hours and days off |
| `POST /setup/online`, `/setup/services`, `/setup/services/:id/remove`, `/setup/people/:person/hours`, `/setup/people/:person/days-off` (and `/remove`), `/setup/booked` | One change each, saved at once; refused from a screen that is out of date. The last says what is booked in days about to be closed |
| `GET /calendar?from=&days=&calendar=` | One to seven days: `visits`, `hours` (`[calendar, service, day, from, to]`), `open` (`[calendar, service, day, minutes]`), `busy` in Google Calendar, and `unread`, whose Google Calendar couldn't be read |
| `GET /calendar/week?from=&service=` | `left`: how many times each has free each day |
| `GET /calendar/month?month=` | `booked`: how many of each service each has each day |
| `GET /calendar/times?month=&service=&calendar=` | `days`: that month's free times, each with who takes it |
| `GET /calendar/next?service=` | `next`: each one's next free day |
| `GET /visits/requests` | The requests waiting, longest first, 200 at most. `mayDecline` is false for a doctor when a colleague could take it too |
| `GET /visits/:visit/free` | For each time asked for, who could take it, and who of them is busy in Google Calendar |
| `GET /visits/:visit` | One appointment in full |
| `GET /visits/find`, with a name, phone or confirmation number in `X-Search` | Appointments |
| `GET /visits/patients?page=`, with a name, phone or e-mail in `X-Search` | Who can be booked for, six a page: only the clinic's own patients and whoever writes to it |
| `GET /visits/history?tab=&before=&calendar=&service=` | `tab`: `again` (who to book again), `cancelled`, `no_show` or `done`; 20 a page |
| `POST /visits` | Books for a patient, confirmed at once: `client` (a UUID; the same again returns the first, with `already: true` when something else was sent with it or it was called off since), `service`, `calendar`, `day`, `minute`, and `patient`, either `{id}`, `{account}` or `{name, born, phone, email}`. For someone new who seems to be a patient already it answers `same` and books nothing; `sure: true` goes ahead |
| `POST /visits/:visit/confirm` | `choice` (1 to 3) and, if the patient had no preference, `calendar` |
| `POST /visits/:visit/decline`, `/move` (`calendar`, `day`, `minute`), `/cancel`, `/no-show` (`came: true` takes it back), `/let-go` (they don't want a new date; `back: true` takes it back) | |

`409 time_taken` when somebody else has the time, or it is outside the hours or on a day off. Nobody is alerted yet, and no confirmation e-mail goes out. Each appointment shown is recorded (`visit_views`), by id only.

### Google Calendar

Read for busy times only ([ADR 0026](../../docs/adr/0026-google-calendar-busy-times.md)). A clinic's answers only whoever keeps the listing's appointment settings; a doctor's own, only that doctor, not someone who manages their listing (403 for anyone else). All answer 404 `google_off` where no Google client is set up; `GET /v1/me` says so beforehand (`googleCalendar`).

- **`GET …/google-calendar`**, and the answer of `match` and `disconnect`: `listingId`, `status` (`off`; `on`; `away`, Google can't be reached now; `broken`, connect again), `mine` (this person made the connection), `calendars` (`id` and `name`, `main` for the account's first; null unless `on` and `mine`), `matches` (a calendar's id by the `ref` of who it belongs to; empty unless `mine`), `chosen` (whom the clinic picked one for), `own` (the doctors who connected theirs, `on` or `broken`, used in place of the clinic's) and `invented` (the demo's). Connecting in a colleague's place keeps only the choices the new account can see too.
- **`POST …/connect`** answers `{ "url" }`. Send the person there. Google sends them back to the site's `/appointments/google`.
- **`POST /v1/google-calendar/finish`** with `state` and `code`, as Google sent them, signed in as the same person, within 15 minutes. Answers `{ "listingId", "own" }`: whose it is, and whether it is a doctor's own.
- **`POST …/match`** with `ref` and `googleId` (null for none). Only a calendar in `calendars`, and only for one who sees one patient at a time. 403 `not_yours` unless this person made the connection.
- **`…/doctors/:id/google-calendar`** answers `listingId` (the doctor's), `status`, `mine`, `calendars`, `invented` and `chosen` (the ids that count as busy). `choose` takes `googleId` and `on` (true or false). The main calendar counts from the first connection; connecting again keeps what was chosen. `mine` is false only if the listing changed hands: then no names, and it can be ended or replaced.

Elsewhere: a busy time is left out of `booking/times` and refused with `time_not_open`, without saying why. `GET /v1/listings/:id/appointments` adds `googleCalendar` (`none`, `ok`, or `unchecked` when it couldn't be read); a request as it is opened, and `?patient=`, add `googleBusy`: by time, who is busy then. It never stops a confirmation.

## Errors

Every error is a JSON body with `error`, holding a short code. A few add one more field: `field` names the request field that was wrong, and `retryAfter` says how many seconds to wait. Nothing in an error contains a token, a message or patient details; the matching log line, found by the `x-request-id` header, says more.

```json
{"error":"invalid_request","field":"body"}
```

| Status | `error` | When it happens | What to do |
| --- | --- | --- | --- |
| 400 | `invalid_request` | A field or query parameter is missing or wrong; `field` names it. Text with control characters (other than line breaks and tabs) is wrong too. For example `reason` when closing without one (or reopening with one), `urgent` when it isn't true or false, `view` or `filter` still set to the old `resolved` or `archived` | Fix that field |
| 400 | `invalid_json` | The body isn't a JSON object | Send a JSON object |
| 400 | `own_listing` | A person writing as a patient to a listing they run | Use the clinic inbox instead |
| 400 | `not_messageable` | The listing doesn't take patient messages (hotels) | Don't show a message box there |
| 409 | `not_claimed` | Nobody runs the listing, so it takes no appointments | Don't offer booking there; a message still works |
| 409 | `time_not_open` | One of the times asked for is no longer open; `times` lists which | Show the open times again |
| 409 | `time_taken` | The clinic confirms a time that has no room left or, with no preference, with someone who isn't in then | Pick another time or doctor |
| 409 | `appointment_changed` | The appointment, or what the clinic offers, changed meanwhile | Load it again |
| 409 | `appointment_passed` | That time has passed | Pick another time |
| 409 | `deletion_scheduled` | The patient asked for their data to be deleted, so no new appointment is taken | Cancel the deletion first |
| 409 | `too_many_waiting` | The patient has five unanswered requests at this clinic | Wait for an answer or take one back |
| 409 | `settings_changed` | Someone saved the settings since you read them | Load them again |
| 404 | `google_off` | No Google client is set up on this server | Don't show Google Calendar |
| 409 | `google_start_over` | Coming back from Google took over 15 minutes, was used already, or was begun by someone else | Start again from the settings |
| 409 | `google_permission` | One of the two permissions wasn't given | Connect again and tick both |
| 400 | `doctor_not_at_clinic` | Adding a doctor with no active link to the conversation's clinic | Pick from `/v1/listings/:id/doctors` |
| 400 | `cannot_cite` | A summary entry resting on a message the patient can't read (a team note), one taken back, another patient's or clinic's, or one you can't read | Offer "add to summary" only on messages with `teamOnly: false` and `takenBack: false` |
| 400 | `invalid_entry` | The database refused a summary entry's shape | Check the entry against the kinds above |
| 401 | `unauthorized` | No `Authorization` header, or not in the form `Bearer <token>`; Supabase rejects the token (expired, signed out); demo mode: the token is not `demo:` plus a known demo person; normal mode: a `demo:` token | Sign in again. In demo mode, check the user ID against the demo people table |
| 403 | `consent_needed` | A patient writing, or asking for an appointment, without an agreement to the privacy notice in force (never agreed, took it back, or the wording changed) | Show the notice and ask them to agree (`POST /v1/consent`), then send again with the same `clientId` |
| 403 | `cannot_write` | You can see the conversation but not write in it | Hide the message box when `me.canReply` is false |
| 403 | `cannot_connect` | Adding a doctor when you are not the clinic team or a doctor at the clinic | Offer "add a doctor" only to those |
| 403 | `cannot_disconnect` | Taking a doctor off when you are not the clinic team or that doctor, or the doctor is not on this care team | Offer "remove" to the team for every doctor, and to each doctor for themself |
| 403 | `clinic_only` | Saying you are typing when you don't answer for the clinic (the patient) | Send typing only when `me.role` isn't `patient` and `me.canReply` is true |
| 403 | `not_clinic_team` | The patients list, asked by someone who is neither on that listing's team nor a doctor there | Offer Patients for the listings in `listings` and the clinics in `doctorAt` from `/v1/me` |
| 403 | `cannot_read` | Polling or marking read a conversation you see but may not read (`me.canRead` is false) | Don't poll it; show it without its messages |
| 403 | `cannot_read_summary` | You see the patient's conversation but not the summary | Hide the summary |
| 403 | `doctors_only` | An assessment from someone who isn't a doctor at the clinic | Offer the assessment section only when `me.role` is `doctor` |
| 403 | `cannot_replace` | Correcting an entry in another summary or section, or someone else's assessment | Correct within the same section; assessments only your own |
| 400 | `cannot_end` | Ending something that isn't a plain entry (a "none reported", a retraction, or something already ended) | Offer "Stopped / Resolved / Done" only on `entry` items in `sections` |
| 403 | `cannot_check` | Checking an entry (or confirming it is still true) when you aren't a doctor at the clinic | Offer it only when `me.canCheck` is true |
| 403 | `cannot_change_status` | Changing the status when you don't answer the conversation (the patient) | Offer it only to the clinic side when `me.canReply` is true |
| 403 | `cannot_mark_done` | Marking an ask done in a conversation you don't answer (the patient) | Offer "Mark done" only to the clinic side |
| 403 | `cannot_flag` | Marking a message urgent (or clearing it) when you don't answer the conversation (the patient), or the message is the clinic's own or was taken back | Offer "Mark urgent" only to the clinic side when `me.canReply` is true, on messages with `side: "patient"` and `takenBack: false` |
| 403 | `not_yours` | Alert settings of a listing you don't keep | Offer alert settings for your own listings |
| 404 | `not_found` | The path doesn't exist; a method the endpoint doesn't have; a conversation that doesn't exist or that you can't see (a doctor who left the clinic included); taking back a message that isn't yours; `/v1/demo/people` outside demo mode | Check the path; a conversation you can't see is never a 403, so nothing is revealed about it |
| 404 | `listing_not_found` | Writing to a listing that doesn't exist | Check the listing ID |
| 409 | `notice_outdated` | Agreeing to a privacy notice that is not the one in force; `noticeVersion` names the current one | Show the current notice and ask again |
| 409 | `already_replaced` | Correcting an entry that someone else corrected first | Reload and correct the newest version |
| 409 | `client_id_reused` | A `clientId` already used for a message in a different conversation | Make a new UUID for every message |
| 409 | `too_late` | Taking back a message more than 10 minutes after sending it | Offer "Take back" only until `takeBackUntil` |
| 409 | `in_summary` | Taking back a message the clinic has already written into the patient's summary | Say it can't be taken back now: it stays as part of the patient's record |
| 413 | `too_large` | The body is over 16 KB | Messages are at most 4,000 characters |
| 415 | `unsupported_media_type` | A POST body without `Content-Type: application/json` | Add the header |
| 400 | `bad_request` | The request's address can't be read (a malformed request target) | Fix the client |
| 429 | `rate_limited` | More than 30 messages in a minute from one person, more than 10 listings written to for the first time in a day, more than 240 changes of any kind in a minute, more than 600 reads in a minute, more than 5 copies of one's data in an hour, or more than 8 requests in progress at once from one sign-in; `retryAfter` and the `Retry-After` header say how many seconds to wait | Wait, then send again with the same `clientId` |
| 500 | `internal` | Something unexpected failed | Report it with the request ID |
| 500 | `context_mismatch` | The database saw a different person than the API signed in | Should never happen; report it with the request ID |
| 500 | `thread_not_created`, `summary_not_created`, `connect_failed` | The database gave back nothing where it should have (opening a conversation, a summary, adding a doctor) | Should never happen; report it with the request ID |
| 503 | `unavailable` | Supabase or the messaging database could not be reached (Supabase is asked twice, 5 seconds each, and at most 12 seconds per sign-in; the log line `unavailable:` says which one, and how it failed) | Try again shortly; the API never answers without checking |

**Example: no sign-in.** `-i` prints the status and headers above the body (standard headers such as date and content-length are left out here).

```bash
curl -s -i http://127.0.0.1:5190/v1/me
```

```text
HTTP/1.1 401 Unauthorized
content-type: application/json; charset=utf-8
cache-control: no-store
x-request-id: 3f6b0c2e-…

{"error":"unauthorized"}
```

**Example: a demo person who doesn't exist.**

```bash
curl -s -H 'authorization: Bearer demo:00000000-0000-4000-8000-000000000999' http://127.0.0.1:5190/v1/me
```

```json
{"error":"unauthorized"}
```

**Example: a patient writing a team note.**

```bash
curl -s -H 'authorization: Bearer demo:b1000000-0000-4000-8000-000000000001' -H 'content-type: application/json' \
  -d '{"body":"Hello","clientId":"5d1e8f20-3a4b-4c6d-8e9f-0a1b2c3d4e5f","teamOnly":true}' \
  http://127.0.0.1:5190/v1/threads/a0000000-0000-4000-8000-000000000001/messages
```

```json
{"error":"invalid_request","field":"teamOnly"}
```

**Example: mentioning a doctor who is not on the care team.** Dra. Ruiz works at the clinic but is not on Ana's care team:

```bash
curl -s -H 'authorization: Bearer demo:f1000000-0000-4000-8000-000000000001' -H 'content-type: application/json' \
  -d '{"body":"Could you see her too?","clientId":"9e4b6c32-7d50-4f83-9cab-4a8d3e2f1b64","teamOnly":true,"mentions":["d1000000-0000-4000-8000-000000000002"]}' \
  http://127.0.0.1:5190/v1/threads/a0000000-0000-4000-8000-000000000001/messages
```

```json
{"error":"invalid_request","field":"mentions"}
```

**Example: an empty message.**

```bash
curl -s -H 'authorization: Bearer demo:b1000000-0000-4000-8000-000000000001' -H 'content-type: application/json' \
  -d '{"body":"   ","clientId":"6e2f9a31-4b5c-4d7e-9f0a-1b2c3d4e5f60"}' \
  http://127.0.0.1:5190/v1/threads/a0000000-0000-4000-8000-000000000001/messages
```

```json
{"error":"invalid_request","field":"body"}
```

## Known limits and next steps

**Known limits today.**

- Normal mode has been tested only against simulated Supabase answers. A real test needs a real sign-in against production Supabase, which only reads that person's own rows.
- Sending alerts through GHL is built and off by default. A first real e-mail alert went to the test recipient on 7 Dec 2026; phone alerts wait for an approved WhatsApp template, and how its id and variables are passed to GHL is taken from GHL's documentation and untested. A failed alert is not retried. WhatsApp needs the recipient's opt-in before a first message.
- The rate limits are counted in memory by each API process. With more than one server, each would allow its own share. The hourly sweep would also run on each.
- Paging conversations with `before` can skip one whose last message has exactly the same time as the last one on the page.
- Clinic messages carry the sender's account name for colleagues (`senderName`); a staff member with no name on their account has `senderName: null`, and the app shows "A colleague". Summary entries still say the author's role, not their name, so two doctors' assessments can't yet be told apart by name.
- Adding a doctor who has no MedSociety account yet works, but they can't read the conversation until they claim their listing. The API can't tell from Supabase's public data whether a doctor's listing is claimed.
- A conversation whose patient hasn't answered in 30 days (the clinic wrote last) closes by itself as `no_response`: the API runs `close_quiet_conversations()` every hour (`src/sweep.ts`), and a message from the patient reopens it. Its `closed` event has `byMe: false` and no person behind it.
- The 3 days before Follow up, the 7 before No response and the 30 before closing are the same for every specialty; whether they suit each one is still open ([ADR 0021](../../docs/adr/0021-messaging-status-and-urgent.md)). Messages are marked urgent only by a person; nothing marks them by itself yet.
- The patients list reads all of a clinic's conversations on each request and groups them in the API. That is fine for hundreds of patients; a large clinic will need the grouping and paging done in the database.

**Next steps.**

1. **Alerts for real:** a first WhatsApp alert to the test recipient once the template exists, then the wording for a listing nobody has claimed, and retries.

Each step adds its endpoints to this reference.
