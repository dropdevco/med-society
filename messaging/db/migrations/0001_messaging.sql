-- Patient–clinic messaging: conversations, care teams, messages, read markers, patient
-- summaries, alerts, consent and an audit log.
--
-- This database is NOT Supabase. It runs in Docker for development and on AWS RDS
-- (us-west-2) in production, because it holds patient messages. It stores Supabase IDs
-- as plain uuids (no foreign keys can cross the two databases):
--   patient_user_id, sender_user_id, author_user_id, opened_by, actor_user_id,
--   added_by, removed_by                                                        -> auth.users.id
--   provider_id, practitioner_id, sender_practitioner_id, about_practitioner_id,
--   mentions[]                                                                  -> public.providers.id
--
-- One conversation per patient and listing (ADR 0020). The patient opens it. The clinic's
-- team (owner, front desk) reads and answers all of it. Every doctor at the clinic (an
-- active link to it) reads and answers every patient there, under their own name, and
-- reads the whole summary, assessments included (ADR 0022). The care team says which
-- doctors are on a patient: whom the patient can mention, who is told, who can be waited
-- on, a doctor's "My patients". A doctor joins it when added (add_doctor(), by the team or
-- any doctor at the clinic, themself included) or by writing to the patient; stepping off
-- or being taken off leaves it, and changes nothing about what they read. Leaving the
-- clinic (losing the link in Supabase) ends everything.
-- A doctor who runs their own listing is its team and its doctor at once.
-- A listing nobody has claimed yet still gets conversations; nobody can read them until a
-- claim is approved in Supabase and the new owner's requests carry the listing.
--
-- The clinic side can write a team note: it sits in the conversation and the patient
-- never sees it. A message can mention the front desk (the listing's own id) or doctors on
-- the care team: they are the ones alerted. A writer can take a message back within 10
-- minutes: its text moves to a table nobody reads through the API, and everyone sees that
-- a message was removed.
--
-- A conversation is open or closed (ADR 0021): the clinic closes it with a reason, care
-- finished or not a good fit; after 30 days without an answer from the patient it closes by
-- itself (no response); a patient message reopens it. Whose turn it is, a
-- follow-up due, no response: those are worked out from the messages, not stored.
-- The clinic side can flag a patient's message as urgent: its urgent contacts are told at
-- once. Every add, remove, close, reopen and flag is kept in conversation_events.
--
-- Who may see what is enforced twice: by the API, and here by row-level security.
-- The API connects as a member of messaging_app and, inside each transaction, sets
-- with set_config(..., true):
--   app.user_id       the signed-in Supabase user
--   app.provider_ids  '{uuid,...}' listings the user runs as owner or front desk, or that
--                     their clinic manages (Supabase manages_provider())
--   app.doctor_links  '{clinic:doctor,...}' each active clinic link on a doctor listing the
--                     user owns (Supabase clinic_practitioners). A doctor who runs their own
--                     listing L also gets 'L:L'.
--   app.doctor_clinics '{uuid,...}' the clinics in app.doctor_links where the user is a doctor
--                     other than the clinic itself (the 'L:L' links left out), so the check
--                     on every message is as cheap as app.provider_ids
-- The API checks a doctor's link to the clinic before adding them. The database's
-- guarantee is the other way round: without an active link a doctor sees nothing.
--
-- Still true from ADR 0018: the front desk does not see assessments (diagnoses) in the
-- summary; the patient sees everything that is not a team note.
--
-- Message and summary text never leaves this database except to the people above.

create extension if not exists pgcrypto;

create schema if not exists messaging;

-- The role the API uses. NOLOGIN: each environment creates its own login that is a
-- member of it (local: messaging/db/local-roles.sql; AWS: an IAM-auth user).
do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'messaging_app') then
        create role messaging_app nologin;
    end if;
end $$;

-- ---------------------------------------------------------------- request context

create or replace function messaging.app_user()
returns uuid language sql stable
as $$ select nullif(current_setting('app.user_id', true), '')::uuid $$;

-- A NULL in the context (never sent by the API) is dropped, so it can't make a check unknown.
create or replace function messaging.app_provider_ids()
returns uuid[] language sql stable
as $$ select coalesce(array_remove(nullif(current_setting('app.provider_ids', true), '')::uuid[], null), '{}'::uuid[]) $$;

create or replace function messaging.app_doctor_links()
returns text[] language sql stable
as $$ select coalesce(array_remove(nullif(current_setting('app.doctor_links', true), '')::text[], null), '{}'::text[]) $$;

create or replace function messaging.app_doctor_clinics()
returns uuid[] language sql stable
as $$ select coalesce(array_remove(nullif(current_setting('app.doctor_clinics', true), '')::uuid[], null), '{}'::uuid[]) $$;

-- On the clinic's team (owner, front desk, or a clinic that manages the listing).
create or replace function messaging.is_team(clinic uuid)
returns boolean language sql stable
as $$ select clinic = any (messaging.app_provider_ids()) $$;

-- This user is that doctor, with an active link to that clinic (or it is their own listing).
create or replace function messaging.is_linked_doctor(clinic uuid, doctor uuid)
returns boolean language sql stable
as $$ select doctor is not null and (clinic::text || ':' || doctor::text) = any (messaging.app_doctor_links()) $$;

-- ---------------------------------------------------------------- tables

create table if not exists messaging.conversations (
    id                      uuid primary key default gen_random_uuid(),
    provider_id             uuid not null,          -- the clinic (or a doctor's own listing)
    patient_user_id         uuid not null,
    -- Shown to the clinic. Taken from the patient's account; the patient can change it.
    patient_display_name    text not null check (char_length(patient_display_name) between 1 and 120),
    opened_by               uuid not null,
    created_at              timestamptz not null default now(),
    -- Kept by the trigger on messages (and taking a message back); the API never writes them.
    -- Team notes don't move them: the patient must not learn from the times that the clinic
    -- talked about them.
    last_patient_message_at timestamptz,
    last_clinic_message_at  timestamptz,
    -- The newer of the two, worked out by the database so it can't drift from them (a message
    -- taken back moves it back too). The conversation's own start before anything is written.
    last_message_at         timestamptz generated always as (
                                coalesce(greatest(last_patient_message_at, last_clinic_message_at), created_at)
                            ) stored,
    -- Who wrote the newest message the patient can see. Set under a row lock, so it is
    -- right even when two messages carry the same timestamp.
    last_sender_side        text check (last_sender_side in ('patient', 'clinic')),
    -- Changed only through set_conversation_status() and by a patient message (reopens).
    status                  text not null default 'open' check (status in ('open', 'closed')),
    -- Why it was closed: care finished or not a good fit (the clinic), or no response (closed
    -- by itself after 30 days without an answer, close_quiet_conversations()). Only while closed.
    close_reason            text check (close_reason in ('finished', 'not_a_fit', 'no_response')),
    -- The patient wrote last and the conversation is open: the clinic owes a reply.
    -- Shared by everyone on the clinic side (unlike unread, which is per person).
    needs_response          boolean generated always as (
                                status = 'open' and last_sender_side is not distinct from 'patient'
                            ) stored,
    constraint conversations_one_each unique (provider_id, patient_user_id),
    constraint conversations_close_reason check ((status = 'closed') = (close_reason is not null))
);
create index if not exists conversations_patient_idx
    on messaging.conversations (patient_user_id, last_message_at desc);
create index if not exists conversations_provider_idx
    on messaging.conversations (provider_id, last_message_at desc);

-- The doctors on a patient's care team at the clinic, one row per doctor. removed_at set:
-- taken off (by the team) or stepped off. It says who is on the patient, not who may read:
-- every doctor at the clinic reads (ADR 0022). Written only by add_doctor(), remove_doctor()
-- and the message trigger (a doctor who writes to the patient joins).
create table if not exists messaging.care_team (
    conversation_id uuid not null references messaging.conversations (id) on delete cascade,
    practitioner_id uuid not null,              -- the doctor's own listing
    added_by        uuid not null,
    added_at        timestamptz not null default now(),
    removed_at      timestamptz,
    removed_by      uuid,
    primary key (conversation_id, practitioner_id),
    constraint care_team_removed_pair check ((removed_at is null) = (removed_by is null))
);

