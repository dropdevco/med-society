# 0018. A patient writes to the front desk; each doctor gets a private thread; the summary is append-only and checked only by doctors

Status: Partly superseded by [0020](0020-messaging-one-conversation.md) (threads, who reads what, hand-backs, linking messages to the summary); the summary rules stand (comms design is Isaac's call; David reviews through demos) · Owner: Isaac · 7 Dec 2026 · Design: [messaging/README.md](../../messaging/README.md), [API reference](../../messaging/api/README.md)

## Context

A clinic listing has a team (owner, front desk) and doctors whose own listings are linked to it ([ADR 0013](0013-clinic-listings.md)). A patient may talk with the front desk about dates and prices, and with a doctor about their condition. Those are different conversations with different readers.

## Decision

**Threads**

- A patient always writes to **the clinic's front desk** first, from the listing page's existing message box. Writing from a doctor's page lands in the same front-desk thread, marked as about that doctor.
- The front desk (or a doctor already on the patient) **connects a doctor**, which opens a separate thread between that patient and that doctor. A doctor who runs their own listing is that listing's front desk.
- **A listing with doctors of its own is a clinic,** whatever kind its owner has set: whoever runs it is its front desk, not its doctor, and reads no assessment. Only a listing that is one doctor makes its owner that doctor.
- **The front desk never reads a doctor's thread.** It sees that the thread exists and how it stands (who owes a reply, since when), never what is said. Its inbox lists only the threads it answers.
- **A doctor sees only their own thread and the front desk's status**, never another doctor on the same patient.
- A doctor can be **taken off** a patient (by the clinic team, or by stepping off). They keep reading their thread, can't write in it, lose the summary, and leave the care team.
- A doctor can **pass a patient back to the front desk** with an optional note. It stays open, with the note, until the front desk marks it done; writing to the patient only shows it is in hand. The patient never sees it.
- **The patient is not told about the clinic's housekeeping:** resolving, archiving and reopening are not shown to them. To the patient a thread is always open, and it stays in their list.
- **When nobody answers,** after 8 working hours (8am to 5pm, Monday to Friday, on the clinic's clock) the patient's conversation offers other doctors of the same kind in the same city. Nothing is sent, and the clinic is not told.
- Inside the clinic a message shows **which colleague wrote it**; the patient sees the clinic's name (or the doctor's, in a doctor's thread).

**Alerts and typing**

- **An alert goes to whoever the conversation belongs to:** the doctor for a doctor's thread, the clinic for the front desk's. A clinic's front desk keeps a list of numbers and addresses; a doctor keeps their own. A listing that has set none up, claimed or not, is told on the phone and e-mail of its public listing; a doctor with neither is reached through the clinic.
- **An alert says only that something is waiting** ([ADR 0017](0017-messaging-own-database.md)), once per conversation until it is opened, and not at all to someone who is looking at it.
- **Only the clinic side sees that a colleague is typing,** so two people don't answer the same patient at once. The patient is never told who is typing, or that anyone is.

**The patient summary**

- One short summary per patient per clinic, never shared between clinics. It is a starting point for care, **not a medical record**.
- **Append-only.** A correction, a withdrawal, an end or a return is a new entry pointing at the old one. "Now" shows what is true today; the history shows every change and is searchable.
- Something that was true and has **ended** (a medication stopped, a symptom resolved, a reason or trip done) is recorded with the month it ended. Allergies, medical history and assessments don't end; they are corrected.
- **Assessments** are written by doctors, read by every doctor connected to the patient and by the patient, never by the front desk.
- **Checking an entry is a doctor's job**: when it is new, and again later when asked whether it is still true. The front desk and the patient can't. Only what the front desk wrote needs a check; a doctor's entry is already a doctor's word. A doctor's Patients list says how many entries of each patient wait for their check.
- **The clinic writes the summary; the patient doesn't.** Only the front desk and the patient's doctors add to it, and the database refuses anyone else. The patient has no summary screen and tells the clinic what to change.
- Entries are written by hand. **A message can't be attached to an entry**, so nothing from a private thread reaches the front desk through the summary.

## Alternatives considered

- **One shared thread per patient and clinic**, with everyone in it. Simple, and how a shared inbox works. But the front desk would read clinical detail it has no need for, and a patient would not know who is reading.
- **The patient writes to a doctor directly.** Shorter path, but most listings have no doctor signed in, and the front desk is who answers about dates, prices and travel.
- **Doctors see each other on a patient.** Helpful for hand-offs, but it tells a doctor who else the patient is seeing. They see the front desk only; assessments in the summary are the shared clinical record.
- **A front-desk reply closes a hand-back.** Built first and dropped: the first reply is usually a question, and the note and the reminder vanished with the job not done.
- **An editable summary.** Easier to keep tidy, but it loses what the clinic knew and when.
- **Using an EMR.** Not built: the summary stays small, and its sections map to standard record types for a later export.

## Consequences

- Access is enforced in the messaging database (row-level security and a few narrow functions), so the API cannot leak a thread by mistake. `messaging/db/test/run.sh` checks every rule above as each kind of person.
- A doctor can still infer a colleague from an assessment in the summary. That is accepted: assessments are shared among the patient's doctors.
- The front desk follows a doctor only through status and times. If a doctor never answers, the front desk sees how long the patient has waited, and the patient is offered other doctors after 8 working hours.
- Listings nobody has claimed still receive threads; they wait, and the approved claimant gets them. The patient is not told a listing is unclaimed.
- Open points are in [open-questions.md](../open-questions.md#patientclinic-messaging).
