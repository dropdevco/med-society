# 0019. A patient agrees to a privacy notice, on record, before their first message

Status: Accepted · Owner: Isaac · 8 Dec 2026 · Design: [messaging/README.md](../../messaging/README.md#consent), [API reference](../../messaging/api/README.md#consent)

## Context

What a patient writes to a clinic can be about their health. Mexico's data protection law (LFPDPPP) treats that as sensitive and asks for the person's express agreement, on record, before it is collected, with a privacy notice in Spanish at the point of collection. A review on 7 Dec found neither ([open question M13](../open-questions.md)).

The site's general privacy policy cannot serve as that notice: it is in English only, written for US state law, does not describe messages or sharing with clinics and doctors, and tells people not to send health information.

## Decision

- **A patient agrees before their first message goes.** Pressing Send opens a dialog that says what happens to what they write, links to the full notice, and has a box they tick themselves. Nothing is ticked for them, and declining keeps the message written and unsent.
- **Messaging has its own short notice,** in English and Spanish, at `/messages/privacy`. It covers who is responsible, what is kept, what for, who receives it, the person's rights, and changes. The general policy is linked from it for everything else.
- **The agreement is recorded in the messaging database:** who, when, which notice (by its date) and in which language they read it. The record is append-only: agreeing and taking it back each add a row, and nothing is changed or removed.
- **The database enforces it,** not only the screen: a patient cannot open a conversation or write without an agreement to the notice in force. The clinic side needs none to answer.
- **A patient can take their agreement back** from their Messages page. They keep reading their conversations and can no longer write until they agree again. What they already sent is not touched (removal is a separate request: M13).
- **One agreement per account,** not per clinic: it covers the clinics the patient chooses to write to.
- **The earlier wording counts for a week more, for messages only** (added 30 Dec 2026, proposed). Messaging is on for the public, and the database gets a new notice before the site that shows it is out. Without this, no patient could write in between. The new site asks for the new wording at once, whatever they agreed to before. An appointment always needs a notice that speaks of appointments.
- **New wording is a new notice.** A notice is named by its date, and a self-test fails if the words change under the same date. When a new notice is in force, everyone is asked again before their next message.
- **People are shown what changed** (added 30 Dec 2026). Each new notice carries a short list of its changes, in both languages. Whoever agreed to an earlier one is told on Messages and My appointments, reviews every change since then, and agrees again with the same unticked box. A self-test fails if an update has no list.

## Consequences

- A stale page cannot record agreement to words that have since changed: the API refuses a notice that no longer counts.
- Giving and withdrawing are in the audit log under the person they concern.
- This record first said counsel must approve the wording before release. On 30 Dec 2026 Isaac decided not to wait: edits from counsel go out as an update, which everyone is asked to review. The points in [M13](../open-questions.md) that the notice touches (who answers privacy requests, removal on request, what else a withdrawal should do) still need answers.
- Not covered here: an age check, and consent for anything other than messages and appointments.