-- Added, removed, added again, closed (with its reason), reopened, a message flagged urgent
-- or the flag cleared: who, which doctor or message, and when. Written only by add_doctor(),
-- remove_doctor(), set_conversation_status(), flag_message() and the message trigger. Holds
-- no message text.
-- by_doctor: on "disconnected", the doctor stepped off themself (false: the clinic team
-- took them off), so the clinic's activity can tell the two apart.
create table if not exists messaging.conversation_events (
    id              bigint generated always as identity primary key,
    conversation_id uuid not null references messaging.conversations (id) on delete cascade,
    kind            text not null check (kind in (
                        'connected', 'disconnected', 'reconnected', 'closed', 'reopened', 'flagged', 'unflagged', 'ask_done')),
    -- The doctor added or removed, for the first three kinds; for 'ask_done', whose ask it was
    -- (the listing itself for the front desk, or a doctor's).
    practitioner_id uuid,
    -- 'closed': why. 'flagged' and 'unflagged': which message.
    reason          text check (reason in ('finished', 'not_a_fit', 'no_response')),
    message_id      uuid,
    actor_user_id   uuid not null,
    at              timestamptz not null default now(),
    by_doctor       boolean not null default false,
    constraint conversation_events_doctor check ((practitioner_id is not null) = (kind in ('connected', 'disconnected', 'reconnected', 'ask_done'))),
    constraint conversation_events_reason check ((reason is not null) = (kind = 'closed')),
    constraint conversation_events_message check ((message_id is not null) = (kind in ('flagged', 'unflagged')))
);
create index if not exists conversation_events_conversation_idx
    on messaging.conversation_events (conversation_id, at);

-- Messages are never edited or deleted by the API (no update or delete grant). Taking one
-- back goes through take_back_message().
create table if not exists messaging.messages (
    id                     uuid primary key default gen_random_uuid(),
    -- Display order and "messages since" for polling. Two messages sent at the same
    -- moment still get a fixed order.
    seq                    bigint generated always as identity,
    conversation_id        uuid not null references messaging.conversations (id) on delete cascade,
    sender_user_id         uuid not null,
    sender_side            text not null check (sender_side in ('patient', 'clinic')),
    -- null once taken back (the text is then in taken_back_messages).
    body                   text check (body is null or char_length(btrim(body)) between 1 and 4000),
    -- Clinic side: which doctor wrote (their listing), or null for the front desk. The
    -- patient sees "Front desk" or the doctor's name.
    sender_practitioner_id uuid,
    -- Clinic side only: the patient never sees it.
    team_only              boolean not null default false,
    -- Who is asked: the listing's own id for its front desk, a doctor's listing for a doctor
    -- on the care team. They are the ones alerted.
    mentions               uuid[] not null default '{}',
    -- A patient writing from a doctor's page: the message is about that doctor.
    about_practitioner_id  uuid,
    -- Made by the sender's app for each message, so a retried send is stored once.
    client_id              uuid,
    -- The sender's own account name when they wrote, so colleagues at the clinic see who
    -- wrote. The API shows it only on the clinic side.
    sender_name            text check (sender_name is null or char_length(sender_name) between 1 and 120),
    created_at             timestamptz not null default now(),
    taken_back_at          timestamptz,
    -- The clinic side flagged this patient message as urgent (set and cleared by flag_message()).
    flagged_at             timestamptz,
    flagged_by             uuid,
    constraint messages_flag_pair check ((flagged_at is null) = (flagged_by is null)),
    constraint messages_flag_patient_only check (flagged_at is null or sender_side = 'patient'),
    constraint messages_body_or_taken_back check ((body is null) = (taken_back_at is not null)),
    constraint messages_about_only_from_patient check (about_practitioner_id is null or sender_side = 'patient'),
    constraint messages_clinic_fields check (sender_side = 'clinic' or (sender_practitioner_id is null and not team_only)),
    constraint messages_few_mentions check (cardinality(mentions) <= 10),
    constraint messages_client_id_once unique (sender_user_id, client_id)
);
create unique index if not exists messages_conversation_seq_idx
    on messaging.messages (conversation_id, seq);

-- The text of a message its writer took back. Kept for the clinic's record; nobody can
-- read it through the API (no grant). Whether it is removed outright on request is open (M13).
create table if not exists messaging.taken_back_messages (
    message_id    uuid primary key references messaging.messages (id) on delete cascade,
    body          text not null,
    taken_back_at timestamptz not null default now()
);

-- An ask marked done. A clinic message that mentions a colleague (the listing for its front
-- desk, or a doctor) is on that colleague's to-do until someone marks it done here: the
-- person asked, or whoever asked. Writing in the conversation doesn't end it (the front desk
-- answering the patient about something else hasn't booked the X-ray it was asked to).
-- One row per asking message and person asked; written only by mark_asks_done().
create table if not exists messaging.asks_done (
    message_id  uuid not null references messaging.messages (id) on delete cascade,
    listing_id  uuid not null,
    done_by     uuid not null,
    done_at     timestamptz not null default now(),
    primary key (message_id, listing_id)
);

-- Where each person has read up to, for unread counts and for limiting alerts.
create table if not exists messaging.read_markers (
    conversation_id uuid not null references messaging.conversations (id) on delete cascade,
    user_id         uuid not null,
    last_read_at    timestamptz not null default now(),
    primary key (conversation_id, user_id)
);

-- A starting point, not a medical record: one summary per patient per clinic,
-- made of dated, signed entries. Never shared between clinics.
create table if not exists messaging.patient_summaries (
    id              uuid primary key default gen_random_uuid(),
    provider_id     uuid not null,
    patient_user_id uuid not null,
    created_at      timestamptz not null default now(),
    unique (provider_id, patient_user_id),
    -- A summary belongs to the patient's conversation with that clinic, and goes with it: when
    -- a patient's messages are deleted, a summary started at that same moment can't stay behind.
    constraint patient_summaries_conversation foreign key (provider_id, patient_user_id)
        references messaging.conversations (provider_id, patient_user_id) on delete cascade
);

-- Append-only. One entry per item (one allergy, one medication), so a section can
-- hold several. Four kinds:
--   entry          something said or found (body, a linked message, or both)
--   none_reported  the patient reports none, for history, medication or allergy. No
--                  entry at all in a section means nobody has asked yet.
--   retraction     the entry it replaces was never true (body optional, a reason)
--   ended          the entry it replaces was true and has ended: a symptom resolved, a
--                  medication stopped, a reason or trip done. ended_on (first of the
--                  month) is when; body is an optional note. Only for reason, symptom,
--                  medication and logistics; allergies, history and assessments don't
--                  end. Replacing an ended entry with a new one brings it back.
-- message_id: the message in the conversation this entry rests on ("I have had a
-- toothache since October"); body is then the writer's own note under it, if any. Only a
-- message the patient can read too (never a team note) can be linked.
-- onset is when it started, if someone said. People often know the month and not the
-- day: then onset is the first of that month and onset_month_only is true.
-- A correction is a new entry pointing at the one it replaces, in the same section.
-- An entry is replaced at most once, so corrections form a chain whose last link is
-- the current version. Only the doctor who wrote an assessment can correct it.
-- Sections map to FHIR resources for a later EMR export: reason/symptom -> Condition
-- or Observation, history -> Condition, medication -> MedicationStatement,
-- allergy -> AllergyIntolerance, assessment -> Condition (clinician-stated).
create table if not exists messaging.summary_entries (
    id              uuid primary key default gen_random_uuid(),
    summary_id      uuid not null references messaging.patient_summaries (id) on delete cascade,
    section         text not null check (section in (
                        'reason', 'symptom', 'history', 'medication', 'allergy', 'assessment', 'logistics')),
    kind            text not null default 'entry' check (kind in ('entry', 'none_reported', 'retraction', 'ended')),
    body            text check (body is null or char_length(btrim(body)) between 1 and 2000),
    message_id      uuid references messaging.messages (id) on delete set null,
    onset           date,
    onset_month_only boolean not null default false,
    ended_on        date,
    author_user_id  uuid not null,
    -- The clinic writes the summary: its front desk and the patient's doctors. The patient reads it.
    author_role     text not null check (author_role in ('front_desk', 'doctor')),
    replaces_id     uuid references messaging.summary_entries (id) on delete set null,
    created_at      timestamptz not null default now(),
    constraint summary_entries_assessment_by_doctor check (section <> 'assessment' or author_role = 'doctor'),
    constraint summary_entries_not_self check (replaces_id is distinct from id),
    constraint summary_entries_onset_month check (not onset_month_only or (onset is not null and extract(day from onset) = 1)),
    constraint summary_entries_message_on_entry check (message_id is null or kind = 'entry'),
    constraint summary_entries_kind_shape check (
        (kind = 'entry' and (body is not null or message_id is not null) and ended_on is null)
        or (kind = 'none_reported' and body is null and ended_on is null and section in ('history', 'medication', 'allergy'))
        or (kind = 'retraction' and replaces_id is not null and ended_on is null)
        or (kind = 'ended' and replaces_id is not null and ended_on is not null
            and section in ('reason', 'symptom', 'medication', 'logistics'))
    )
);
create index if not exists summary_entries_summary_idx
    on messaging.summary_entries (summary_id, created_at);
create unique index if not exists summary_entries_replaced_once
    on messaging.summary_entries (replaces_id) where replaces_id is not null;

-- A doctor connected to the patient checked an entry: "I have read this and it is right"
-- when it is new, and again later when asked whether it is still true (a medication still
-- taken). Entries never change; this records who stood behind them and when. One row per
-- check, so the same doctor can check an entry again months later. Checking is a doctor's
-- job: the front desk and the patient can't. The newest check, or the entry's own date, is
-- when it was last checked.
create table if not exists messaging.summary_entry_checks (
    id             bigint generated always as identity primary key,
    entry_id       uuid not null references messaging.summary_entries (id) on delete cascade,
    doctor_user_id uuid not null,
    checked_at     timestamptz not null default now()
);
create index if not exists summary_entry_checks_entry_idx
    on messaging.summary_entry_checks (entry_id, checked_at desc);
-- A message's erasure sets message_id to null in every entry citing it: without this each
-- deleted message reads every entry there is, and a large erasure runs out of time.
create index if not exists summary_entries_message_idx on messaging.summary_entries (message_id) where message_id is not null;

-- One phone number or inbox, however it is written: what the alert ceilings count, and what
-- keeps a listing from keeping the same contact twice in two spellings. Phones: the last ten
-- digits, which is the number without its country code or trunk prefix in Mexico and the US
-- (+52 656…, 52 1 656…, 00 52 656… and 656… are one). E-mail: lower case, without a +tag, and
-- for Gmail without dots. Two different people never share a key in practice; when they do,
-- the only effect is that their ceilings are shared.
create or replace function messaging.destination_key(p_channel text, p_value text)
returns text language plpgsql immutable strict set search_path = messaging, pg_temp
as $$
declare
    v      text := lower(btrim(p_value));
    at     int;
    local  text;
    domain text;
    digits text;
begin
    if p_channel = 'phone' then
        digits := regexp_replace(v, '\D', '', 'g');
        return case when char_length(digits) > 10 then right(digits, 10) else digits end;
    end if;
    at := char_length(v) - strpos(reverse(v), '@') + 1;
    if strpos(v, '@') = 0 then return v; end if;
    local := split_part(left(v, at - 1), '+', 1);
    domain := substr(v, at + 1);
    if domain in ('gmail.com', 'googlemail.com') then
        local := replace(local, '.', '');
        domain := 'gmail.com';
    end if;
    return local || '@' || domain;
end $$;

-- Where an alert ("something is waiting for you") goes: phone numbers and e-mail
-- addresses, kept by the people they belong to.
--   a listing (owner_kind 'listing'): a clinic's front desk keeps a list (several people
--     can be told); a doctor keeps their own on their own listing.
--   a patient (owner_kind 'patient'): the e-mail of their account, one row, kept by
--     remember_patient_email() when they write.
-- A listing with nothing here is reached on the phone and e-mail of its public listing
-- (which live in Supabase; the API passes them to queue_alert()), so an unclaimed listing,
-- or a claimed one that never set anything up, still hears about a waiting message.
create table if not exists messaging.alert_contacts (
    id          uuid primary key default gen_random_uuid(),
    owner_kind  text not null check (owner_kind in ('listing', 'patient')),
    owner_id    uuid not null,              -- a listing -> public.providers.id; a patient -> auth.users.id
    channel     text not null check (channel in ('phone', 'email')),
    value       text not null check (char_length(value) between 3 and 254),
    label       text check (label is null or char_length(btrim(label)) between 1 and 60),
    -- Told when a message is flagged urgent. A listing with none marked: all its contacts are.
    urgent      boolean not null default false,
    added_by    uuid not null,
    created_at  timestamptz not null default now(),
    unique (owner_kind, owner_id, channel, value)
);
create unique index if not exists alert_contacts_one_per_patient
    on messaging.alert_contacts (owner_id) where owner_kind = 'patient';
-- The same number or inbox once per owner, however it is written: ten spellings of one
-- number would otherwise be ten contacts, each told of every alert. A database that already
-- holds two spellings of one contact keeps the older (the index could not be made otherwise),
-- marked urgent if either was, so no listing loses the contact it chose for urgent alerts.
update messaging.alert_contacts c set urgent = true
 where not c.urgent
   and exists (select 1 from messaging.alert_contacts d
                where d.owner_kind = c.owner_kind and d.owner_id = c.owner_id and d.channel = c.channel and d.urgent
                  and messaging.destination_key(d.channel, d.value) = messaging.destination_key(c.channel, c.value));
delete from messaging.alert_contacts c
 using messaging.alert_contacts o
 where o.owner_kind = c.owner_kind and o.owner_id = c.owner_id and o.channel = c.channel
   and messaging.destination_key(o.channel, o.value) = messaging.destination_key(c.channel, c.value)
   and (o.created_at, o.id) < (c.created_at, c.id);
create unique index if not exists alert_contacts_one_per_key
    on messaging.alert_contacts (owner_kind, owner_id, channel, messaging.destination_key(channel, value));

-- One row per alert and place it goes. An alert says only that something is waiting:
-- never a message, a summary, a name or who wrote. Written only by queue_alert(); cleared
-- when the person it was for opens the conversation (the read-marker trigger). There is
-- at most one alert not yet cleared per conversation and recipient, so nobody is told
-- twice about the same wait. Sending is the API's job (through GHL, when switched on):
-- alert_sent() records the outcome. sent_at is when it went out; send_error is a short
-- reason it didn't (never anything from the message); sent_test means it went to the test
-- recipient instead of `destination`, which is how sending is tried before release.
--   reason: 'patient_wrote' (to the front desk, or whoever the patient mentioned),
--   'clinic_wrote' (to the patient), 'mentioned' (a colleague asked for someone),
--   'connected' (a doctor was added to the patient), 'urgent' (a patient message was
--   flagged urgent: the clinic's urgent contacts, at once, even with an alert already waiting).
--   source: 'settings' the recipient's own alert contacts; 'listing' the phone or e-mail on
--   their public listing; 'clinic' the clinic's, because the doctor has none; 'account' a
--   patient's account e-mail; 'team' MedSociety's own inbox, told in the clinic's place while
--   the API is set to (MESSAGING_ALERTS_TO=team).
create table if not exists messaging.alerts (
    id              uuid primary key default gen_random_uuid(),
    conversation_id uuid not null references messaging.conversations (id) on delete cascade,
    provider_id     uuid not null,          -- the clinic the conversation is with
    recipient_kind  text not null check (recipient_kind in ('listing', 'patient')),
    recipient_id    uuid not null,
    reason          text not null check (reason in ('patient_wrote', 'clinic_wrote', 'mentioned', 'connected', 'urgent')),
    channel         text not null check (channel in ('phone', 'email')),
    destination     text not null check (char_length(destination) between 3 and 254),
    source          text not null check (source in ('settings', 'listing', 'clinic', 'account', 'team')),
    created_at      timestamptz not null default now(),
    cleared_at      timestamptz,
    sent_at         timestamptz,
    send_error      text check (send_error is null or char_length(send_error) between 1 and 60),
    sent_test       boolean not null default false,
    -- Who did what this alert is about; only they record what became of it (alert_sent()).
    queued_by       uuid
);
-- A local database made before 'team' existed keeps the older check otherwise.
alter table messaging.alerts drop constraint if exists alerts_source_check;
alter table messaging.alerts add constraint alerts_source_check check (source in ('settings', 'listing', 'clinic', 'account', 'team'));
-- destination, however it was written (destination_key()): what the per-clinic ceiling counts.
alter table messaging.alerts add column if not exists destination_key text
    generated always as (messaging.destination_key(channel, destination)) stored;
create index if not exists alerts_waiting_idx
    on messaging.alerts (conversation_id, recipient_kind, recipient_id) where cleared_at is null;
-- Erasing a patient's conversations deletes their alerts, cleared ones too.
create index if not exists alerts_conversation_idx on messaging.alerts (conversation_id);
create index if not exists alerts_recipient_idx
    on messaging.alerts (recipient_id, created_at desc);

-- ---------------------------------------------------------------- consent
-- What a patient writes can be about their health, which the law (Mexico's LFPDPPP)
-- treats as sensitive: it asks for their express agreement, on record, before it is kept.
--
-- privacy_notices: each wording of the notice a patient is shown, by its date. The newest
--   is the one in force. The words live with the site (its translation files); a new
--   wording gets a new row here, and everyone is asked again before their next message.
-- consents: what each person said to a notice, append-only. The latest row is where they
--   stand: 'given' to the notice in force lets them write as a patient; 'withdrawn', an
--   older notice or no row does not. Written only by give_consent() and withdraw_consent().
--   `language` is the language the notice was read in. No row is ever changed or removed.
create table if not exists messaging.privacy_notices (
    version      text primary key check (version ~ '^\d{4}-\d{2}-\d{2}$')
);
insert into messaging.privacy_notices (version) values ('2026-12-08') on conflict do nothing;

create table if not exists messaging.consents (
    id              bigint generated always as identity primary key,
    user_id         uuid not null,                    -- -> auth.users.id
    kind            text not null check (kind in ('given', 'withdrawn')),
    notice_version  text not null references messaging.privacy_notices (version),
    language        text check (language in ('en', 'es')),
    at              timestamptz not null default now(),
    constraint consents_given_language check (kind = 'withdrawn' or language is not null)
);
create index if not exists consents_user_idx on messaging.consents (user_id, id desc);

-- A patient's request to delete what messaging holds about them as a patient (Mexico's
-- ARCO cancellation right). It takes effect at due_at (7 days on), so a mistake, or someone
-- else on their account, can be undone; until then the patient can cancel it. Written only
-- by request_erasure(), cancel_erasure() and erase_due().
-- What erase_due() removes: every conversation where they are the patient (messages, the text
-- of messages taken back, care teams, history, read markers, asks, alerts), their summaries
-- at each clinic, and their own alert e-mail. What it keeps, as the law allows: their consent
-- record (proof of what they agreed to, and a withdrawal is added) and the audit log (IDs
-- only), and this request itself.
create table if not exists messaging.erasure_requests (
    id            bigint generated always as identity primary key,
    user_id       uuid not null,                      -- -> auth.users.id
    requested_at  timestamptz not null default now(),
    due_at        timestamptz not null,
    cancelled_at  timestamptz,
    completed_at  timestamptz,
    -- Tries that failed, and the last one's error code (never a message: it could carry values).
    failed_tries  integer not null default 0,
    last_error    text check (last_error is null or last_error ~ '^[0-9A-Z]{5}$'),
    constraint erasure_requests_one_ending check (cancelled_at is null or completed_at is null),
    constraint erasure_requests_due_later check (due_at > requested_at)
);
-- One open request per person.
create unique index if not exists erasure_requests_open_idx
    on messaging.erasure_requests (user_id) where cancelled_at is null and completed_at is null;

-- Append-only record of every read and write. The API may insert, never read,
-- change or delete. Holds IDs only, never message or summary text.
create table if not exists messaging.audit_log (
    id              bigint generated always as identity primary key,
    at              timestamptz not null default now(),
    actor_user_id   uuid not null,
    action          text not null check (action in (
                        'conversation.list', 'conversation.open', 'conversation.create',
                        'conversation.overview', 'conversation.connect_doctor',
                        'conversation.disconnect_doctor', 'conversation.set_status', 'message.flag', 'conversation.ask_done',
                        'conversation.mark_read', 'message.create', 'message.take_back',
                        'summary.open', 'summary.history', 'summary.add_entry', 'summary.check_entry',
                        'alerts.open', 'alerts.contact_add', 'alerts.contact_remove', 'alerts.contact_urgent',
                        'consent.give', 'consent.withdraw',
                        'patient.export', 'patient.erasure_request', 'patient.erasure_cancel',
                        'access.refused')),
    conversation_id uuid,
    message_id      uuid,
    summary_id      uuid,
    provider_id     uuid,
    request_id      text check (char_length(request_id) <= 100),
    -- Whose information it was, so "who looked at this patient" has an answer. Filled in
    -- by the API, or worked out from the conversation or summary (audit_patient()).
    patient_user_id uuid,
    -- access.refused only: what was asked for and how it was answered, as the route and
    -- status ("GET /v1/threads/:id 404"), never a value from the request.
    detail          text check (detail is null or char_length(detail) <= 120)
);
-- "Who looked at this patient's information" is the question the log is kept for. Other ways
-- in (by person, by conversation) get an index when something reads the log that way.
create index if not exists audit_log_patient_idx on messaging.audit_log (patient_user_id, at desc) where patient_user_id is not null;
-- For destination_has_room(): alerts from one clinic to one number or inbox in the last hour,
-- and from every clinic together.
drop index if exists messaging.alerts_destination_idx;
create index if not exists alerts_destination_idx on messaging.alerts (provider_id, destination_key, created_at desc);
create index if not exists alerts_destination_key_idx on messaging.alerts (destination_key, created_at desc);
-- For audit_list(): has this person been shown this conversation in a list within the hour?
-- Re-run safe: an earlier version of this index covered lists only.
drop index if exists messaging.audit_log_list_idx;
create index if not exists audit_log_list_idx on messaging.audit_log (actor_user_id, conversation_id, action, at desc)
    where action in ('conversation.list', 'conversation.open') and conversation_id is not null;

-- ---------------------------------------------------------------- access helpers
-- Security definer so policies can ask about other rows without the tables'
-- policies calling each other. Each one only reads; each answer depends on the
-- request context above.

-- Whether a doctor other than the listing itself has ever been on a care team at this
-- listing. Security definer, as it reads past row-level security; only asked when someone
-- calls the listing their own (see is_clinic_doctor()).
create or replace function messaging.listing_had_other_doctors(clinic uuid)
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$
    -- Asked only about a listing the caller is the doctor of (is_clinic_doctor's use), so it
    -- can't tell anyone else whether some listing has patients with doctors.
    select messaging.is_linked_doctor(clinic, clinic)
       and exists (select 1 from messaging.care_team t
                     join messaging.conversations o on o.id = t.conversation_id
                    where o.provider_id = clinic and t.practitioner_id <> clinic);
$$;

-- This user is a doctor at this clinic (ADR 0022: every doctor at a clinic manages every
-- patient there): an active link to it as a doctor listing of their own, or it is their own
-- listing. "Their own listing" holds only for a listing that is one doctor: once another
-- doctor has been on a care team there it is a clinic for good, and whoever runs it is its
-- front desk. They must not read those doctors' assessments by calling the listing a
-- doctor's, not even after those doctors are taken off. (What they wrote themselves they
-- always read: summary_entries_select.)
-- Plain SQL on a uuid[] setting (app.doctor_clinics), like is_team(): the policies ask it for
-- every message, and splitting the links there made a doctor's lists several times slower.
create or replace function messaging.is_clinic_doctor(clinic uuid)
returns boolean language sql stable
as $$
    select clinic = any (messaging.app_doctor_clinics())
        or (messaging.is_linked_doctor(clinic, clinic) and not messaging.listing_had_other_doctors(clinic));
$$;

-- May see this conversation and read in it: the patient, the clinic team, the clinic's doctors.
create or replace function messaging.reads_thread(conv uuid)
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$
    select exists (
        select 1 from messaging.conversations c
        where c.id = conv
          and (c.patient_user_id = messaging.app_user() or messaging.is_team(c.provider_id)
               or messaging.is_clinic_doctor(c.provider_id))
    );
$$;

-- May answer for the clinic: the team and the clinic's doctors, never in their own
-- conversation as a patient (someone at the clinic who is also its patient is only the
-- patient there: no team notes, no closing, no flags, no care team).
create or replace function messaging.answers_thread(conv uuid)
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$
    select exists (
        select 1 from messaging.conversations c
        where c.id = conv and c.patient_user_id <> messaging.app_user()
          and (messaging.is_team(c.provider_id) or messaging.is_clinic_doctor(c.provider_id))
    );
$$;

-- May read this message: the patient, unless it is a team note; the clinic team and its
-- doctors, unless it is their own conversation as a patient (then only as the patient).
create or replace function messaging.sees_message(conv uuid, team_only boolean)
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$
    select exists (
        select 1 from messaging.conversations c
        where c.id = conv
          and case when c.patient_user_id = messaging.app_user() then not team_only
                   else messaging.is_team(c.provider_id) or messaging.is_clinic_doctor(c.provider_id) end
    );
$$;

-- This user may write for the clinic as `doctor` (a listing id) in this conversation, or as
-- the front desk when it is null: the front desk is the team; any other is a doctor at the
-- clinic they are (the listing's own id, when it is a doctor's own listing).
create or replace function messaging.writes_as(conv uuid, doctor uuid)
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$
    select exists (
        select 1 from messaging.conversations c
        where c.id = conv and c.patient_user_id <> messaging.app_user()
          and case
                when doctor is null then messaging.is_team(c.provider_id)
                else messaging.is_linked_doctor(c.provider_id, doctor)
              end
    );
$$;

-- Every mention names someone in the conversation now: the listing itself (its front
-- desk, or the doctor of a doctor's own listing) or a doctor on the care team.
create or replace function messaging.valid_mentions(conv uuid, ids uuid[])
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$
    -- Only someone who reads the conversation learns anything from the answer.
    select messaging.reads_thread(conv) and not exists (
        select 1 from unnest(ids) as u(id)
        where u.id is null or not exists (
            select 1 from messaging.conversations c
            where c.id = conv
              and (u.id = c.provider_id
                   or exists (select 1 from messaging.care_team t
                               where t.conversation_id = c.id and t.practitioner_id = u.id and t.removed_at is null)))
    );
$$;

-- Whose information an audit row is about, from the conversation or the summary it names.
-- Security definer: a refused attempt is recorded too, by someone who can see neither.
create or replace function messaging.audit_patient(p_conv uuid, p_summary uuid)
returns uuid language sql stable security definer set search_path = messaging, pg_temp
as $$
    select coalesce(
        (select c.patient_user_id from messaging.conversations c where c.id = p_conv),
        (select s.patient_user_id from messaging.patient_summaries s where s.id = p_summary));
$$;

-- This user may correct that entry with a new one in the given summary and section:
-- same summary, same section, and an assessment only by its own author. A policy on
-- summary_entries cannot query summary_entries itself, so this helper does.
create or replace function messaging.may_replace(entry uuid, summary uuid, sect text)
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$
    select exists (
        select 1 from messaging.summary_entries e
        where e.id = entry and e.summary_id = summary and e.section = sect
          and (e.section <> 'assessment' or e.author_user_id = messaging.app_user())
    );
$$;

-- An "ended" entry may only end a plain entry (not a "none reported", a retraction or
-- something already ended).
create or replace function messaging.may_end(entry uuid)
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$
    select exists (select 1 from messaging.summary_entries e where e.id = entry and e.kind = 'entry');
$$;

-- A summary entry may rest on this message: it is in this summary's patient's conversation
-- at this clinic, the patient can read it (not a team note), it has not been taken back,
-- and the writer can read it.
create or replace function messaging.may_cite(msg uuid, summary uuid)
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$
    select exists (
        select 1 from messaging.messages m
        join messaging.conversations c on c.id = m.conversation_id
        join messaging.patient_summaries s on s.provider_id = c.provider_id and s.patient_user_id = c.patient_user_id
        where m.id = msg and s.id = summary
          and not m.team_only and m.taken_back_at is null
          and messaging.sees_message(m.conversation_id, m.team_only)
    );
$$;

-- An entry citing a message holds that message while it is written, and looks again: a take-back
-- at the same moment either waits for the entry (and is then refused, it is cited) or goes first
-- (and the entry is refused here), so no entry ends up citing words that were taken back.
create or replace function messaging.summary_entries_hold_cited()
returns trigger language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    if new.message_id is not null then
        perform 1 from messaging.messages m where m.id = new.message_id and m.taken_back_at is null for key share;
        if not found then
            raise exception 'cannot cite' using errcode = '42501';
        end if;
    end if;
    return new;
end $$;

drop trigger if exists summary_entries_hold_cited on messaging.summary_entries;
create trigger summary_entries_hold_cited
    before insert on messaging.summary_entries
    for each row execute function messaging.summary_entries_hold_cited();

-- ---------------------------------------------------------------- care team and status
-- The only ways to change who is on a patient's care team or a conversation's state.
-- Security definer so the API has no update grant on these; each checks the caller itself
-- and records an event. A refusal is SQLSTATE 42501 and does not say whether the
-- conversation exists.

-- Add a doctor to a patient's care team: the clinic team, or any doctor at the clinic
-- (taking the patient themself, or bringing in a colleague). Returns 'added', 'readded'
-- (they had been on it before) or 'already'. Safe to call twice or at the same moment. The
-- API must first check the doctor's link to the clinic (for a colleague; their own is in
-- the request).
create or replace function messaging.add_doctor(p_conv uuid, p_doctor uuid)
returns text language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me   uuid := messaging.app_user();
    conv messaging.conversations%rowtype;
    ct   messaging.care_team%rowtype;
begin
    select * into conv from messaging.conversations where id = p_conv for update;
    if not found or me is null or p_doctor is null or p_doctor = conv.provider_id
       or conv.patient_user_id = me or not (messaging.is_team(conv.provider_id) or messaging.is_clinic_doctor(conv.provider_id)) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    insert into messaging.care_team (conversation_id, practitioner_id, added_by)
    values (p_conv, p_doctor, me)
    on conflict (conversation_id, practitioner_id) do nothing;
    if found then
        insert into messaging.conversation_events (conversation_id, kind, practitioner_id, actor_user_id) values (p_conv, 'connected', p_doctor, me);
        return 'added';
    end if;
    select * into ct from messaging.care_team where conversation_id = p_conv and practitioner_id = p_doctor;
    if ct.removed_at is null then
        return 'already';
    end if;
    update messaging.care_team
       set removed_at = null, removed_by = null, added_by = me, added_at = now()
     where conversation_id = p_conv and practitioner_id = p_doctor;
    insert into messaging.conversation_events (conversation_id, kind, practitioner_id, actor_user_id) values (p_conv, 'reconnected', p_doctor, me);
    return 'readded';
end $$;

-- Take a doctor off a patient's care team: the clinic team, or the doctor stepping off.
-- It only says they are no longer on the patient: as a doctor at the clinic they still read
-- and answer (ADR 0022). Calling it again does nothing.
create or replace function messaging.remove_doctor(p_conv uuid, p_doctor uuid)
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me   uuid := messaging.app_user();
    conv messaging.conversations%rowtype;
begin
    select * into conv from messaging.conversations where id = p_conv for update;
    if not found or me is null or p_doctor is null
       or conv.patient_user_id = me or not (messaging.is_team(conv.provider_id) or messaging.is_linked_doctor(conv.provider_id, p_doctor))
       or not exists (select 1 from messaging.care_team t where t.conversation_id = p_conv and t.practitioner_id = p_doctor) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    update messaging.care_team set removed_at = now(), removed_by = me
     where conversation_id = p_conv and practitioner_id = p_doctor and removed_at is null;
    if found then
        insert into messaging.conversation_events (conversation_id, kind, practitioner_id, actor_user_id, by_doctor)
        values (p_conv, 'disconnected', p_doctor, me, messaging.is_linked_doctor(conv.provider_id, p_doctor));
    end if;
end $$;

-- Close a conversation with a reason (care finished, not a good fit), or open it again:
-- whoever answers it for the clinic. A patient message reopens it on its own (see the
-- trigger below). A wrong status or reason is 22023; closing again with another reason
-- changes the reason.
create or replace function messaging.set_conversation_status(p_conv uuid, p_status text, p_reason text default null)
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me  uuid := messaging.app_user();
    c   messaging.conversations%rowtype;
begin
    if me is null or not messaging.answers_thread(p_conv) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    if p_status is null or not ((p_status = 'open' and p_reason is null)
                                or (p_status = 'closed' and coalesce(p_reason in ('finished', 'not_a_fit'), false))) then
        raise exception 'no such status' using errcode = '22023';
    end if;
    select * into c from messaging.conversations where id = p_conv for update;
    if c.status = p_status and c.close_reason is not distinct from p_reason then
        return;
    end if;
    update messaging.conversations set status = p_status, close_reason = p_reason where id = p_conv;
    insert into messaging.conversation_events (conversation_id, kind, actor_user_id, reason)
    values (p_conv, case p_status when 'open' then 'reopened' else 'closed' end, me, p_reason);
end $$;

-- Close every open conversation whose patient hasn't answered in 30 days: the clinic wrote
-- last, 30 days ago or more. Reason 'no_response'; the event's actor is the nil uuid (nobody:
-- it closed by itself). A message from the patient reopens it like any other. Run regularly by
-- the API; it takes no input, so calling it early or twice changes nothing it shouldn't.
-- Returns how many it closed.
create or replace function messaging.close_quiet_conversations()
returns int language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    n int;
begin
    with quiet as (
        update messaging.conversations c
           set status = 'closed', close_reason = 'no_response'
         where c.status = 'open' and c.last_sender_side = 'clinic'
           and c.last_clinic_message_at <= now() - interval '30 days'
           -- Not while a colleague's ask is still open (ADR 0021: it stays until someone marks it
           -- done), so closing never drops an ask without a person deciding. The same rule as the
           -- asks the screens show (threads.ts, asks): a clinic message naming the front desk or a
           -- doctor on the care team now, not themself, not marked done. An ask of a doctor taken
           -- off the care team no longer counts (the team can take off a doctor who left).
           and not exists (select 1 from messaging.messages m, unnest(m.mentions) x
                            where m.conversation_id = c.id and m.sender_side = 'clinic' and m.taken_back_at is null
                              and not (x = c.provider_id and m.sender_practitioner_id is null)
                              and x is distinct from m.sender_practitioner_id
                              and (x = c.provider_id or exists (select 1 from messaging.care_team t
                                                                 where t.conversation_id = c.id and t.practitioner_id = x and t.removed_at is null))
                              and not exists (select 1 from messaging.asks_done d where d.message_id = m.id and d.listing_id = x))
        returning c.id
    )
    insert into messaging.conversation_events (conversation_id, kind, actor_user_id, reason)
    select id, 'closed', '00000000-0000-0000-0000-000000000000', 'no_response' from quiet;
    get diagnostics n = row_count;
    return n;
