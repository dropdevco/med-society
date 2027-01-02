# Patient–clinic messaging

A patient has one conversation with each clinic. The front desk answers first; every doctor at the clinic can read and write in the same conversation, and the patient's care team says which doctors are on the patient ([ADR 0020](../docs/adr/0020-messaging-one-conversation.md), [ADR 0022](../docs/adr/0022-messaging-every-doctor-every-patient.md)). Each clinic keeps a short patient summary that the front desk and the patient's doctors share. Text only for now; attachments and video come later. The decisions and diagrams are in the comms flow page and the team's private compliance research.

## Where the data lives

Messages and summaries are patient health information, so they are **not** in Supabase:

| | Development | Production |
|---|---|---|
| Threads, messages, summaries, audit log | Postgres 17 in Docker (`messaging-db`) | AWS RDS Postgres 17, us-west-2 ([`infra/`](infra/README.md), ADR 0023; always on since the release, 30 Dec: [pause](infra/README.md#day-to-day) it, never stop it) |
| The API | `npm run dev` on 5190, through the site's dev proxy | One EC2 server behind Caddy (HTTPS), at its own address; the site calls it directly |
| Sign-in | Supabase | Supabase |
| Alerts | GHL, content-free but for [confirmed appointments](#appointments) | the same |

Message and summary text never goes to GHL, PostHog or any other outside service. Alerts say only that something is waiting; the patient's e-mail about a confirmed appointment also has its place, time, doctor and number.

The messaging database stores Supabase IDs as plain uuids (`patient_user_id`, `provider_id`, `practitioner_id`); it has no foreign keys into Supabase.

## Run it locally

```bash
bash messaging/db/reset.sh       # start messaging-db, rebuild the schema, load invented data
bash messaging/db/test/run.sh    # access-rule checks in a throwaway Postgres
```

The database has its own compose file, [`messaging/docker-compose.yml`](docker-compose.yml), so it needs no `.env.local`. Stop it with `docker compose -f messaging/docker-compose.yml down` (add `-v` to delete its data). `reset.sh` drops and rebuilds the `messaging` schema each time.

The local API login is `postgres://messaging_api:localdev@127.0.0.1:54340/messaging`. It is a throwaway local password; production uses IAM database auth.

Only invented data goes in this database outside production: the demo's people, or test accounts writing test messages in development (never a real patient's words). `seed.sql` lists the fixed test people and IDs.

## The screens and the local demo

The web app's side is switched off unless `VITE_MESSAGING=on`. With it on, the listing page's existing message box (`src/components/provider/InquiryForm.tsx`) writes to this API instead of e-mailing the team, and `/messages` shows the patient's conversations, the clinic's inbox or the doctor's patients ([`src/pages/MessagesPage.tsx`](../src/pages/MessagesPage.tsx), [`src/components/messages/`](../src/components/messages/)). The clinic team and its doctors also get `/messages/patients` (a doctor sees every patient at the clinic, starting on My patients: those whose care team they are on), one row per patient, and a page per patient with their care team, summary and activity ([`src/pages/PatientsPage.tsx`](../src/pages/PatientsPage.tsx), [`src/pages/PatientPage.tsx`](../src/pages/PatientPage.tsx)). `/messages/alerts` is where they keep the numbers and addresses their alerts go to ([`src/pages/AlertSettingsPage.tsx`](../src/pages/AlertSettingsPage.tsx)).

To run the demo with the invented people, from the repository root (Docker running):

```bash
npm run messaging:demo
```

It stops anything left on the demo ports, resets the invented data, starts the API (5190) and the site (5177) together and prints the links; Ctrl+C stops both. `bash messaging/demo.sh --keep` restarts without resetting the data. The same by hand, each in its own terminal tab:

```bash
bash messaging/db/reset.sh
cd messaging/api && MESSAGING_DEMO=1 npm run dev
VITE_MESSAGING=on VITE_MESSAGING_DEMO=on npx vite --port 5177
```

Open http://localhost:5177/providers/c1000000-0000-4000-8000-000000000001 (Clínica Demo Juárez on the real listing page), pick a person in the "Demo" bar (bottom left; on a phone, the "Demo" button beside the logo), and write. `VITE_MESSAGING_DEMO=on` adds the demo bar and lets the listing page show the invented clinics; it does nothing unless `VITE_MESSAGING=on` too, and is for local use only. The two preview setups `messaging-api-demo` and `messaging-demo` in `.claude/launch.json` start the last two lines.

## Development: real sign-ins, your own database

To try messaging with real accounts without touching AWS, from the repository root (Docker running):

```bash
npm run messaging:dev
```

It runs the site (http://localhost:5178) and the API (5190) against this computer's messaging database. Sign in with a test account, the same as on the site, and write.

**What stays local.** The messages and summaries: they go to the Docker database and nowhere else. The API is given the local database by name, and the site's API address is cleared, so a setting left in `.env.local` can't send development to AWS. A "Dev" label (bottom left) says messages stay on this computer.

**What it still reads.** Supabase: the sign-in, who runs which listing, the listings' names and contacts. It only reads, with the signed-in account's own token and the public key from the site's `.env.local`.

**Alerts** go only to the test recipients in `messaging/api/.env.local` (`MESSAGING_ALERTS_TEST_EMAIL` / `_TEST_PHONE`), never to a real clinic or patient, and are recorded but not sent without `MESSAGING_ALERTS_SEND=on`.

**The clinic side.** Being a clinic's front desk or doctor comes from Supabase. To try it without changing who runs what there, lend a test account a role on this computer:
1. Copy `messaging/api/dev-roles.example.json` to `dev-roles.json` (ignored by git).
2. Put in the account's e-mail and the listing ids (the end of a listing page's address, `/providers/<id>`).
3. Restart.

The e-mail must be confirmed in Supabase (the API refuses accounts whose e-mail isn't confirmed, and anonymous sign-ins). For a doctor, use a doctor listing that is on that clinic's team, so the clinic's doctor list matches.

**Options:**
- `bash messaging/dev.sh` keeps the local messages between runs; `--fresh` starts the database over.
- It uses the same API port as the demo, so run one or the other.
- The preview setups `messaging-api-dev` and `messaging-dev` in `.claude/launch.json` start the two halves on their own.

The API refuses development mode (`MESSAGING_DEV=1`) unless it listens on this computer, uses a database on this computer, and isn't in production, the same rule as the demo. It can't run on the AWS server or against the AWS database.

## Turning messaging off for a while

Two switches, for two different things:

- **`VITE_MESSAGING`** decides whether messaging is part of the site at all (the release switch). Changing it needs a new deploy.
- **Pausing** stops it for a while with no deploy: `bash messaging/infra/pause.sh`, and `resume.sh` to turn it back on. The API then answers everything with 503 `paused` and reads or writes nothing; conversations stay in the database and the hourly sweeps keep running.

The site notices on its own, so it needs no switch of its own (`useMessagingAvailability()` in [`src/lib/messaging.ts`](../src/lib/messaging.ts)). When the API is paused, AWS is stopped (`stop.sh`), or the API doesn't answer within 6 seconds:

- The messaging pages show "Messages are temporarily unavailable", with the emergency line, in place of the page ([`src/components/messages/Unavailable.tsx`](../src/components/messages/Unavailable.tsx)).
- The listing page's message box says the same. What the patient wrote stays in the box, and Send is off until messages are back.
- While unavailable, the site checks `/v1/health` again every 30 seconds, and the page comes back by itself when it answers.

The site checks when a messaging screen opens (at most every 30 seconds), and again whenever a call gets no answer or a 502, 503 or 504. Any answered call marks messaging available again.

### Live updates

A tab in view keeps one connection to the API (`GET /v1/live`), which says that something changed, as ids only. Whatever shows it then asks for it the usual way, so who may read what stays with the database's rules. Nothing is asked on a timer. Checked by `npx tsx scripts/fewer-requests-selftest.ts` (the site, with and without the connection) and the API's self-test (`selftest-live.ts`, two servers on one database).

| What | Asked for when |
|---|---|
| New messages in the open conversation | something changed there, at once; every 4 s only while a colleague is typing |
| The inbox, and the menu's count (one request however many places show it) | any message, reading or appointment of theirs, gathered for a second |
| The appointments beside a conversation | an appointment of that patient at that clinic |
| Everything shown | on coming back to the tab, once; after the connection was lost for more than a few seconds, once; every 30 s while it can't be made; otherwise every 5 minutes, for what time alone changes |

- **A hidden tab** has no connection and asks nothing.
- **A lost connection** is made again after 1 to 5 seconds, at random, then ever more seldom (at most a minute apart). So a release of the API needs nothing from anyone.
- **The patient is not told** about a team note, a closing, an urgent flag, a change to the summary or someone typing: not even that something happened. Nor is the clinic told that the patient has read something.
- **How it works.** Triggers write a row in `messaging.changes` in the transaction that saves the change (`0007_live_updates.sql`). Each API server with someone connected reads the new rows twice a second and tells the tabs concerned (`live.ts`). Sign-in and clinics are asked about anew every minute, and the connection ends with them. A server that can't read the changes stops its sign of life, so the tabs leave it and ask by themselves.
- **Kept for an hour,** then deleted by the hourly sweep. The rows hold ids, never words; after a patient's messages are deleted, such a row can stay until the sweep after that hour.

## The API

TypeScript in [`api/`](api/), with its own `package.json` (one runtime dependency, `pg`). It is built step by step; steps 1 to 4 (who is signed in; conversations and messages; the care team and status; patient summary) are done, with alerts, consent and the one-conversation change of ADR 0020. The full reference, with parameters, results, errors and examples for every endpoint, is [`api/README.md`](api/README.md).

```bash
cd messaging/api && npm install
MESSAGING_DEMO=1 npm run dev     # local demo: invented people, no Supabase, on 127.0.0.1:5190
npm run selftest                 # needs the local database (reset.sh above)
```

| Endpoint | What it answers |
|---|---|
| `GET /v1/health` | The database answers |
| `GET /v1/me` | The signed-in person, the listings they answer for, and the clinics where they are a doctor |
| `GET /v1/demo/people` | Demo mode only: the invented people for the "Sign in as" picker |
| `GET /v1/consent`, `POST /v1/consent`, `POST /v1/consent/withdraw` | The privacy notice for messages: where you stand, agree, take it back |
| `GET /v1/threads` | Your inbox, with views: all (open), needs reply, closed |
| `GET /v1/live` | Stays open and says that something changed ([Live updates](#live-updates)) |
| `GET /v1/unread` | How many conversations hold something unread for you, and appointment requests to answer |
| `POST /v1/threads` | A patient writes to a listing (opens the conversation the first time) |
| `GET /v1/threads/:id` | One conversation: details, care team, history, messages |
| `GET /v1/threads/:id/messages?after=` | Newer messages, asked when there is news |
| `POST /v1/threads/:id/messages` | Send a message, a team note, mentions (retry-safe with `clientId`; 30 a minute per person) |
| `POST /v1/threads/:id/read` | Mark the conversation read |
| `POST /v1/threads/:id/typing` | The clinic side is typing (colleagues see it, never the patient) |
| `POST /v1/threads/:id/care-team` | Add a doctor to the patient's care team (checks the doctor works at the clinic) |
| `POST /v1/threads/:id/care-team/remove` | Take a doctor off the care team, or step off |
| `POST /v1/threads/:id/status` | Close with a reason (care finished, not a good fit), or reopen |
| `POST /v1/threads/:id/asks/done` | Mark done what was asked of a colleague (the person asked, or whoever asked) |
| `POST /v1/messages/:id/flag` | Mark a patient's message urgent (the clinic's urgent contacts are told at once), or clear it |
| `POST /v1/threads/:id/urgent/resolve` | The urgent matter is handled: clear every urgent mark in the conversation at once |
| `POST /v1/alert-contacts/:id/urgent` | Whether a contact is told about urgent messages |
| `POST /v1/messages/:id/take-back` | Take your own message back, within 10 minutes |
| `GET /v1/listings/:id/doctors` | The clinic's doctors, for "add a doctor" |
| `GET /v1/listings/:id/patients` | The clinic's patients, one row each, with where things stand (its team; a doctor there sees theirs) |
| `GET /v1/listings/:id/patients/:userId` | One patient at one listing: the conversation, care team, where it stands, and the activity |
| `GET /v1/listings/:id/patients/:userId/summary` | The patient summary (`?history=true` for every version) |
| `POST /v1/listings/:id/patients/:userId/summary/entries` | Add summary entries, corrections and retractions (up to 10 at once) |
| `POST /v1/summary/entries/:id/check` | A doctor on the care team checks an entry (and again later: still true) |
| `GET /v1/listings/:id/booking`, `GET …/booking/times` | What a clinic takes appointments for, and one month's open times |
| `GET` and `POST /v1/listings/:id/booking/settings` | The clinic's appointment settings |
| `GET` and `POST /v1/listings/:id/appointments` | The clinic's appointments; a patient asks for one |
| `GET` and `POST /v1/doctors/:id/hours?clinic=` | A doctor's own hours, days off and extra days at one clinic, for that doctor |
| `GET /v1/listings/:id/appointments/day` | One person's day at the clinic: hours, busy in Google, free |
| `POST /v1/appointments/:id/confirm`, `/decline`, `/cancel` | The clinic answers; either side calls it off |
| `GET /v1/me/appointments` | Your own appointments, at every clinic |
| `GET /v1/listings/:id/google-calendar`, `POST …/connect`, `…/match`, `…/disconnect`; `POST /v1/google-calendar/finish` | The clinic's Google Calendar, read for busy times |
| `GET /v1/listings/:id/alerts`, `POST /v1/listings/:id/alert-contacts`, `POST /v1/alert-contacts/:id/remove` | Where a listing's alerts go, and its latest alerts |

**Who is signed in.** Every request carries the person's Supabase token. The API uses it, with the public anon key and never the service-role key, to read the user's own `provider_owners` rows, the clinic links on their listings, and which of their listings are doctors' listings. From those it sets `app.provider_ids`, `app.doctor_links` and `app.doctor_clinics` (below). Answers are cached for 60 seconds per token, and never longer than the token lives, so a removed team member or clinic link stops working within a minute. If Supabase can't be reached the request fails with 503; it is never answered with less checking. Front-desk staff on a doctor's own listing get the listing but not the doctor link, so they don't see assessments.

**Demo mode.** `MESSAGING_DEMO=1` swaps Supabase for the people in `seed.sql`, signed in as `Bearer demo:<user id>`. It refuses to start on anything but a loopback address or with `NODE_ENV=production`.

**Requests and logs.** Each request runs in one transaction that sets the context with `set_config(..., true)`, so it disappears at commit and a pooled connection never carries one person's access into another's request. Logs hold the request id, method, path, status and time, never a token, message or summary. Each alert the API tries to send adds one line with its result: the alert's id, why, by e-mail or phone, whether it was for the patient, the team or the clinic, and the clinic's listing id; never an address or who the patient is. MedSociety's admins see every alert and its result for 30 days in Admin → Message alerts ([`GET /v1/team/alerts`](api/README.md#get-v1teamalerts)): the clinic, why, the kind of recipient and whether it was opened, never the patient, the conversation or an address.

## Threads

The API and the tables call a conversation a thread (`messaging.conversations`). There is one per patient and listing ([ADR 0020](../docs/adr/0020-messaging-one-conversation.md)).

| Clinic | How a patient is helped |
|---|---|
| A doctor who runs their own listing | The patient's conversation is with the doctor, who is that listing's team. A listing with doctors of its own on care teams is a clinic whatever its kind says: its owner is its front desk, not its doctor |
| Front desk and one or more doctors | The patient writes to the clinic and the front desk answers. Every doctor at the clinic reads and writes in the same conversation, under their own name (ADR 0022). The care team says who is on the patient: the front desk or any doctor at the clinic adds a doctor (`add_doctor()`), a doctor can take the patient themself, and a doctor who writes to the patient joins it |

The patient sees each clinic reply as "Front desk" or the doctor's name (`sender_practitioner_id`); inside the clinic, colleagues also see which person wrote (`sender_name`). A patient writing from a doctor's page is marked `about_practitioner_id`. A listing nobody has claimed still gets conversations; they wait until a claim is approved, and the approved owner then sees all of them.

**Status** ([ADR 0021](../docs/adr/0021-messaging-status-and-urgent.md)). A conversation is `open` or `closed`, and closing it takes a reason: `finished` (care finished) or `not_a_fit`. `set_conversation_status()` is open to the clinic team and its doctors. A patient message reopens it. Everything else about where a conversation stands is worked out from the messages, never stored: whose turn it is; after 3 days waiting on the patient, a **Follow up** suggestion with a draft to edit (`quiet.followUp` in the API); after 7, **No response** (`quiet.noResponse`, and the `no_response` patients filter); after 30, it **closes by itself** as `no_response` (`close_quiet_conversations()`, which the API runs every hour; a patient message reopens it), unless a colleague's ask in a team note is still open: that keeps it open until someone marks it done. When every reason in the patient summary is marked done, the clinic is offered **Close: care finished** (`careDone`). Nothing is ever sent on its own.

**Asks.** A clinic message, team note or reply, that mentions a colleague puts the patient in that colleague's Needs reply list (`askedOf`) until someone marks it done (`mark_asks_done()`, recorded in `asks_done` and as an `ask_done` event): the colleague asked, or whoever asked. Replying doesn't end it, since an answer to the patient about something else isn't the job done. Mentioning the front desk is how a doctor hands a patient back.

**Urgent.** Anyone who answers for the clinic can mark a patient's message urgent (`flag_message()`). It is outlined in red, the conversation shows Urgent first in every list, and the clinic's urgent contacts are told at once, even with an alert already waiting and even while someone is looking (once per conversation in 10 minutes). Which contacts get urgent alerts is chosen on the Alerts page; until any is chosen, all of them do. The patient isn't told. While it is urgent, a red strip at the top of the conversation says which message and offers **Mark resolved**, which clears every urgent mark in the conversation at once (`POST /v1/threads/:id/urgent/resolve`, each mark still in the history; Isaac, 17 Dec). **Clear urgent** on a single message is for a mark made by mistake. Wherever a patient writes, they read that a medical emergency means calling 911.

**Needs a reply.** `needs_response` is true when the conversation is open and the patient wrote last. Everyone on the clinic side sees the same value. Whom the reply is owed by comes from the patient's mentions since the clinic last wrote: the doctors they asked for, or the front desk when they asked for nobody (`waitingOn` in the API). The "needs reply" view shows each person what is waiting on them. Any reply from the clinic side ends the wait. Unread counts (from `read_markers`) stay per person.

**The care team** ([ADR 0022](../docs/adr/0022-messaging-every-doctor-every-patient.md)). Every doctor at the clinic reads and answers every patient there; `care_team` says which doctors are on this one (one row per doctor). It decides a doctor's **My patients**, whom the patient can mention, who is told when added, and whom a reply can wait on. `add_doctor()` is open to the clinic team and to any doctor at the clinic, themself included ("Take this patient"); adding twice, or at the same moment, makes one row. A doctor who writes to the patient (not a team note) joins it by writing (the message trigger).

**Taking a doctor off.** `remove_doctor()` is open to the clinic team, or to the doctor stepping off. It only takes them off the patient: as a doctor at the clinic they still read and answer, and writing to the patient puts them back. A doctor loses everything at a clinic only by leaving it (their link in Supabase ends).

**History.** `conversation_events` records connected (added), disconnected (removed), reconnected (added again), closed (with its reason), reopened, and a message flagged urgent or the flag cleared, with who, which doctor or message, and when. A removal also records whether the doctor stepped off themself (`by_doctor`) or the clinic team took them off, so the clinic's activity says which. The patient sees when doctors join and leave. They are never shown closing, reopening or flags, and always see the conversation as open: that is how the clinic keeps its lists.

**When nobody answers.** A conversation says since when the patient has waited (`waitingSince`: their first unanswered message). After 8 working hours of that, counted 8am to 5pm, Monday to Friday, on the clinic's clock, the patient's conversation shows a quiet note with a link to other doctors of the same specialty in the same city. Nothing is sent and the clinic isn't told. The rule is `src/lib/workingHours.ts`; `npx tsx scripts/working-hours-selftest.ts` checks it.

**Team notes.** The clinic side can write a note for colleagues (`team_only`). It is written in the patient panel beside the conversation (and on the patient's page), never in the reply box, so a note can't go to the patient by mistake ([M21](../docs/open-questions.md), Isaac, 17 Dec); "Write a team note" under the reply box opens it. It sits in the conversation, marked as a note. The patient never sees it: row-level security hides it from them, and the database refuses a team note written by a patient. A team note doesn't change the conversation's times or whether a reply is owed, so the patient can't tell from them that the clinic talked about them.

**Mentions.** A message can name the people it asks for (`mentions`): the listing's own id for its front desk, or doctors on the care team now. Anyone in the conversation can mention, the patient included. A mention decides who is alerted (below). A doctor who needs the front desk writes a team note mentioning it; this replaces the old "pass back to the front desk".

**Taking a message back.** The writer can take their own message back within 10 minutes (`take_back_message()`), unless the clinic has already written it into the patient's summary (409 `in_summary`: the entry would go blank). Taking back a message flagged urgent records the flag as cleared. Its text moves to `taken_back_messages`, which the API cannot read, and everyone who could read the message sees "Message removed" in its place. It stops counting for who wrote last: if it was the clinic's only answer, the patient is waiting again. The text is kept for the clinic's record, and deleted with the rest when the patient asks for their messages to be deleted.

**Sending.** Each message has a `seq` that fixes its order even when two share a timestamp, and an optional `client_id` from the sender's app, so a retried send is stored once. To poll for new messages, ask for `seq` greater than the last one seen. A message can commit slightly after a later-numbered one, so re-read the last few seconds and drop duplicates by `id`.

## Appointments

> A second version is being built beside this one ([plan](../docs/appointments-architecture-plan.md), [ADR 0027](../docs/adr/0027-appointments-that-can-grow.md), proposed). Its tables and booking step are in [`0008_visits.sql`](db/migrations/0008_visits.sql), checked by `db/test/exercise.sql` and `api/src/selftest-visits.ts`. The API keeps their free times a year ahead (`extendOpenings()` in `sweep.ts`).
>
> **The calendar and History** (`/appointments/clinic` and `/appointments/clinic/history`, in `src/components/appointments/calendar/`) are where the clinic works: a day with a column for each doctor, a week with how many times are left, a month, requests beside it, and who to book again. A click on an open time asks only who it is for; New appointment asks service, doctor and time first. The team sees everyone; a doctor only their own. The API is [`visits.ts`](api/src/visits.ts) and its database part [`0010_calendar.sql`](db/migrations/0010_calendar.sql). What one person changes shows on the others' screens by itself. **Not there yet:** patients still book through the released pages, so no request reaches this calendar except the demo's invented ones, and nobody is alerted about these appointments (step 5). Checks: `npx tsx scripts/calendar-selftest.ts`, `npx tsx scripts/calendar-pages-selftest.ts` (a real browser) and `api/src/selftest-calendar.ts`.
>
> **Hours and Services** are its other pages (`/appointments/clinic/hours` and `/appointments/clinic/services`, in `src/components/appointments/setup/`). The clinic's team sets anyone's hours; a doctor sets only their own, and can add a service to the clinic. Each change is saved on its own, as one step that also works out that service's free times ([`0009_hours_and_services.sql`](db/migrations/0009_hours_and_services.sql), [`setup.ts`](api/src/setup.ts)); a save from a screen that is out of date is refused. They are off unless the site is built with `VITE_NEW_APPOINTMENTS=on`, and then replace Settings, My hours and the clinic's list. What patients can book still goes by Settings. To see them with invented hours and appointments: `VITE_NEW_APPOINTMENTS=on npm run messaging:demo`. Checks: `npx tsx scripts/setup-selftest.ts`, `npx tsx scripts/setup-pages-selftest.ts` (a real browser) and `api/src/selftest-setup.ts`.

They stand on their own ([ADR 0025](../docs/adr/0025-appointments.md), proposed): no conversation is needed for one and none is made. They share messaging's switch, API, database and privacy rules. Tables and rules are in [`0002_appointments.sql`](db/migrations/0002_appointments.sql) (a doctor's own hours, in [`0005_doctor_hours.sql`](db/migrations/0005_doctor_hours.sql)), the API in [`appointments.ts`](api/src/appointments.ts) and [`doctor-hours.ts`](api/src/doctor-hours.ts), and which times are open is worked out in [`slots.ts`](api/src/slots.ts).

| Page | Who | What |
|---|---|---|
| `/appointments/book/:listingId` | Patient, from "Book an appointment" on a claimed Mexican listing that has set its appointments up | What for, with whom, an open day and time up to 12 months ahead, up to two backups |
| `/appointments` | Patient | The next one in full, every other a line that opens; add to calendar, ask for another time, cancel |
| `/appointments/clinic` | The clinic's team and its doctors | Requests to answer on top; what is booked as a list by day or a month calendar |
| `/appointments/clinic/settings` | The clinic's team (a doctor, for their own listing) | Types, who each is with, hours, Google Calendar, extra open days, days off |
| `/appointments/hours` | A doctor, for themselves, at each clinic they work at | "My hours": which of the clinic's services they do, their usual week, hours for each kind of appointment, days off and extra days |
| `/appointments/calendar` | A doctor, for themselves only | "My calendar": connect their own Google Calendar and tick which calendars count as busy |
| `/appointments/google` | Whoever is connecting | Where Google sends them back; goes on to where they began |

- **Only claimed listings.** With nobody running a listing, its page has no booking button and the API answers `not_claimed`. It asks `listing_has_team` in Supabase (yes or no, never who) and remembers the answer for a minute; no answer means no booking. What is already booked can still be cancelled. In development, a role lent in `dev-roles.json` doesn't count as claiming: use a claimed test clinic. In the demo, Clínica Demo Sin Reclamar (`/providers/c1000000-0000-4000-8000-000000000003`) is not claimed.
- **Only once the clinic has set them up** (Isaac, 30 Dec). A claimed clinic starts closed: no booking button on its page, and the API and the database refuse a request. Its settings start filled in (one 30-minute consultation, with the clinic or one of its doctors, in its opening hours), and saving them the first time, with "Start taking appointments", is what opens it; "Save for later" keeps what it has so far and leaves it closed. Until then its appointments page only says so, with the way to the settings. The clinic can stop taking requests at any time; what is booked stays. The page asks `GET /v1/booking/open`, the one call that needs no sign-in; no answer means no button. In the demo, Dental Demo Tijuana and Dra. Soto haven't set theirs up.
- **A request, then a yes.** The clinic confirms one of the times, or says none is available and may close those days. A confirmed time is held for as many patients as the clinic said it sees at once, checked in the database: what counts is how many are there at the same moment, so two short visits in a row leave room beside them for a long one. At most 2,000 days off still ahead are kept, for closing days while declining and for saving the settings alike.
- **With no preference,** the clinic picks among the doctors who are in and free at that time, and only those (hours, days off, extra days and bookings, as they are now).
- **Changing the doctor or the type keeps the times picked.** Those not open with the new choice are marked and named, with a way back to the earlier choice; nothing is taken out unless the patient says so, and the request can't be sent until they decide. The clinic's answer works the same way: a doctor picked by hand is never swapped without saying so.
- **Long lists.** From nine on, doctors, departments, appointment types and a clinic's patients get a search box (any part of the name, accents or not), in name order without "Dr.". `src/utils/nameSearch.ts`; `Select` takes `search`.
- **Another time.** The patient's confirmed appointment stands until the clinic confirms the new one.
- **Whose hours.** A doctor's or department's own, else the clinic's, else the opening hours on the listing. With none, any day can be asked for. All on the clock of where the listing is; if our team corrects that, the settings follow at the next look, and what is booked keeps its moment and the clock it was told in.
- **Leaving the settings** with something unsaved asks first: a link in the site, the Back button, another clinic or closing the tab (`src/hooks/useLeaveGuard.ts`).
- **Hours for each kind of appointment.** Someone who does more than one thing can have some of them offered only at certain hours of their usual week (`booking_calendars.type_hours`): check-ups in the morning, X-rays in the evening. What is offered is where those hours and the week overlap (`typeWeek()` in `slots.ts`), for the times a patient sees, for asking, for who can take a request, and for what needs no appointment. A day off closes everything, and an extra day opens everything at that day's hours. The setting appears once someone does two things. In the clinic's settings, each item of "What patients can come for" shows those hours beside whoever it is with, and "Change hours" opens them there, or their usual week if they do nothing else. Hours for something they stop doing are kept while the clinic still offers it, in case they do it again.
- **What a doctor does.** The clinic ticks who each service is with, and a doctor ticks their own on My hours (Isaac, 31 Dec). Either counts at once: ticked, patients can book it with them; unticked, they can't, and what is booked stays. A doctor changes only their own tick: not the service, nor who else does it. If nobody else does it the tick is fixed, and the database refuses it too, so no service is left with nobody.
- **Who sets a doctor's hours.** The clinic's team, in Appointment settings, and the doctor, on My hours (Isaac, 31 Dec). Either counts at once. Whoever saves from a screen that is out of date is asked to load the latest: for the doctor, only if their own hours changed since; for the clinic, if anything did. The settings say "Changed by the doctor" on that doctor's line for 30 days, and opening it shows the last three changes, theirs or the clinic's; My hours shows the same to the doctor. It says what kind of change and when, never which person at the clinic. What is booked stays, and after saving the doctor is told how many are outside the new hours or for something they no longer do. One trigger in the database notes the changes, whichever way they are made.
- **Extra open days** have hours of their own, for one doctor or department or for everyone, in place of the usual ones that day. A doctor can be in only on extra days. A day off wins over an extra day.
- **Time left free** after each appointment is set per type. Patients aren't shown it; the next time on offer starts after it.
- **Late.** After 8 working hours without an answer (as for messages), the clinic sees the request marked Late, and the patient that the clinic hasn't answered yet. Nothing is sent.
- **The clinic's list and calendar.** One button switches what is booked between a list by day and a month with the number booked on each day, where the days somebody is asking for are dashed. The browser remembers which (`ms-appointments-view`; nothing about a patient is kept). The clinic can look at one doctor or department; a doctor starts on their own. A search looks through everyone and answers as a list. Each request and appointment is one line that opens; closing it keeps what was chosen in it. Five requests and about thirty appointments show at first, the rest on a click. There is no grid of hours: with many doctors, or on a phone, it can't be read.
- **Read by day.** The page never loads all a clinic has. The list starts with the next whole days that hold about 30 appointments and brings more on "Show later ones" (500 at most: further on is what the calendar and the search are for); the calendar reads one month's numbers and one day's list; the search asks the server, so it finds any appointment, however old or far off; and who can take a request is asked for when it is opened. Both views and the search load on their own, so an answer half written stays as it was.
- **One person's day.** With one person chosen, today in the list and any day of the month show what is booked, "Busy in Google Calendar" and the free time between, in order (`DayPlan.tsx`, from `GET …/appointments/day`). Only inside their hours; what is booked isn't said twice when it is also in Google; under 15 minutes isn't called free. No free time is shown when it isn't known: Google can't be read, nobody has said their hours, or they see several patients at once.
- **In the patient's Messages.** A card in the conversation with that clinic says what, when and how it stands, placed where it last changed, and the list names the latest one beside the clinic. Booked without ever writing, the clinic gets a line in the list that opens My appointments; no conversation is made. The patient's card is only to read.
- **In the clinic's inbox.** The same card, for the team and the clinic's doctors, with the buttons of the clinic's appointments page: confirm, not available, cancel. A row says "Appointment to answer", a bar in the conversation points to a request that newer messages have pushed up, and a line above the list counts every request, those of patients who never wrote included. Cards on both sides are read again every 30 seconds while the page is in view.
- **Walk-ins.** A type that needs no appointment is shown with its hours, its next extra days and its next days off, and can't be booked. Whoever is in on no day for it, because its hours no longer meet their usual week, is left out; with nobody left it says "Not offered right now". "Ask the clinic for its hours" is only for hours nobody has stated.
- **Confirmation number.** Given when the clinic confirms (`0006_confirmation_numbers.sql`, by a trigger, so nothing is confirmed without one), and kept when the appointment is moved. The patient sees it in My appointments, in Messages and in their e-mail; the clinic on the opened appointment, and its search finds it by the first four characters or more, with or without the dash. It opens nothing by itself.
- **The confirmation e-mail** (`api/src/confirmation.ts`) has the clinic, its address with a map link, the day and time on its clock, the doctor and the number, in the language the patient agreed to the notice in. Never what the appointment is for, a department's name, or the clinic's note (only that there is one). Only for a patient who agreed to the notice of 2026-12-31; anyone else, and everyone when the address can't be read, gets the short alert. The map link searches for the written address, never the pin: some listings only have the middle of their city.
- **Alerts** otherwise say only that something is waiting, to the clinic when the patient acts and to the patient when the clinic does. A request taken back before it was answered sends none. A doctor is told when somebody else books, moves or cancels an appointment with them, at their own alert contacts, else their listing's: one at a time until they look, or an hour has passed. Not one who has left the clinic, nor one whose listing nobody has claimed. While alerts go to MedSociety's team (`MESSAGING_ALERTS_TO=team`), these do too.
- **Limits.** Five unanswered requests per patient at one clinic.

### Google Calendar

Each doctor can connect their own, and a clinic one for departments and for doctors who haven't, so patients aren't offered times when someone is busy there ([ADR 0026](../docs/adr/0026-google-calendar-busy-times.md), proposed). We read only when a calendar is busy and write nothing. The code is in [`google-calendar.ts`](api/src/google-calendar.ts) (talking to Google) and [`busy.ts`](api/src/busy.ts) (what it means here); the tables in [`0003_google_calendar.sql`](db/migrations/0003_google_calendar.sql).

A doctor connects once, on My calendar, and it counts at every clinic they are at; it wins over what a clinic chose for them. Only whoever made a connection sees the names of its calendars. Appointment settings list each person as "Connected by the doctor", "Clinic calendar" or "Not connected", with a search and a filter for the last from nine people on.

**In the demo** invented calendars stand in for Google. As Dr. López or Dra. Ruiz, connect on My calendar: work is busy Wednesdays 9 AM to 2 PM; personal, Mondays 4 to 6 PM and Fridays 10 AM to noon. For the clinic, three more: connect them in Appointment settings as the front desk. Dr. López's is busy Mondays 9 to 11, all Tuesday and Thursdays 4 to 7 PM.

**With a real Google account, on this computer:**

1. In Google Cloud, make a project of its own (not the one for the site's Google sign-in) and turn on the Google Calendar API.
2. Set up the consent screen for External users and add the Google account you will test with as a test user.
3. Create an OAuth client of type Web application with the redirect address `http://localhost:5177/appointments/google` (demo) and `http://localhost:5178/appointments/google` (`messaging:dev`), exactly.
4. Put its two values in `messaging/api/.env.local` (ignored by git) as `MESSAGING_GOOGLE_CLIENT_ID` and `MESSAGING_GOOGLE_CLIENT_SECRET`, and start the API again. Its first lines say which calendars it uses.
5. Connect on My calendar (as a doctor) or in Appointment settings (as the front desk) and tick both permissions at Google.

While the Google app is in testing, connect again after seven days. Without a key of its own (`MESSAGING_GOOGLE_KEY`) this computer uses a fixed one, so use a calendar with nothing private in it.

| Setting | What |
|---|---|
| `MESSAGING_GOOGLE_CLIENT_ID`, `MESSAGING_GOOGLE_CLIENT_SECRET` | The OAuth client. Without them it is off (the demo uses invented calendars) |
| `MESSAGING_GOOGLE_KEY` | 32 random bytes in base64 that encrypt the connections: `openssl rand -base64 32`. Required anywhere but this computer |
| `MESSAGING_GOOGLE_RETURN_URL` | The site's `/appointments/google`, https, the same as in Google. Required anywhere but this computer |

On AWS, `bash messaging/infra/google-calendar.sh on` saves all four ([how](infra/README.md#google-calendar)).

## Consent

A patient agrees to the privacy notice for messages and appointments before their first message or request, and the agreement is on record ([ADR 0019](../docs/adr/0019-messaging-consent.md)). What they write can be about their health, which Mexican law treats as sensitive.

- **The record.** `messaging.consents`, append-only: who, when, which notice and the language it was read in; taking it back adds a row. `give_consent()` and `withdraw_consent()` are the only way in. A person reads their own rows; the clinic reads nobody's.
- **Enforced in the database.** `has_consent()` is part of the rules for opening a conversation and for a patient's message, so neither happens without an agreement to the notice in force. The clinic side needs none to answer.
- **On screen.** Pressing Send as a patient opens the agreement (`src/components/messages/consent.ts`) when there is none; the notice is at `/messages/privacy`; a patient's Messages page shows when they agreed and lets them take it back.
- **When the terms change,** everyone who agreed before sees "Our privacy notice has changed" on Messages and My appointments (`ConsentUpdate.tsx`). "Review changes" lists what changed since the notice they last agreed to, over several updates if they missed some, with the full notice and a box to tick. The same opens when they press Send or ask for an appointment, which waits until they agree. They can always read, and cancel appointments. Someone agreeing for the first time sees the usual dialog.
- **Changing the words.** A notice is named by its date (`messaging.privacy_notices`; the site's copy is `src/lib/messagingNotice.ts`). New wording is a new date in both places ([steps](#updating-the-terms)). While it goes out, the earlier one still counts for messages until the new one's `only_from` (a week), so nobody is stopped from writing; the site names the notice it carries (`GET /v1/consent?notice=`) and asks for that one. Appointments need the notice of 30 December or newer (`has_booking_consent()`). `npx tsx scripts/messaging-consent-selftest.ts` fails if the words change under the same date, or if an update doesn't say what changed in both languages.
- **Edits from counsel go out as an update** (decided 30 Dec 2026, [open question M13](../docs/open-questions.md)).

In the demo, Marta Nueva has an account and has never written: her first message shows the step.

### Updating the terms

1. Change the words in both translation files (`messaging.consent.dialog` and `.notice`).
2. In `src/lib/messagingNotice.ts`, set `version` to the new date and add the same date at the end of `updates`.
3. Say what changed, in plain words, under `messaging.consent.updates.<date>` in both files: one line per change, the same number in each.
4. Add the date to the database in a new migration: `insert into messaging.privacy_notices (version, only_from) values ('<date>', now() + interval '7 days') on conflict do nothing;`. The week lets people keep writing until the new site is out.
5. Run `npx tsx scripts/messaging-consent-selftest.ts`. It prints the `textHash` to set, and fails until all of the above is done.
6. Release in this order: `migrate.sh`, `release.sh` if the API changed, then merge. People are asked from the moment the new site is out.

A typo fixed after release is an update too: what people agreed to must stay as it was.

## Signing out after inactivity

A clinic's team or doctor is signed out after 75 minutes with no key, click, touch or scroll in any tab of the site, so a screen left open on a shared computer doesn't stay signed in to patients' conversations. It was 15 minutes before this change; 75 keeps a doctor signed in through a consultation. Access itself is checked by the API on every request (`api/src/context.ts`, re-read at least once a minute), so a removed team member or doctor loses access within a minute whatever this timer says. That check does not shorten how long an unattended screen stays signed in; only this timer does. A minute before, they are asked whether they are still there. Only that browser is signed out, and a browser reopened after the limit is signed out before it shows anything. Patients are not signed out this way. The rule is `src/lib/idle.ts` (`npx tsx scripts/idle-signout-selftest.ts`); the screen side is `src/components/messages/IdleSignOut.tsx`. It runs in the browser: the sign-in itself still lasts as long as Supabase lets it, which is a setting to shorten before release.

## A patient's copy and deletion

Under their conversations a patient can download a copy of everything messaging holds about them as a patient, and ask for it to be deleted (Mexico's ARCO rights; `src/components/messages/DataRights.tsx`, API in [`api/src/rights.ts`](api/src/rights.ts)). Deletion happens 7 days after they ask, so a mistake or someone else on their account can be undone, and they can cancel until then. Asking cancels their upcoming appointments and requests at once (`cancel_for_erasure()`), and each clinic that had one confirmed gets one alert, so it has those days to see which it was; cancelling the deletion doesn't bring them back, and no new appointment can be asked for while a deletion is scheduled. The hourly sweep then deletes their conversations at every clinic, with everything in them and each clinic's summary of them (a summary belongs to its conversation and goes with it); the clinics no longer see them. A conversation the patient opens while the deletion runs waits for it and is deleted too, and each request is carried out on its own, so one that fails is retried at the next sweep without holding up the others. A failed try is counted on the request with its error code (`failed_tries`, `last_error`), also when it was cancelled for taking too long (the API records that one), and the sweep logs how many due requests keep failing or are still open a day after they fell due. The record of their agreement to the privacy notice, the audit log and the record of appointment steps (`visit_steps`) are kept (ids only). A patient's alert e-mail follows their account when it changes (on their next visit). Alerts are forgotten after 30 days, read or not (each held an e-mail or a phone). A patient's copy includes the words of messages they took back. Outside this database: if alerts were sent, GHL keeps the contact it made for the patient's e-mail, and backups keep deleted data until they expire (7 days on AWS). The notice says both. Requests are `messaging.erasure_requests`; only the database function `erase_one()` deletes (`erase_due()` runs it for every due request, for use at the console). Backups still hold the data until they expire (7 days on AWS). Correcting a summary entry is done by the clinic (an entry that replaces it), not by the patient.

## The audit log

Every read and write of a patient's information adds a row to `messaging.audit_log` in the same transaction: who, what kind of action, which conversation, summary or listing, and whose information it was (`patient_user_id`). A list (the inbox, the Patients list) shows names and a line of each conversation, so each conversation shown is recorded under its patient, at most once an hour per person (`audit_list()`). An open conversation that brings new messages is always recorded; one that only repeats what is on screen, at most once in 10 minutes. A request that is refused (403 or 404) to someone signed in is recorded too, as `access.refused` with the route and the status, so guessing ids or looking where one shouldn't leaves a trace. Rows hold ids only, never text; the API can add rows and never read, change or delete them. The database dates each row and, when it names a conversation or summary, works out whose information it was itself.

## Alerts

An alert says that something is waiting, never what: no message, summary, name or sender. The one that says more is the patient's [confirmation e-mail](#appointments). Alerts are recorded in `messaging.alerts`, and sent through GHL only when `MESSAGING_ALERTS_SEND=on` (off by default; while trying it out, every alert goes to a test recipient instead of where it was meant for; see the [API reference](api/README.md#alerts)). `npm run messaging:alert-test -- email` (or `-- phone`) sends one test alert and reports the result; phone alerts go by WhatsApp and wait for a template id. `queue_alert()` records one as the person who just acted; opening the conversation (a read marker) clears it, and until then the same wait is not announced twice.

- **Who is told.** When the patient writes: whoever they mentioned, or the front desk when they mentioned nobody (on a doctor's own listing, that is the doctor). When the clinic side writes: the patient, at their account's e-mail (not for a team note), and anyone the writer mentioned other than themself. When a doctor is added to the patient, or added again: that doctor. Nobody else is told.
- **Where.** `messaging.alert_contacts`: a clinic's team keeps the front desk's list (several numbers and addresses), a doctor keeps their own, on `/messages/alerts`. A listing with none, claimed or not, is told on the phone and e-mail of its public listing; a doctor with neither, through the clinic.
- **The team instead of the clinics.** `MESSAGING_ALERTS_TO=team` sends everything meant for a clinic to MedSociety's own address (`MESSAGING_ALERTS_TEAM_EMAIL`), who then contact the clinic; `clinic` sends it to the clinic as above. Patients are told themselves either way. The team is told which clinic, never which patient, and can't read the conversation.
- **Not while they are looking.** The database knows who has a conversation open, and for whom they answer there: the front desk, or one doctor (`presence.ts`, `messaging.presence`, never older than seconds). If the person an alert is for seems to have it open, the alert waits 6 seconds: their screen asking for the news proves that it is in view, and the alert is skipped; a closed laptop or a lost connection never asks, and the alert goes out. The front desk having it open doesn't keep a mentioned doctor from being told. The same table holds who on the clinic side is typing, shown to colleagues in that conversation so two people don't answer at once. The patient is never told.

## Patient summary

One per patient per clinic, never shared between clinics. Entries are dated and signed, and never edited or deleted. Sections: `reason`, `symptom`, `history`, `medication`, `allergy`, `assessment` (doctors only), `logistics`.

- **One entry per item**, so a section can hold several allergies or medications. An entry is written by hand, or rests on a message in the conversation (`message_id`): it then shows that message and links to it, and the writer can add their own words under it. Only a message the patient can read too can be linked: never a team note, nor one taken back (`may_cite()`). A linked message taken back later shows as removed in the entry.
- **Kinds.** `entry` has text, a linked message, or both. `none_reported` means the patient has none; it is allowed for history, medication and allergy. A section with no entries means nobody has asked yet. `retraction` withdraws the entry it replaces: it was written by mistake and was never true ("Withdraw" in the app, with an optional reason). Something that was true and stopped is `ended`, below.
- **When it started.** `onset` is optional: a day, or more often a month (`onset_month_only`, stored as the first of that month and shown as the month). A correction keeps the start of what it corrects.
- **Corrections** are new entries with `replaces_id`, in the same section. An entry is replaced at most once, so a correction of a correction chains; the current version is the last link (an entry nothing replaces). Only the doctor who wrote an assessment can correct it, and several doctors' assessments sit side by side.
- **Checks.** Any doctor at the clinic (on the patient's care team or not, ADR 0022) checks an entry in `summary_entry_checks`: when it is new ("checked by a doctor"), and again later when it is still true. Each check is kept with its time. Doctors only: the front desk and the patient can't check. Only what the front desk wrote needs a check; a doctor's entry doesn't.
- **Who writes.** The clinic: its front desk and every doctor at the clinic (`author_role` is `front_desk` or `doctor`). The patient reads their summary through the API and can't add to it; the site has no summary screen for patients.
- **Over time.** Something that was true and has ended (a medication stopped, a symptom resolved, a reason or trip done) is an `ended` entry with the month it ended (`ended_on`); the app's Now view drops it, and History (searchable, e.g. by a medication's name) shows when it started and ended and can bring it back, which is a new entry replacing the end. Allergies, history and assessments don't end. The newest check (or the entry's own date) is when it was last checked; the app asks a doctor about medications not checked for 6 months.

## Who sees what

Enforced by the API and again by row-level security. The API runs as a member of `messaging_app` and sets, inside each transaction:

- `app.user_id`: the Supabase user, from a verified sign-in token
- `app.provider_ids`: listings the user runs as owner or front desk, or that their clinic manages (Supabase `manages_provider()`)
- `app.doctor_links`: `clinic:doctor` for each active clinic link on a doctor listing the user owns (Supabase `clinic_practitioners`); `L:L` for a doctor's own listing `L`
- `app.doctor_clinics`: the clinics the user is a doctor at, worked out from those links with a doctor's own listing left out; it is what lets a doctor read every patient there

| | Patient | Owner and front desk | Doctor at the clinic (on the care team or not) | Others (doctors who left, other clinics) |
|---|---|---|---|---|
| The conversation | Read, write | Read, write | Read all of it; write under their own name (writing to the patient puts them on the care team) | No |
| Team notes | Never | Read, write | Read, write | No |
| Mention someone | Yes (the front desk, doctors on the care team) | Yes | Yes | No |
| Take a message back | Their own, within 10 minutes | Their own, within 10 minutes | Their own, within 10 minutes | No |
| Summary, except assessments | Read | Read, add | Read, add, check | No |
| Assessments | Read | No | Read, add; correct only their own | No |
| Add a doctor | No | Yes, after the patient has written | Yes, themself too | No |
| Remove a doctor | No | Yes | Themselves | No |
| Close (with a reason) or reopen | No (writing reopens) | Yes | Yes | No |
| Mark a patient's message urgent | No | Yes | Yes | No |

The database refuses a team note from the patient and hides team notes from them. Someone who works at a clinic and is also its patient is only the patient in their own conversation: no team notes about them, nothing on the clinic's side (closing, flags, care team, their own summary or checks), not in the clinic's Patients list, no patient page of their own, and no clinic alert about their conversation in their alerts. A doctor at a clinic can't start a conversation there as a patient. A doctor who has left a clinic sees none of its alerts and isn't alerted when named there. Other doctors' assessments are read only through a link to the clinic (`app.doctor_clinics`): a doctor on their own listing reads only the ones they wrote, so whoever runs a listing can't reach former colleagues' assessments by unlinking them and setting the listing back to one doctor. A patient who asked for a doctor who is then taken off waits on the front desk again. A doctor at the clinic opens any of its conversations; to a doctor who left, or another clinic, a conversation doesn't exist (404). Nobody edits or deletes a message or summary entry; taking a message back keeps its text out of the API's reach. The API can add to the audit log but never read it. Times, status, counts and flags are set by the database: the API may name only the columns a request supplies. A doctor whose link to the clinic is removed loses access on their next request.

A few rules sit in the API rather than the database, because rows are visible to whoever reads the conversation: the patient gets no `mentions` on clinic messages, nor the urgent mark, closing or its reason, nor which colleague wrote (`sender_name`, `sender_user_id`). The API's self-tests check each of these. `queue_alert()` returns where to send, so it is accepted only right after the caller wrote the message it tells of (or flagged it, for urgent), and only for those it may tell.

These defaults were set on 3 Dec 2026, changed by ADR 0020 on 10 Dec 2026, and still need sign-off from David and counsel. The API checks a doctor's link before adding them; the database cannot, because links live in Supabase.

## Migrations

`messaging/db/migrations/` is numbered on its own, separate from `supabase/migrations/`. `migrate.sh` runs [`db/lock.sql`](db/lock.sql) before them, which waits for its turn at the tables so that a release and a booking can't block each other. Every migration must be safe to run twice; `test/run.sh` applies them twice, and once more with the database in use. `migrate.sh` runs every file each time, so a rule an older file puts back (the audit log's actions) must allow what later files added. `0001_messaging.sql` is on AWS and frozen: every change goes in a new numbered migration. Apply a migration on AWS (`infra/migrate.sh`) before releasing the API version that needs it.
