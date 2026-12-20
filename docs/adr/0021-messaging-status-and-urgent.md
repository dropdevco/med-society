# 0021. A conversation's status is worked out from what happens; urgent messages are flagged, and patients are told to call 911

Status: Accepted for development · Owner: Isaac · 11 Dec 2026 · Builds on [ADR 0020](0020-messaging-one-conversation.md) · Design: [messaging/README.md](../../messaging/README.md), [API reference](../../messaging/api/README.md)

## Context

A conversation used to be open, resolved or archived, and the clinic changed it by hand. In the demo on 8 Dec 2026, David pointed out that clinics won't click "Resolved". They'd end up with a thousand open conversations that are in fact over. Archiving does little that scrolling doesn't. What the clinic needs is to know whose turn it is, and to be nudged when a patient goes quiet. A patient who doesn't fit should leave the funnel in one click.

The same meeting asked for two more things:

- **An emergency line** wherever a patient writes.
- **Urgent flags:** a way to get a worrying message to the clinic's named contact at once.

Also, since ADR 0020, mentioning the front desk replaced passing a patient back. But a mention only sent an alert, so the front desk had no to-do.

## Decision

**Status**

- A conversation is **open or closed**, and closing it takes a reason: **care finished** or **not a good fit**. Resolved and archived are gone. A closed conversation leaves the clinic's open lists. A message from the patient reopens it. The patient is never told.
- **Whose turn it is** is worked out from the messages, never stored:
  - the patient wrote last: the front desk, or whoever the patient asked for;
  - the clinic wrote last: the patient.
- **Clinics won't always close conversations, so it doesn't depend on them** (Isaac, 11 Dec):
  - **A conversation closes by itself** after 30 days without an answer from the patient (the clinic wrote last), as **Closed: no response**. The history says it closed by itself. A message from the patient reopens it like any other. It doesn't close while a colleague's ask is still open, so closing never drops an ask nobody marked done.
  - **When care looks finished**, because every reason in the patient summary is marked done, the clinic sees **Close: care finished** above the reply box, one click away.
- **The patient has gone quiet.** After 3 days waiting on the patient, the clinic sees a **Follow up** suggestion above the reply box. It fills in a friendly draft to edit and send, next to **Not a good fit**. After 7 days the status reads **No response**, and the patient is under that filter. Nothing is sent automatically.
- **Asks are to-dos.** A clinic message that mentions a colleague, as a team note or a reply, puts the patient in that colleague's Needs reply list ("Dr. López asked you"). It stays there until someone marks it **done**: the colleague asked, or whoever asked (when it's no longer needed). Replying doesn't end it: the front desk answering the patient about parking hasn't booked the X-ray it was asked to (Isaac, 11 Dec). Asking the front desk is how a doctor hands a patient back.

**Emergencies and urgent messages**

- Wherever a patient writes (the conversation and the listing page's message box), they read: "Medical emergency? Call 911 now. Messages here are not watched around the clock."
- Anyone who answers for the clinic can **mark a patient's message urgent**:
  - the message is outlined in red, and the conversation shows **Urgent** first in every list while it is open (closing it settles it);
  - an alert goes out at once to the clinic's urgent contacts, even if one is already waiting and even while someone is looking (once per conversation in 10 minutes, so marking and clearing again can't flood anyone);
  - the alert says only that a message was marked urgent, never what it says;
  - the patient isn't told.
- On its Alerts page, the clinic marks which contacts get urgent alerts. Until it marks any, all of them do.

## Alternatives considered

- **Keep Resolved and Archive as optional buttons.** Few would use them, and the lists would still fill with conversations that are over.
- **Close automatically after a week of silence.** That hides a patient who may still come back before the clinic has followed up. A week shows "No response"; the conversation closes by itself only at 30 days, after the follow-up has had its chance.
- **A "close all" button on the Patients page.** Useful, but with closing at 30 days on its own there is little left to sweep by hand.
- **Let the patient mark their own message urgent.** Patients would use it for anything they care about, and it would stop meaning anything to the clinic. The emergency line tells them what to do instead.
- **Detect urgent messages automatically.** That is AI work, which waits until the human flow is settled (8 Dec). The flag is where it will plug in.

## Consequences

- The database holds only open or closed, the reason, and the flags. Whose turn it is, the follow-up and "No response" are worked out on each request from the times of the messages.
- What closing means for the journey (paid, travelled, procedure done, back home) will come from checkpoints that don't exist yet. "Care finished" is a person's word until then.
- Still open: whether 3 and 7 days are right for every specialty. Also open: whether a patient who wrote "urgent" should be flagged for the clinic automatically. That waits for AI intake.
