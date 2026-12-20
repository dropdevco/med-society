# Messaging walkthrough: Thursday 17 Dec, 4pm

For Carlos, Emilio and David. Everything runs on this laptop with invented people: the local Docker database, no AWS, no real sign-ins, no Supabase data touched. Rehearsed end to end on 16 Dec; the API's 357 self-checks pass.

## Say this first: what is not live yet

| | Today | Waiting on |
|---|---|---|
| Hosting | Docker on this laptop | AWS (BAA, the rep call; target Fri 18 Dec) |
| Phone alerts | Recorded, shown on the Alerts page, not sent | WhatsApp template approval |
| E-mail alerts | Sent through GHL, but every one goes to a single test inbox (checked 16 Dec) | Turning them on for real clinics and patients is open question M11 |
| Sign-in | A "Demo" picker of invented people | A real sign-in test (M9); `npm run messaging:dev` exists for it |
| Attachments, video, translation | Not built | After the pilot's text-only version |

## Before the meeting

1. **Alert e-mails** go to the test inbox set in `messaging/api/.env.local`. Have it open on your phone or in a tab you can show. Check GHL still answers:
   ```bash
   npm run messaging:alert-test -- email
   ```
   It should say "GHL accepted the e-mail alert". (Fixed 16 Dec: a new token, and a stray "y" at the end of `GHL_LOCATION_MEDSOCIETY` that made GHL answer 403.) If it fails, the Alerts page shows each alert as "Not sent": say alerts are recorded and the sender is being connected.
2. Docker Desktop is running. (It was out of disk on 16 Dec; 18 GB was freed.)
3. 15 minutes before, from the repository root:
   ```bash
   npm run messaging:demo
   ```
   It resets the invented data, so times read naturally. Leave that terminal open; Ctrl+C stops it.
4. Open **two different browsers** (say Chrome and Safari), both on `localhost:5177`. The demo remembers who you are per browser; two tabs in one browser are always the same person. (Other addresses for the same site, like `127.0.0.1`, are refused by the API on purpose.)
   - **Left, the patient:** http://localhost:5177/providers/c1000000-0000-4000-8000-000000000001, Demo picker (bottom left), **Marta Nueva**.
   - **Right, the clinic:** http://localhost:5177/messages, Demo picker, **Front desk, Juárez**.
   An open conversation picks up new messages by itself every 4 seconds.

**Typing tip:** Enter makes a new line. Send with the round arrow button.

The invented people: Marta Nueva (never wrote), Ana Prueba and Luis Ejemplo (patients who already wrote), Front desk (Sofía Demo) and Owner at Clínica Demo Juárez, Dr. Demo López and Dra. Demo Ruiz (doctors there), Dra. Demo Soto (a doctor with her own listing), Owner of Dental Demo Tijuana.

## The walkthrough

**1. A patient writes for the first time** (left, Marta)
- Scroll to "Message Clínica Demo Juárez". Point out the optional doctor picker, the topic chips and the 911 line.
- Write, Send. **Before you send: your privacy** appears, only the first time: tick, **Agree and send**. The agreement is recorded with date and language.
- **Continue in Messages**. On the left: when she agreed, take it back, download, delete.

**2. The front desk answers** (right, Front desk)
- Marta is top of the Inbox, "Needs reply". Open her.
- **Add to summary** under her message: section **Symptoms**, a short note, Save. The panel shows her own words quoted, the note, "Since", signed by the front desk. Entries are never edited; corrections are new entries.
- Close the panel, reply, press the arrow. "Needs reply" goes away. Your reply has **Take back** for 10 minutes.
- **The live alert:** before replying, put the left window on another page (the clinic page, say). Someone looking at the conversation isn't alerted, and that includes the 12 seconds after they leave it. The test inbox gets "MedSociety: you have a reply · tienes una respuesta", with no message, name or sender in it. Show it.

**3. Bring in a doctor** (right)
- **Patient** button, **Add a doctor**: type "Ruiz", pick, **Add**. "They've been sent an alert."
- Still in the panel, under **Team notes** (amber, dashed): pick **@Dra. Demo Ruiz** under **Notify:**, write, **Add the note**. "Note added." Close the panel: the note is in the conversation, marked "Team note · Marta Nueva doesn't see this", and a bar says "You asked Dra. Demo Ruiz · Mark done". (Tell Carlos: this is his M21. The reply box only ever writes to the patient now; notes have their own box in the panel, and **Write a team note** under the reply box opens it.)