end $$;

-- Flag a patient's message as urgent, or clear the flag: whoever answers the conversation for
-- the clinic. Returns true when it changed (the API then tells the clinic's urgent contacts,
-- for a new flag). Only a patient's message that is still there can be flagged.
create or replace function messaging.flag_message(p_message uuid, p_on boolean)
returns boolean language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me  uuid := messaging.app_user();
    msg messaging.messages%rowtype;
begin
    select * into msg from messaging.messages where id = p_message for update;
    if not found or me is null or p_on is null or not messaging.answers_thread(msg.conversation_id)
       or msg.sender_side <> 'patient' or msg.taken_back_at is not null then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    if (msg.flagged_at is not null) = p_on then
        return false;
    end if;
    update messaging.messages
       set flagged_at = case when p_on then now() end, flagged_by = case when p_on then me end
     where id = p_message;
    insert into messaging.conversation_events (conversation_id, kind, actor_user_id, message_id)
    values (msg.conversation_id, case when p_on then 'flagged' else 'unflagged' end, me, p_message);
    return true;
end $$;

-- Mark done what was asked of `p_listing` in this conversation so far (every open ask of it):
-- the person asked (the front desk for the listing itself, or that doctor), or whoever
-- asked. Returns how many asks it ended; 0 when there were none. Records an 'ask_done' event.
create or replace function messaging.mark_asks_done(p_conv uuid, p_listing uuid)
returns int language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me   uuid := messaging.app_user();
    conv messaging.conversations%rowtype;
    n    int;
