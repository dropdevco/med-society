# 0020. One conversation per patient and clinic, with the whole care team in it

Status: Accepted for development · Owner: Isaac · 10 Dec 2026 · Supersedes the thread and visibility rules of [ADR 0018](0018-messaging-threads-and-visibility.md) · Who may read was superseded on 14 Dec by [ADR 0022](0022-messaging-every-doctor-every-patient.md) · Design: [messaging/README.md](../../messaging/README.md), [API reference](../../messaging/api/README.md)

## Context

ADR 0018 gave each patient a thread with a clinic's front desk and a separate private thread with each doctor the front desk connected. The front desk could not read a doctor's thread, and a doctor could not read the front desk's.

David reviewed the demo on 8 Dec 2026 and asked for one conversation instead, as Airbnb does for a host and co-hosts. The patient sees one conversation with the clinic, and each reply carries the name of whoever wrote it: "Front desk" or "Dr. López". Doctors should read everything the front desk has said, and for now the front desk reads everything too. Isaac agreed. The split also caused trouble in the demo. The patient had three conversations with one clinic, the front desk could not follow what a doctor had arranged, and a doctor had to ask for what the patient had already told the front desk.

## Decision

**One conversation**

- A patient has **one conversation with each clinic** (or with a doctor's own listing). The front desk and every doctor added to the patient write in it.
- **Each message shows who wrote it.** The patient sees "Front desk" or the doctor's name. Inside the clinic, colleagues also see which person on the front desk wrote.
- **The clinic team reads the whole conversation**, including what its doctors write. A clinic setting to hide doctors' messages from the front desk may come later. It is not built.
- **A doctor added to the patient reads the whole conversation**, including everything from before they were added.
- **Adding and removing doctors.** The clinic team, or a doctor already on the patient, adds a doctor. The team removes one, or a doctor steps off. A doctor who has been removed keeps reading what was said up to that moment and sees nothing after it. They can't write, and they lose the summary. Adding them again gives them the whole conversation again.

**Mentions and alerts**

- Anyone in the conversation can **mention someone**: the front desk, or a doctor on the patient. A mention sends that person an alert.
- A patient message with no mention alerts **the front desk** (on a doctor's own listing, that doctor). A clinic reply alerts the patient. Being added alerts the doctor.
- Nobody else is alerted. Choosing to hear about every message may come later; it is not built.
- **Mentioning the front desk replaces "pass back to the front desk"**: a doctor writes a team note mentioning the front desk. Hand-backs are removed.

**Team notes and taking back a message**

- The clinic side can write a **team note**: it sits in the conversation, marked as such, and the patient never sees it. The database refuses it to the patient, not only the screen.
- **A message can be taken back** by the person who wrote it, within 10 minutes. Everyone then sees "Message removed" in its place. The text is moved out of the readable table into one nobody can read through the API, and is kept for the clinic's record. Whether it should be deleted outright is part of removal on request ([M13](../open-questions.md)).

**The summary**

- **An entry can point at a message** in the conversation: the entry shows the message and links to it, and the writer can add their own words under it. Only messages the patient can also read can be linked, never a team note. Writing an entry by hand stays the usual way.
- The other summary rules of ADR 0018 stand: append-only, checked only by doctors, written only by the clinic, and assessments are not shown to the front desk.

**Unchanged from ADR 0018:** a patient writes to the clinic first and the clinic decides which doctors join. Conversation status was replaced on 11 Dec by [ADR 0021](0021-messaging-status-and-urgent.md). The "no answer after 8 working hours" offer, alerts that never carry text, and colleague-is-typing are unchanged.

## Alternatives considered

- **Keep separate threads, and let doctors read the front desk's (David's first suggestion in the meeting).** This removes one wall but keeps three conversations for the patient, and the front desk still can't follow a doctor.
- **One conversation where everyone sees everything, with no team notes.** Simpler, but a doctor asking the front desk something would have to ask in front of the patient, or leave the platform to do it.
- **Delete a taken-back message outright.** Cleaner for the patient, but the clinic loses the record of what was sent and when. That decision belongs with removal on request.

## Consequences

- ADR 0018's rules that "the front desk never reads a doctor's thread" and "a doctor sees only their own thread" no longer hold. The rule in `AGENTS.md` changes with this ADR.
- The patient has to know that the front desk and the doctors added to their care read the conversation, so the privacy notice says so. It has not been released, so its wording is corrected under its first date.
- Access is still enforced in the messaging database (row-level security and a few narrow functions). `messaging/db/test/run.sh` checks every rule above as each kind of person.
- Still open:
  - **Status:** David wants "resolved" and "archived" replaced by a status worked out from what happens (whose turn it is, suggested follow-ups, journey checkpoints). That is the next change.
  - **Front-desk setting:** whether a clinic can hide doctors' messages from its front desk.
  - **Alert opt-in:** whether staff can choose to be told about every message.
