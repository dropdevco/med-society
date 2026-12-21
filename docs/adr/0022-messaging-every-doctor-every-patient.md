# 0022. Every doctor at a clinic can manage every patient there; the care team says who is on the patient

Status: Accepted for development · Owner: Isaac · 14 Dec 2026 · Supersedes the care-team access rules of [ADR 0020](0020-messaging-one-conversation.md) · Design: [messaging/README.md](../../messaging/README.md), [API reference](../../messaging/api/README.md)

## Context

Under ADR 0020 a doctor reads a patient's conversation only once someone adds them to the patient's care team. In the team meeting on 12 Dec 2026, David pointed out the weak spot: everything depends on the front desk adding the right doctor. A front desk that forgets leaves the doctor locked out of a patient they have to see. He compared it to Airbnb, where co-hosts can open every conversation and simply don't, and to the EMRs he has used, where any doctor in the practice can open any patient. His suggestion was to let every doctor see every patient and filter to the ones assigned to them.

On 14 Dec Isaac decided to go further: every doctor at a clinic can manage every patient there.

## Decision

**Who manages a patient**

- **Every doctor on a clinic's team** (linked to the clinic in Supabase) can do everything a doctor on the care team can do today, for every patient of that clinic:
  - read the whole conversation, team notes included;
  - write to the patient, and write team notes;
  - mark a message urgent, and close or reopen the conversation;
  - read the patient summary, assessments included, write to it and check entries.
- **The front desk is unchanged.** It reads everything except assessments. Whether a clinic can hide doctors' messages from it is still [M14](../open-questions.md).
- **A doctor running their own listing alone is unchanged.** They are its front desk and its doctor. Other doctors' assessments are read only through a link to the clinic: on their own listing, whoever runs it reads only the assessments they wrote. So nobody reaches a former colleague's assessments by unlinking the doctors and turning the listing back into "one doctor" (security audit, 14 Dec).

**The care team now says who is on the patient**

The care team stays, but it no longer decides who can read. It decides:
- which patients a doctor sees under **My patients**, the doctor's default filter;
- whom the patient can mention;
- who is told when they are added;
- whom a reply can be waiting on.

The ways onto and off a patient change:
- **Taking a patient.** A doctor can add themselves to a patient ("Take this patient"). The front desk and other doctors can still add them, as now.
- **Writing.** A clinic doctor who writes to the patient joins the care team by writing. A team note doesn't count. This way the patient always knows which doctors are speaking to them, and the alerts follow those doctors.
- **Stepping off, or being taken off,** only means leaving the care team. The doctor keeps reading and can still write, like any doctor at the clinic. The history still shows that they left.

**What ends a doctor's access**

- **Leaving the clinic** (being removed from the clinic's team) ends it. From then on they read nothing at that clinic, including what they wrote themselves. The clinic keeps the record.

**Alerts are unchanged**

- A doctor hears about a patient only when they are added to that patient, or when someone mentions them.
- Mentions stay with who is on the patient: the front desk and the doctors on the care team, for the clinic side and the patient alike. To ask a doctor at the clinic who isn't on it, the clinic side adds them first ("Bring in a colleague"). A mention list that offers every doctor at the clinic, adding the one picked, can come later.

**What the patient is told**

- The privacy notice says that the clinic's front desk and its doctors read the conversation, and that its doctors also read the summary. The notice has not been released, so its wording is corrected under its first date, as ADR 0020 did.

## Alternatives considered

- **Keep ADR 0020: a doctor reads only the patients they were added to.** This is the tightest privacy, but a doctor can be locked out of a patient through someone else's mistake.
- **Let a doctor add themselves, but keep reading tied to the care team.** This fixes the lock-out while each patient is still read only by the doctors on it. It was set aside because finding a patient to add yourself to already means seeing the patient list, and because the EMRs clinics know work the other way.
- **A clinic setting to choose between the two.** This may come later, decided alongside M14.

## Consequences

- **The database rule becomes simpler.** "Is this person a doctor at this clinic?" replaces "is this doctor on this patient's care team, and was this message written before they were taken off?". The access check no longer looks at the care team once per message, which was what slowed the doctor's Patients list ([M18](../open-questions.md)).
- **What goes away:**
  - the view a taken-off doctor had of the conversation "as it stood when they left";
  - the API's `removed` flag.
  - The tests for these become tests for leaving the clinic.
- **What stays:** the rule from 11 Dec that once another doctor has been on a care team at a listing, it is a clinic for good, and whoever runs it is its front desk rather than its doctor. Because doctors no longer need a care team to write assessments, it is not enough on its own, so assessments have their own rule above.
- **Every clinic doctor can read every patient's assessments.** The access log matters more as a result. A clinic should be able to see which doctor opened which patient.
- **The Patients list and the inbox open on My patients for a doctor,** with All patients one tap away.
- **Settled with it (Isaac, 14 Dec):** writing to the patient adds a doctor to the care team; a doctor who leaves the clinic keeps nothing there; there is no clinic setting to limit this for now.
- **Still open:** whether a clinic can limit reading to its care teams, decided with M14.