begin
    select * into conv from messaging.conversations where id = p_conv for update;
    if not found or me is null or p_listing is null or not messaging.answers_thread(p_conv) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    insert into messaging.asks_done (message_id, listing_id, done_by)
    select m.id, p_listing, me
      from messaging.messages m
     where m.conversation_id = p_conv and m.sender_side = 'clinic' and m.taken_back_at is null
       and p_listing = any (m.mentions)
       and not exists (select 1 from messaging.asks_done d where d.message_id = m.id and d.listing_id = p_listing)
       -- The person asked, or whoever asked.
       and (case when p_listing = conv.provider_id then messaging.is_team(conv.provider_id)
                 else messaging.is_linked_doctor(conv.provider_id, p_listing) end
            or m.sender_user_id = me);
    get diagnostics n = row_count;
    if n > 0 then
        insert into messaging.conversation_events (conversation_id, kind, practitioner_id, actor_user_id)
        values (p_conv, 'ask_done', p_listing, me);
    end if;
    return n;
end $$;

-- A listing's keeper marks an alert contact as one told about urgent messages, or not.
create or replace function messaging.set_contact_urgent(p_contact uuid, p_urgent boolean)
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    owner uuid;
begin
    select owner_id into owner from messaging.alert_contacts where id = p_contact and owner_kind = 'listing';
    if owner is null or p_urgent is null or not messaging.manages_alerts(owner) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    update messaging.alert_contacts set urgent = p_urgent where id = p_contact;
end $$;

-- The writer takes a message back, within 10 minutes of sending it. Its text moves to
-- taken_back_messages (nobody reads that through the API) and everyone who could read the
-- message sees that it was removed; it stops counting for who wrote last and who is
-- waiting. Taking it back twice does nothing.
create or replace function messaging.take_back_message(p_message uuid)
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me  uuid := messaging.app_user();
    msg messaging.messages%rowtype;
begin
    select * into msg from messaging.messages where id = p_message for update;
    if not found or me is null or msg.sender_user_id <> me then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    if msg.taken_back_at is not null then
        return;
    end if;
    if msg.created_at < now() - interval '10 minutes' then
        raise exception 'too late' using errcode = '22023';
    end if;
    -- Once the clinic has written it into the patient's summary, it stays: taking it back
    -- would leave that entry (an allergy, say) blank for everyone.
    if exists (select 1 from messaging.summary_entries e where e.message_id = p_message) then
        raise exception 'in the summary' using errcode = '55000';
    end if;
    insert into messaging.taken_back_messages (message_id, body) values (p_message, msg.body);
    -- An urgent flag goes with it (below): the clinic sees that it was cleared, and when.
    if msg.flagged_at is not null then
        insert into messaging.conversation_events (conversation_id, kind, message_id, actor_user_id)
        values (msg.conversation_id, 'unflagged', p_message, me);
    end if;
    -- A flag on it goes too: there is nothing left to be urgent about.
    update messaging.messages set body = null, taken_back_at = now(), flagged_at = null, flagged_by = null where id = p_message;
    -- A message taken back no longer counts for who wrote last: if it was the clinic's only
    -- answer, the patient is waiting again. A team note never counted (see the trigger).
    if not msg.team_only then
        -- Lock the conversation first, in its own statement, so the counts below see a message
        -- the patient sends at this very moment (its trigger holds this lock until it commits).
        perform 1 from messaging.conversations where id = msg.conversation_id for update;
        update messaging.conversations c
           set last_patient_message_at = (select max(m.created_at) from messaging.messages m
                                           where m.conversation_id = c.id and m.sender_side = 'patient'
                                             and not m.team_only and m.taken_back_at is null),
               last_clinic_message_at  = (select max(m.created_at) from messaging.messages m
                                           where m.conversation_id = c.id and m.sender_side = 'clinic'
                                             and not m.team_only and m.taken_back_at is null),
               last_sender_side        = (select m.sender_side from messaging.messages m
                                           where m.conversation_id = c.id and not m.team_only and m.taken_back_at is null
                                           order by m.seq desc limit 1)
         where c.id = msg.conversation_id;
    end if;
end $$;

-- ---------------------------------------------------------------- consent

-- The notice in force: the newest wording.
create or replace function messaging.current_notice()
returns text language sql stable security definer set search_path = messaging, pg_temp
as $$
    select version from messaging.privacy_notices order by version desc limit 1;
$$;