**4. The doctor's day** (right, picker: **Dra. Demo Ruiz**)
- Inbox with **My patients / All patients**: Marta, "Front desk asked you". Every doctor at the clinic can read every patient; My patients is the care team (ADR 0022). The front desk's name, Sofía Demo, shows to colleagues, never to the patient.
- **Patients**, Marta. Explain the two "waiting" labels: the header says *Waiting on Marta* (the clinic wrote last); the care team says *Waiting on you* (the front desk's request).
- On the symptom: **Mark as checked**, now "Checked by you".
- **Add to summary or assessment**, section **Assessment**, write, Save. "Seen by doctors and the patient, never the front desk." Activity on the right: who and when, never what.
- Back to the conversation (**Message Marta**): reply, then **Mark done** on the front desk's request.

**5. What the patient sees** (left, Marta). The front desk's reply, "Dra. Demo Ruiz joined the conversation", and Dra. Ruiz's reply under her name. The team note is not there. The header reads "Front desk and Dra. Demo Ruiz".

**6. When something is wrong**
- Left, Marta: pick **@Dra. Demo Ruiz**, write that her cheek is swollen and it hurts, send.
- Right, Front desk: the inbox says "Waiting on Dra. Demo Ruiz". **Mark urgent** on her message, confirm: red outline, "Urgent" in the header and the list, urgent contacts alerted. Marta isn't told. A red strip at the top of the conversation says which message is urgent, with **Go to the message** and **Mark resolved**.
- Left, Marta: she sees no urgent mark.
- Right: reply to her (say, come in today). Then **Mark resolved**, confirm: the strip and every "Urgent" go away; the history says "You marked an urgent message resolved". (Clear urgent on a single message is for a mark made by mistake.)
- Send a reply by mistake, then **Take back**, confirm: everyone sees "Message removed".
- **⋯**, **Close: care finished**, confirm: Marta leaves the open Inbox. She writes again (left); right: the conversation is back at the top. (M30 for the room: closing is allowed even while something is still urgent. Should it be?)
- **Alerts** tab: "Latest alerts" lists each alert with whom it was meant for and why, never what was said. E-mails read "Sent to the test recipient"; phones read "Not sent: no WhatsApp template yet".

**7. The patient's rights** (left, Marta's Messages page, under her conversations): **Download a copy of my messages**; **Delete my messages** shows what happens in 7 days and what is kept. Cancel. Deletion removes our copy, not the clinic's own record (15 Dec decision).

**8. Spanish:** **ES** at the top. Everything follows: "Recepción", "Mensaje eliminado", "Avisar a:", the 911 line.

**Mention without showing:** clinic accounts are signed out after 15 minutes idle; after 8 working hours without an answer the patient is offered other doctors of the same specialty; after 3 days waiting on the patient the clinic is offered a follow-up, after 30 days it closes itself.

## Optional: messages switched off

Stop the demo and start it paused, keeping the data:
```bash
MESSAGING_PAUSED=on bash messaging/demo.sh --keep
```
Within 30 seconds the pages show "Messages are temporarily unavailable" with the emergency line; the patient's text stays in the box. `bash messaging/demo.sh --keep` brings it back.

## Questions to put to the room

- **M21** Team note placement: moved to the patient panel on 17 Dec. Does it answer Carlos's concern?
- **M22** Editing messages like other chat apps (David), beyond taking back within 10 minutes.
- **M23** Patient summary and Emilio's EMR: where intake, symptoms and allergies live. Also Emilio's ask to keep conversations in the CRM, which ADR 0017 rules out.
- **M1** WhatsApp: first contact with an unclaimed doctor, and the template.
- **M11** Who turns real alerts on, and when.
- **M27** Who may add doctors (each reads every patient).
- **M30** Closing a conversation while something is urgent: ask first, resolve on its own, or refuse?

## If something goes wrong

- "Messages are temporarily unavailable" when you didn't pause: the API stopped. Check the terminal, then `bash messaging/demo.sh --keep`.
- The database won't start: Docker is out of disk again. Check with `docker run --rm alpine df -h /`.
- Start over clean: Ctrl+C, then `npm run messaging:demo`.
