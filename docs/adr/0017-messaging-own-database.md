# 0017. Patient–clinic messages live in their own Postgres behind an API; nothing else holds their content

Status: Accepted (comms design is Isaac's call; David reviews through demos) · Owner: Isaac · 7 Dec 2026 · Design: [messaging/README.md](../../messaging/README.md)

## Context

Patients ask clinics about their care, and clinics answer. Those conversations, and the short patient summary a clinic keeps, are health information. Today a patient message is a one-way form (`api/inquiry.ts`) that e-mails the team; there is no inbox or reply.

The rest of the site lives in Supabase, sends e-mail and SMS through GoHighLevel (GHL), and reports usage to PostHog. Each of those is a place where message text could end up.

## Decision

- **Messages and summaries live in a separate Postgres**, in `messaging/`, with its own numbered migrations, not in Supabase. Locally it runs in Docker; in production it will be Postgres on the company's AWS account.
- **One API (`messaging/api`) is the only way in.** It checks who is signed in against Supabase, using only that person's own token and the public key, and then asks the messaging database as that person. Row-level security in that database decides what they see; the API holds no broader access.
- **Supabase stays for sign-in and listings only.** It never stores a message or a summary entry.
- **Alerts are content-free.** "You have a new message" goes out through the existing GHL integration; the text of a message never does. GHL, PostHog, logs, e-mail and the audit log hold IDs and times at most. While alerts meant for clinics go to MedSociety's team (`MESSAGING_ALERTS_TO=team`, 24 Dec), the team's e-mail also links to the clinic's public page, so it knows whom to contact; it never says anything about the patient. One exception since 31 Dec 2026: the patient's e-mail about a confirmed appointment ([ADR 0025](0025-appointments.md)).
- **Entries are never edited or deleted** by the API; the audit log records every read and write, in the same transaction as the work.
- **The feature is off unless `VITE_MESSAGING=on`.** `VITE_MESSAGING_DEMO=on` swaps sign-ins for invented people and is refused anywhere but a local address.

## Alternatives considered

- **Tables in Supabase with row-level security.** One database, and the listing team's access is already there. But it puts health information beside marketing data on a small shared database, and under the same keys as everything else.
- **GHL conversations.** The clinic-side inbox exists already. But conversation content would sit in a CRM, per sub-account, outside our access rules; and a doctor's private thread can't be kept from the front desk there.
- **A managed chat service.** Faster to start, but it is another party holding the text, and the per-doctor privacy rules ([ADR 0018](0018-messaging-threads-and-visibility.md)) would be ours to enforce on top of it anyway.

## Consequences

- There are two databases to run and back up, and the API to host. Nothing is deployed yet: a paid AWS service is flagged to David before it is switched on.
- Links between the two stay loose: the messaging database stores listing and user IDs, and the API reads names from Supabase. A listing's team is whatever Supabase says at the time, cached for a minute.
- `0001_messaging.sql` is edited in place until it is first applied outside local Docker; after that every change is a new migration.
- Attachments and video come later and need their own decision (file storage, and who may open a file).
- A real sign-in has not been tested yet; only the demo people and a simulated Supabase.