-- This person agreed to the notice in force and has not withdrawn since.
create or replace function messaging.has_consent()
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$
    select coalesce((select c.kind = 'given' and c.notice_version = messaging.current_notice()
                       from messaging.consents c
                      where c.user_id = messaging.app_user()
                      order by c.id desc limit 1), false);
$$;

-- Record this person's agreement to the notice they were shown. It must be the one in
-- force: agreeing to an older wording is refused (22023), so a page that is out of date
-- cannot record agreement to words that have since changed. Agreeing twice keeps one row.
create or replace function messaging.give_consent(p_version text, p_language text)
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me uuid := messaging.app_user();
begin
    if me is null then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    if p_version is distinct from messaging.current_notice() or p_language is null or p_language not in ('en', 'es') then
        raise exception 'not the notice in force' using errcode = '22023';
    end if;
    if messaging.has_consent() then
        return;
    end if;
    insert into messaging.consents (user_id, kind, notice_version, language) values (me, 'given', p_version, p_language);
end $$;

-- Record that this person takes their agreement back. From then on they cannot write as
-- a patient until they agree again; what they already sent is not touched here.
create or replace function messaging.withdraw_consent()
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me   uuid := messaging.app_user();
    last messaging.consents%rowtype;
begin
    if me is null then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    select * into last from messaging.consents where user_id = me order by id desc limit 1;
    if last.kind is distinct from 'given' then
        return;
    end if;
    insert into messaging.consents (user_id, kind, notice_version) values (me, 'withdrawn', last.notice_version);
end $$;

-- How long a deletion request waits before it is carried out.
create or replace function messaging.erasure_delay()
returns interval language sql immutable as $$ select interval '7 days' $$;

-- The patient asks for what messaging holds about them to be deleted, in 7 days. Asking
-- again while a request is open changes nothing. Returns when it will happen.
create or replace function messaging.request_erasure()
returns timestamptz language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me  uuid := messaging.app_user();
    due timestamptz;
begin
    if me is null then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    insert into messaging.erasure_requests (user_id, due_at) values (me, now() + messaging.erasure_delay())
    on conflict (user_id) where cancelled_at is null and completed_at is null do nothing;
    select r.due_at into due from messaging.erasure_requests r
     where r.user_id = me and r.cancelled_at is null and r.completed_at is null;
    return due;
end $$;

-- The patient changes their mind before it happens. Returns whether there was one to cancel.
create or replace function messaging.cancel_erasure()
returns boolean language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me uuid := messaging.app_user();
begin
    if me is null then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    update messaging.erasure_requests set cancelled_at = now()
     where user_id = me and cancelled_at is null and completed_at is null;
    return found;
end $$;

-- A lock per patient, held while their messages are deleted: opening a conversation waits for
-- it (conversations_wait_for_erasure), so nothing the patient opens at that moment survives.
create or replace function messaging.erasure_lock(person uuid)
returns bigint language sql immutable
as $$ select hashtextextended('messaging.erasure:' || person::text, 0) $$;

create or replace function messaging.conversations_wait_for_erasure()
returns trigger language plpgsql
as $$
begin
    perform pg_advisory_xact_lock_shared(messaging.erasure_lock(new.patient_user_id));
    return new;
end $$;

drop trigger if exists conversations_wait_for_erasure on messaging.conversations;
create trigger conversations_wait_for_erasure
    before insert on messaging.conversations
    for each row execute function messaging.conversations_wait_for_erasure();

-- Deletion requests that are due and either have failed at least once or are still open a
-- day after they fell due: the API's sweep reports them, since a patient's deletion right
-- must not fail quietly. The second half also counts one whose failure left no trace (the
-- whole try cancelled, say), so the count can't read 0 while deletions pile up. A count only.
create or replace function messaging.erasures_failing()
returns integer language sql stable security definer set search_path = messaging, pg_temp
as $$
    select count(*)::int from messaging.erasure_requests
     where cancelled_at is null and completed_at is null and due_at <= now()
       and (failed_tries > 0 or due_at < now() - interval '1 day');
$$;

-- The deletion requests due now, oldest first. The API's sweep carries out each with
-- erase_one() in a transaction of its own, so one large or failing deletion never takes the
-- others down with it.
create or replace function messaging.erasures_due()
returns setof bigint language sql stable security definer set search_path = messaging, pg_temp
as $$
    select id from messaging.erasure_requests
     where cancelled_at is null and completed_at is null and due_at <= now()
     order by due_at, id;
$$;

-- Carries out one deletion request, if it is still open and due. Only what that person
-- asked for: their summaries, their conversations (and with them every message, team note,
-- taken-back text, care team, history, read marker and alert), their alert e-mail. Their
-- consent is withdrawn too, so writing again asks them to agree again. Returns true when it
-- was carried out; false when there is nothing to do (done, cancelled, not yet due, or being
-- carried out by another sweep right now). A failure is recorded on the request; a try
-- cancelled outright (too slow) can't record anything here, so the API records it with
-- erasure_failed().
create or replace function messaging.erase_one(p_id bigint)
returns boolean language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    r    messaging.erasure_requests%rowtype;
    last messaging.consents%rowtype;
begin
    select * into r from messaging.erasure_requests
     where id = p_id and cancelled_at is null and completed_at is null and due_at <= now()
       for update skip locked;
    if not found then
        return false;
    end if;
    begin
        perform pg_advisory_xact_lock(messaging.erasure_lock(r.user_id));
        -- Their summaries first (with their entries and checks): an entry that only cites a
        -- message would refuse to lose that message. Then their conversations, and with them
        -- everything in them, and any summary started meanwhile (it belongs to its conversation).
        delete from messaging.patient_summaries where patient_user_id = r.user_id;
        delete from messaging.conversations where patient_user_id = r.user_id;
        delete from messaging.alert_contacts where owner_kind = 'patient' and owner_id = r.user_id;
        select * into last from messaging.consents where user_id = r.user_id order by id desc limit 1;
        if last.kind = 'given' then
            insert into messaging.consents (user_id, kind, notice_version) values (r.user_id, 'withdrawn', last.notice_version);
        end if;
        update messaging.erasure_requests set completed_at = now() where id = r.id;
        return true;
    exception when others then
        -- Recorded on the request (the work above is undone), so a deletion that keeps failing
        -- is seen: erasures_failing() counts it, and the API's sweep says so. The warning names
        -- the request and the error code only.
        update messaging.erasure_requests set failed_tries = failed_tries + 1, last_error = sqlstate where id = r.id;
        raise warning 'messaging: deletion request % not carried out (SQLSTATE %); tried again at the next sweep', r.id, sqlstate;
        return false;
    end;
end $$;

-- A try at a deletion that ended without erase_one() being able to say so (cancelled for
-- taking too long, the connection lost): the API records it here, in a transaction of its
-- own, so it is counted and retried like any other failure. Only on a request that is open
-- and due; the code is a SQLSTATE (anything else is kept as XX000), never anything from the data.
create or replace function messaging.erasure_failed(p_id bigint, p_code text)
returns void language sql security definer set search_path = messaging, pg_temp
as $$
    update messaging.erasure_requests
       set failed_tries = failed_tries + 1,
           last_error = case when p_code ~ '^[0-9A-Z]{5}$' then p_code else 'XX000' end
     where id = p_id and cancelled_at is null and completed_at is null and due_at <= now();
$$;

-- Every request that is due, one after the other in this one call; returns how many were
-- carried out. For a person at the console or a test: the API's sweep calls erase_one() per
-- request instead, each in its own transaction with its own time limit.
create or replace function messaging.erase_due()
returns integer language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    req bigint;
    n   integer := 0;
begin
    for req in select messaging.erasures_due() loop
        if messaging.erase_one(req) then
            n := n + 1;
        end if;
    end loop;
    return n;
end $$;

-- ---------------------------------------------------------------- alerts

-- May keep a listing's alert contacts and see its alerts: its team, or the doctor whose
-- listing it is (a doctor link 'clinic:doctor' names their own listing second).
create or replace function messaging.manages_alerts(listing uuid)
returns boolean language sql stable
as $$
    select messaging.is_team(listing)
        or exists (select 1 from unnest(messaging.app_doctor_links()) l where split_part(l, ':', 2) = listing::text);
$$;

-- A patient's account e-mail, for "the clinic answered you". One row per patient, kept current.
drop function if exists messaging.remember_patient_email(text);
create or replace function messaging.remember_patient_email(p_email text, p_only_update boolean default false)
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me uuid := messaging.app_user();
begin
    if me is null or p_email is null or char_length(p_email) not between 3 and 254 then
        return;
    end if;
    -- p_only_update: on any visit, follow a changed account e-mail, so "a clinic answered" never
    -- goes to an address the person no longer uses; it adds nothing for someone who never wrote.
    if p_only_update then
        update messaging.alert_contacts set value = p_email
         where owner_kind = 'patient' and owner_id = me and value <> p_email;
        return;
    end if;
    insert into messaging.alert_contacts (owner_kind, owner_id, channel, value, added_by)
    values ('patient', me, 'email', p_email, me)
    on conflict (owner_id) where owner_kind = 'patient' do update set value = excluded.value;
end $$;

-- A patient's own messages taken back, with their words (kept for the clinic's record, which
-- the clinic can't read): for the patient's copy of their data only.
create or replace function messaging.my_taken_back_texts()
returns table (message_id uuid, body text) language sql stable security definer set search_path = messaging, pg_temp
as $$
    select t.message_id, t.body from messaging.taken_back_messages t
      join messaging.messages m on m.id = t.message_id
     where m.sender_user_id = messaging.app_user() and m.sender_side = 'patient';
$$;

-- Alerts are forgotten after 30 days, whatever became of them: each holds a copy of a patient's
-- e-mail or a clinic's phone. The ceilings and once-only rules look back an hour at most; the
-- "already waiting" rule then treats a conversation left unread that long as new, so the next
-- message alerts again. Run by the hourly sweep; returns how many.
create or replace function messaging.forget_old_alerts()
returns integer language sql security definer set search_path = messaging, pg_temp
as $$
    with gone as (
        delete from messaging.alerts where created_at < now() - interval '30 days'
        returning 1)
    select count(*)::int from gone;
$$;

-- Record that someone should be told something is waiting. Called by the API right after
-- the thing happened, as the person who did it; it checks that they did:
--   patient_wrote  the patient wrote        -> p_recipient: the listing (its front desk) or
--                                              a doctor on the care team they mentioned
--   clinic_wrote   the clinic side answered -> the patient
--   mentioned      the clinic side asked for a colleague -> p_recipient, the same choices
--   connected      a doctor was added       -> p_recipient, that doctor
-- Nothing is recorded while an earlier alert for the same conversation and recipient has
-- not been cleared ("waiting"). Where it goes, in order: the recipient's own alert contacts;
-- else the phone and e-mail on their public listing (p_listing, which the API reads from
-- Supabase: 'needs_listing' asks it to call again with them); else, for a doctor with
-- neither, the clinic's alert contacts, then the clinic's public listing (p_clinic).
-- With p_team (an e-mail address: the API's MESSAGING_ALERTS_TO=team), everything meant for the
-- clinic side goes there instead, as one alert however many contacts the clinic keeps, and also
-- when it keeps none. An alert to the patient is never affected.
-- Returns {status, listingId, clinicId, alerts}: queued, waiting, needs_listing, nowhere, nothing_new
-- or capped (60 alerts in the last hour to that recipient already, each counted once however
-- many contacts it went to).
-- `alerts` are the rows just recorded, as [{id, channel, to, reason, threadId}], for the
-- API to send; they go no further than the API (never to the person who triggered them).
-- Two ceilings an hour on one phone number or inbox, however it is written (destination_key()).
-- Contacts are typed in by clinics and not confirmed, so these keep MedSociety's sender from
-- being pointed at someone and used to flood them, without letting one clinic silence another:
--   - each clinic's conversations send it at most 90 (urgent alerts don't count, and always
--     pass this one), so a clinic that types in another's number uses up only its own budget;
--   - all clinics together send it at most 300, and urgent alerts up to 360, so the last 60
--     are kept for urgent ones: filling them takes more than ordinary alerts can send.
-- Until contacts are confirmed (docs/open-questions.md, M29), 300 is the most anyone can be
-- sent through us in an hour, and a clinic can still be silenced by someone spending that
-- whole budget on it; the per-clinic 90 means that takes several listings.
-- Volatile, and takes turns per number until the transaction ends (queue_alert takes them all
-- first, in order), so alerts queued at the same moment count each other.
drop function if exists messaging.destination_has_room(text);
drop function if exists messaging.destination_has_room(uuid, text, text);
create or replace function messaging.destination_lock(k text)
returns bigint language sql immutable set search_path = messaging, pg_temp
as $$ select hashtextextended('messaging.destination:' || coalesce(k, ''), 0) $$;

create or replace function messaging.destination_has_room(p_provider uuid, p_channel text, p_value text, p_urgent boolean)
returns boolean language plpgsql volatile security definer set search_path = messaging, pg_temp
as $$
declare
    k text := messaging.destination_key(p_channel, p_value);
begin
    perform pg_advisory_xact_lock(messaging.destination_lock(k));
    if not p_urgent and (select count(*) from messaging.alerts a
             where a.provider_id = p_provider and a.destination_key = k and a.created_at > now() - interval '1 hour') >= 90 then
        return false;
    end if;
    return (select count(*) from messaging.alerts a
             where a.destination_key = k and a.created_at > now() - interval '1 hour') < case when p_urgent then 360 else 300 end;
end $$;

drop function if exists messaging.queue_alert(uuid, text, jsonb, jsonb, uuid);
create or replace function messaging.queue_alert(p_conv uuid, p_reason text, p_listing jsonb default null, p_clinic jsonb default null, p_recipient uuid default null, p_team text default null)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me     uuid := messaging.app_user();
    conv   messaging.conversations%rowtype;
    kind   text := 'listing';
    rid    uuid;
    n      int;
    m      int;
    lk     bigint;
    limited boolean := false;
begin
    -- The row lock puts two alerts for the same conversation one after the other, so two
    -- messages sent at the same moment can't both find "nobody told yet".
    select * into conv from messaging.conversations where id = p_conv for update;
    rid := coalesce(p_recipient, conv.provider_id);
    if not found or me is null or not (case p_reason
            -- Each tells of something this person has just written (as "urgent" of a flag they just
            -- set), so the alert, and the contacts it returns for sending, follow a real message.
            when 'patient_wrote' then conv.patient_user_id = me and messaging.valid_mentions(p_conv, array[rid])
                                      and exists (select 1 from messaging.messages m
                                                   where m.conversation_id = p_conv and m.sender_user_id = me and m.sender_side = 'patient'
                                                     and m.created_at > now() - interval '1 minute'
                                                     and (rid = conv.provider_id or rid = any (m.mentions)))
            when 'clinic_wrote'  then conv.patient_user_id <> me and messaging.answers_thread(p_conv)
                                      and exists (select 1 from messaging.messages m
                                                   where m.conversation_id = p_conv and m.sender_user_id = me and m.sender_side = 'clinic'
                                                     and not m.team_only and m.created_at > now() - interval '1 minute')
            when 'mentioned'     then conv.patient_user_id <> me and messaging.answers_thread(p_conv)
                                      and messaging.valid_mentions(p_conv, array[rid])
                                      and exists (select 1 from messaging.messages m
                                                   where m.conversation_id = p_conv and m.sender_user_id = me and m.sender_side = 'clinic'
                                                     and m.created_at > now() - interval '1 minute' and rid = any (m.mentions))
            when 'urgent'        then conv.patient_user_id <> me and messaging.answers_thread(p_conv)
                                      and exists (select 1 from messaging.conversation_events e
                                                   where e.conversation_id = p_conv and e.kind = 'flagged'
                                                     and e.actor_user_id = me and e.at > now() - interval '1 minute')
            when 'connected'     then p_recipient is not null and p_recipient <> conv.provider_id
                                      and messaging.answers_thread(p_conv)
                                      and exists (select 1 from messaging.care_team t
                                                   where t.conversation_id = p_conv and t.practitioner_id = p_recipient and t.removed_at is null)
            else false end) then
        raise exception 'not allowed' using errcode = '42501';
    end if;

    -- "Connected" is news only when this person has just added or re-added the doctor:
    -- adding someone already there changes nothing and tells nobody. Each add is told
    -- once: an event of theirs in the last minute that no "connected" alert has followed yet.
    if p_reason = 'connected' and not exists (
            select 1 from messaging.conversation_events e
             where e.conversation_id = p_conv and e.kind in ('connected', 'reconnected') and e.practitioner_id = p_recipient
               and e.actor_user_id = me and e.at > now() - interval '1 minute'
               and not exists (select 1 from messaging.alerts a
                                where a.conversation_id = p_conv and a.recipient_id = p_recipient
                                  and a.reason = 'connected' and a.created_at >= e.at)) then
        return jsonb_build_object('status', 'nothing_new', 'listingId', rid, 'clinicId', conv.provider_id);
    end if;

    if p_reason = 'clinic_wrote' then
        kind := 'patient';
        rid := conv.patient_user_id;
    elsif p_reason = 'urgent' then
        rid := conv.provider_id;
    end if;

    -- An urgent message is told even when an alert is already waiting: that is its point. But
    -- once per conversation in 10 minutes, so marking and clearing again can't flood anyone.
    if p_reason = 'urgent' and exists (select 1 from messaging.alerts a
                where a.conversation_id = p_conv and a.reason = 'urgent' and a.created_at > now() - interval '10 minutes') then
        return jsonb_build_object('status', 'waiting', 'listingId', rid, 'clinicId', conv.provider_id);
    end if;
    -- A ceiling per recipient: no more than 60 alerts an hour, whatever happens. An alert is one
    -- call, however many contacts it went to (its rows share the conversation and the time).
    -- Urgent alerts have a ceiling of their own (30 an hour to one recipient, besides once per
    -- conversation in 10 minutes), so a busy hour of other alerts never stops one, and no one
    -- flagging message after message can flood the clinic's urgent contacts either.
    -- Counted per clinic: a doctor at two clinics can't be silenced at one by the other's alerts.
    if (select count(distinct (a.conversation_id, a.created_at)) from messaging.alerts a
         where a.recipient_kind = kind and a.recipient_id = rid and a.provider_id = conv.provider_id
           and a.created_at > now() - interval '1 hour'
           and (a.reason = 'urgent') = (p_reason = 'urgent'))
       >= (case when p_reason = 'urgent' then 30 else 60 end) then
        return jsonb_build_object('status', 'capped', 'listingId', rid, 'clinicId', conv.provider_id);
    end if;
    -- Already told and not yet read: not told again. Only an alert that went out (or is going out
    -- right now) counts: one that failed, or that a restart left unsent, lets the next one through,
    -- so a single failed send never silences a conversation.
    if p_reason <> 'urgent' and exists (select 1 from messaging.alerts a
                where a.conversation_id = p_conv and a.recipient_kind = kind and a.recipient_id = rid and a.cleared_at is null
                  and a.send_error is null and (a.sent_at is not null or a.created_at > now() - interval '2 minutes')) then
        return jsonb_build_object('status', 'waiting', 'listingId', rid, 'clinicId', conv.provider_id);
    end if;

    -- Each step below records only the places with room under the hourly ceilings per number
    -- or inbox (destination_has_room). `limited` says that one or more were held back, so the
    -- API can say so instead of it going unnoticed. Every number this call might use is taken
    -- in turn first, always in the same order, so two calls at the same moment wait for each
    -- other instead of each holding one number the other needs. (A contact added in the instant
    -- between this and the inserts below is taken there instead, out of order; at worst Postgres
    -- ends one of two such calls as a deadlock, the API logs that alert as not recorded, and the
    -- message itself is kept. Rare enough to leave.)
    for lk in
        select distinct messaging.destination_lock(messaging.destination_key(x.ch, x.v)) from (
            select c.channel as ch, c.value as v from messaging.alert_contacts c where c.owner_kind = kind and c.owner_id = rid
            union all
            select c.channel, c.value from messaging.alert_contacts c
             where kind = 'listing' and c.owner_kind = 'listing' and c.owner_id = conv.provider_id
            union all
            select f->>'channel', f->>'value' from jsonb_array_elements(coalesce(p_listing, '[]'::jsonb)) f
            union all
            select f->>'channel', f->>'value' from jsonb_array_elements(coalesce(p_clinic, '[]'::jsonb)) f
            union all
            select 'email', p_team where kind = 'listing'
        ) x where x.ch in ('phone', 'email') and x.v is not null
        order by 1
    loop
        perform pg_advisory_xact_lock(lk);
    end loop;

    if p_team is not null and kind = 'listing' then
        insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, queued_by)
        select p_conv, conv.provider_id, kind, rid, p_reason, 'email', p_team, 'team', me
         where messaging.destination_has_room(conv.provider_id, 'email', p_team, p_reason = 'urgent');
        get diagnostics n = row_count;
        limited := n = 0;
    else
        -- The recipient's own contacts. Urgent: the ones marked for it, or all when none is marked.
        select count(*) into m from messaging.alert_contacts c where c.owner_kind = kind and c.owner_id = rid
           and (p_reason <> 'urgent' or c.urgent
                or not exists (select 1 from messaging.alert_contacts u where u.owner_kind = kind and u.owner_id = rid and u.urgent));
        insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, queued_by)
        select p_conv, conv.provider_id, kind, rid, p_reason, c.channel, c.value, case when kind = 'patient' then 'account' else 'settings' end, me
          from messaging.alert_contacts c where c.owner_kind = kind and c.owner_id = rid
           and (p_reason <> 'urgent' or c.urgent
                or not exists (select 1 from messaging.alert_contacts u where u.owner_kind = kind and u.owner_id = rid and u.urgent))
           and messaging.destination_has_room(conv.provider_id, c.channel, c.value, p_reason = 'urgent');
        get diagnostics n = row_count;
        limited := n < m;

        -- Each fallback is for a recipient who keeps nothing there, not for one whose contacts the
        -- ceiling held back: a clinic's chosen contacts reaching their ceiling doesn't send its
        -- alerts on to numbers it didn't choose.
        if m = 0 and kind = 'listing' then
            if p_listing is null then
                return jsonb_build_object('status', 'needs_listing', 'listingId', rid, 'clinicId', conv.provider_id);
            end if;
            select count(*) into m from jsonb_array_elements(p_listing) f
             where f->>'channel' in ('phone', 'email') and char_length(f->>'value') between 3 and 254;
            insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, queued_by)
            select p_conv, conv.provider_id, kind, rid, p_reason, f->>'channel', f->>'value', 'listing', me
              from jsonb_array_elements(p_listing) f
             where f->>'channel' in ('phone', 'email') and char_length(f->>'value') between 3 and 254
               and messaging.destination_has_room(conv.provider_id, f->>'channel', f->>'value', p_reason = 'urgent');
            get diagnostics n = row_count;
            limited := limited or n < m;
            -- A doctor with nothing of their own: the clinic hears instead, so the patient isn't left waiting.
            if m = 0 and rid <> conv.provider_id then
                select count(*) into m from messaging.alert_contacts c where c.owner_kind = 'listing' and c.owner_id = conv.provider_id;
                insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, queued_by)
                select p_conv, conv.provider_id, kind, rid, p_reason, c.channel, c.value, 'clinic', me
                  from messaging.alert_contacts c where c.owner_kind = 'listing' and c.owner_id = conv.provider_id
                   and messaging.destination_has_room(conv.provider_id, c.channel, c.value, p_reason = 'urgent');
                get diagnostics n = row_count;
                limited := limited or n < m;
                if m = 0 and p_clinic is not null then
                    select count(*) into m from jsonb_array_elements(p_clinic) f
                     where f->>'channel' in ('phone', 'email') and char_length(f->>'value') between 3 and 254;
                    insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, queued_by)
                    select p_conv, conv.provider_id, kind, rid, p_reason, f->>'channel', f->>'value', 'clinic', me
                      from jsonb_array_elements(p_clinic) f
                     where f->>'channel' in ('phone', 'email') and char_length(f->>'value') between 3 and 254
                       and messaging.destination_has_room(conv.provider_id, f->>'channel', f->>'value', p_reason = 'urgent');
                    get diagnostics n = row_count;
                    limited := limited or n < m;
                end if;
            end if;
        end if;
    end if;
    return jsonb_build_object('status', case when n > 0 then 'queued' else 'nowhere' end, 'listingId', rid, 'clinicId', conv.provider_id,
        'limited', limited,
        'alerts', coalesce((
            select jsonb_agg(jsonb_build_object('id', a.id, 'channel', a.channel, 'to', a.destination, 'reason', a.reason, 'threadId', a.conversation_id))
              from messaging.alerts a
             -- Only the alerts this call recorded (now() is this transaction's time) and not yet sent
             -- or failed, so nothing is sent twice.
             where a.conversation_id = p_conv and a.recipient_kind = kind and a.recipient_id = rid and a.created_at = now()
               and a.sent_at is null and a.send_error is null), '[]'::jsonb));
end $$;

-- The API records what became of an alert it tried to send: sent (p_error null), or why
-- not. Once only: an alert already sent is left alone. Only by the person whose action
-- queued it, within a few minutes, so nobody else can mark alerts as sent.
create or replace function messaging.alert_sent(p_id uuid, p_error text, p_test boolean)
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    if messaging.app_user() is null then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    update messaging.alerts a
       set sent_at = case when p_error is null then now() end,
           send_error = left(p_error, 60),
           sent_test = coalesce(p_test, false) and p_error is null
     where a.id = p_id and a.sent_at is null and a.created_at > now() - interval '10 minutes'
       and a.queued_by = messaging.app_user();
end $$;

-- ---------------------------------------------------------------- triggers

-- An audit row's time is the database's, and whose information it was comes from the
-- conversation or summary it names when there is one: the API can't write either wrongly.
create or replace function messaging.audit_fill()
returns trigger language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    new.at := now();
    new.patient_user_id := coalesce(messaging.audit_patient(new.conversation_id, new.summary_id), new.patient_user_id);
    return new;
end $$;

-- A list (the inbox, the Patients list) shows each patient's name and a line of their last
-- message or their reason: that is a look at their information, so each conversation shown is
-- recorded under its patient. At most once an hour per person and conversation, so a list that
-- refreshes every few seconds doesn't fill the log; and only conversations the caller can read.
-- The same for an open conversation polled for news: an answer that only repeats what the
-- screen already has (the last seconds, a recent take-back or flag) is recorded at most once in
-- 10 minutes (p_action 'conversation.open'); one with new messages is always recorded by the API.
-- Earlier signatures, gone on a re-run (one took the clinic from the caller).
drop function if exists messaging.audit_list(uuid[], uuid, text);
create or replace function messaging.audit_list(p_conversations uuid[], p_request text, p_action text default 'conversation.list')
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me uuid := messaging.app_user();
    win interval := case p_action when 'conversation.list' then interval '1 hour' when 'conversation.open' then interval '10 minutes' end;
begin
    if me is null or win is null then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    insert into messaging.audit_log (actor_user_id, action, conversation_id, provider_id, request_id)
    select me, p_action, c.id, c.provider_id, p_request
      from messaging.conversations c
     where c.id = any (p_conversations) and messaging.reads_thread(c.id)
       and not exists (select 1 from messaging.audit_log a
                        where a.action = p_action and a.actor_user_id = me and a.conversation_id = c.id
                          and a.at > now() - win);
end $$;

drop trigger if exists audit_log_fill on messaging.audit_log;
create trigger audit_log_fill
    before insert on messaging.audit_log
    for each row execute function messaging.audit_fill();

-- Keep the conversation's timestamps current, and reopen it when the patient writes.
-- A team note changes none of it: the patient sees these times, and the clinic still owes
-- the reply it owed. A doctor who writes to the patient joins the care team (or rejoins
-- it), so the patient knows who speaks to them (ADR 0022). Security definer so the API
-- needs no update grant on conversations or the care team. The row lock puts two messages
-- sent at the same moment one after the other.
create or replace function messaging.touch_conversation()
returns trigger language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    was    text;
    clinic uuid;
begin
    if new.team_only then
        return new;
    end if;
    select status into was from messaging.conversations where id = new.conversation_id for update;
    update messaging.conversations
       set last_patient_message_at = case when new.sender_side = 'patient'
                                          then greatest(last_patient_message_at, new.created_at)
                                          else last_patient_message_at end,
           last_clinic_message_at  = case when new.sender_side = 'clinic'
                                          then greatest(last_clinic_message_at, new.created_at)
                                          else last_clinic_message_at end,
           last_sender_side        = new.sender_side,
           status                  = case when new.sender_side = 'patient' then 'open' else status end,
           close_reason            = case when new.sender_side = 'patient' then null else close_reason end
     where id = new.conversation_id;
    if new.sender_side = 'patient' and was <> 'open' then
        insert into messaging.conversation_events (conversation_id, kind, actor_user_id, at)
        values (new.conversation_id, 'reopened', new.sender_user_id, new.created_at);
    end if;
    if new.sender_side = 'clinic' and new.sender_practitioner_id is not null then
        select provider_id into clinic from messaging.conversations where id = new.conversation_id;
        if new.sender_practitioner_id <> clinic then
            insert into messaging.care_team (conversation_id, practitioner_id, added_by)
            values (new.conversation_id, new.sender_practitioner_id, new.sender_user_id)
            on conflict (conversation_id, practitioner_id) do nothing;
            if found then
                insert into messaging.conversation_events (conversation_id, kind, practitioner_id, actor_user_id, at)
                values (new.conversation_id, 'connected', new.sender_practitioner_id, new.sender_user_id, new.created_at);
            else
                update messaging.care_team
                   set removed_at = null, removed_by = null, added_by = new.sender_user_id, added_at = new.created_at
                 where conversation_id = new.conversation_id and practitioner_id = new.sender_practitioner_id
                   and removed_at is not null;
                if found then
                    insert into messaging.conversation_events (conversation_id, kind, practitioner_id, actor_user_id, at)
                    values (new.conversation_id, 'reconnected', new.sender_practitioner_id, new.sender_user_id, new.created_at);
                end if;
            end if;
        end if;
    end if;
    return new;
end $$;

drop trigger if exists messages_touch_conversation on messaging.messages;
create trigger messages_touch_conversation
    after insert on messaging.messages
    for each row execute function messaging.touch_conversation();

-- Opening a conversation (a read marker) clears the alerts that asked this person to open
-- it: the patient's own when the patient reads; on the clinic side, those for listings this
-- person keeps (the front desk's for the team, a doctor's for that doctor), and those that
-- came to the clinic because a doctor had no contacts of their own, when the team reads.
create or replace function messaging.clear_alerts_on_read()
returns trigger language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    update messaging.alerts a
       set cleared_at = now()
      from messaging.conversations c
     where c.id = new.conversation_id and a.conversation_id = c.id and a.cleared_at is null
       and case when c.patient_user_id = new.user_id then a.recipient_kind = 'patient'
                else a.recipient_kind = 'listing'
                     and (messaging.manages_alerts(a.recipient_id) or (a.source = 'clinic' and messaging.is_team(a.provider_id)))
           end;
    return new;
end $$;

drop trigger if exists read_markers_clear_alerts on messaging.read_markers;
create trigger read_markers_clear_alerts
    after insert or update on messaging.read_markers
    for each row execute function messaging.clear_alerts_on_read();

revoke all on function
    messaging.touch_conversation(), messaging.clear_alerts_on_read(), messaging.audit_fill(), messaging.manages_alerts(uuid),
    messaging.remember_patient_email(text, boolean), messaging.my_taken_back_texts(), messaging.forget_old_alerts(), messaging.queue_alert(uuid, text, jsonb, jsonb, uuid, text),
    messaging.alert_sent(uuid, text, boolean), messaging.audit_patient(uuid, uuid),
    messaging.reads_thread(uuid), messaging.answers_thread(uuid),
    messaging.sees_message(uuid, boolean), messaging.writes_as(uuid, uuid),
    messaging.valid_mentions(uuid, uuid[]), messaging.listing_had_other_doctors(uuid),
    messaging.may_replace(uuid, uuid, text), messaging.may_end(uuid), messaging.may_cite(uuid, uuid),
    messaging.add_doctor(uuid, uuid), messaging.remove_doctor(uuid, uuid),
    messaging.set_conversation_status(uuid, text, text), messaging.take_back_message(uuid),
    messaging.flag_message(uuid, boolean), messaging.set_contact_urgent(uuid, boolean), messaging.mark_asks_done(uuid, uuid),
    messaging.close_quiet_conversations(),
    messaging.request_erasure(), messaging.cancel_erasure(), messaging.erase_due(), messaging.erasures_due(), messaging.erase_one(bigint), messaging.erasure_failed(bigint, text), messaging.erasure_delay(),
    messaging.erasure_lock(uuid), messaging.conversations_wait_for_erasure(), messaging.erasures_failing(), messaging.destination_has_room(uuid, text, text, boolean), messaging.destination_key(text, text), messaging.destination_lock(text), messaging.summary_entries_hold_cited(), messaging.audit_list(uuid[], text, text),
    messaging.current_notice(), messaging.has_consent(),
    messaging.give_consent(text, text), messaging.withdraw_consent()
    from public;

-- ---------------------------------------------------------------- row-level security

-- Not FORCE: the owner (the migration role) runs the trigger and functions above and
-- the local seed. The API role is never the owner, so these policies always bind it.
alter table messaging.conversations         enable row level security;
alter table messaging.care_team             enable row level security;
alter table messaging.conversation_events   enable row level security;
alter table messaging.messages              enable row level security;
alter table messaging.taken_back_messages   enable row level security;
alter table messaging.read_markers          enable row level security;
alter table messaging.asks_done             enable row level security;
alter table messaging.patient_summaries     enable row level security;
alter table messaging.summary_entries       enable row level security;
alter table messaging.summary_entry_checks  enable row level security;
alter table messaging.audit_log             enable row level security;
alter table messaging.alert_contacts        enable row level security;
alter table messaging.alerts                enable row level security;
alter table messaging.consents              enable row level security;
alter table messaging.erasure_requests      enable row level security;

-- Your own agreement and withdrawals, nobody else's. Rows are added only by
-- give_consent() and withdraw_consent() (no insert, update or delete right below).
drop policy if exists consents_select on messaging.consents;
create policy consents_select on messaging.consents
    for select to messaging_app
    using (user_id = (select messaging.app_user()));

-- A deletion request: only its own person sees it. Changed only by the functions above.
drop policy if exists erasure_requests_own on messaging.erasure_requests;
create policy erasure_requests_own on messaging.erasure_requests
    for select to messaging_app
    using (user_id = (select messaging.app_user()));

-- A conversation: the patient, the clinic team, and the clinic's doctors.
drop policy if exists conversations_select on messaging.conversations;
create policy conversations_select on messaging.conversations
    for select to messaging_app
    using (
        patient_user_id = (select messaging.app_user())
        or provider_id = any ((select messaging.app_provider_ids())::uuid[])
        or messaging.is_clinic_doctor(provider_id)
    );

-- The patient opens their own conversation, once they have agreed to the privacy notice in force.
drop policy if exists conversations_insert on messaging.conversations;
create policy conversations_insert on messaging.conversations
    for insert to messaging_app
    with check (
        opened_by = (select messaging.app_user())
        and patient_user_id = (select messaging.app_user())
        and status = 'open'
        and (select messaging.has_consent())
        -- Not at a listing where you are on the clinic's side: front desk, a doctor there, or
        -- the doctor whose listing it is (the two sides of one conversation stay two people).
        and not messaging.is_team(provider_id)
        and not messaging.is_clinic_doctor(provider_id)
        and not messaging.is_linked_doctor(provider_id, provider_id)
    );

-- The patient may change only their display name (column grant below).
drop policy if exists conversations_update on messaging.conversations;
create policy conversations_update on messaging.conversations
    for update to messaging_app
    using (patient_user_id = (select messaging.app_user()))
    with check (patient_user_id = (select messaging.app_user()));

-- The care team: whoever sees the conversation. Changed only by add_doctor() and remove_doctor().
drop policy if exists care_team_select on messaging.care_team;
create policy care_team_select on messaging.care_team
    for select to messaging_app
    using (messaging.reads_thread(conversation_id));

-- Events: whoever reads the conversation.
drop policy if exists conversation_events_select on messaging.conversation_events;
create policy conversation_events_select on messaging.conversation_events
    for select to messaging_app
    using (messaging.sees_message(conversation_id, false)
           and exists (select 1 from messaging.conversations c
                        where c.id = conversation_id
                          -- Closing, reopening and flagging are how the clinic keeps its
                          -- conversations: the patient is not shown them.
                          and (c.patient_user_id <> (select messaging.app_user())
                               or kind not in ('closed', 'reopened', 'flagged', 'unflagged', 'ask_done'))));

drop policy if exists messages_select on messaging.messages;
create policy messages_select on messaging.messages
    for select to messaging_app
    using (messaging.sees_message(conversation_id, team_only));

-- You write as yourself, on the side you are actually on, under the name you actually
-- hold (front desk or doctor), mentioning only people in the conversation. A patient
-- writes only while their agreement to the privacy notice in force stands, and never a
-- team note. Nothing is written already taken back.
drop policy if exists messages_insert on messaging.messages;
create policy messages_insert on messaging.messages
    for insert to messaging_app
    with check (
        sender_user_id = (select messaging.app_user())
        and body is not null and taken_back_at is null
        -- Nobody writes a message already flagged urgent: only flag_message() does that, with its alert.
        and flagged_at is null and flagged_by is null
        and messaging.valid_mentions(conversation_id, mentions)
        and (
            (sender_side = 'patient' and (select messaging.has_consent()) and exists (
                select 1 from messaging.conversations c
                where c.id = conversation_id and c.patient_user_id = (select messaging.app_user())))
            or (sender_side = 'clinic' and messaging.writes_as(conversation_id, sender_practitioner_id))
        )
    );

-- Asks marked done: the clinic side of the conversation (the patient never sees asks).
drop policy if exists asks_done_select on messaging.asks_done;
create policy asks_done_select on messaging.asks_done
    for select to messaging_app
    using (exists (select 1 from messaging.messages m join messaging.conversations c on c.id = m.conversation_id
                    where m.id = message_id and c.patient_user_id <> (select messaging.app_user())
                      and messaging.reads_thread(c.id)));

drop policy if exists read_markers_own on messaging.read_markers;
create policy read_markers_own on messaging.read_markers
    for all to messaging_app
    using (user_id = (select messaging.app_user()))
    with check (user_id = (select messaging.app_user()) and messaging.reads_thread(conversation_id));

-- A summary: the patient, the clinic team, and the clinic's doctors.
drop policy if exists patient_summaries_select on messaging.patient_summaries;
create policy patient_summaries_select on messaging.patient_summaries
    for select to messaging_app
    using (
        patient_user_id = (select messaging.app_user())
        or messaging.is_team(provider_id)
        or messaging.is_clinic_doctor(provider_id)
    );

drop policy if exists patient_summaries_insert on messaging.patient_summaries;
create policy patient_summaries_insert on messaging.patient_summaries
    for insert to messaging_app
    with check (
        (messaging.is_team(provider_id) or messaging.is_clinic_doctor(provider_id))
        -- Never your own summary: someone at the clinic who is also its patient is only the patient there.
        and patient_user_id <> (select messaging.app_user())
        -- Only for someone who has written to this clinic: no summary about a stranger.
        and exists (select 1 from messaging.conversations c
                     where c.provider_id = patient_summaries.provider_id and c.patient_user_id = patient_summaries.patient_user_id)
    );

-- Entries: anyone who sees the summary, except assessments, which the front desk does not see.
drop policy if exists summary_entries_select on messaging.summary_entries;
create policy summary_entries_select on messaging.summary_entries
    for select to messaging_app
    using (exists (
        select 1 from messaging.patient_summaries s
        where s.id = summary_id
          and (
              section <> 'assessment'
              or s.patient_user_id = (select messaging.app_user())
              -- Other doctors' assessments: only a doctor linked to the clinic (app.doctor_clinics).
              -- On a doctor's own listing (an 'L:L' link) they read only what they wrote: whoever
              -- runs a listing can't reach assessments by turning it back into "one doctor" after
              -- the doctors who wrote them have gone (unlinked, kind set back).
              or s.provider_id = any (messaging.app_doctor_clinics())
              -- Whoever wrote an entry can always read it (a doctor's own assessment).
              or author_user_id = (select messaging.app_user())
          )
    ));

-- Writing an entry: as yourself, in the role you actually hold. Only doctors write
-- assessments (also a table check). A linked message must be one of this patient's
-- messages here that the patient can read too and the writer can read. A correction must
-- replace an entry in the same summary and section (an assessment, only your own).
drop policy if exists summary_entries_insert on messaging.summary_entries;
create policy summary_entries_insert on messaging.summary_entries
    for insert to messaging_app
    with check (
        author_user_id = (select messaging.app_user())
        and exists (
            select 1 from messaging.patient_summaries s
            where s.id = summary_id
              and s.patient_user_id <> (select messaging.app_user())
              and (
                  (author_role = 'front_desk' and messaging.is_team(s.provider_id))
                  or (author_role = 'doctor'     and messaging.is_clinic_doctor(s.provider_id))
              )
        )
        and (replaces_id is null or messaging.may_replace(replaces_id, summary_id, section))
        and (kind <> 'ended' or messaging.may_end(replaces_id))
        and (message_id is null or messaging.may_cite(message_id, summary_id))
    );

-- Checks: visible with the entry; written as yourself by a doctor at the clinic.
drop policy if exists summary_entry_checks_select on messaging.summary_entry_checks;
create policy summary_entry_checks_select on messaging.summary_entry_checks
    for select to messaging_app
    using (exists (select 1 from messaging.summary_entries e where e.id = entry_id));

drop policy if exists summary_entry_checks_insert on messaging.summary_entry_checks;
create policy summary_entry_checks_insert on messaging.summary_entry_checks
    for insert to messaging_app
    with check (
        doctor_user_id = (select messaging.app_user())
        and exists (
            select 1 from messaging.summary_entries e
            join messaging.patient_summaries s on s.id = e.summary_id
            where e.id = entry_id and messaging.is_clinic_doctor(s.provider_id)
              and s.patient_user_id <> (select messaging.app_user())
        )
    );

-- Alert contacts: a listing's are kept by its team, or by the doctor whose listing it is;
-- a patient sees only their own e-mail (written by remember_patient_email()).
drop policy if exists alert_contacts_select on messaging.alert_contacts;
create policy alert_contacts_select on messaging.alert_contacts
    for select to messaging_app
    using ((owner_kind = 'listing' and messaging.manages_alerts(owner_id))
           or (owner_kind = 'patient' and owner_id = (select messaging.app_user())));

drop policy if exists alert_contacts_insert on messaging.alert_contacts;
create policy alert_contacts_insert on messaging.alert_contacts
    for insert to messaging_app
    with check (owner_kind = 'listing' and messaging.manages_alerts(owner_id) and added_by = (select messaging.app_user()));

drop policy if exists alert_contacts_delete on messaging.alert_contacts;
create policy alert_contacts_delete on messaging.alert_contacts
    for delete to messaging_app
    using (owner_kind = 'listing' and messaging.manages_alerts(owner_id));

-- The alert log: whoever keeps the recipient listing's contacts, for alerts from their own
-- clinic's conversations (a clinic managing a doctor's listing doesn't see the doctor's alerts
-- from other clinics); the doctor, for every alert to their own listing; the clinic team for an
-- alert that came to it because a doctor had no contact of their own; a patient their own.
drop policy if exists alerts_select on messaging.alerts;
create policy alerts_select on messaging.alerts
    for select to messaging_app
    using ((recipient_kind = 'listing'
            and ((messaging.manages_alerts(recipient_id) and messaging.is_team(provider_id))
                 -- A doctor sees the alerts for their own listing from each clinic they still work
                 -- at (and from their own listing): one who left a clinic sees none of its alerts.
                 or (provider_id::text || ':' || recipient_id::text) = any (messaging.app_doctor_links())
                 or (source = 'clinic' and messaging.is_team(provider_id)))
            -- Someone at the clinic who is its patient sees no clinic alert about their own conversation.
            and not exists (select 1 from messaging.conversations c
                             where c.id = alerts.conversation_id and c.patient_user_id = (select messaging.app_user())))
           or (recipient_kind = 'patient' and recipient_id = (select messaging.app_user())));

drop policy if exists audit_log_insert on messaging.audit_log;
create policy audit_log_insert on messaging.audit_log
    for insert to messaging_app
    with check (actor_user_id = (select messaging.app_user()));

-- ---------------------------------------------------------------- grants

revoke all on all tables in schema messaging from public;
grant usage on schema messaging to messaging_app;
-- Inserts name only the columns a request may set: times, status, counters, flags and the
-- like are the database's own (defaults, triggers and functions). A new row's id may be given
-- (it must be new, so it gains nothing; the tests use fixed ids). Revoked first, so re-running
-- the migration on an older database doesn't leave a table-wide grant behind.
revoke insert, update on messaging.conversations, messaging.messages, messaging.read_markers, messaging.patient_summaries,
    messaging.summary_entries, messaging.summary_entry_checks, messaging.audit_log, messaging.alert_contacts from messaging_app;
grant select on messaging.conversations to messaging_app;
grant insert (id, provider_id, patient_user_id, patient_display_name, opened_by) on messaging.conversations to messaging_app;
grant update (patient_display_name) on messaging.conversations to messaging_app;
grant select on messaging.care_team to messaging_app;
grant select on messaging.conversation_events to messaging_app;
grant select on messaging.messages to messaging_app;
grant insert (id, conversation_id, sender_user_id, sender_side, body, about_practitioner_id, client_id, sender_name,
              sender_practitioner_id, team_only, mentions) on messaging.messages to messaging_app;
-- messaging.taken_back_messages: no grant at all.
grant select on messaging.read_markers to messaging_app;
grant insert (conversation_id, user_id, last_read_at), update (last_read_at) on messaging.read_markers to messaging_app;
grant select on messaging.asks_done to messaging_app;
grant select on messaging.patient_summaries to messaging_app;
grant insert (id, provider_id, patient_user_id) on messaging.patient_summaries to messaging_app;
grant select on messaging.summary_entries to messaging_app;
grant insert (id, summary_id, section, kind, body, message_id, onset, onset_month_only, ended_on, author_user_id, author_role, replaces_id)
    on messaging.summary_entries to messaging_app;
grant select on messaging.summary_entry_checks to messaging_app;
grant insert (entry_id, doctor_user_id) on messaging.summary_entry_checks to messaging_app;
grant insert (actor_user_id, action, conversation_id, message_id, summary_id, provider_id, request_id, patient_user_id, detail)
    on messaging.audit_log to messaging_app;
grant select, delete on messaging.alert_contacts to messaging_app;
grant insert (owner_kind, owner_id, channel, value, label, added_by) on messaging.alert_contacts to messaging_app;
grant select on messaging.alerts to messaging_app;
grant select on messaging.privacy_notices to messaging_app;
grant select on messaging.consents to messaging_app;
grant select on messaging.erasure_requests to messaging_app;
grant execute on function
    messaging.app_user(), messaging.app_provider_ids(), messaging.app_doctor_links(), messaging.app_doctor_clinics(),
    messaging.is_team(uuid), messaging.is_linked_doctor(uuid, uuid), messaging.is_clinic_doctor(uuid),
    messaging.reads_thread(uuid), messaging.answers_thread(uuid),
    messaging.sees_message(uuid, boolean), messaging.writes_as(uuid, uuid),
    messaging.valid_mentions(uuid, uuid[]), messaging.listing_had_other_doctors(uuid),
    messaging.may_replace(uuid, uuid, text), messaging.may_end(uuid), messaging.may_cite(uuid, uuid),
    messaging.add_doctor(uuid, uuid), messaging.remove_doctor(uuid, uuid),
    messaging.set_conversation_status(uuid, text, text), messaging.take_back_message(uuid),
    messaging.flag_message(uuid, boolean), messaging.set_contact_urgent(uuid, boolean), messaging.mark_asks_done(uuid, uuid),
    messaging.close_quiet_conversations(),
    messaging.request_erasure(), messaging.cancel_erasure(), messaging.erase_due(), messaging.erasures_due(), messaging.erase_one(bigint), messaging.erasure_failed(bigint, text), messaging.erasure_delay(),
    messaging.erasure_lock(uuid), messaging.conversations_wait_for_erasure(), messaging.erasures_failing(), messaging.destination_has_room(uuid, text, text, boolean), messaging.destination_key(text, text), messaging.destination_lock(text), messaging.summary_entries_hold_cited(), messaging.audit_list(uuid[], text, text),
    messaging.manages_alerts(uuid), messaging.remember_patient_email(text, boolean), messaging.my_taken_back_texts(), messaging.forget_old_alerts(),
    messaging.queue_alert(uuid, text, jsonb, jsonb, uuid, text), messaging.alert_sent(uuid, text, boolean),
    messaging.current_notice(), messaging.has_consent(),
    messaging.give_consent(text, text), messaging.withdraw_consent()
    to messaging_app;
