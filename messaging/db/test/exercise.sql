-- Access rules, run as the API role against the invented seed. Each check prints
-- "label | t"; run.sh fails on any "| f" and on any refusal that did not happen.
-- The people and IDs are listed at the top of seed.sql. One conversation per patient and
-- listing, the care team inside it (ADR 0020); every doctor at a clinic reads and answers
-- every patient there (ADR 0022).
\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
\pset fieldsep ' | '

-- "This person has just written here" (mentioning these listings), for tests that queue an
-- alert: queue_alert() tells only of a message its caller just wrote. Written as the owner,
-- so the test's own rules don't stand in the way; the writer is whoever the test is acting as.
create function pg_temp.wrote(conv uuid, mentioned uuid[] default '{}') returns void
language sql security definer as $$
    insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, mentions)
    select c.id, current_setting('app.user_id')::uuid,
           case when c.patient_user_id = current_setting('app.user_id')::uuid then 'patient' else 'clinic' end,
           'written for an alert test', mentioned
      from messaging.conversations c where c.id = conv;
$$;
grant execute on function pg_temp.wrote(uuid, uuid[]) to messaging_app;

set role messaging_app;

-- Expect a permission, row-level security, check or uniqueness refusal; anything else stops the run.
create or replace function pg_temp.refused(label text, stmt text) returns void language plpgsql as $$
begin
    execute stmt;
    raise exception 'NOT REFUSED: %', label;
exception
    when insufficient_privilege or check_violation or unique_violation then raise notice 'ok %', label;
    when others then
        if sqlerrm like '%row-level security%' then raise notice 'ok %', label;
        else raise; end if;
end $$;

-- Expect a refusal with one named SQLSTATE (for example 22023, "too late").
create or replace function pg_temp.refused_with(label text, stmt text, state text) returns void language plpgsql as $$
begin
    execute stmt;
    raise exception 'NOT REFUSED: %', label;
exception
    when others then
        if sqlstate = state then raise notice 'ok %', label;
        else raise; end if;
end $$;

-- The request context the API sets, for the rest of the transaction. app.doctor_clinics is
-- worked out from the links, as the API does (messaging/api/src/db.ts doctorClinics()).
create or replace function pg_temp.act_as(who text, providers text default '', links text default '')
returns void language sql as $$
    select set_config('app.user_id', who, true),
           set_config('app.provider_ids', providers, true),
           set_config('app.doctor_links', links, true),
           set_config('app.doctor_clinics', coalesce((
               select '{' || string_agg(distinct split_part(l, ':', 1), ',') || '}'
                 from unnest(nullif(links, '')::text[]) l
                where split_part(l, ':', 1) <> split_part(l, ':', 2)), ''), true);
$$;

-- The seed's alert contacts have random IDs: look them up once, as the owner, for the sections below.
reset role;
select id as c_phone from messaging.alert_contacts where owner_kind = 'listing' and owner_id = 'c1000000-0000-4000-8000-000000000001' and channel = 'phone' \gset
select id as c_mail  from messaging.alert_contacts where owner_kind = 'listing' and owner_id = 'c1000000-0000-4000-8000-000000000001' and channel = 'email' \gset
select id as c_ana   from messaging.alert_contacts where owner_kind = 'patient' and owner_id = 'b1000000-0000-4000-8000-000000000001' \gset
set role messaging_app;

-- ============================================================ nobody signed in
begin;
select 'anonymous sees no conversations', count(*) = 0 from messaging.conversations;
select 'anonymous sees no messages', count(*) = 0 from messaging.messages;
select 'anonymous sees no care teams', count(*) = 0 from messaging.care_team;
select 'anonymous sees no summaries', count(*) = 0 from messaging.patient_summaries;
select 'anonymous sees no conversation events', count(*) = 0 from messaging.conversation_events;
select 'anonymous sees no read markers', count(*) = 0 from messaging.read_markers;
select 'anonymous sees no alerts or alert contacts', (select count(*) from messaging.alerts) + (select count(*) from messaging.alert_contacts) = 0;
select 'anonymous sees no consents', count(*) = 0 from messaging.consents;
select pg_temp.refused('anonymous cannot add a doctor', $q$select messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002')$q$);
select pg_temp.refused('anonymous cannot remove a doctor', $q$select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused_with('anonymous cannot close a conversation', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'closed', 'finished')$q$, '42501');
select pg_temp.refused_with('anonymous cannot reopen one', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'open')$q$, '42501');
select pg_temp.refused_with('anonymous is refused before any status is looked at', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'archived')$q$, '42501');
select pg_temp.refused_with('anonymous cannot flag a message', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000005', true)$q$, '42501');
select pg_temp.refused_with('anonymous cannot clear a flag', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000005', false)$q$, '42501');
select pg_temp.refused_with('anonymous cannot mark a contact as urgent', format($f$select messaging.set_contact_urgent(%L, true)$f$, :'c_phone'), '42501');
select pg_temp.refused_with('anonymous cannot raise an urgent alert', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')$q$, '42501');
select 'anonymous sees no flag on any message', count(*) = 0 from messaging.messages where flagged_at is not null;
select pg_temp.refused('anonymous cannot take a message back', $q$select messaging.take_back_message('9e000000-0000-4000-8000-000000000004')$q$);
select pg_temp.refused('anonymous cannot queue an alert', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote')$q$);
select pg_temp.refused('anonymous cannot mark an alert sent', $q$select messaging.alert_sent('a0000000-0000-4000-8000-000000000001', null, false)$q$);
select pg_temp.refused('anonymous cannot write a message',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'x')$q$);
select pg_temp.refused('anonymous cannot open a conversation',
    $q$insert into messaging.conversations (provider_id, patient_user_id, patient_display_name, opened_by)
       values ('c1000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000001', 'x', 'b1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('anonymous cannot write to the audit log',
    $q$insert into messaging.audit_log (actor_user_id, action) values ('b1000000-0000-4000-8000-000000000001', 'conversation.list')$q$);
rollback;

-- ============================================================ patient Ana
begin;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'Ana sees her 2 conversations (Juárez, Tijuana)', count(*) = 2 from messaging.conversations;
select 'Ana does not see Luis''s conversations',
       count(*) = 0 from messaging.conversations where patient_user_id = 'b1000000-0000-4000-8000-000000000002';
select 'Ana reads 7 messages: all of hers but the team note', count(*) = 7 from messaging.messages;
select 'Ana never sees the team note', count(*) = 0 from messaging.messages where id = '9e000000-0000-4000-8000-000000000010';
select 'Ana sees no team note at all', count(*) = 0 from messaging.messages where team_only;
select 'Ana sees who wrote: Front desk twice, Dr. López once',
       count(*) filter (where sender_side = 'clinic' and sender_practitioner_id is null) = 2
       and count(*) filter (where sender_practitioner_id = 'd1000000-0000-4000-8000-000000000001') = 1
  from messaging.messages;
select 'Ana sees her care team: Dr. López', count(*) = 1 and bool_and(practitioner_id = 'd1000000-0000-4000-8000-000000000001' and removed_at is null) from messaging.care_team;
select 'Ana sees her whole summary, assessment included (6)', count(*) = 6 from messaging.summary_entries;
select 'Ana sees that Dr. López checked her allergy', count(*) = 1 from messaging.summary_entry_checks;
select 'Ana sees Dr. López was added', count(*) = 1 from messaging.conversation_events where kind = 'connected' and practitioner_id = 'd1000000-0000-4000-8000-000000000001';
-- Writing: in the one conversation, to the front desk (no mention) or to a doctor on her care team.
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, mentions)
    values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'Thank you, doctor. (test)', '{d1000000-0000-4000-8000-000000000001}');
select 'Ana writes in her conversation and mentions Dr. López', true;
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, mentions)
    values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'And a question for the front desk. (test)', '{c1000000-0000-4000-8000-000000000001}');
select 'Ana mentions the front desk (the listing itself)', true;
select 'sending moves last_message_at and last_patient_message_at',
       last_message_at > now() - interval '1 minute' and last_patient_message_at > now() - interval '1 minute'
  from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
select 'her message leaves the conversation needing a reply', needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
-- Retries and two messages at once.
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, client_id)
    values ('a0000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000001', 'patient', 'First (test)', '0c000000-0000-4000-8000-000000000001');
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, client_id)
    values ('a0000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000001', 'patient', 'First (test)', '0c000000-0000-4000-8000-000000000001')
    on conflict (sender_user_id, client_id) do nothing;
select 'a retried send is stored once', count(*) = 1 from messaging.messages where client_id = '0c000000-0000-4000-8000-000000000001';
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
    values ('a0000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000001', 'patient', 'Second (test)');
select 'two messages at the same moment keep their order',
       (array_agg(body order by seq))[1:2] = array['First (test)', 'Second (test)']
       and min(created_at) = max(created_at)
  from messaging.messages where conversation_id = 'a0000000-0000-4000-8000-000000000002' and created_at = now();
-- One conversation per patient and listing.
insert into messaging.conversations (provider_id, patient_user_id, patient_display_name, opened_by)
    values ('d1000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-000000000001', 'Ana Prueba', 'b1000000-0000-4000-8000-000000000001');
select 'Ana opens a conversation with a new listing', true;
select 'now she has 3', count(*) = 3 from messaging.conversations;
insert into messaging.conversations (provider_id, patient_user_id, patient_display_name, opened_by)
    values ('c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'Ana Prueba', 'b1000000-0000-4000-8000-000000000001')
    on conflict do nothing;
select 'no second conversation with the same clinic',
       count(*) = 1 from messaging.conversations where provider_id = 'c1000000-0000-4000-8000-000000000001' and patient_user_id = 'b1000000-0000-4000-8000-000000000001';
select pg_temp.refused('a second conversation with the same listing is refused',
    $q$insert into messaging.conversations (provider_id, patient_user_id, patient_display_name, opened_by)
       values ('c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'Ana again', 'b1000000-0000-4000-8000-000000000001')$q$);
update messaging.conversations set patient_display_name = 'Ana P.' where id = 'a0000000-0000-4000-8000-000000000001';
select 'Ana changes her display name', patient_display_name = 'Ana P.' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
select pg_temp.refused('Ana cannot open a conversation for someone else',
    $q$insert into messaging.conversations (provider_id, patient_user_id, patient_display_name, opened_by)
       values ('c1000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000002', 'x', 'b1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('Ana cannot open one in someone else''s name',
    $q$insert into messaging.conversations (provider_id, patient_user_id, patient_display_name, opened_by)
       values ('d1000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000001', 'x', 'b1000000-0000-4000-8000-000000000002')$q$);
-- Who may add, remove, close and reopen.
select pg_temp.refused('Ana cannot add a doctor', $q$select messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002')$q$);
select pg_temp.refused('Ana cannot remove Dr. López', $q$select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused_with('Ana cannot close the conversation', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'closed', 'finished')$q$, '42501');
select pg_temp.refused_with('Ana cannot reopen it', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'open')$q$, '42501');
select pg_temp.refused_with('Ana is refused for who she is, before the status is looked at', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'closed')$q$, '42501');
select pg_temp.refused('Ana cannot change a status column directly',
    $q$update messaging.conversations set status = 'closed', close_reason = 'finished' where id = 'a0000000-0000-4000-8000-000000000001'$q$);
select pg_temp.refused('Ana cannot set a close reason directly',
    $q$update messaging.conversations set close_reason = 'finished' where id = 'a0000000-0000-4000-8000-000000000001'$q$);
select pg_temp.refused_with('Ana cannot flag her own message as urgent', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000005', true)$q$, '42501');
select pg_temp.refused_with('Ana cannot clear a flag', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000005', false)$q$, '42501');
select pg_temp.refused('Ana cannot set a flag straight into the table',
    $q$update messaging.messages set flagged_at = now(), flagged_by = 'b1000000-0000-4000-8000-000000000001' where id = '9e000000-0000-4000-8000-000000000005'$q$);
select pg_temp.refused_with('Ana cannot mark a clinic contact as urgent', format($f$select messaging.set_contact_urgent(%L, true)$f$, :'c_phone'), '42501');
select pg_temp.refused_with('nor her own e-mail', format($f$select messaging.set_contact_urgent(%L, true)$f$, :'c_ana'), '42501');
select pg_temp.refused('Ana cannot set an urgent mark straight into the table', $q$update messaging.alert_contacts set urgent = true$q$);
select pg_temp.refused_with('Ana cannot raise an urgent alert', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')$q$, '42501');
select pg_temp.refused('Ana cannot write an urgent alert herself',
    $q$insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source)
       values ('a0000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000002', 'listing', 'c1000000-0000-4000-8000-000000000002', 'urgent', 'phone', '+12025550000', 'settings')$q$);
select pg_temp.refused('Ana cannot delete a conversation', $q$delete from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001'$q$);
select pg_temp.refused('nobody writes the care team directly',
    $q$insert into messaging.care_team (conversation_id, practitioner_id, added_by) values ('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('nobody changes the care team directly',
    $q$update messaging.care_team set removed_at = now(), removed_by = 'b1000000-0000-4000-8000-000000000001'$q$);
select pg_temp.refused('nobody deletes from the care team', $q$delete from messaging.care_team$q$);
select pg_temp.refused('nobody writes conversation events directly',
    $q$insert into messaging.conversation_events (conversation_id, kind, actor_user_id) values ('a0000000-0000-4000-8000-000000000001', 'closed', 'b1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('nobody writes a flag event directly',
    $q$insert into messaging.conversation_events (conversation_id, kind, actor_user_id, message_id) values ('a0000000-0000-4000-8000-000000000001', 'flagged', 'b1000000-0000-4000-8000-000000000001', '9e000000-0000-4000-8000-000000000005')$q$);
-- What she may write.
select pg_temp.refused('Ana cannot write as the clinic',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'clinic', 'x')$q$);
select pg_temp.refused('Ana cannot write a team note',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, team_only)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'x', true)$q$);
select pg_temp.refused('Ana cannot sign a message as Dr. López',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'x', 'd1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('Ana cannot write under another user id',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000002', 'patient', 'x')$q$);
select pg_temp.refused('Ana cannot write into Luis''s conversation',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
       values ('a0000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-000000000001', 'patient', 'x')$q$);
select pg_temp.refused('Ana cannot mention Dra. Ruiz, who is not on her care team',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, mentions)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'x', '{d1000000-0000-4000-8000-000000000002}')$q$);
select pg_temp.refused('Ana cannot mention someone who is not in the conversation at all',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, mentions)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'x', '{99999999-0000-4000-8000-000000000009}')$q$);
select pg_temp.refused('Ana cannot mention the Tijuana listing in a Juárez conversation',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, mentions)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'x', '{c1000000-0000-4000-8000-000000000002}')$q$);
select pg_temp.refused('a mention list holds no empty value',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, mentions)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'x', array[null]::uuid[])$q$);
select pg_temp.refused('nobody inserts a message with no body',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', null)$q$);
select pg_temp.refused('nobody inserts a message already taken back (no body)',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, taken_back_at)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', null, now())$q$);
select pg_temp.refused('nobody inserts a message already taken back (with a body)',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, taken_back_at)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'x', now())$q$);
select pg_temp.refused('nobody writes an empty message',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', '   ')$q$);
select pg_temp.refused('nobody edits a message', $q$update messaging.messages set body = 'changed'$q$);
select pg_temp.refused('nobody deletes a message', $q$delete from messaging.messages$q$);
-- The summary is the clinic's to write: she reads it and cannot add to it, under any role.
select pg_temp.refused('Ana cannot add to her own summary',
    $q$insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'medication', 'Metformin 500 mg (test)', 'b1000000-0000-4000-8000-000000000001', 'patient')$q$);
select pg_temp.refused('Ana cannot add to her summary as if she were a doctor',
    $q$insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'medication', 'Metformin 500 mg (test)', 'b1000000-0000-4000-8000-000000000001', 'doctor')$q$);
select pg_temp.refused('Ana cannot start a summary at a clinic',
    $q$insert into messaging.patient_summaries (provider_id, patient_user_id) values ('c1000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('Ana cannot write as the front desk',
    $q$insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'symptom', 'x', 'b1000000-0000-4000-8000-000000000001', 'front_desk')$q$);
select pg_temp.refused('Ana cannot write an assessment',
    $q$insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'assessment', 'x', 'b1000000-0000-4000-8000-000000000001', 'patient')$q$);
select pg_temp.refused('Ana cannot correct Dr. López''s assessment',
    $q$insert into messaging.summary_entries (summary_id, section, kind, author_user_id, author_role, replaces_id)
       values ('5a000000-0000-4000-8000-000000000001', 'assessment', 'retraction', 'b1000000-0000-4000-8000-000000000001', 'patient', '5e000000-0000-4000-8000-000000000005')$q$);
select pg_temp.refused('Ana cannot check an entry',
    $q$insert into messaging.summary_entry_checks (entry_id, doctor_user_id) values ('5e000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('nobody edits a summary entry', $q$update messaging.summary_entries set body = 'changed'$q$);
select pg_temp.refused('nobody deletes a summary entry', $q$delete from messaging.summary_entries$q$);
-- The clinic's alerts and contacts are not hers.
select 'Ana sees only her own alert e-mail', count(*) = 1 and bool_and(owner_kind = 'patient') from messaging.alert_contacts;
select 'Ana sees no alerts about the clinic', count(*) = 0 from messaging.alerts;
rollback;

-- ============================================================ patient Luis, and Dra. Soto's own listing
begin;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select 'Luis sees his 2 conversations (Juárez, Dra. Soto)', count(*) = 2 from messaging.conversations;
select 'Luis reads his 2 messages and none of Ana''s', count(*) = 2 from messaging.messages;
select 'Luis sees no care team in his conversations', count(*) = 0 from messaging.care_team;
select 'Luis does not see Ana''s summary', count(*) = 0 from messaging.patient_summaries;
select pg_temp.refused('Luis cannot write into Ana''s conversation',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000002', 'patient', 'x')$q$);
select pg_temp.refused('Luis cannot mention Dr. López in a conversation where he is not on the care team',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, mentions)
       values ('a0000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-000000000002', 'patient', 'x', '{d1000000-0000-4000-8000-000000000001}')$q$);
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, mentions)
    values ('a0000000-0000-4000-8000-000000000005', 'b1000000-0000-4000-8000-000000000002', 'patient', 'Thank you. (test)', '{d1000000-0000-4000-8000-000000000003}');
select 'on a doctor''s own listing Luis can mention the doctor (the listing itself)', true;
rollback;

-- ============================================================ Juárez front desk
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'front desk sees its 2 Juárez conversations (Ana, Luis)', count(*) = 2 from messaging.conversations;
select 'front desk sees nothing from Tijuana',
       count(*) = 0 from messaging.conversations where provider_id = 'c1000000-0000-4000-8000-000000000002';
select 'front desk sees nothing of Dra. Soto''s own listing',
       count(*) = 0 from messaging.conversations where provider_id = 'd1000000-0000-4000-8000-000000000003';
select 'front desk reads all 8 messages, team note included', count(*) = 8 from messaging.messages;
select 'front desk reads the team note', count(*) = 1 from messaging.messages where id = '9e000000-0000-4000-8000-000000000010';
select 'front desk reads what Dr. López wrote', count(*) = 1 from messaging.messages where id = '9e000000-0000-4000-8000-000000000004';
select 'front desk sees the care team', count(*) = 1 from messaging.care_team;
select 'front desk sees who added Dr. López',
       count(*) = 1 from messaging.conversation_events where kind = 'connected' and practitioner_id = 'd1000000-0000-4000-8000-000000000001' and actor_user_id = 'f1000000-0000-4000-8000-000000000001';
select 'front desk sees Ana''s summary without the assessment (5)', count(*) = 5 from messaging.summary_entries;
select 'front desk''s inbox: both Ana and Luis wait for a reply',
       array_agg(id order by id) = array['a0000000-0000-4000-8000-000000000001'::uuid, 'a0000000-0000-4000-8000-000000000003'::uuid]
  from messaging.conversations where needs_response;
-- Answering as the front desk.
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_name)
    values ('a0000000-0000-4000-8000-000000000003', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'Yes, until 13:00. (test)', 'Sofía Demo');
select 'front desk answers, and Luis''s conversation needs no reply', not needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003';
-- A team note changes nothing the patient could see.
select last_message_at as lm0 from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001' \gset
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, team_only, mentions)
    values ('a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'Please book radiology. (test team note)', true, '{d1000000-0000-4000-8000-000000000001}');
select 'front desk writes a team note mentioning Dr. López', true;
select 'a team note does not move the conversation or settle the reply Ana is owed',
       last_message_at = :'lm0' and needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'Ana does not see the front desk''s team note', count(*) = 0 from messaging.messages where body like '%test team note%';
select 'nor any team note', count(*) = 0 from messaging.messages where team_only;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk still sees it', count(*) = 1 from messaging.messages where body like '%test team note%';
-- What the front desk may not write.
select pg_temp.refused('front desk cannot write as Dr. López',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id)
       values ('a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'x', 'd1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('front desk cannot write as the listing''s own doctor (Clínica Juárez is not one)',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id)
       values ('a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'x', 'c1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('front desk cannot write as a doctor not on the care team',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id)
       values ('a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'x', 'd1000000-0000-4000-8000-000000000002')$q$);
select pg_temp.refused('front desk cannot write as the patient',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
       values ('a0000000-0000-4000-8000-000000000003', 'f1000000-0000-4000-8000-000000000001', 'patient', 'x')$q$);
select pg_temp.refused('front desk cannot write under another user id',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
       values ('a0000000-0000-4000-8000-000000000003', 'f1000000-0000-4000-8000-000000000002', 'clinic', 'x')$q$);
select pg_temp.refused('front desk cannot reply at Tijuana',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
       values ('a0000000-0000-4000-8000-000000000002', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'x')$q$);
select pg_temp.refused('front desk cannot mention a doctor who is not on the care team',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, mentions)
       values ('a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'x', '{d1000000-0000-4000-8000-000000000002}')$q$);
select pg_temp.refused('front desk cannot mention the Tijuana listing',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, mentions)
       values ('a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'x', '{c1000000-0000-4000-8000-000000000002}')$q$);
select pg_temp.refused('front desk cannot open a conversation as a patient',
    $q$insert into messaging.conversations (provider_id, patient_user_id, patient_display_name, opened_by)
       values ('c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000003', 'x', 'f1000000-0000-4000-8000-000000000001')$q$);
update messaging.conversations set patient_display_name = 'x' where id = 'a0000000-0000-4000-8000-000000000003';
select 'the clinic cannot rename the patient', patient_display_name = 'Luis Ejemplo' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003';
-- Adding a doctor.
select 'front desk adds Dra. Ruiz to Luis', messaging.add_doctor('a0000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000002') = 'added';
select 'adding her again changes nothing', messaging.add_doctor('a0000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000002') = 'already';
select 'one event, naming the doctor and who added her',
       count(*) = 1 and bool_and(practitioner_id = 'd1000000-0000-4000-8000-000000000002' and actor_user_id = 'f1000000-0000-4000-8000-000000000001' and not by_doctor)
  from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000003' and kind = 'connected';
select 'she is on Luis''s care team', count(*) = 1 and bool_and(added_by = 'f1000000-0000-4000-8000-000000000001' and removed_at is null)
  from messaging.care_team where conversation_id = 'a0000000-0000-4000-8000-000000000003' and practitioner_id = 'd1000000-0000-4000-8000-000000000002';
select 'adding a doctor does not touch whose turn it is', not needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003';
select pg_temp.refused('front desk cannot add the listing itself', $q$select messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('front desk cannot add nobody', $q$select messaging.add_doctor('a0000000-0000-4000-8000-000000000001', null)$q$);
select pg_temp.refused('front desk cannot add a doctor at Tijuana', $q$select messaging.add_doctor('a0000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000002')$q$);
select pg_temp.refused('front desk cannot add to a conversation that does not exist',
    $q$select messaging.add_doctor('a0000000-0000-4000-8000-0000000000ee', 'd1000000-0000-4000-8000-000000000002')$q$);
select pg_temp.refused('front desk cannot remove a doctor who was never on the care team', $q$select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002')$q$);
select pg_temp.refused('front desk cannot remove a doctor at Tijuana', $q$select messaging.remove_doctor('a0000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused_with('front desk cannot close at Tijuana', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000002', 'closed', 'finished')$q$, '42501');
select pg_temp.refused_with('front desk cannot reopen at Tijuana', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000002', 'open')$q$, '42501');
select pg_temp.refused_with('front desk cannot set a status that does not exist', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'deleted')$q$, '22023');
select pg_temp.refused_with('front desk cannot flag a message at Tijuana', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000006', true)$q$, '42501');
-- A doctor added without a link to the clinic sees nothing: the database guarantees that much.
select 'front desk adds Dra. Soto, who has no link to this clinic', messaging.add_doctor('a0000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000003') = 'added';
select pg_temp.act_as('e1000000-0000-4000-8000-000000000003', '{d1000000-0000-4000-8000-000000000003}', '{d1000000-0000-4000-8000-000000000003:d1000000-0000-4000-8000-000000000003}') \g /dev/null
select 'Dra. Soto, without a link, still sees only her own conversation', count(*) = 1 and bool_and(provider_id = 'd1000000-0000-4000-8000-000000000003') from messaging.conversations;
select 'and reads nothing of Luis''s Juárez messages', count(*) = 0 from messaging.messages where conversation_id = 'a0000000-0000-4000-8000-000000000003';
rollback;

-- ============================================================ Dr. López, a doctor at Juárez (on Ana's care team)
-- Every doctor at a clinic reads and answers every patient there (ADR 0022); the care team
-- says who is on a patient.
begin;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'Dr. López sees both Juárez conversations (Ana, Luis), nothing else', count(*) = 2 and bool_and(provider_id = 'c1000000-0000-4000-8000-000000000001') from messaging.conversations;
select 'Dr. López reads all 8 Juárez messages, the team note included', count(*) = 8 from messaging.messages;
select 'he reads what was said before he was added (Ana''s first message)',
       count(*) = 2 from messaging.messages where id in ('9e000000-0000-4000-8000-000000000001', '9e000000-0000-4000-8000-000000000002');
select 'he reads the team note', count(*) = 1 from messaging.messages where id = '9e000000-0000-4000-8000-000000000010';
select 'he reads Luis''s message too, though he is not on Luis''s care team', count(*) = 1 from messaging.messages where conversation_id = 'a0000000-0000-4000-8000-000000000003';
select 'Dr. López sees the care team and the conversations'' events', (select count(*) from messaging.care_team) = 1
       and (select count(*) from messaging.conversation_events) = 1;
select 'Dr. López sees Ana''s whole summary (6)', count(*) = 6 from messaging.summary_entries;
select 'he sees nothing at Tijuana', count(*) = 0 from messaging.messages where conversation_id = 'a0000000-0000-4000-8000-000000000002';
-- Answering under his own name.
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id, sender_name)
    values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'clinic', 'Yes, same day. (test)', 'd1000000-0000-4000-8000-000000000001', 'Dr. Demo López');
select 'Dr. López answers under his own name, and the conversation needs no reply',
       not needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
select 'writing where he is already on the care team adds nothing to it', count(*) = 1 from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001';
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id, team_only, mentions)
    values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'clinic', 'Front desk: please book it. (test)', 'd1000000-0000-4000-8000-000000000001', true, '{c1000000-0000-4000-8000-000000000001}');
select 'Dr. López writes a team note mentioning the front desk (the listing itself)', true;
select pg_temp.refused('Dr. López cannot write as the front desk',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
       values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'clinic', 'x')$q$);
select pg_temp.refused('Dr. López cannot write as the listing itself',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id)
       values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'clinic', 'x', 'c1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('Dr. López cannot write as Dra. Ruiz',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id)
       values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'clinic', 'x', 'd1000000-0000-4000-8000-000000000002')$q$);
select pg_temp.refused('Dr. López cannot write as a patient',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
       values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'patient', 'x')$q$);
select pg_temp.refused('Dr. López cannot write at Tijuana',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id)
       values ('a0000000-0000-4000-8000-000000000002', 'e1000000-0000-4000-8000-000000000001', 'clinic', 'x', 'd1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('Dr. López cannot mention Dra. Ruiz before she is on the care team',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id, mentions)
       values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'clinic', 'x', 'd1000000-0000-4000-8000-000000000001', '{d1000000-0000-4000-8000-000000000002}')$q$);
-- Luis, whose care team he is not on: a team note there leaves it as it was; writing to Luis puts him on it.
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id, team_only)
    values ('a0000000-0000-4000-8000-000000000003', 'e1000000-0000-4000-8000-000000000001', 'clinic', 'I can see him on Friday. (test team note)', 'd1000000-0000-4000-8000-000000000001', true);
select 'a team note in Luis''s conversation does not put Dr. López on his care team',
       count(*) = 0 from messaging.care_team where conversation_id = 'a0000000-0000-4000-8000-000000000003';
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id)
    values ('a0000000-0000-4000-8000-000000000003', 'e1000000-0000-4000-8000-000000000001', 'clinic', 'Hi Luis, I am Dr. López. (test)', 'd1000000-0000-4000-8000-000000000001');
select 'writing to Luis puts Dr. López on his care team, added by himself',
       count(*) = 1 and bool_and(practitioner_id = 'd1000000-0000-4000-8000-000000000001' and added_by = 'e1000000-0000-4000-8000-000000000001' and removed_at is null)
  from messaging.care_team where conversation_id = 'a0000000-0000-4000-8000-000000000003';
select 'with one "connected" event, by him',
       count(*) = 1 and bool_and(practitioner_id = 'd1000000-0000-4000-8000-000000000001' and actor_user_id = 'e1000000-0000-4000-8000-000000000001')
  from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000003' and kind = 'connected';
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id)
    values ('a0000000-0000-4000-8000-000000000003', 'e1000000-0000-4000-8000-000000000001', 'clinic', 'Friday works. (test)', 'd1000000-0000-4000-8000-000000000001');
select 'writing again adds no second event', count(*) = 1 from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000003' and kind = 'connected';
select 'Dr. López adds Dra. Ruiz to Luis''s conversation', messaging.add_doctor('a0000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000002') = 'added';
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'closed', 'finished') \g /dev/null
select 'and closes it', status = 'closed' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003';
select pg_temp.refused('Dr. López cannot add the listing itself', $q$select messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('Dr. López cannot add a doctor at Tijuana', $q$select messaging.add_doctor('a0000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000002')$q$);
select pg_temp.refused('Dr. López cannot remove a doctor who is not on the care team', $q$select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002')$q$);
-- Doctor to doctor.
select 'Dr. López adds Dra. Ruiz to Ana''s care team', messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002') = 'added';
select 'the event names her and who added her',
       count(*) = 1 and bool_and(practitioner_id = 'd1000000-0000-4000-8000-000000000002' and actor_user_id = 'e1000000-0000-4000-8000-000000000001' and not by_doctor)
  from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001' and kind = 'connected' and practitioner_id = 'd1000000-0000-4000-8000-000000000002';
select pg_temp.refused('Dr. López cannot take Dra. Ruiz off (only the team, or she herself)', $q$select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002')$q$);
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'closed', 'finished') \g /dev/null
select 'Dr. López closes it as finished', status = 'closed' and close_reason = 'finished' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
-- The summary: a doctor at the clinic writes assessments and checks entries.
insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
    values ('5a000000-0000-4000-8000-000000000001', 'assessment', 'X-ray same day as consultation (test)', 'e1000000-0000-4000-8000-000000000001', 'doctor');
select 'Dr. López writes an assessment', true;
insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role, replaces_id)
    values ('5a000000-0000-4000-8000-000000000001', 'assessment', 'Bone loss confirmed on X-ray (test)', 'e1000000-0000-4000-8000-000000000001', 'doctor', '5e000000-0000-4000-8000-000000000005');
select 'Dr. López corrects his own assessment', true;
insert into messaging.summary_entry_checks (entry_id, doctor_user_id) values ('5e000000-0000-4000-8000-000000000002', 'e1000000-0000-4000-8000-000000000001');
insert into messaging.summary_entry_checks (entry_id, doctor_user_id) values ('5e000000-0000-4000-8000-000000000002', 'e1000000-0000-4000-8000-000000000001');
select 'Dr. López checks the symptom, and again later: each check is kept', count(*) = 2 from messaging.summary_entry_checks where entry_id = '5e000000-0000-4000-8000-000000000002';
select pg_temp.refused('Dr. López cannot check as someone else',
    $q$insert into messaging.summary_entry_checks (entry_id, doctor_user_id) values ('5e000000-0000-4000-8000-000000000004', 'e1000000-0000-4000-8000-000000000002')$q$);
select pg_temp.refused('Dr. López cannot write as the front desk',
    $q$insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'logistics', 'x', 'e1000000-0000-4000-8000-000000000001', 'front_desk')$q$);
rollback;

-- ============================================================ Dra. Ruiz, a doctor at Juárez on no care team
begin;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'Dra. Ruiz, on no care team, sees both Juárez conversations', count(*) = 2 from messaging.conversations;
select 'she reads all 8 Juárez messages, the team note included', count(*) = 8 from messaging.messages;
select 'she sees the care teams and the events', (select count(*) from messaging.care_team) = 1 and (select count(*) from messaging.conversation_events) = 1;
select 'she sees Ana''s whole summary, the assessment included (6)', count(*) = 6 from messaging.summary_entries;
insert into messaging.read_markers (conversation_id, user_id) values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000002');
select 'she keeps a read marker', count(*) = 1 from messaging.read_markers where user_id = 'e1000000-0000-4000-8000-000000000002';
insert into messaging.summary_entry_checks (entry_id, doctor_user_id) values ('5e000000-0000-4000-8000-000000000002', 'e1000000-0000-4000-8000-000000000002');
select 'she checks an entry', count(*) = 1 from messaging.summary_entry_checks where doctor_user_id = 'e1000000-0000-4000-8000-000000000002';
select pg_temp.refused('Dra. Ruiz cannot remove Dr. López', $q$select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused_with('Dra. Ruiz cannot raise an urgent alert without having flagged', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')$q$, '42501');
select pg_temp.refused('Dra. Ruiz cannot write as Dr. López',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id)
       values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000002', 'clinic', 'x', 'd1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('Dra. Ruiz cannot write as the front desk',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
       values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000002', 'clinic', 'x')$q$);
select pg_temp.refused('Dra. Ruiz cannot mention Dra. Soto, who is not on the care team',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id, mentions)
       values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000002', 'clinic', 'x', 'd1000000-0000-4000-8000-000000000002', '{d1000000-0000-4000-8000-000000000003}')$q$);
-- Taking a patient herself.
select 'Dra. Ruiz takes Luis herself', messaging.add_doctor('a0000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000002') = 'added';
select 'the event says she added herself',
       count(*) = 1 and bool_and(practitioner_id = 'd1000000-0000-4000-8000-000000000002' and actor_user_id = 'e1000000-0000-4000-8000-000000000002')
  from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000003' and kind = 'connected';
-- Writing to Ana puts her on Ana's care team.
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id, mentions)
    values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000002', 'clinic', 'Hello Ana, I am Dra. Ruiz. (test)', 'd1000000-0000-4000-8000-000000000002', '{d1000000-0000-4000-8000-000000000001}');
select 'Dra. Ruiz writes to Ana under her own name, mentioning Dr. López, and joins Ana''s care team',
       count(*) = 1 from messaging.care_team where conversation_id = 'a0000000-0000-4000-8000-000000000001' and practitioner_id = 'd1000000-0000-4000-8000-000000000002' and removed_at is null;
insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
    values ('5a000000-0000-4000-8000-000000000001', 'assessment', 'Gums healthy; fit for implants (test)', 'e1000000-0000-4000-8000-000000000002', 'doctor');
select 'two doctors each keep their own assessment', count(distinct author_user_id) = 2 from messaging.summary_entries where section = 'assessment';
select pg_temp.refused('Dra. Ruiz cannot correct Dr. López''s assessment',
    $q$insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role, replaces_id)
       values ('5a000000-0000-4000-8000-000000000001', 'assessment', 'x', 'e1000000-0000-4000-8000-000000000002', 'doctor', '5e000000-0000-4000-8000-000000000005')$q$);
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'Ana sees Dra. Ruiz''s message under her name', count(*) = 1 from messaging.messages where sender_practitioner_id = 'd1000000-0000-4000-8000-000000000002';
select 'and that she joined', count(*) = 1 from messaging.conversation_events where kind = 'connected' and practitioner_id = 'd1000000-0000-4000-8000-000000000002';
rollback;

-- ============================================================ taking a doctor off, stepping off, adding again
-- Off the care team, a doctor at the clinic still reads and answers (ADR 0022): it only says
-- he is no longer on the patient. Writing to the patient puts him back on.
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001') \g /dev/null
select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001') \g /dev/null
select 'front desk takes Dr. López off (twice records one event, by the team)',
       (select removed_by = 'f1000000-0000-4000-8000-000000000001' and removed_at is not null from messaging.care_team where conversation_id = 'a0000000-0000-4000-8000-000000000001' and practitioner_id = 'd1000000-0000-4000-8000-000000000001')
       and (select count(*) = 1 and bool_and(not by_doctor and actor_user_id = 'f1000000-0000-4000-8000-000000000001' and practitioner_id = 'd1000000-0000-4000-8000-000000000001')
              from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001' and kind = 'disconnected');
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
    values ('a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'After he is off. (test)');
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, team_only)
    values ('a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'After he is off, a team note. (test)', true);
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'off the care team, Dr. López still reads everything, what came after included', count(*) = 2 from messaging.messages where body like 'After he is off%';
select 'and the summary', count(*) = 6 from messaging.summary_entries;
select 'he sees that he was taken off', count(*) = 1 from messaging.conversation_events where kind = 'disconnected';
-- Ana.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'Ana sees that Dr. López was taken off',
       count(*) = 1 from messaging.care_team where practitioner_id = 'd1000000-0000-4000-8000-000000000001' and removed_at is not null;
select pg_temp.refused('Ana cannot mention him while he is off',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, mentions)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'x', '{d1000000-0000-4000-8000-000000000001}')$q$);
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
    values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'Still there? (test)');
select 'Ana can still write to the clinic', true;
-- Adding him again.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'front desk adds Dr. López again: he is added back', messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001') = 'readded';
select 'the history reads connected, disconnected, reconnected',
       array_agg(kind order by id) = array['connected', 'disconnected', 'reconnected']
  from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001' and practitioner_id = 'd1000000-0000-4000-8000-000000000001';
-- Stepping off: the doctor himself.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001') \g /dev/null
select 'the history tells "taken off" from "stepped off"',
       array_agg(by_doctor order by id) = array[false, true]
  from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001' and kind = 'disconnected';
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id, team_only)
    values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'clinic', 'Note after stepping off. (test)', 'd1000000-0000-4000-8000-000000000001', true);
select 'having stepped off, a team note leaves him off', removed_at is not null from messaging.care_team where conversation_id = 'a0000000-0000-4000-8000-000000000001' and practitioner_id = 'd1000000-0000-4000-8000-000000000001';
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id)
    values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'clinic', 'I am back on your case. (test)', 'd1000000-0000-4000-8000-000000000001');
select 'writing to Ana puts him back on, as "reconnected" by himself',
       (select removed_at is null and added_by = 'e1000000-0000-4000-8000-000000000001' from messaging.care_team where conversation_id = 'a0000000-0000-4000-8000-000000000001' and practitioner_id = 'd1000000-0000-4000-8000-000000000001')
       and (select (array_agg(kind order by id desc))[1] = 'reconnected' and (array_agg(actor_user_id order by id desc))[1] = 'e1000000-0000-4000-8000-000000000001'
              from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001' and practitioner_id = 'd1000000-0000-4000-8000-000000000001');
-- Someone else, or nobody, cannot take him off.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused('Dra. Ruiz cannot take another doctor off', $q$select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused('the Tijuana owner cannot take a doctor off at Juárez', $q$select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('the Tijuana owner cannot add a doctor at Juárez', $q$select messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002')$q$);
rollback;

-- ============================================================ care team: doctors step off each other's
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002') \g /dev/null
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused('a doctor on the care team cannot take another doctor off', $q$select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002')$q$);
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused('nor can the other', $q$select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001')$q$);
select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002') \g /dev/null
select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002') \g /dev/null
select 'a doctor can step off herself, and again without a second event',
       (select count(*) = 1 and bool_and(by_doctor and actor_user_id = 'e1000000-0000-4000-8000-000000000002') from messaging.conversation_events where kind = 'disconnected' and practitioner_id = 'd1000000-0000-4000-8000-000000000002');
rollback;

-- ============================================================ leaving the clinic, or a wrong link
begin;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001') \g /dev/null
select 'having left the clinic (no link), Dr. López sees no conversation', count(*) = 0 from messaging.conversations;
select 'he reads no message, his own included', count(*) = 0 from messaging.messages;
select 'he sees no summary', count(*) = 0 from messaging.patient_summaries;
select 'nor any care team', count(*) = 0 from messaging.care_team;
select pg_temp.refused('having left, he cannot step off', $q$select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('having left, he cannot add a doctor', $q$select messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002')$q$);
select pg_temp.refused('having left, he cannot write',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id)
       values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'clinic', 'x', 'd1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000002:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'a link to another clinic opens nothing at Juárez', count(*) = 0 from messaging.conversations where provider_id = 'c1000000-0000-4000-8000-000000000001';
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused('a link names the doctor: with another doctor''s link he cannot write as himself',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id)
       values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'clinic', 'x', 'd1000000-0000-4000-8000-000000000001')$q$);
rollback;

-- ============================================================ taking a message back
begin;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
insert into messaging.messages (id, conversation_id, sender_user_id, sender_side, body)
    values ('9e000000-0000-4000-8000-0000000000f1', 'a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'Sorry, I meant to write to another clinic. (test)');
insert into messaging.messages (id, conversation_id, sender_user_id, sender_side, body)
    values ('9e000000-0000-4000-8000-0000000000f2', 'a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'Second message to take back. (test)');
select pg_temp.refused('Ana cannot take back Dr. López''s message', $q$select messaging.take_back_message('9e000000-0000-4000-8000-000000000004')$q$);
select pg_temp.refused('Ana cannot take back the front desk''s message', $q$select messaging.take_back_message('9e000000-0000-4000-8000-000000000002')$q$);
select pg_temp.refused('a message that does not exist cannot be taken back',
    $q$select messaging.take_back_message('9e000000-0000-4000-8000-0000000000ee')$q$);
select messaging.take_back_message('9e000000-0000-4000-8000-0000000000f1') \g /dev/null
select messaging.take_back_message('9e000000-0000-4000-8000-0000000000f1') \g /dev/null
select 'Ana takes a message back (twice is the same as once)',
       body is null and taken_back_at is not null from messaging.messages where id = '9e000000-0000-4000-8000-0000000000f1';
select 'it is still in the conversation, as a removed message', count(*) = 1 from messaging.messages where id = '9e000000-0000-4000-8000-0000000000f1';
select 'her other message is untouched', body is not null and taken_back_at is null from messaging.messages where id = '9e000000-0000-4000-8000-0000000000f2';
select pg_temp.refused('nobody edits the message back in', $q$update messaging.messages set body = 'again' where id = '9e000000-0000-4000-8000-0000000000f1'$q$);
select pg_temp.refused('nobody writes the text back into the message table',
    $q$update messaging.messages set body = 'again', taken_back_at = null where id = '9e000000-0000-4000-8000-0000000000f1'$q$);
do $$ begin
    perform count(*) from messaging.taken_back_messages;
    raise exception 'NOT REFUSED: reading taken_back_messages';
exception when insufficient_privilege then raise notice 'ok the API role cannot read taken_back_messages at all';
end $$;
do $$ begin
    insert into messaging.taken_back_messages (message_id, body) values ('9e000000-0000-4000-8000-0000000000f2', 'x');
    raise exception 'NOT REFUSED: writing taken_back_messages';
exception when insufficient_privilege then raise notice 'ok nor write to it';
end $$;
-- The text is kept, for the clinic's record.
reset role;
select 'the text sits in taken_back_messages, once',
       count(*) = 1 and bool_and(body = 'Sorry, I meant to write to another clinic. (test)') from messaging.taken_back_messages where message_id = '9e000000-0000-4000-8000-0000000000f1';
set role messaging_app;
-- Everyone who could read it sees it removed.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk sees "message removed", no text', body is null and taken_back_at is not null from messaging.messages where id = '9e000000-0000-4000-8000-0000000000f1';
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'Dr. López sees "message removed", no text', body is null and taken_back_at is not null from messaging.messages where id = '9e000000-0000-4000-8000-0000000000f1';
select pg_temp.refused('Dr. López cannot take back Ana''s message', $q$select messaging.take_back_message('9e000000-0000-4000-8000-0000000000f2')$q$);
-- A message cannot be cited in the summary once taken back.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused('a taken-back message cannot be cited in the summary',
    $q$insert into messaging.summary_entries (summary_id, section, message_id, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'reason', '9e000000-0000-4000-8000-0000000000f1', 'f1000000-0000-4000-8000-000000000001', 'front_desk')$q$);
select pg_temp.refused('the front desk cannot take back Ana''s message', $q$select messaging.take_back_message('9e000000-0000-4000-8000-0000000000f2')$q$);
-- The front desk takes back her own, and the 10-minute limit.
insert into messaging.messages (id, conversation_id, sender_user_id, sender_side, body)
    values ('9e000000-0000-4000-8000-0000000000f3', 'a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'Wrong patient. (test)');
select messaging.take_back_message('9e000000-0000-4000-8000-0000000000f3') \g /dev/null
select 'the front desk takes back its own message',
       body is null and taken_back_at is not null from messaging.messages where id = '9e000000-0000-4000-8000-0000000000f3';
select pg_temp.refused_with('the front desk cannot take back a message from days ago', $q$select messaging.take_back_message('9e000000-0000-4000-8000-000000000002')$q$, '22023');
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('Dr. López cannot take back his message from two days ago', $q$select messaging.take_back_message('9e000000-0000-4000-8000-000000000004')$q$, '22023');
insert into messaging.messages (id, conversation_id, sender_user_id, sender_side, body, sender_practitioner_id)
    values ('9e000000-0000-4000-8000-0000000000f4', 'a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'clinic', 'Eleven minutes ago. (test)', 'd1000000-0000-4000-8000-000000000001'),
           ('9e000000-0000-4000-8000-0000000000f5', 'a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'clinic', 'Nine minutes ago. (test)', 'd1000000-0000-4000-8000-000000000001');
reset role;
update messaging.messages set created_at = now() - interval '11 minutes' where id = '9e000000-0000-4000-8000-0000000000f4';
update messaging.messages set created_at = now() - interval '9 minutes' where id = '9e000000-0000-4000-8000-0000000000f5';
set role messaging_app;
select pg_temp.refused_with('after 10 minutes it is too late', $q$select messaging.take_back_message('9e000000-0000-4000-8000-0000000000f4')$q$, '22023');
select messaging.take_back_message('9e000000-0000-4000-8000-0000000000f5') \g /dev/null
select 'at 9 minutes it still works', taken_back_at is not null from messaging.messages where id = '9e000000-0000-4000-8000-0000000000f5';
select 'the late one keeps its text', body is not null from messaging.messages where id = '9e000000-0000-4000-8000-0000000000f4';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused('a stranger cannot take a message back', $q$select messaging.take_back_message('9e000000-0000-4000-8000-0000000000f4')$q$);
rollback;

-- ============================================================ closing and reopening, and what the patient is not shown
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'a conversation starts open, with no reason, and Luis waits for a reply',
       status = 'open' and close_reason is null and needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003';
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'closed', 'finished') \g /dev/null
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'closed', 'finished') \g /dev/null
select 'front desk closes Luis''s conversation as finished (twice records one event, by the front desk, with the reason)',
       (select status = 'closed' and close_reason = 'finished' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003')
       and (select count(*) = 1 and bool_and(reason = 'finished' and actor_user_id = 'f1000000-0000-4000-8000-000000000001' and message_id is null and practitioner_id is null)
              from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000003' and kind = 'closed');
select 'a closed conversation owes no reply', not needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003';
select 'closing leaves the messages as they were', count(*) = 1 from messaging.messages where conversation_id = 'a0000000-0000-4000-8000-000000000003';
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'closed', 'not_a_fit') \g /dev/null
select 'closing again with another reason changes the reason and records it',
       (select status = 'closed' and close_reason = 'not_a_fit' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003')
       and (select array_agg(reason order by id) = array['finished', 'not_a_fit'] from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000003' and kind = 'closed');
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'closed', 'not_a_fit') \g /dev/null
select 'the same reason again records nothing', count(*) = 2 from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000003' and kind = 'closed';
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, team_only)
    values ('a0000000-0000-4000-8000-000000000003', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'Filing note. (test team note)', true);
select 'a team note does not reopen it, nor clear the reason', status = 'closed' and close_reason = 'not_a_fit' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003';
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
    values ('a0000000-0000-4000-8000-000000000003', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'Sorry we cannot help. (test)');
select 'nor does the clinic''s own answer', status = 'closed' and close_reason = 'not_a_fit' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003';
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'open') \g /dev/null
select 'the clinic reopens it by hand: open, the reason gone',
       status = 'open' and close_reason is null from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003';
select 'and that is recorded as "reopened" by the front desk, with no reason',
       (select array_agg(kind order by id) = array['closed', 'closed', 'reopened'] from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000003')
       and (select count(*) = 1 and bool_and(reason is null and actor_user_id = 'f1000000-0000-4000-8000-000000000001')
              from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000003' and kind = 'reopened');
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'open') \g /dev/null
select 'opening an open conversation records nothing', count(*) = 3 from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000003' and kind in ('closed', 'reopened');
-- A bad status, or a bad status and reason together, is 22023 and changes nothing.
select pg_temp.refused_with('closing needs a reason', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'closed')$q$, '22023');
select pg_temp.refused_with('closing with an explicit no reason', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'closed', null)$q$, '22023');
select pg_temp.refused_with('closing with an empty reason', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'closed', '')$q$, '22023');
select pg_temp.refused_with('closing with a reason that does not exist', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'closed', 'resolved')$q$, '22023');
select pg_temp.refused_with('opening with a reason (finished)', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'open', 'finished')$q$, '22023');
select pg_temp.refused_with('opening with a reason (not a fit)', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'open', 'not_a_fit')$q$, '22023');
select pg_temp.refused_with('the old status "resolved" is gone', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'resolved')$q$, '22023');
select pg_temp.refused_with('and so is "archived"', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'archived', 'finished')$q$, '22023');
select pg_temp.refused_with('a status in capitals is not a status', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'CLOSED', 'finished')$q$, '22023');
select pg_temp.refused_with('no status at all', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', null, null)$q$, '22023');
select 'refused, nothing changed', (select status = 'open' and close_reason is null from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003')
       and (select count(*) = 3 from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000003' and kind in ('closed', 'reopened'));
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'closed', 'finished') \g /dev/null
select pg_temp.refused_with('a closed conversation is not opened with a reason either', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'open', 'finished')$q$, '22023');
select pg_temp.refused_with('nor closed again without one', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'closed')$q$, '22023');
select 'it is still closed, as finished', status = 'closed' and close_reason = 'finished' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003';
-- Luis, the patient.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select 'Luis is not shown that it was closed or reopened', count(*) = 0 from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000003';
select pg_temp.refused_with('Luis cannot close it himself', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'closed', 'finished')$q$, '42501');
select pg_temp.refused_with('nor reopen it', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'open')$q$, '42501');
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
    values ('a0000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-000000000002', 'patient', 'One more question. (test)');
select 'Luis writing reopens it (finished), clears the reason, and it needs a reply again',
       status = 'open' and close_reason is null and needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003';
select 'he is still not shown the reopening', count(*) = 0 from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000003' and kind in ('closed', 'reopened');
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
    values ('a0000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-000000000002', 'patient', 'And another. (test)');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the clinic sees the reopening, by Luis, once (writing to an open conversation reopens nothing)',
       count(*) = 2 and count(*) filter (where actor_user_id = 'b1000000-0000-4000-8000-000000000002') = 1
  from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000003' and kind = 'reopened';
select 'the clinic''s last event is Luis''s reopening',
       (array_agg(actor_user_id order by id desc))[1] = 'b1000000-0000-4000-8000-000000000002' and (array_agg(kind order by id desc))[1] = 'reopened'
  from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000003';
-- Closed as "not a fit", then the patient writes again: reopened just the same.
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'closed', 'not_a_fit') \g /dev/null
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
    values ('a0000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-000000000002', 'patient', 'Maybe you can help after all. (test)');
select 'Luis writing to a conversation closed as not a fit reopens it and clears that reason too',
       status = 'open' and close_reason is null and needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'that is a third "reopened"', count(*) = 3 from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000003' and kind = 'reopened';
-- Doctors at the clinic.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'closed', 'finished') \g /dev/null
select 'Dr. López, a doctor at Juárez, closes Ana''s conversation as finished',
       (select status = 'closed' and close_reason = 'finished' and not needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001')
       and (select count(*) = 1 and bool_and(actor_user_id = 'e1000000-0000-4000-8000-000000000001' and reason = 'finished') from messaging.conversation_events
             where conversation_id = 'a0000000-0000-4000-8000-000000000001' and kind = 'closed');
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'closed', 'not_a_fit') \g /dev/null
select 'and changes the reason', close_reason = 'not_a_fit' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'Ana sees the doctor was added but not that it was closed',
       count(*) = 1 and bool_and(kind = 'connected') from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001';
select pg_temp.refused_with('Ana cannot reopen it', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'open')$q$, '42501');
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
    values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'Hello again. (test)');
select 'Ana writing reopens a closed conversation, and it needs a reply', status = 'open' and close_reason is null and needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
select 'Ana is shown no reopening either', count(*) = 1 and bool_and(kind = 'connected') from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001';
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'Dr. López sees both: closed twice and reopened by Ana',
       array_agg(kind order by id) = array['connected', 'closed', 'closed', 'reopened'] from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001';
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'closed', 'finished') \g /dev/null
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'open') \g /dev/null
select 'Dr. López can also reopen it by hand', status = 'open' and close_reason is null from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
-- The clinic's owner is on the team like the front desk.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000002', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'closed', 'not_a_fit') \g /dev/null
select 'the Juárez owner closes and reopens too',
       (select status = 'closed' and close_reason = 'not_a_fit' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001');
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'open') \g /dev/null
select 'the owner reopens it', (select status = 'open' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001')
       and (select count(*) = 1 from messaging.conversation_events where kind = 'closed' and actor_user_id = 'f1000000-0000-4000-8000-000000000002' and reason = 'not_a_fit');
-- A doctor at the clinic on no care team, and others.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'closed', 'finished') \g /dev/null
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'open') \g /dev/null
select 'Dra. Ruiz, not on Ana''s care team, closes and reopens her conversation as a doctor at Juárez',
       count(*) = 1 from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001' and kind = 'closed' and actor_user_id = 'e1000000-0000-4000-8000-000000000002';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused_with('the Tijuana owner cannot close a Juárez conversation', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'closed', 'finished')$q$, '42501');
select pg_temp.refused_with('nor reopen one', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'open')$q$, '42501');
select pg_temp.refused_with('nor close one that does not exist', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-0000000000ee', 'closed', 'finished')$q$, '42501');
-- Having left the clinic.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused_with('a doctor who left the clinic cannot close it', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'closed', 'finished')$q$, '42501');
select pg_temp.refused_with('nor reopen it', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'open')$q$, '42501');
rollback;

-- ============================================================ closing: the table's own rules
begin;
reset role;
select pg_temp.refused('a conversation cannot be closed without a reason',
    $q$update messaging.conversations set status = 'closed' where id = 'a0000000-0000-4000-8000-000000000003'$q$);
select pg_temp.refused('nor hold a reason while open',
    $q$update messaging.conversations set close_reason = 'finished' where id = 'a0000000-0000-4000-8000-000000000003'$q$);
select pg_temp.refused('nor a reason that does not exist',
    $q$update messaging.conversations set status = 'closed', close_reason = 'resolved' where id = 'a0000000-0000-4000-8000-000000000003'$q$);
select pg_temp.refused('"resolved" is no status any more',
    $q$update messaging.conversations set status = 'resolved' where id = 'a0000000-0000-4000-8000-000000000003'$q$);
select pg_temp.refused('"archived" is no status any more',
    $q$update messaging.conversations set status = 'archived' where id = 'a0000000-0000-4000-8000-000000000003'$q$);
select pg_temp.refused('a "closed" event carries its reason',
    $q$insert into messaging.conversation_events (conversation_id, kind, actor_user_id) values ('a0000000-0000-4000-8000-000000000003', 'closed', 'f1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('and no other event does',
    $q$insert into messaging.conversation_events (conversation_id, kind, actor_user_id, reason) values ('a0000000-0000-4000-8000-000000000003', 'reopened', 'f1000000-0000-4000-8000-000000000001', 'finished')$q$);
select pg_temp.refused('a "flagged" event names its message',
    $q$insert into messaging.conversation_events (conversation_id, kind, actor_user_id) values ('a0000000-0000-4000-8000-000000000003', 'flagged', 'f1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('and no other event names one',
    $q$insert into messaging.conversation_events (conversation_id, kind, actor_user_id, message_id) values ('a0000000-0000-4000-8000-000000000003', 'closed', 'f1000000-0000-4000-8000-000000000001', '9e000000-0000-4000-8000-000000000007')$q$);
select pg_temp.refused('the old event "resolved" is gone',
    $q$insert into messaging.conversation_events (conversation_id, kind, actor_user_id) values ('a0000000-0000-4000-8000-000000000003', 'resolved', 'f1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('a flag has both its time and who set it',
    $q$update messaging.messages set flagged_at = now() where id = '9e000000-0000-4000-8000-000000000007'$q$);
select pg_temp.refused('and not one without the other',
    $q$update messaging.messages set flagged_by = 'f1000000-0000-4000-8000-000000000001' where id = '9e000000-0000-4000-8000-000000000007'$q$);
select pg_temp.refused('only a patient''s message can be flagged',
    $q$update messaging.messages set flagged_at = now(), flagged_by = 'f1000000-0000-4000-8000-000000000001' where id = '9e000000-0000-4000-8000-000000000002'$q$);
select pg_temp.refused('an alert has one of the known reasons only',
    $q$insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source)
       values ('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'listing', 'c1000000-0000-4000-8000-000000000001', 'shout', 'phone', '+12025550000', 'settings')$q$);
insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source)
    values ('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'listing', 'c1000000-0000-4000-8000-000000000001', 'urgent', 'phone', '+12025550000', 'settings');
select 'but "urgent" is an alert reason', true;
set role messaging_app;
rollback;

-- ============================================================ flagging a patient's message as urgent
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'no message starts flagged', count(*) = 0 from messaging.messages where flagged_at is not null;
select 'front desk flags Ana''s question to Dr. López, and it changed something', messaging.flag_message('9e000000-0000-4000-8000-000000000005', true);
select 'the flag holds when and by whom',
       flagged_at = now() and flagged_by = 'f1000000-0000-4000-8000-000000000001' from messaging.messages where id = '9e000000-0000-4000-8000-000000000005';
select 'it is one "flagged" event: the message, who flagged it, no doctor and no reason',
       count(*) = 1 and bool_and(message_id = '9e000000-0000-4000-8000-000000000005' and actor_user_id = 'f1000000-0000-4000-8000-000000000001'
                                 and practitioner_id is null and reason is null and not by_doctor)
  from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001' and kind = 'flagged';
select 'flagging leaves the status and whose turn it is alone',
       status = 'open' and close_reason is null and needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
select 'and the other messages unflagged', count(*) = 1 from messaging.messages where flagged_at is not null;
select 'flagging it again changes nothing', not messaging.flag_message('9e000000-0000-4000-8000-000000000005', true);
select 'and records nothing more', count(*) = 1 from messaging.conversation_events where kind in ('flagged', 'unflagged');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000002', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the owner flagging what the front desk flagged changes nothing', not messaging.flag_message('9e000000-0000-4000-8000-000000000005', true);
select 'the first to flag stays the one who flagged', flagged_by = 'f1000000-0000-4000-8000-000000000001' from messaging.messages where id = '9e000000-0000-4000-8000-000000000005';
select 'the owner can clear it (it changed)', messaging.flag_message('9e000000-0000-4000-8000-000000000005', false);
select 'the flag is gone, time and person both', flagged_at is null and flagged_by is null from messaging.messages where id = '9e000000-0000-4000-8000-000000000005';
select 'and an "unflagged" event names the message and the owner',
       count(*) = 1 and bool_and(message_id = '9e000000-0000-4000-8000-000000000005' and actor_user_id = 'f1000000-0000-4000-8000-000000000002')
  from messaging.conversation_events where kind = 'unflagged';
select 'clearing it again changes nothing', not messaging.flag_message('9e000000-0000-4000-8000-000000000005', false);
select 'clearing a flag that was never there changes nothing', not messaging.flag_message('9e000000-0000-4000-8000-000000000003', false);
select 'and records nothing', array_agg(kind order by id) = array['flagged', 'unflagged'] from messaging.conversation_events where kind in ('flagged', 'unflagged');
select 'flagging again after clearing is a new flag', messaging.flag_message('9e000000-0000-4000-8000-000000000005', true);
select 'with a new event', count(*) = 2 from messaging.conversation_events where kind = 'flagged';
-- A doctor at the clinic answers for it too.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'Dr. López, a doctor at Juárez, clears the flag the owner''s colleague set', messaging.flag_message('9e000000-0000-4000-8000-000000000005', false);
select 'and flags an earlier message himself', messaging.flag_message('9e000000-0000-4000-8000-000000000003', true);
select 'it carries his name', flagged_by = 'e1000000-0000-4000-8000-000000000001' from messaging.messages where id = '9e000000-0000-4000-8000-000000000003';
select 'he sees every one of those events, the clinic''s too', count(*) = 5 from messaging.conversation_events where kind in ('flagged', 'unflagged');
-- What cannot be flagged.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('the front desk''s own message cannot be flagged', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000002', true)$q$, '42501');
select pg_temp.refused_with('nor a doctor''s message', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000004', true)$q$, '42501');
select pg_temp.refused_with('nor a team note', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000010', true)$q$, '42501');
select pg_temp.refused_with('and clearing one that was never possible is refused too', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000004', false)$q$, '42501');
select pg_temp.refused_with('a message that does not exist', $q$select messaging.flag_message('9e000000-0000-4000-8000-0000000000ee', true)$q$, '42501');
select pg_temp.refused_with('flag or no flag has to be said', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000005', null)$q$, '42501');
select pg_temp.refused_with('a message at Tijuana is not the Juárez front desk''s to flag', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000006', true)$q$, '42501');
select pg_temp.refused('the front desk cannot set a flag straight into the table',
    $q$update messaging.messages set flagged_at = now(), flagged_by = 'f1000000-0000-4000-8000-000000000001' where id = '9e000000-0000-4000-8000-000000000001'$q$);
select pg_temp.refused('nor clear one straight', $q$update messaging.messages set flagged_at = null, flagged_by = null where id = '9e000000-0000-4000-8000-000000000003'$q$);
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
insert into messaging.messages (id, conversation_id, sender_user_id, sender_side, body)
    values ('9e000000-0000-4000-8000-0000000000f1', 'a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'Sorry, not for you. (test)');
select messaging.take_back_message('9e000000-0000-4000-8000-0000000000f1') \g /dev/null
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('a message taken back cannot be flagged', $q$select messaging.flag_message('9e000000-0000-4000-8000-0000000000f1', true)$q$, '42501');
select pg_temp.refused_with('nor cleared', $q$select messaging.flag_message('9e000000-0000-4000-8000-0000000000f1', false)$q$, '42501');
select 'and it stays unflagged', flagged_at is null from messaging.messages where id = '9e000000-0000-4000-8000-0000000000f1';
-- Other clinics and other patients.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused_with('the Tijuana owner cannot flag a Juárez message', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000005', true)$q$, '42501');
select pg_temp.refused_with('nor clear a Juárez flag', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000003', false)$q$, '42501');
select 'the Tijuana owner flags a Tijuana message', messaging.flag_message('9e000000-0000-4000-8000-000000000006', true);
select 'the Tijuana owner sees that flag and its event, nothing of Juárez',
       (select count(*) = 1 from messaging.messages where flagged_at is not null) and (select count(*) = 1 from messaging.conversation_events where kind = 'flagged');
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select pg_temp.refused_with('Luis cannot flag Ana''s message', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000005', true)$q$, '42501');
select pg_temp.refused_with('nor his own', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000007', true)$q$, '42501');
-- The patient is not shown that the clinic flagged or cleared anything.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'Ana is shown no "flagged" or "unflagged" event, only that Dr. López was added',
       count(*) = 1 and bool_and(kind = 'connected') from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001';
select 'Ana still reads her own messages', count(*) = 8 from messaging.messages;
-- A doctor at the clinic on no care team flags and clears too; one who left the clinic does neither.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.flag_message('9e000000-0000-4000-8000-000000000005', true) \g /dev/null
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'Dra. Ruiz, on no care team, clears a flag', messaging.flag_message('9e000000-0000-4000-8000-000000000005', false);
select 'and sets one', messaging.flag_message('9e000000-0000-4000-8000-000000000005', true);
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused_with('Dr. López, having left the clinic, cannot clear a flag', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000005', false)$q$, '42501');
select pg_temp.refused_with('nor set one', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000001', true)$q$, '42501');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the flag he could not clear is still there', flagged_at is not null from messaging.messages where id = '9e000000-0000-4000-8000-000000000005';
rollback;

-- ============================================================ urgent contacts: who is told about an urgent message
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'no contact starts urgent', count(*) = 2 and count(*) filter (where urgent) = 0 from messaging.alert_contacts;
select messaging.set_contact_urgent(:'c_phone', true) \g /dev/null
select 'front desk marks the phone as urgent, and not the e-mail',
       (select urgent from messaging.alert_contacts where id = :'c_phone') and not (select urgent from messaging.alert_contacts where id = :'c_mail');
select messaging.set_contact_urgent(:'c_phone', true) \g /dev/null
select 'marking it again changes nothing', count(*) filter (where urgent) = 1 from messaging.alert_contacts;
select messaging.set_contact_urgent(:'c_mail', true) \g /dev/null
select 'both can be marked', count(*) filter (where urgent) = 2 from messaging.alert_contacts;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000002', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.set_contact_urgent(:'c_phone', false) \g /dev/null
select 'the owner clears the phone: only the e-mail is left', (select not urgent from messaging.alert_contacts where id = :'c_phone') and (select urgent from messaging.alert_contacts where id = :'c_mail');
select messaging.set_contact_urgent(:'c_phone', false) \g /dev/null
select 'clearing it again changes nothing', count(*) filter (where urgent) = 1 from messaging.alert_contacts;
select 'marking contacts leaves their values and labels alone',
       (select count(*) = 2 from messaging.alert_contacts where value in ('+12025550101', 'recepcion@clinica-demo.example'))
       and (select label = 'Front desk' from messaging.alert_contacts where id = :'c_phone');
insert into messaging.alert_contacts (owner_kind, owner_id, channel, value, added_by)
    values ('listing', 'c1000000-0000-4000-8000-000000000001', 'phone', '+12025550155', 'f1000000-0000-4000-8000-000000000002');
select 'a contact the clinic adds starts not urgent', count(*) = 1 from messaging.alert_contacts where value = '+12025550155' and not urgent;
select pg_temp.refused_with('nothing is "maybe" urgent', format($f$select messaging.set_contact_urgent(%L, null)$f$, :'c_phone'), '42501');
select pg_temp.refused_with('a contact that does not exist', $q$select messaging.set_contact_urgent('99999999-0000-4000-8000-000000000009', true)$q$, '42501');
select pg_temp.refused_with('the front desk cannot mark a patient''s e-mail', format($f$select messaging.set_contact_urgent(%L, true)$f$, :'c_ana'), '42501');
select pg_temp.refused('nor set it straight into the table', $q$update messaging.alert_contacts set urgent = true$q$);
-- A doctor keeps their own list, and only their own.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('Dr. López cannot mark one of the clinic''s contacts', format($f$select messaging.set_contact_urgent(%L, true)$f$, :'c_phone'), '42501');
select pg_temp.refused_with('nor clear one', format($f$select messaging.set_contact_urgent(%L, false)$f$, :'c_mail'), '42501');
insert into messaging.alert_contacts (owner_kind, owner_id, channel, value, added_by)
    values ('listing', 'd1000000-0000-4000-8000-000000000001', 'phone', '+12025550142', 'e1000000-0000-4000-8000-000000000001');
select id as c_doc from messaging.alert_contacts \gset
select messaging.set_contact_urgent(:'c_doc', true) \g /dev/null
select 'Dr. López marks his own contact', urgent from messaging.alert_contacts where id = :'c_doc';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('the front desk cannot mark a doctor''s own contact', format($f$select messaging.set_contact_urgent(%L, false)$f$, :'c_doc'), '42501');
select 'the clinic''s urgent contacts are unchanged by his', count(*) filter (where urgent) = 1 from messaging.alert_contacts;
-- Everyone else.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused_with('Dra. Ruiz, with nothing of her own, cannot mark the clinic''s', format($f$select messaging.set_contact_urgent(%L, true)$f$, :'c_phone'), '42501');
select pg_temp.refused_with('nor the other doctor''s', format($f$select messaging.set_contact_urgent(%L, true)$f$, :'c_doc'), '42501');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused_with('the Tijuana owner cannot mark a Juárez contact', format($f$select messaging.set_contact_urgent(%L, true)$f$, :'c_phone'), '42501');
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select pg_temp.refused_with('Luis cannot', format($f$select messaging.set_contact_urgent(%L, true)$f$, :'c_phone'), '42501');
select pg_temp.refused_with('nor mark Ana''s e-mail', format($f$select messaging.set_contact_urgent(%L, true)$f$, :'c_ana'), '42501');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'after all that the clinic''s e-mail is still its only urgent contact', (select urgent from messaging.alert_contacts where id = :'c_mail') and (select count(*) filter (where urgent) = 1 from messaging.alert_contacts);
rollback;

-- ============================================================ urgent alerts: who is told, and how many times
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.flag_message('9e000000-0000-4000-8000-000000000005', true) \g /dev/null
-- No contact marked: all of the listing's contacts.
select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent') as r1 \gset
select 'with no contact marked urgent, an urgent alert is queued',
       :'r1'::jsonb->>'status' = 'queued' and :'r1'::jsonb->>'listingId' = 'c1000000-0000-4000-8000-000000000001' and :'r1'::jsonb->>'clinicId' = 'c1000000-0000-4000-8000-000000000001';
select 'and it goes to all of the clinic''s contacts (the phone and the e-mail)',
       jsonb_array_length(:'r1'::jsonb->'alerts') = 2
       and (select array_agg(a->>'to' order by a->>'to') = array['+12025550101', 'recepcion@clinica-demo.example'] from jsonb_array_elements(:'r1'::jsonb->'alerts') a)
       and (select bool_and(a->>'reason' = 'urgent' and a->>'threadId' = 'a0000000-0000-4000-8000-000000000001') from jsonb_array_elements(:'r1'::jsonb->'alerts') a);
select 'the front desk sees them: for the clinic listing, from its settings, not cleared',
       count(*) = 2 and bool_and(reason = 'urgent' and recipient_kind = 'listing' and recipient_id = 'c1000000-0000-4000-8000-000000000001'
                                  and provider_id = 'c1000000-0000-4000-8000-000000000001' and source = 'settings' and cleared_at is null and sent_at is null)
  from messaging.alerts;
-- Marked: only those.
select messaging.alert_sent((a->>'id')::uuid, null, false) from jsonb_array_elements(:'r1'::jsonb->'alerts') a \g /dev/null
select messaging.set_contact_urgent(:'c_phone', true) \g /dev/null
select messaging.flag_message('9e000000-0000-4000-8000-000000000003', true) \g /dev/null
-- Ten minutes pass (urgent alerts are told once per conversation in 10 minutes).
reset role;
update messaging.alerts set created_at = created_at - interval '11 minutes' where reason = 'urgent';
set role messaging_app;
select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent') as r2 \gset
select 'with the phone marked urgent, the next urgent alert is told even though the first is still uncleared',
       :'r2'::jsonb->>'status' = 'queued' and (select count(*) = 3 from messaging.alerts where reason = 'urgent' and cleared_at is null);
select 'and goes to the phone alone',
       jsonb_array_length(:'r2'::jsonb->'alerts') = 1 and :'r2'::jsonb->'alerts'->0->>'to' = '+12025550101' and :'r2'::jsonb->'alerts'->0->>'channel' = 'phone';
select 'the alerts already sent are not listed again',
       not exists (select 1 from jsonb_array_elements(:'r2'::jsonb->'alerts') a where (a->>'id')::uuid in (select (x->>'id')::uuid from jsonb_array_elements(:'r1'::jsonb->'alerts') x));
-- Both marked: both. A failed send is not listed again either.
select messaging.alert_sent((a->>'id')::uuid, 'the provider was down', false) from jsonb_array_elements(:'r2'::jsonb->'alerts') a \g /dev/null
select messaging.set_contact_urgent(:'c_mail', true) \g /dev/null
-- Ten minutes pass (urgent alerts are told once per conversation in 10 minutes).
reset role;
update messaging.alerts set created_at = created_at - interval '11 minutes' where reason = 'urgent';
set role messaging_app;
select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent') as r3 \gset
select 'with both marked, both are told, and the failed one is not listed again',
       jsonb_array_length(:'r3'::jsonb->'alerts') = 2
       and not exists (select 1 from jsonb_array_elements(:'r3'::jsonb->'alerts') a where a->>'id' = :'r2'::jsonb->'alerts'->0->>'id');
-- Only the e-mail marked.
select messaging.set_contact_urgent(:'c_phone', false) \g /dev/null
select messaging.alert_sent((a->>'id')::uuid, null, false) from jsonb_array_elements(:'r3'::jsonb->'alerts') a \g /dev/null
-- Ten minutes pass (urgent alerts are told once per conversation in 10 minutes).
reset role;
update messaging.alerts set created_at = created_at - interval '11 minutes' where reason = 'urgent';
set role messaging_app;
select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent') as r4 \gset
select 'with the e-mail alone marked, it alone is told',
       jsonb_array_length(:'r4'::jsonb->'alerts') = 1 and :'r4'::jsonb->'alerts'->0->>'to' = 'recepcion@clinica-demo.example' and :'r4'::jsonb->'alerts'->0->>'channel' = 'email';
-- None marked again: all.
select messaging.alert_sent((a->>'id')::uuid, null, false) from jsonb_array_elements(:'r4'::jsonb->'alerts') a \g /dev/null
select messaging.set_contact_urgent(:'c_mail', false) \g /dev/null
-- Ten minutes pass (urgent alerts are told once per conversation in 10 minutes).
reset role;
update messaging.alerts set created_at = created_at - interval '11 minutes' where reason = 'urgent';
set role messaging_app;
select 'nothing marked any more: all the contacts again', jsonb_array_length(messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')->'alerts') = 2;
-- Only alerts recorded by this call are listed.
reset role;
update messaging.alerts set created_at = created_at - interval '11 minutes';
set role messaging_app;
select 'alerts recorded earlier are not listed again, sent or not (only the 2 just recorded)',
       jsonb_array_length(messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')->'alerts') = 2;
select 'and all of them are kept: 10 urgent alerts in all', count(*) = 10 from messaging.alerts where reason = 'urgent';
-- The patient and the others.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'Ana sees no urgent alert, nor any of the clinic''s', count(*) = 0 from messaging.alerts;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'Dr. López sees none of the clinic''s alerts', count(*) = 0 from messaging.alerts;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
insert into messaging.read_markers (conversation_id, user_id) values ('a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001')
    on conflict (conversation_id, user_id) do update set last_read_at = now();
select 'the front desk opening the conversation clears every urgent alert', count(*) = 0 from messaging.alerts where cleared_at is null;
rollback;

-- ============================================================ urgent alerts: they go past a waiting alert
begin;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001', '{}') \g /dev/null
select 'Ana writes: the clinic is told (2 places)', jsonb_array_length(messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote')->'alerts') = 2;
select 'and writes again: not told twice', messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote')->>'status' = 'waiting';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk sees 2 alerts waiting', count(*) = 2 and bool_and(reason = 'patient_wrote') from messaging.alerts where cleared_at is null;
select messaging.flag_message('9e000000-0000-4000-8000-000000000005', true) \g /dev/null
select 'an urgent alert is queued although "patient wrote" is still waiting', messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')->>'status' = 'queued';
select 'now 2 of each are waiting', (select count(*) from messaging.alerts where reason = 'patient_wrote' and cleared_at is null) = 2
       and (select count(*) from messaging.alerts where reason = 'urgent' and cleared_at is null) = 2;
select messaging.flag_message('9e000000-0000-4000-8000-000000000003', true) \g /dev/null
select 'flagged again within 10 minutes: not told again', messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')->>'status' = 'waiting';
-- Ten minutes pass (urgent alerts are told once per conversation in 10 minutes).
reset role;
update messaging.alerts set created_at = created_at - interval '11 minutes' where reason = 'urgent';
set role messaging_app;
select 'ten minutes later it is told again, with "patient wrote" still waiting', messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')->>'status' = 'queued';
select 'so 4 urgent alerts, still 2 "patient wrote"', (select count(*) from messaging.alerts where reason = 'urgent') = 4 and (select count(*) from messaging.alerts where reason = 'patient_wrote') = 2;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'an urgent alert does not stop "patient wrote" from waiting: Ana writing again is still not told twice',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote')->>'status' = 'waiting';
rollback;

-- ============================================================ alerts to MedSociety's team in the clinic's place
begin;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001', '{}') \g /dev/null
select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote', null, null, null, 'team@medsociety.example') as r \gset
select 'to the team: one alert, though the clinic keeps 2 contacts', :'r'::jsonb->>'status' = 'queued' and jsonb_array_length(:'r'::jsonb->'alerts') = 1
       and :'r'::jsonb->'alerts'->0->>'to' = 'team@medsociety.example' and :'r'::jsonb->'alerts'->0->>'channel' = 'email';
select 'to the team: the same wait is not told twice', messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote', null, null, null, 'team@medsociety.example')->>'status' = 'waiting';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'to the team: recorded as the team, for the clinic', count(*) = 1 and bool_and(source = 'team' and recipient_id = provider_id) from messaging.alerts where cleared_at is null;
select messaging.flag_message('9e000000-0000-4000-8000-000000000005', true) \g /dev/null
select 'to the team: an urgent one still goes past the waiting one, once',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent', null, null, null, 'team@medsociety.example')->>'status' = 'queued';
select 'to the team: recorded once, as urgent', count(*) = 1 from messaging.alerts where reason = 'urgent' and source = 'team';
rollback;

-- ============================================================ urgent alerts: only who flagged, only just now
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('nobody has flagged anything: no urgent alert', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')$q$, '42501');
select pg_temp.refused_with('not even one that names a doctor', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent', null, null, 'd1000000-0000-4000-8000-000000000001')$q$, '42501');
select 'and nothing was recorded', count(*) = 0 from messaging.alerts;
-- Someone else's flag does not count.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000002', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.flag_message('9e000000-0000-4000-8000-000000000005', true) \g /dev/null
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('the front desk cannot raise an alert for what the owner flagged', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')$q$, '42501');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000002', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the owner, who flagged, can', messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')->>'status' = 'queued';
-- A flag in another conversation does not count.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.flag_message('9e000000-0000-4000-8000-000000000007', true) \g /dev/null
select pg_temp.refused_with('a flag on Luis''s message does not open an urgent alert on Ana''s conversation', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')$q$, '42501');
select 'but it does on Luis''s', messaging.queue_alert('a0000000-0000-4000-8000-000000000003', 'urgent')->>'status' = 'queued';
-- Only within the minute.
reset role;
update messaging.conversation_events set at = now() - interval '30 seconds' where kind = 'flagged' and message_id = '9e000000-0000-4000-8000-000000000007';
set role messaging_app;
-- Ten minutes pass (urgent alerts are told once per conversation in 10 minutes).
reset role;
update messaging.alerts set created_at = created_at - interval '11 minutes' where reason = 'urgent';
set role messaging_app;
select 'a flag from half a minute ago still counts', messaging.queue_alert('a0000000-0000-4000-8000-000000000003', 'urgent')->>'status' = 'queued';
reset role;
update messaging.conversation_events set at = now() - interval '2 minutes' where kind = 'flagged' and message_id = '9e000000-0000-4000-8000-000000000007';
set role messaging_app;
select pg_temp.refused_with('a flag from two minutes ago does not', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000003', 'urgent')$q$, '42501');
-- A doctor at the clinic: the alert goes to the clinic, not to a doctor.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('Dr. López has flagged nothing himself (the owner did)', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')$q$, '42501');
select messaging.flag_message('9e000000-0000-4000-8000-000000000003', true) \g /dev/null
-- Ten minutes pass (urgent alerts are told once per conversation in 10 minutes).
reset role;
update messaging.alerts set created_at = created_at - interval '11 minutes' where reason = 'urgent';
set role messaging_app;
select 'Dr. López flags and raises the alert: it is queued', messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent', null, null, 'd1000000-0000-4000-8000-000000000001') ->>'status' = 'queued';
select 'it went to the clinic, not to the doctor named',
       (select count(*) from messaging.alerts) = 0;
reset role;
select 'the alerts are for the clinic listing alone, whoever was named',
       count(*) = 4 and bool_and(recipient_id = 'c1000000-0000-4000-8000-000000000001' and recipient_kind = 'listing' and reason = 'urgent' and source = 'settings')
  from messaging.alerts where conversation_id = 'a0000000-0000-4000-8000-000000000001';
set role messaging_app;
-- Not a doctor who flagged nothing, nor the patient, nor another clinic.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused_with('Dra. Ruiz, who flagged nothing', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')$q$, '42501');
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused_with('Ana, the patient', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')$q$, '42501');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select messaging.flag_message('9e000000-0000-4000-8000-000000000006', true) \g /dev/null
select pg_temp.refused_with('the Tijuana owner, with a flag of their own at Tijuana, cannot raise one at Juárez', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')$q$, '42501');
select pg_temp.refused_with('nor on a conversation that does not exist', $q$select messaging.queue_alert('a0000000-0000-4000-8000-0000000000ee', 'urgent')$q$, '42501');
-- Having left the clinic after flagging.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused_with('Dr. López, flagged a moment ago, has left the clinic: no urgent alert any more', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')$q$, '42501');
rollback;

-- ============================================================ urgent alerts: a listing with no contacts of its own
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select messaging.flag_message('9e000000-0000-4000-8000-000000000006', true) \g /dev/null
select 'Tijuana has no contacts: its public listing is asked for',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000002', 'urgent')->>'status' = 'needs_listing';
select 'and nothing is recorded until it is given', count(*) = 0 from messaging.alerts;
select 'asked with an empty listing, there is nowhere to tell', messaging.queue_alert('a0000000-0000-4000-8000-000000000002', 'urgent', '[]')->>'status' = 'nowhere';
select 'a channel that is not a phone or an e-mail is not used', messaging.queue_alert('a0000000-0000-4000-8000-000000000002', 'urgent', '[{"channel":"fax","value":"+12135550111"}]')->>'status' = 'nowhere';
select messaging.queue_alert('a0000000-0000-4000-8000-000000000002', 'urgent', '[{"channel":"phone","value":"+12135550100"},{"channel":"fax","value":"x"}]') as r1 \gset
select 'with the listing''s phone, the urgent alert is queued',
       :'r1'::jsonb->>'status' = 'queued' and jsonb_array_length(:'r1'::jsonb->'alerts') = 1
       and :'r1'::jsonb->'alerts'->0->>'to' = '+12135550100' and :'r1'::jsonb->'alerts'->0->>'reason' = 'urgent';
select 'it is the clinic''s, from its public listing',
       count(*) = 1 and bool_and(recipient_id = 'c1000000-0000-4000-8000-000000000002' and source = 'listing' and reason = 'urgent') from messaging.alerts;
select 'and again within 10 minutes: not told twice',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000002', 'urgent', '[{"channel":"phone","value":"+12135550100"}]')->>'status' = 'waiting';
-- Ten minutes pass (urgent alerts are told once per conversation in 10 minutes).
reset role;
update messaging.alerts set created_at = created_at - interval '11 minutes' where reason = 'urgent';
set role messaging_app;
select 'ten minutes later, with one still waiting, it is told again',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000002', 'urgent', '[{"channel":"phone","value":"+12135550100"}]')->>'status' = 'queued';
select 'so it is recorded twice', count(*) = 2 from messaging.alerts;
select 'a doctor named as recipient changes nothing: the clinic is still the one told',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000002', 'urgent', '[{"channel":"email","value":"info@dental-demo.example"}]', null, 'd1000000-0000-4000-8000-000000000002')->>'listingId' = 'c1000000-0000-4000-8000-000000000002';
-- The clinic's own contacts come before the public listing, and urgent ones before the rest.
insert into messaging.alert_contacts (owner_kind, owner_id, channel, value, added_by)
    values ('listing', 'c1000000-0000-4000-8000-000000000002', 'phone', '+12135550177', 'f1000000-0000-4000-8000-000000000003'),
           ('listing', 'c1000000-0000-4000-8000-000000000002', 'email', 'duty@dental-demo.example', 'f1000000-0000-4000-8000-000000000003');
select id as c_duty from messaging.alert_contacts where value = '+12135550177' \gset
select messaging.set_contact_urgent(:'c_duty', true) \g /dev/null
select messaging.alert_sent(id, null, false) from messaging.alerts \g /dev/null
-- Ten minutes pass (urgent alerts are told once per conversation in 10 minutes).
reset role;
update messaging.alerts set created_at = created_at - interval '11 minutes' where reason = 'urgent';
set role messaging_app;
select messaging.queue_alert('a0000000-0000-4000-8000-000000000002', 'urgent', '[{"channel":"phone","value":"+12135550100"}]') as r2 \gset
select 'with contacts of its own, the public listing is not used, and only the urgent one is told',
       jsonb_array_length(:'r2'::jsonb->'alerts') = 1 and :'r2'::jsonb->'alerts'->0->>'to' = '+12135550177'
       and (select count(*) = 1 from messaging.alerts where destination = '+12135550177' and source = 'settings');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the Juárez front desk sees none of Tijuana''s alerts or contacts', (select count(*) from messaging.alerts where recipient_id = 'c1000000-0000-4000-8000-000000000002') = 0
       and (select count(*) from messaging.alert_contacts where owner_id = 'c1000000-0000-4000-8000-000000000002') = 0;
select pg_temp.refused_with('nor mark Tijuana''s contact', format($f$select messaging.set_contact_urgent(%L, false)$f$, :'c_duty'), '42501');
rollback;

-- ============================================================ team and care-team reading, side by side
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000002', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the Juárez owner reads what the front desk and the doctor said (8)', count(*) = 8 from messaging.messages;
select 'the Juárez owner sees the team note', count(*) = 1 from messaging.messages where id = '9e000000-0000-4000-8000-000000000010';
select 'the owner sees the care team', count(*) = 1 from messaging.care_team;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'Tijuana owner sees exactly its one conversation', count(*) = 1 and bool_and(id = 'a0000000-0000-4000-8000-000000000002') from messaging.conversations;
select 'Tijuana owner reads only its message', count(*) = 1 from messaging.messages;
select 'Tijuana owner sees no care team', count(*) = 0 from messaging.care_team;
select 'Tijuana owner cannot see the Juárez summary', count(*) = 0 from messaging.patient_summaries;
select 'Tijuana owner sees no Juárez events', count(*) = 0 from messaging.conversation_events;
select 'Tijuana owner sees no checks', count(*) = 0 from messaging.summary_entry_checks;
select pg_temp.refused('Tijuana owner cannot write into Juárez''s conversation',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
       values ('a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000003', 'clinic', 'x')$q$);
select pg_temp.refused('Tijuana owner cannot keep a read marker on Juárez''s conversation',
    $q$insert into messaging.read_markers (conversation_id, user_id) values ('a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000003')$q$);
select pg_temp.refused('Tijuana owner cannot write a Juárez summary entry',
    $q$insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'history', 'x', 'f1000000-0000-4000-8000-000000000003', 'front_desk')$q$);
select pg_temp.refused('Tijuana owner cannot confirm a Juárez entry',
    $q$insert into messaging.summary_entry_checks (entry_id, doctor_user_id) values ('5e000000-0000-4000-8000-000000000004', 'f1000000-0000-4000-8000-000000000003')$q$);
-- A listing nobody has claimed: it still gets conversations; nobody reads them but the patient.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
insert into messaging.conversations (id, provider_id, patient_user_id, patient_display_name, opened_by)
    values ('a0000000-0000-4000-8000-0000000000d1', 'c1000000-0000-4000-8000-000000000099', 'b1000000-0000-4000-8000-000000000001', 'Ana Prueba', 'b1000000-0000-4000-8000-000000000001');
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
    values ('a0000000-0000-4000-8000-0000000000d1', 'b1000000-0000-4000-8000-000000000001', 'patient', 'Is anybody there? (test)');
select 'Ana writes to a listing nobody has claimed', count(*) = 1 from messaging.messages where conversation_id = 'a0000000-0000-4000-8000-0000000000d1';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'no clinic sees it', count(*) = 0 from messaging.conversations where id = 'a0000000-0000-4000-8000-0000000000d1';
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'no doctor sees it', count(*) = 0 from messaging.messages where conversation_id = 'a0000000-0000-4000-8000-0000000000d1';
rollback;

-- ============================================================ read markers
begin;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'Dr. López sees only his own read marker', count(*) = 1 and bool_and(user_id = 'e1000000-0000-4000-8000-000000000001') from messaging.read_markers;
select 'unread for him: what came after he last read (the team note and Ana''s question)',
       count(*) = 2 from messaging.messages m
  where m.created_at > (select last_read_at from messaging.read_markers where user_id = 'e1000000-0000-4000-8000-000000000001' and conversation_id = m.conversation_id);
insert into messaging.read_markers (conversation_id, user_id) values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001')
    on conflict (conversation_id, user_id) do update set last_read_at = now();
select 'reading moves his marker', last_read_at > now() - interval '1 minute' from messaging.read_markers where user_id = 'e1000000-0000-4000-8000-000000000001';
select pg_temp.refused('nobody keeps a marker for someone else',
    $q$insert into messaging.read_markers (conversation_id, user_id) values ('a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001') on conflict (conversation_id, user_id) do update set last_read_at = now()$q$);
select pg_temp.refused('nobody opens a marker on a conversation he cannot read',
    $q$insert into messaging.read_markers (conversation_id, user_id) values ('a0000000-0000-4000-8000-000000000002', 'e1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'Ana sees only her own marker', count(*) = 1 and bool_and(user_id = 'b1000000-0000-4000-8000-000000000001') from messaging.read_markers;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk sees only its own marker', count(*) = 1 and bool_and(user_id = 'f1000000-0000-4000-8000-000000000001') from messaging.read_markers;
rollback;

-- ============================================================ the summary, written by the front desk
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
    values ('5a000000-0000-4000-8000-000000000001', 'history', 'No previous implants (test)', 'f1000000-0000-4000-8000-000000000001', 'front_desk'),
           ('5a000000-0000-4000-8000-000000000001', 'reason', 'Wants it done in one trip (test)', 'f1000000-0000-4000-8000-000000000001', 'front_desk');
select 'front desk adds two entries at once', true;
-- She now takes a medication, which replaces "none reported"; then a second one.
insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role, replaces_id)
    values ('5a000000-0000-4000-8000-000000000001', 'medication', 'Metformin 500 mg (test)', 'f1000000-0000-4000-8000-000000000001', 'front_desk', '5e000000-0000-4000-8000-000000000006');
select 'front desk replaces "no medication" with a medication', true;
insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
    values ('5a000000-0000-4000-8000-000000000001', 'medication', 'Lisinopril 10 mg (test)', 'f1000000-0000-4000-8000-000000000001', 'front_desk');
select 'a section holds several entries', count(*) = 3 from messaging.summary_entries where section = 'medication';
select pg_temp.refused('a start known to the month is stored as the first of that month',
    $q$insert into messaging.summary_entries (summary_id, section, body, onset, onset_month_only, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'symptom', 'x', '2026-03-15', true, 'f1000000-0000-4000-8000-000000000001', 'front_desk')$q$);
select pg_temp.refused('a month-only start needs a start',
    $q$insert into messaging.summary_entries (summary_id, section, body, onset_month_only, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'symptom', 'x', true, 'f1000000-0000-4000-8000-000000000001', 'front_desk')$q$);
select pg_temp.refused('front desk cannot write an assessment',
    $q$insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'assessment', 'x', 'f1000000-0000-4000-8000-000000000001', 'front_desk')$q$);
select pg_temp.refused('front desk cannot write as a doctor',
    $q$insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'history', 'x', 'f1000000-0000-4000-8000-000000000001', 'doctor')$q$);
select pg_temp.refused('front desk cannot write as someone else',
    $q$insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'history', 'x', 'f1000000-0000-4000-8000-000000000002', 'front_desk')$q$);
select pg_temp.refused('front desk cannot check an entry (doctors only)',
    $q$insert into messaging.summary_entry_checks (entry_id, doctor_user_id) values ('5e000000-0000-4000-8000-000000000002', 'f1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('front desk cannot start a summary for someone who never wrote to the clinic',
    $q$insert into messaging.patient_summaries (provider_id, patient_user_id) values ('c1000000-0000-4000-8000-000000000001', '99999999-0000-4000-8000-000000000009')$q$);
-- Corrections, retractions, "none reported".
insert into messaging.summary_entries (id, summary_id, section, body, author_user_id, author_role, replaces_id)
    values ('5e000000-0000-4000-8000-000000000010', '5a000000-0000-4000-8000-000000000001', 'allergy', 'Penicillin and amoxicillin (test)', 'f1000000-0000-4000-8000-000000000001', 'front_desk', '5e000000-0000-4000-8000-000000000003');
select 'a correction replaces an entry in the same section', true;
select pg_temp.refused('the same entry cannot be corrected twice (correct the correction instead)',
    $q$insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role, replaces_id)
       values ('5a000000-0000-4000-8000-000000000001', 'allergy', 'x', 'f1000000-0000-4000-8000-000000000001', 'front_desk', '5e000000-0000-4000-8000-000000000003')$q$);
insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role, replaces_id)
    values ('5a000000-0000-4000-8000-000000000001', 'allergy', 'Penicillin, amoxicillin and latex (test)', 'f1000000-0000-4000-8000-000000000001', 'front_desk', '5e000000-0000-4000-8000-000000000010');
select 'a correction of a correction works', true;
select 'current entries: one allergy left after two corrections',
       count(*) = 1 from messaging.summary_entries e
       where section = 'allergy' and not exists (select 1 from messaging.summary_entries r where r.replaces_id = e.id);
select pg_temp.refused('a correction cannot move an entry to another section',
    $q$insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role, replaces_id)
       values ('5a000000-0000-4000-8000-000000000001', 'history', 'x', 'f1000000-0000-4000-8000-000000000001', 'front_desk', '5e000000-0000-4000-8000-000000000004')$q$);
insert into messaging.summary_entries (summary_id, section, kind, author_user_id, author_role, replaces_id)
    values ('5a000000-0000-4000-8000-000000000001', 'logistics', 'retraction', 'f1000000-0000-4000-8000-000000000001', 'front_desk', '5e000000-0000-4000-8000-000000000004');
select 'a retraction withdraws an entry without new text', true;
select pg_temp.refused('a retraction must name the entry it withdraws',
    $q$insert into messaging.summary_entries (summary_id, section, kind, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'symptom', 'retraction', 'f1000000-0000-4000-8000-000000000001', 'front_desk')$q$);
select pg_temp.refused('"none reported" carries no text',
    $q$insert into messaging.summary_entries (summary_id, section, kind, body, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'history', 'none_reported', 'x', 'f1000000-0000-4000-8000-000000000001', 'front_desk')$q$);
select pg_temp.refused('"none reported" is only for history, medication and allergy',
    $q$insert into messaging.summary_entries (summary_id, section, kind, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'symptom', 'none_reported', 'f1000000-0000-4000-8000-000000000001', 'front_desk')$q$);
select pg_temp.refused('an ordinary entry needs text or a message',
    $q$insert into messaging.summary_entries (summary_id, section, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'symptom', 'f1000000-0000-4000-8000-000000000001', 'front_desk')$q$);
rollback;

-- ============================================================ a summary entry resting on a message
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
insert into messaging.summary_entries (summary_id, section, message_id, author_user_id, author_role)
    values ('5a000000-0000-4000-8000-000000000001', 'symptom', '9e000000-0000-4000-8000-000000000005', 'f1000000-0000-4000-8000-000000000001', 'front_desk');
select 'front desk links an entry to Ana''s message alone', true;
insert into messaging.summary_entries (summary_id, section, body, message_id, author_user_id, author_role)
    values ('5a000000-0000-4000-8000-000000000001', 'logistics', 'She wants the X-ray the same day. (test)', '9e000000-0000-4000-8000-000000000005', 'f1000000-0000-4000-8000-000000000001', 'front_desk');
select 'or to a message with her own note under it', true;
insert into messaging.summary_entries (summary_id, section, message_id, author_user_id, author_role)
    values ('5a000000-0000-4000-8000-000000000001', 'logistics', '9e000000-0000-4000-8000-000000000004', 'f1000000-0000-4000-8000-000000000001', 'front_desk');
select 'a doctor''s message Ana can read can be linked too', true;
select pg_temp.refused('a team note cannot be linked',
    $q$insert into messaging.summary_entries (summary_id, section, message_id, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'logistics', '9e000000-0000-4000-8000-000000000010', 'f1000000-0000-4000-8000-000000000001', 'front_desk')$q$);
select pg_temp.refused('another patient''s message cannot be linked',
    $q$insert into messaging.summary_entries (summary_id, section, message_id, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'logistics', '9e000000-0000-4000-8000-000000000007', 'f1000000-0000-4000-8000-000000000001', 'front_desk')$q$);
select pg_temp.refused('Ana''s message to another clinic cannot be linked',
    $q$insert into messaging.summary_entries (summary_id, section, message_id, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'logistics', '9e000000-0000-4000-8000-000000000006', 'f1000000-0000-4000-8000-000000000001', 'front_desk')$q$);
select pg_temp.refused('a message that does not exist cannot be linked',
    $q$insert into messaging.summary_entries (summary_id, section, message_id, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'logistics', '9e000000-0000-4000-8000-0000000000ee', 'f1000000-0000-4000-8000-000000000001', 'front_desk')$q$);
select pg_temp.refused('only an entry rests on a message, not a retraction',
    $q$insert into messaging.summary_entries (summary_id, section, kind, message_id, author_user_id, author_role, replaces_id)
       values ('5a000000-0000-4000-8000-000000000001', 'logistics', 'retraction', '9e000000-0000-4000-8000-000000000005', 'f1000000-0000-4000-8000-000000000001', 'front_desk', '5e000000-0000-4000-8000-000000000004')$q$);
-- The writer must be able to read it: a doctor at the clinic cites any of Ana's messages,
-- on her care team or not; a doctor who left the clinic cites nothing.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'a doctor at Juárez not on Ana''s care team can cite her messages (may_cite)', messaging.may_cite('9e000000-0000-4000-8000-000000000005', '5a000000-0000-4000-8000-000000000001');
select 'but not a team note (may_cite)', not messaging.may_cite('9e000000-0000-4000-8000-000000000010', '5a000000-0000-4000-8000-000000000001');
insert into messaging.summary_entries (summary_id, section, message_id, author_user_id, author_role)
    values ('5a000000-0000-4000-8000-000000000001', 'symptom', '9e000000-0000-4000-8000-000000000005', 'e1000000-0000-4000-8000-000000000002', 'doctor');
select 'Dra. Ruiz cites one in Ana''s summary', true;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001') \g /dev/null
select 'a doctor who left the clinic cannot (may_cite)', not messaging.may_cite('9e000000-0000-4000-8000-000000000005', '5a000000-0000-4000-8000-000000000001');
rollback;

-- ============================================================ who counts as a doctor at the clinic
begin;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'Dr. López is a doctor at Juárez', messaging.is_clinic_doctor('c1000000-0000-4000-8000-000000000001');
select 'but not at Tijuana', not messaging.is_clinic_doctor('c1000000-0000-4000-8000-000000000002');
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'Dra. Ruiz, on no care team, is a doctor at Juárez too', messaging.is_clinic_doctor('c1000000-0000-4000-8000-000000000001');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk is not a doctor there', not messaging.is_clinic_doctor('c1000000-0000-4000-8000-000000000001');
select pg_temp.act_as('e1000000-0000-4000-8000-000000000003', '{d1000000-0000-4000-8000-000000000003}', '{d1000000-0000-4000-8000-000000000003:d1000000-0000-4000-8000-000000000003}') \g /dev/null
select 'Dra. Soto is the doctor of her own listing, and of nothing at Juárez',
       messaging.is_clinic_doctor('d1000000-0000-4000-8000-000000000003') and not messaging.is_clinic_doctor('c1000000-0000-4000-8000-000000000001');
select pg_temp.act_as('99999999-0000-4000-8000-000000000009') \g /dev/null
select 'a stranger is nobody''s doctor', not messaging.is_clinic_doctor('c1000000-0000-4000-8000-000000000001');
rollback;

-- ============================================================ summary over time
-- Ending: a symptom resolved, a medication stopped. Still true: another dated check, doctors only.
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
insert into messaging.summary_entries (summary_id, section, kind, body, ended_on, author_user_id, author_role, replaces_id)
    values ('5a000000-0000-4000-8000-000000000001', 'symptom', 'ended', 'Gone after the cleaning (test)', '2026-11-01', 'f1000000-0000-4000-8000-000000000001', 'front_desk', '5e000000-0000-4000-8000-000000000002');
select 'the front desk marks Ana''s symptom resolved', true;
select pg_temp.refused('an ended entry needs the month it ended',
    $q$insert into messaging.summary_entries (summary_id, section, kind, author_user_id, author_role, replaces_id) values ('5a000000-0000-4000-8000-000000000001', 'logistics', 'ended', 'f1000000-0000-4000-8000-000000000001', 'front_desk', '5e000000-0000-4000-8000-000000000004')$q$);
select pg_temp.refused('allergies don''t end',
    $q$insert into messaging.summary_entries (summary_id, section, kind, ended_on, author_user_id, author_role, replaces_id) values ('5a000000-0000-4000-8000-000000000001', 'allergy', 'ended', '2026-11-01', 'f1000000-0000-4000-8000-000000000001', 'front_desk', '5e000000-0000-4000-8000-000000000003')$q$);
select pg_temp.refused('"none reported" can''t be ended',
    $q$insert into messaging.summary_entries (summary_id, section, kind, ended_on, author_user_id, author_role, replaces_id) values ('5a000000-0000-4000-8000-000000000001', 'medication', 'ended', '2026-11-01', 'f1000000-0000-4000-8000-000000000001', 'front_desk', '5e000000-0000-4000-8000-000000000006')$q$);
select pg_temp.refused('a symptom already resolved can''t be resolved again',
    $q$insert into messaging.summary_entries (summary_id, section, kind, ended_on, author_user_id, author_role, replaces_id) values ('5a000000-0000-4000-8000-000000000001', 'symptom', 'ended', '2026-11-01', 'f1000000-0000-4000-8000-000000000001', 'front_desk', (select id from messaging.summary_entries where kind = 'ended'))$q$);
insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role, replaces_id)
    values ('5a000000-0000-4000-8000-000000000001', 'symptom', 'Pain when chewing on the left side', 'f1000000-0000-4000-8000-000000000001', 'front_desk', (select id from messaging.summary_entries where kind = 'ended'));
select 'bringing it back is an entry that replaces the end', true;
select pg_temp.refused('the front desk cannot confirm "still true" (a doctor checks)',
    $q$insert into messaging.summary_entry_checks (entry_id, doctor_user_id) values ('5e000000-0000-4000-8000-000000000004', 'f1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
insert into messaging.summary_entry_checks (entry_id, doctor_user_id) values ('5e000000-0000-4000-8000-000000000004', 'e1000000-0000-4000-8000-000000000001');
select 'Dr. López confirms the logistics are still true', count(*) = 1 from messaging.summary_entry_checks where entry_id = '5e000000-0000-4000-8000-000000000004';
select pg_temp.refused('nobody confirms as someone else',
    $q$insert into messaging.summary_entry_checks (entry_id, doctor_user_id) values ('5e000000-0000-4000-8000-000000000004', 'f1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused('Ana cannot confirm her own entries (a doctor checks)',
    $q$insert into messaging.summary_entry_checks (entry_id, doctor_user_id) values ('5e000000-0000-4000-8000-000000000004', 'b1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'Tijuana owner sees none of Ana''s checks', count(*) = 0 from messaging.summary_entry_checks;
select pg_temp.refused('Tijuana owner cannot confirm a Juárez entry',
    $q$insert into messaging.summary_entry_checks (entry_id, doctor_user_id) values ('5e000000-0000-4000-8000-000000000004', 'f1000000-0000-4000-8000-000000000003')$q$);
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
insert into messaging.summary_entry_checks (entry_id, doctor_user_id) values ('5e000000-0000-4000-8000-000000000004', 'e1000000-0000-4000-8000-000000000002');
select 'Dra. Ruiz, a doctor at Juárez not on Ana''s care team, confirms her entries too', count(*) = 2 from messaging.summary_entry_checks where entry_id = '5e000000-0000-4000-8000-000000000004';
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002') \g /dev/null
select pg_temp.refused('having left the clinic, she cannot',
    $q$insert into messaging.summary_entry_checks (entry_id, doctor_user_id) values ('5e000000-0000-4000-8000-000000000003', 'e1000000-0000-4000-8000-000000000002')$q$);
rollback;

-- ============================================================ a clinic's owner is not its doctor
begin;
-- Clínica Demo Juárez has a doctor on a care team, so it is a clinic. Its owner calling the
-- listing "one doctor" (a doctor link from the listing to itself) must not open the assessments.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000002', '{c1000000-0000-4000-8000-000000000001}', '{c1000000-0000-4000-8000-000000000001:c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the clinic''s owner, passing as its doctor, still sees no assessment', count(*) = 0 from messaging.summary_entries where section = 'assessment';
select 'but reads the whole conversation, doctors included', count(*) = 8 from messaging.messages;
select 'it is not a doctor at its own clinic', not messaging.is_clinic_doctor('c1000000-0000-4000-8000-000000000001');
select pg_temp.refused('the clinic''s owner cannot write an assessment that way',
    $q$insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'assessment', 'x', 'f1000000-0000-4000-8000-000000000002', 'doctor')$q$);
select pg_temp.refused('nor check an entry as a doctor',
    $q$insert into messaging.summary_entry_checks (entry_id, doctor_user_id) values ('5e000000-0000-4000-8000-000000000002', 'f1000000-0000-4000-8000-000000000002')$q$);
rollback;

-- ============================================================ Dra. Soto, her own listing
begin;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000003', '{d1000000-0000-4000-8000-000000000003}', '{d1000000-0000-4000-8000-000000000003:d1000000-0000-4000-8000-000000000003}') \g /dev/null
select 'Dra. Soto sees her conversation with Luis', count(*) = 1 and bool_and(id = 'a0000000-0000-4000-8000-000000000005') from messaging.conversations;
select 'and reads its message', count(*) = 1 from messaging.messages;
select 'she sees nothing of Ana or the Juárez clinic', count(*) = 0 from messaging.messages where conversation_id <> 'a0000000-0000-4000-8000-000000000005';
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id, mentions)
    values ('a0000000-0000-4000-8000-000000000005', 'e1000000-0000-4000-8000-000000000003', 'clinic', 'Yes, I do. (test)', 'd1000000-0000-4000-8000-000000000003', '{d1000000-0000-4000-8000-000000000003}');
select 'Dra. Soto answers as the listing''s own doctor', true;
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
    values ('a0000000-0000-4000-8000-000000000005', 'e1000000-0000-4000-8000-000000000003', 'clinic', 'Please bring your X-rays. (test)');
select 'and as the front desk of her own listing', true;
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, team_only)
    values ('a0000000-0000-4000-8000-000000000005', 'e1000000-0000-4000-8000-000000000003', 'clinic', 'Note to self. (test team note)', true);
select 'she can write a team note', true;
select pg_temp.refused('Dra. Soto cannot write as another listing''s doctor',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id)
       values ('a0000000-0000-4000-8000-000000000005', 'e1000000-0000-4000-8000-000000000003', 'clinic', 'x', 'd1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('Dra. Soto cannot mention Dr. López, who is not on this care team',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, mentions)
       values ('a0000000-0000-4000-8000-000000000005', 'e1000000-0000-4000-8000-000000000003', 'clinic', 'x', '{d1000000-0000-4000-8000-000000000001}')$q$);
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000005', 'closed', 'not_a_fit') \g /dev/null
select 'Dra. Soto closes the conversation: not a fit', status = 'closed' and close_reason = 'not_a_fit' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000005';
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000005', 'open') \g /dev/null
select 'and opens it again', status = 'open' and close_reason is null from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000005';
select pg_temp.refused('Dra. Soto cannot add her own listing to its care team', $q$select messaging.add_doctor('a0000000-0000-4000-8000-000000000005', 'd1000000-0000-4000-8000-000000000003')$q$);
select pg_temp.refused('nor remove a doctor who was never on it', $q$select messaging.remove_doctor('a0000000-0000-4000-8000-000000000005', 'd1000000-0000-4000-8000-000000000003')$q$);
insert into messaging.patient_summaries (id, provider_id, patient_user_id) values ('5a000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-000000000002');
insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
    values ('5a000000-0000-4000-8000-000000000002', 'assessment', 'Knee pain, needs examination (test)', 'e1000000-0000-4000-8000-000000000003', 'doctor');
select 'Dra. Soto starts Luis''s summary and writes an assessment', true;
insert into messaging.summary_entries (summary_id, section, message_id, author_user_id, author_role)
    values ('5a000000-0000-4000-8000-000000000002', 'symptom', '9e000000-0000-4000-8000-000000000008', 'e1000000-0000-4000-8000-000000000003', 'doctor');
select 'and links a symptom to Luis''s message', true;
select 'a doctor with her own listing is its doctor', messaging.is_clinic_doctor('d1000000-0000-4000-8000-000000000003');
-- Once another doctor is on a care team there, the listing is a clinic: she is its front desk.
select 'Dra. Soto adds Dra. Ruiz to Luis', messaging.add_doctor('a0000000-0000-4000-8000-000000000005', 'd1000000-0000-4000-8000-000000000002') = 'added';
select 'now the listing is a clinic: she is no longer its doctor by her own listing', not messaging.is_clinic_doctor('d1000000-0000-4000-8000-000000000003');
select 'she still sees the summary, and the assessment she wrote herself', (select count(*) from messaging.summary_entries where section = 'assessment') = 1
       and (select count(*) from messaging.summary_entries) = 2;
select pg_temp.refused('and cannot write an assessment as a doctor',
    $q$insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000002', 'assessment', 'x', 'e1000000-0000-4000-8000-000000000003', 'doctor')$q$);
-- Dra. Ruiz, with a link to Dra. Soto's listing, is a doctor there.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002,d1000000-0000-4000-8000-000000000003:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'Dra. Ruiz, linked to Dra. Soto''s listing, sees the conversation', count(*) = 1 from messaging.conversations where provider_id = 'd1000000-0000-4000-8000-000000000003';
select 'reads all of it, the team note included', count(*) = 4 from messaging.messages where conversation_id = 'a0000000-0000-4000-8000-000000000005';
select 'is a doctor there, and sees the assessment', messaging.is_clinic_doctor('d1000000-0000-4000-8000-000000000003')
       and (select count(*) from messaging.summary_entries where section = 'assessment' and summary_id = '5a000000-0000-4000-8000-000000000002') = 1;
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id)
    values ('a0000000-0000-4000-8000-000000000005', 'e1000000-0000-4000-8000-000000000002', 'clinic', 'I will examine the knee. (test)', 'd1000000-0000-4000-8000-000000000002');
select 'and writes there under her name', true;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'without the link to Dra. Soto she sees nothing of it', count(*) = 0 from messaging.conversations where provider_id = 'd1000000-0000-4000-8000-000000000003';
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select 'Luis sees Dra. Ruiz is on his care team there', count(*) = 1 from messaging.care_team where practitioner_id = 'd1000000-0000-4000-8000-000000000002';
select 'and reads the answers under the names that wrote them',
       count(*) filter (where sender_practitioner_id = 'd1000000-0000-4000-8000-000000000003') = 1 and count(*) filter (where sender_side = 'clinic' and sender_practitioner_id is null) = 1
  from messaging.messages where sender_side = 'clinic';
select 'Luis sees none of the team notes there', count(*) = 0 from messaging.messages where team_only;
select 'Luis reads his whole summary, assessment included', count(*) = 2 from messaging.summary_entries;
-- Dra. Ruiz writes an assessment there; then Dra. Soto takes her off. The listing stays a clinic:
-- Dra. Soto, who runs it, never reads Dra. Ruiz's assessment, before or after.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{d1000000-0000-4000-8000-000000000003:d1000000-0000-4000-8000-000000000002}') \g /dev/null
insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
    values ('5a000000-0000-4000-8000-000000000002', 'assessment', 'Likely a meniscus tear. (test)', 'e1000000-0000-4000-8000-000000000002', 'doctor');
select pg_temp.act_as('e1000000-0000-4000-8000-000000000003', '{d1000000-0000-4000-8000-000000000003}', '{d1000000-0000-4000-8000-000000000003:d1000000-0000-4000-8000-000000000003}') \g /dev/null
select 'Dra. Soto does not read Dra. Ruiz''s assessment', (select count(*) from messaging.summary_entries where section = 'assessment') = 1;
select messaging.remove_doctor('a0000000-0000-4000-8000-000000000005', 'd1000000-0000-4000-8000-000000000002') \g /dev/null
select 'Dra. Ruiz taken off: the listing is still a clinic, and Dra. Soto still reads only her own assessment',
       not messaging.is_clinic_doctor('d1000000-0000-4000-8000-000000000003')
       and (select count(*) from messaging.summary_entries where section = 'assessment') = 1
       and (select bool_and(author_user_id = 'e1000000-0000-4000-8000-000000000003') from messaging.summary_entries where section = 'assessment');
rollback;

-- ============================================================ assessments on a doctor's own listing
-- A doctor linked to Dra. Soto's listing writes an assessment without ever being on a care team
-- (ADR 0022 lets her). If the link ends and the listing is "one doctor" again (an 'L:L' link
-- for whoever runs it), the one who runs it reads only the assessments they wrote.
begin;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000003', '{d1000000-0000-4000-8000-000000000003}', '{d1000000-0000-4000-8000-000000000003:d1000000-0000-4000-8000-000000000003}') \g /dev/null
insert into messaging.patient_summaries (id, provider_id, patient_user_id) values ('5a000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-000000000002');
insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
    values ('5a000000-0000-4000-8000-000000000003', 'assessment', 'Knee pain, needs examination (test)', 'e1000000-0000-4000-8000-000000000003', 'doctor');
-- While Dra. Ruiz is linked, the listing is a clinic: Dra. Soto runs it as its front desk (no 'L:L').
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{d1000000-0000-4000-8000-000000000003:d1000000-0000-4000-8000-000000000002}') \g /dev/null
insert into messaging.summary_entries (summary_id, section, body, author_user_id, author_role)
    values ('5a000000-0000-4000-8000-000000000003', 'assessment', 'Likely a meniscus tear. (test)', 'e1000000-0000-4000-8000-000000000002', 'doctor');
select 'Dra. Ruiz, linked to the listing and on no care team, writes an assessment and reads both',
       count(*) = 2 from messaging.summary_entries where summary_id = '5a000000-0000-4000-8000-000000000003' and section = 'assessment';
select 'no doctor other than the listing has been on a care team there', not messaging.listing_had_other_doctors('d1000000-0000-4000-8000-000000000003');
select pg_temp.act_as('e1000000-0000-4000-8000-000000000003', '{d1000000-0000-4000-8000-000000000003}') \g /dev/null
select 'as its front desk, Dra. Soto reads only her own assessment',
       count(*) = 1 and bool_and(author_user_id = 'e1000000-0000-4000-8000-000000000003')
  from messaging.summary_entries where summary_id = '5a000000-0000-4000-8000-000000000003' and section = 'assessment';
-- Dra. Ruiz's link ends and the listing is set back to "one doctor": Dra. Soto gets 'L:L' again.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000003', '{d1000000-0000-4000-8000-000000000003}', '{d1000000-0000-4000-8000-000000000003:d1000000-0000-4000-8000-000000000003}') \g /dev/null
select 'with the listing "one doctor" again, Dra. Soto still reads only her own assessment, not Dra. Ruiz''s',
       count(*) = 1 and bool_and(author_user_id = 'e1000000-0000-4000-8000-000000000003')
  from messaging.summary_entries where summary_id = '5a000000-0000-4000-8000-000000000003' and section = 'assessment';
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002') \g /dev/null
select 'Dra. Ruiz, her link ended, reads nothing there', count(*) = 0 from messaging.summary_entries where summary_id = '5a000000-0000-4000-8000-000000000003';
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select 'Luis reads both assessments, his own summary', count(*) = 2 from messaging.summary_entries where summary_id = '5a000000-0000-4000-8000-000000000003' and section = 'assessment';
rollback;

-- ============================================================ alerts: who keeps which contacts
begin;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused('Ana cannot add a number to the clinic''s alerts',
    $q$insert into messaging.alert_contacts (owner_kind, owner_id, channel, value, added_by)
       values ('listing', 'c1000000-0000-4000-8000-000000000001', 'phone', '+12025550000', 'b1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('Ana cannot write an alert herself',
    $q$insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source)
       values ('a0000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000002', 'listing', 'c1000000-0000-4000-8000-000000000002', 'patient_wrote', 'phone', '+12025550000', 'settings')$q$);
select pg_temp.refused('nobody marks an alert sent by hand', $q$update messaging.alerts set sent_at = now()$q$);
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk sees the clinic''s two alert contacts and nobody else''s', count(*) = 2 from messaging.alert_contacts;
insert into messaging.alert_contacts (owner_kind, owner_id, channel, value, added_by)
    values ('listing', 'c1000000-0000-4000-8000-000000000001', 'phone', '+12025550155', 'f1000000-0000-4000-8000-000000000001');
select 'the front desk adds a number', count(*) = 3 from messaging.alert_contacts;
select pg_temp.refused('the front desk cannot add to a doctor''s alert contacts',
    $q$insert into messaging.alert_contacts (owner_kind, owner_id, channel, value, added_by)
       values ('listing', 'd1000000-0000-4000-8000-000000000001', 'phone', '+12025550156', 'f1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('the front desk cannot set a patient''s alert e-mail',
    $q$insert into messaging.alert_contacts (owner_kind, owner_id, channel, value, added_by)
       values ('patient', 'b1000000-0000-4000-8000-000000000002', 'email', 'x@y.example', 'f1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('the front desk cannot add as someone else',
    $q$insert into messaging.alert_contacts (owner_kind, owner_id, channel, value, added_by)
       values ('listing', 'c1000000-0000-4000-8000-000000000001', 'phone', '+12025550157', 'f1000000-0000-4000-8000-000000000002')$q$);
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'a doctor sees none of the clinic''s alert contacts', count(*) = 0 from messaging.alert_contacts;
insert into messaging.alert_contacts (owner_kind, owner_id, channel, value, added_by)
    values ('listing', 'd1000000-0000-4000-8000-000000000001', 'phone', '+12025550142', 'e1000000-0000-4000-8000-000000000001');
select 'a doctor keeps their own', count(*) = 1 from messaging.alert_contacts;
select pg_temp.refused('a doctor cannot add to the clinic''s alert contacts',
    $q$insert into messaging.alert_contacts (owner_kind, owner_id, channel, value, added_by)
       values ('listing', 'c1000000-0000-4000-8000-000000000001', 'phone', '+12025550143', 'e1000000-0000-4000-8000-000000000001')$q$);
delete from messaging.alert_contacts where owner_id = 'c1000000-0000-4000-8000-000000000001';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'a doctor''s delete does not reach the clinic''s list', count(*) = 3 from messaging.alert_contacts;
select 'the front desk does not see the doctor''s number', count(*) = 0 from messaging.alert_contacts where owner_id = 'd1000000-0000-4000-8000-000000000001';
-- A patient's own e-mail, kept by the patient's own call.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select messaging.remember_patient_email('luis.nuevo@pacientes-demo.example') \g /dev/null
select messaging.remember_patient_email('luis.nuevo2@pacientes-demo.example') \g /dev/null
select messaging.remember_patient_email('x') \g /dev/null
select 'a patient keeps one e-mail, the newest; a nonsense one is ignored',
       count(*) = 1 and bool_and(value = 'luis.nuevo2@pacientes-demo.example') from messaging.alert_contacts;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the clinic never sees a patient''s e-mail', count(*) = 0 from messaging.alert_contacts where owner_kind = 'patient';
rollback;

-- ============================================================ alerts: the patient writes
begin;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused('Ana cannot have herself alerted as if the clinic had answered',
    $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000002', 'clinic_wrote')$q$);
select pg_temp.refused('Ana cannot raise a "mentioned" alert', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'mentioned', null, null, 'c1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('Ana cannot raise a "connected" alert', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'connected', null, null, 'd1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('there is no other reason', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'shout')$q$);
select pg_temp.refused('Ana cannot alert a clinic about Luis''s conversation', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000003', 'patient_wrote')$q$);
select pg_temp.refused('Ana cannot alert Dra. Ruiz, who is not on her care team', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote', null, null, 'd1000000-0000-4000-8000-000000000002')$q$);
select pg_temp.refused('Ana cannot alert a stranger', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote', null, null, '99999999-0000-4000-8000-000000000009')$q$);
select pg_temp.refused('Ana cannot alert about a conversation that does not exist',
    $q$select messaging.queue_alert('a0000000-0000-4000-8000-0000000000ee', 'patient_wrote')$q$);
select pg_temp.wrote('a0000000-0000-4000-8000-000000000002', '{}') \g /dev/null
select 'a listing with no alert contacts: the alert asks for the listing''s own phone and e-mail',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000002', 'patient_wrote')->>'status' = 'needs_listing';
select 'with the listing''s phone, Tijuana is told',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000002', 'patient_wrote', '[{"channel":"phone","value":"+12135550100"},{"channel":"fax","value":"x"}]')->>'status' = 'queued';
select 'writing again is not a second alert', messaging.queue_alert('a0000000-0000-4000-8000-000000000002', 'patient_wrote')->>'status' = 'waiting';
select 'Ana cannot see the clinic''s alert', count(*) = 0 from messaging.alerts;
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001', '{d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'her message to Clínica Juárez goes to the clinic''s own list (2 places)',
       jsonb_array_length(messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote')->'alerts') = 2;
select 'a mention of Dr. López, who has nothing of his own, asks for his listing',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote', null, null, 'd1000000-0000-4000-8000-000000000001')->>'status' = 'needs_listing';
select 'with his listing''s phone, he is told',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote', '[{"channel":"phone","value":"+12025550199"}]', null, 'd1000000-0000-4000-8000-000000000001')->>'status' = 'queued';
select 'and not told twice', messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote', null, null, 'd1000000-0000-4000-8000-000000000001')->>'status' = 'waiting';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'the Tijuana owner sees the one alert for their listing, on the phone only',
       count(*) = 1 and bool_and(channel = 'phone' and source = 'listing' and cleared_at is null) from messaging.alerts;
insert into messaging.read_markers (conversation_id, user_id) values ('a0000000-0000-4000-8000-000000000002', 'f1000000-0000-4000-8000-000000000003');
select 'opening the conversation clears its alert', count(*) = 0 from messaging.alerts where cleared_at is null;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk sees its two alerts, not Tijuana''s or Dr. López''s', count(*) = 2 and bool_and(source = 'settings' and recipient_id = 'c1000000-0000-4000-8000-000000000001') from messaging.alerts;
rollback;

-- ============================================================ alerts: who clears what, and a doctor with nothing of their own
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002') \g /dev/null
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001', '{d1000000-0000-4000-8000-000000000001,d1000000-0000-4000-8000-000000000002}') \g /dev/null
select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote') \g /dev/null
select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote', '[{"channel":"phone","value":"+12025550199"}]', null, 'd1000000-0000-4000-8000-000000000001') \g /dev/null
select 'Ana mentions Dra. Ruiz, who has no contacts and no listing phone: the clinic hears',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote', '[]', null, 'd1000000-0000-4000-8000-000000000002')->>'status' = 'queued';
insert into messaging.read_markers (conversation_id, user_id) values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001')
    on conflict (conversation_id, user_id) do update set last_read_at = now();
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'Ana''s reading clears nothing of the clinic''s: the front desk sees 4 waiting (its 2, and 2 for Dra. Ruiz that came to the clinic)',
       count(*) = 4 and bool_and(cleared_at is null) from messaging.alerts;
select 'the ones for Dra. Ruiz say they came to the clinic', count(*) = 2 from messaging.alerts where recipient_id = 'd1000000-0000-4000-8000-000000000002' and source = 'clinic';
select 'the front desk does not see the alert for Dr. López''s own phone', count(*) = 0 from messaging.alerts where recipient_id = 'd1000000-0000-4000-8000-000000000001';
insert into messaging.read_markers (conversation_id, user_id) values ('a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001')
    on conflict (conversation_id, user_id) do update set last_read_at = now();
select 'the front desk reading clears its own and those that came to it for a doctor', count(*) = 0 from messaging.alerts where cleared_at is null;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'Dr. López still has his own alert waiting (the front desk''s reading did not clear it)',
       count(*) = 1 and bool_and(recipient_id = 'd1000000-0000-4000-8000-000000000001' and cleared_at is null) from messaging.alerts;
insert into messaging.read_markers (conversation_id, user_id) values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001')
    on conflict (conversation_id, user_id) do update set last_read_at = now();
select 'his reading clears it', count(*) = 0 from messaging.alerts where cleared_at is null;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001', '{}') \g /dev/null
select 'Ana writes again: the front desk is told again, as the earlier alert was cleared',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote')->>'status' = 'queued';
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
insert into messaging.read_markers (conversation_id, user_id) values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001')
    on conflict (conversation_id, user_id) do update set last_read_at = now();
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'a doctor''s reading does not clear the front desk''s alert', count(*) = 2 from messaging.alerts where cleared_at is null;
insert into messaging.read_markers (conversation_id, user_id) values ('a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001')
    on conflict (conversation_id, user_id) do update set last_read_at = now();
select 'the front desk''s reading does', count(*) = 0 from messaging.alerts where cleared_at is null;
rollback;

-- ============================================================ alerts: the clinic writes
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused('the front desk cannot raise a "patient wrote" alert', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000003', 'patient_wrote')$q$);
select pg_temp.refused('nor tell the patient of another clinic''s answer', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000002', 'clinic_wrote')$q$);
select pg_temp.refused('nor mention a doctor who is not on the care team', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'mentioned', null, null, 'd1000000-0000-4000-8000-000000000002')$q$);
select pg_temp.refused('nor a stranger', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'mentioned', null, null, '99999999-0000-4000-8000-000000000009')$q$);
select pg_temp.refused('"connected" needs the doctor', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'connected')$q$);
select pg_temp.refused('"connected" is not for the listing itself', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'connected', null, null, 'c1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('"connected" is not for a doctor who is not on the care team', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'connected', null, null, 'd1000000-0000-4000-8000-000000000002')$q$);
select pg_temp.wrote('a0000000-0000-4000-8000-000000000003', '{}') \g /dev/null
select 'the clinic answered Luis: he is told at his account''s e-mail',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000003', 'clinic_wrote')->'alerts'->0->>'to' = 'luis.ejemplo@pacientes-demo.example';
select 'telling him again while he has not read it is not a second alert', messaging.queue_alert('a0000000-0000-4000-8000-000000000003', 'clinic_wrote')->>'status' = 'waiting';
select 'the front desk does not see the alert that went to Luis', count(*) = 0 from messaging.alerts where recipient_kind = 'patient';
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001', '{d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk asks Dr. López, on the care team: he has no contacts yet',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'mentioned', null, null, 'd1000000-0000-4000-8000-000000000001')->>'status' = 'needs_listing';
select 'then with his listing it is queued',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'mentioned', '[{"channel":"email","value":"lopez@clinica-demo.example"}]', null, 'd1000000-0000-4000-8000-000000000001')->>'status' = 'queued';
-- "Connected".
select 'asking to alert a doctor who was added days ago tells nobody',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'connected', null, null, 'd1000000-0000-4000-8000-000000000001')->>'status' = 'nothing_new';
select messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002') \g /dev/null
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'a colleague who did not add her cannot make her "connected" news',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'connected', null, null, 'd1000000-0000-4000-8000-000000000002')->>'status' = 'nothing_new';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the one who added Dra. Ruiz tells her: with nothing of her own, the clinic hears',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'connected', '[]', null, 'd1000000-0000-4000-8000-000000000002')->>'status' = 'queued';
select 'each add is told once', messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'connected', '[]', null, 'd1000000-0000-4000-8000-000000000002')->>'status' = 'nothing_new';
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'Dr. López adds Dra. Soto himself', messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000003') = 'added';
select 'and tells her at her listing''s phone',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'connected', '[{"channel":"phone","value":"+12025550303"}]', null, 'd1000000-0000-4000-8000-000000000003')->'alerts'->0->>'to' = '+12025550303';
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'Dr. López asks the front desk for something (mentioned)',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'mentioned', null, null, 'c1000000-0000-4000-8000-000000000001')->>'status' = 'queued';
select 'he answers Ana: she is told', messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'clinic_wrote')->>'status' = 'queued';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002') \g /dev/null
select pg_temp.refused('a doctor taken off cannot be told he is connected', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'connected', null, null, 'd1000000-0000-4000-8000-000000000002')$q$);
insert into messaging.read_markers (conversation_id, user_id) values ('a0000000-0000-4000-8000-000000000003', 'f1000000-0000-4000-8000-000000000001');
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select 'Luis sees the alert that was for him, still waiting after the front desk read the conversation',
       count(*) = 1 and bool_and(recipient_kind = 'patient' and source = 'account' and cleared_at is null) from messaging.alerts;
select pg_temp.refused('Luis cannot raise "the clinic answered" himself', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000003', 'clinic_wrote')$q$);
insert into messaging.read_markers (conversation_id, user_id) values ('a0000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-000000000002');
select 'Luis opening it clears his alert', count(*) = 0 from messaging.alerts where cleared_at is null;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002') \g /dev/null
select pg_temp.refused('Dra. Ruiz, having left the clinic, cannot alert about Luis''s conversation', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000003', 'clinic_wrote')$q$);
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused('the Tijuana owner cannot answer at Juárez', $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'clinic_wrote')$q$);
-- At Tijuana, the clinic with nothing of its own either: the listing's public contact is used.
select 'the Tijuana owner adds Dra. Ruiz to Ana', messaging.add_doctor('a0000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000002') = 'added';
select 'and tells her, through the clinic''s public listing, as she and the clinic have nothing set up',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000002', 'connected', '[]', '[{"channel":"email","value":"info@dental-demo.example"},{"channel":"fax","value":"x"}]', 'd1000000-0000-4000-8000-000000000002')->'alerts'->0->>'to' = 'info@dental-demo.example';
rollback;

-- ============================================================ alerts: adding a doctor again is news again
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002') \g /dev/null
select messaging.remove_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002') \g /dev/null
select 'adding her again after taking her off', messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002') = 'readded';
select 'the front desk tells her, once',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'connected', '[]', null, 'd1000000-0000-4000-8000-000000000002')->>'status' = 'queued'
       and messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'connected', '[]', null, 'd1000000-0000-4000-8000-000000000002')->>'status' = 'nothing_new';
select 'the history reads connected, disconnected, reconnected, with her named in each',
       array_agg(kind order by id) = array['connected', 'disconnected', 'reconnected'] and bool_and(practitioner_id = 'd1000000-0000-4000-8000-000000000002')
  from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001' and practitioner_id = 'd1000000-0000-4000-8000-000000000002';
rollback;

-- ============================================================ alerts: only a party to the conversation records the outcome
begin;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001', '{}') \g /dev/null
select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote')->'alerts'->0->>'id' as alert_id \gset
select pg_temp.act_as('99999999-0000-4000-8000-000000000009') \g /dev/null
select messaging.alert_sent(:'alert_id', null, false) \g /dev/null
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select messaging.alert_sent(:'alert_id', null, false) \g /dev/null
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select messaging.alert_sent(:'alert_id', null, false) \g /dev/null
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'a stranger, another clinic and a doctor not on the patient cannot mark an alert as sent', sent_at is null from messaging.alerts where id = :'alert_id';
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select messaging.alert_sent(:'alert_id', null, true) \g /dev/null
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'whoever triggered it can', sent_at is not null and sent_test from messaging.alerts where id = :'alert_id';
select messaging.alert_sent(:'alert_id', 'a failure', false) \g /dev/null
select 'an alert already sent is left alone', sent_at is not null and sent_test and send_error is null from messaging.alerts where id = :'alert_id';
select pg_temp.wrote('a0000000-0000-4000-8000-000000000003', '{}') \g /dev/null
select messaging.queue_alert('a0000000-0000-4000-8000-000000000003', 'clinic_wrote')->'alerts'->0->>'id' as alert2 \gset
select messaging.alert_sent(:'alert2', 'the provider was down and this is a very long reason to give that goes past sixty characters easily', false) \g /dev/null
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select 'the patient sees the failure was recorded, in at most 60 characters',
       sent_at is null and char_length(send_error) = 60 from messaging.alerts where id = :'alert2';
rollback;

-- ============================================================ the audit log
begin;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused('the API cannot read the audit log', $q$select count(*) from messaging.audit_log$q$);
insert into messaging.audit_log (actor_user_id, action, conversation_id) values ('b1000000-0000-4000-8000-000000000001', 'conversation.open', 'a0000000-0000-4000-8000-000000000001');
select 'audit insert as yourself works', true;
insert into messaging.audit_log (actor_user_id, action, conversation_id, message_id)
    values ('b1000000-0000-4000-8000-000000000001', 'message.take_back', 'a0000000-0000-4000-8000-000000000001', '9e000000-0000-4000-8000-000000000005');
select 'taking a message back is an action the log knows', true;
insert into messaging.audit_log (actor_user_id, action, conversation_id, detail)
    values ('b1000000-0000-4000-8000-000000000001', 'access.refused', 'a0000000-0000-4000-8000-000000000003', 'GET /v1/threads/:id 404');
select 'a refusal is recorded too', true;
select pg_temp.refused('audit insert as someone else is refused',
    $q$insert into messaging.audit_log (actor_user_id, action) values ('b1000000-0000-4000-8000-000000000002', 'conversation.list')$q$);
select pg_temp.refused('the log knows only its own actions',
    $q$insert into messaging.audit_log (actor_user_id, action) values ('b1000000-0000-4000-8000-000000000001', 'message.read_everything')$q$);
select pg_temp.refused('nobody edits the log', $q$update messaging.audit_log set action = 'conversation.list'$q$);
select pg_temp.refused('nobody deletes from the log', $q$delete from messaging.audit_log$q$);
-- Whose information it was and when are the database's: a row naming a conversation or a
-- summary is about its patient, whatever the API sends, and is dated now.
insert into messaging.audit_log (actor_user_id, action, conversation_id, patient_user_id, request_id)
    values ('b1000000-0000-4000-8000-000000000001', 'conversation.open', 'a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000002', 'audit-test-1');
insert into messaging.audit_log (actor_user_id, action, summary_id, request_id)
    values ('b1000000-0000-4000-8000-000000000001', 'summary.open', '5a000000-0000-4000-8000-000000000001', 'audit-test-2');
insert into messaging.audit_log (actor_user_id, action, patient_user_id, request_id)
    values ('b1000000-0000-4000-8000-000000000001', 'consent.give', 'b1000000-0000-4000-8000-000000000001', 'audit-test-3');
select pg_temp.refused('the API cannot date an audit row',
    $q$insert into messaging.audit_log (actor_user_id, action, at) values ('b1000000-0000-4000-8000-000000000001', 'conversation.list', now() - interval '1 year')$q$);
select pg_temp.refused_with('the API cannot ask whose conversation a conversation is',
    $q$select messaging.audit_patient('a0000000-0000-4000-8000-000000000003', null)$q$, '42501');
reset role;
select 'an audit row is about the patient of its conversation, not who the API named',
       (select patient_user_id from messaging.audit_log where request_id = 'audit-test-1') = 'b1000000-0000-4000-8000-000000000001';
select 'or of its summary', (select patient_user_id from messaging.audit_log where request_id = 'audit-test-2') = 'b1000000-0000-4000-8000-000000000001';
select 'with neither, it is who the API named', (select patient_user_id from messaging.audit_log where request_id = 'audit-test-3') = 'b1000000-0000-4000-8000-000000000001';
select 'and every row is dated now', (select bool_and(at = now()) from messaging.audit_log where request_id like 'audit-test-%');
set role messaging_app;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
insert into messaging.audit_log (actor_user_id, action, conversation_id, provider_id) values ('e1000000-0000-4000-8000-000000000001', 'conversation.open', 'a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001');
select 'a doctor''s audit row works the same', true;
insert into messaging.audit_log (actor_user_id, action, conversation_id, message_id, provider_id)
    values ('e1000000-0000-4000-8000-000000000001', 'message.flag', 'a0000000-0000-4000-8000-000000000001', '9e000000-0000-4000-8000-000000000005', 'c1000000-0000-4000-8000-000000000001');
select 'flagging a message is an action the log knows', true;
insert into messaging.audit_log (actor_user_id, action, conversation_id)
    values ('e1000000-0000-4000-8000-000000000001', 'conversation.set_status', 'a0000000-0000-4000-8000-000000000001');
select 'so is closing or reopening a conversation', true;
select pg_temp.refused('the old filing actions are not', $q$insert into messaging.audit_log (actor_user_id, action) values ('e1000000-0000-4000-8000-000000000001', 'conversation.archive')$q$);
reset role;
select 'the log holds only what was inserted (9 rows, ids only)', count(*) = 9 from messaging.audit_log;
set role messaging_app;
rollback;

-- ============================================================ consent: a patient agrees before writing, and can take it back
begin;
-- Marta has an account and has never written or agreed.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000003') \g /dev/null
select 'the notice in force is the newest', messaging.current_notice() = (select max(version) from messaging.privacy_notices);
select 'someone who never agreed has no agreement on record', not messaging.has_consent();
select pg_temp.refused('nobody opens a conversation before agreeing to the privacy notice',
    $q$insert into messaging.conversations (provider_id, patient_user_id, patient_display_name, opened_by)
       values ('c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000003', 'Marta Nueva', 'b1000000-0000-4000-8000-000000000003')$q$);
do $$ begin
    perform messaging.give_consent('2020-01-01', 'es');
    raise exception 'NOT REFUSED: agreeing to a notice that is not in force';
exception when invalid_parameter_value then raise notice 'ok agreeing to a notice that is not in force is refused';
end $$;
do $$ begin
    perform messaging.give_consent(messaging.current_notice(), 'fr');
    raise exception 'NOT REFUSED: agreeing in a language the notice is not written in';
exception when invalid_parameter_value then raise notice 'ok agreeing in a language the notice is not written in is refused';
end $$;
select pg_temp.refused('an agreement cannot be written straight into the table',
    $q$insert into messaging.consents (user_id, kind, notice_version, language)
       values ('b1000000-0000-4000-8000-000000000003', 'given', messaging.current_notice(), 'es')$q$);
select messaging.give_consent(messaging.current_notice(), 'es') \g /dev/null
select messaging.give_consent(messaging.current_notice(), 'es') \g /dev/null
select 'agreeing is recorded once, with the notice and the language it was read in',
       count(*) = 1 and bool_and(kind = 'given' and language = 'es' and notice_version = messaging.current_notice())
  from messaging.consents;
select 'having agreed, Marta has an agreement on record', messaging.has_consent();
insert into messaging.conversations (id, provider_id, patient_user_id, patient_display_name, opened_by)
    values ('a0000000-0000-4000-8000-0000000000c1', 'c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000003', 'Marta Nueva', 'b1000000-0000-4000-8000-000000000003');
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
    values ('a0000000-0000-4000-8000-0000000000c1', 'b1000000-0000-4000-8000-000000000003', 'patient', 'Hello (test)');
select 'and can open a conversation and write', count(*) = 1 from messaging.messages where conversation_id = 'a0000000-0000-4000-8000-0000000000c1';
select pg_temp.refused('an agreement on record cannot be changed',
    $q$update messaging.consents set kind = 'withdrawn' where user_id = 'b1000000-0000-4000-8000-000000000003'$q$);
select pg_temp.refused('nor removed',
    $q$delete from messaging.consents where user_id = 'b1000000-0000-4000-8000-000000000003'$q$);

-- Taking it back: reading stays, writing stops, and the record keeps both.
select messaging.withdraw_consent() \g /dev/null
select messaging.withdraw_consent() \g /dev/null
select 'withdrawing is recorded once, after the agreement',
       count(*) = 2 and (array_agg(kind order by id))[2] = 'withdrawn' from messaging.consents;
select 'having withdrawn, Marta has no agreement in force', not messaging.has_consent();
select pg_temp.refused('and cannot write until she agrees again',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
       values ('a0000000-0000-4000-8000-0000000000c1', 'b1000000-0000-4000-8000-000000000003', 'patient', 'Again (test)')$q$);
select 'she still reads what was said', count(*) = 1 from messaging.messages where conversation_id = 'a0000000-0000-4000-8000-0000000000c1';
-- The clinic may still answer her, and sees nobody's agreement.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
    values ('a0000000-0000-4000-8000-0000000000c1', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'Reply (test)');
select 'the clinic still answers a patient who withdrew', count(*) = 2 from messaging.messages where conversation_id = 'a0000000-0000-4000-8000-0000000000c1';
select 'the clinic reads nobody''s agreement', count(*) = 0 from messaging.consents;
select 'someone on the clinic side has no agreement of their own, and needs none to answer', not messaging.has_consent();
select pg_temp.wrote('a0000000-0000-4000-8000-0000000000c1', '{}') \g /dev/null
select 'the clinic answered Marta, who has no e-mail on record: there is nowhere to tell her',
       messaging.queue_alert('a0000000-0000-4000-8000-0000000000c1', 'clinic_wrote')->>'status' = 'nowhere';
select pg_temp.act_as('b1000000-0000-4000-8000-000000000003') \g /dev/null
select messaging.remember_patient_email('marta.nueva@pacientes-demo.example') \g /dev/null
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'once she has one, she is told', messaging.queue_alert('a0000000-0000-4000-8000-0000000000c1', 'clinic_wrote')->>'status' = 'queued';
-- Another patient sees only their own.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'Ana sees her own agreement only', count(*) = 1 and bool_and(user_id = 'b1000000-0000-4000-8000-000000000001') from messaging.consents;
-- Agreeing again brings writing back.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000003') \g /dev/null
select messaging.give_consent(messaging.current_notice(), 'en') \g /dev/null
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
    values ('a0000000-0000-4000-8000-0000000000c1', 'b1000000-0000-4000-8000-000000000003', 'patient', 'Back (test)');
select 'agreeing again lets her write, and the record holds all three steps',
       count(*) = 3 and (array_agg(kind order by id)) = array['given', 'withdrawn', 'given'] from messaging.consents;

-- A new wording of the notice: everyone is asked again before their next message.
reset role;
insert into messaging.privacy_notices (version) values ('2099-01-01');
set role messaging_app;
select 'a new wording of the notice is the one in force', messaging.current_notice() = '2099-01-01';
select 'an agreement to the old wording no longer stands', not messaging.has_consent();
select pg_temp.refused('so she cannot write until she agrees to the new one',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
       values ('a0000000-0000-4000-8000-0000000000c1', 'b1000000-0000-4000-8000-000000000003', 'patient', 'New notice (test)')$q$);
select messaging.give_consent('2099-01-01', 'es') \g /dev/null
select 'agreeing to the new wording does', messaging.has_consent();
-- While a wording changes, the one before it still counts for messages until `only_from`; appointments need the new one.
reset role;
delete from messaging.consents where notice_version = '2099-01-01';
delete from messaging.privacy_notices where version = '2099-01-01';
update messaging.privacy_notices set only_from = now() + interval '1 day' where version >= '2026-12-30';
set role messaging_app;
select 'until then the earlier wording is the one in force', messaging.current_notice() = '2026-12-08';
select messaging.withdraw_consent() \g /dev/null
select messaging.give_consent('2026-12-08', 'es') \g /dev/null
select 'agreeing to it lets her write', messaging.has_consent();
select 'but not ask for an appointment', not messaging.has_booking_consent();
select pg_temp.refused('and the database refuses the request itself',
    $q$select messaging.ask_appointment('c1000000-0000-4000-8000-000000000001', gen_random_uuid(), null, array[now() + interval '7 days'], null, 'Marta Nueva', gen_random_uuid())$q$);
select messaging.give_consent('2026-12-30', 'es') \g /dev/null
select 'agreeing to the new wording covers both', messaging.has_consent() and messaging.has_booking_consent();
select pg_temp.refused_with('nobody agrees to a wording that does not exist', $q$select messaging.give_consent('2027-01-31', 'es')$q$, '22023');
-- Nobody signed in.
select pg_temp.act_as('') \g /dev/null
select pg_temp.refused('nobody agrees without being signed in', $q$select messaging.give_consent(messaging.current_notice(), 'en')$q$);
select pg_temp.refused('nor withdraws', $q$select messaging.withdraw_consent()$q$);
rollback;

reset role;

-- ============================================================ taking back undoes who wrote last; a doctor off the care team still sees events
begin;
set role messaging_app;
-- Luis (a..03) waits on the front desk. It answers, then takes the answer back: he is waiting again.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}');
insert into messaging.messages (id, conversation_id, sender_user_id, sender_side, body) values
    ('9e000000-0000-4000-8000-0000000000f1', 'a0000000-0000-4000-8000-000000000003', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'Yes, we do. (Test.)');
select 'answered, Luis is no longer waiting', not needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003';
select messaging.take_back_message('9e000000-0000-4000-8000-0000000000f1');
select 'the answer taken back, Luis is waiting again', needs_response and last_clinic_message_at is null and last_sender_side = 'patient'
  from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003';
-- A team note taken back changes nothing the patient's wait depends on.
insert into messaging.messages (id, conversation_id, sender_user_id, sender_side, body, team_only) values
    ('9e000000-0000-4000-8000-0000000000f2', 'a0000000-0000-4000-8000-000000000003', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'Check Saturday hours. (Test note.)', true);
select messaging.take_back_message('9e000000-0000-4000-8000-0000000000f2');
select 'a team note taken back leaves Luis waiting', needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003';
-- Dra. Ruiz is added to Luis, then taken off. Dr. López is added a moment later: as a doctor at the clinic she sees that too.
select messaging.add_doctor('a0000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000002');
select messaging.remove_doctor('a0000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000002');
reset role;
insert into messaging.conversation_events (conversation_id, kind, practitioner_id, actor_user_id, at) values
    ('a0000000-0000-4000-8000-000000000003', 'connected', 'd1000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', now() + interval '1 second');
set role messaging_app;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}');
select 'taken off, Dra. Ruiz still sees her own removal', count(*) = 1 from messaging.conversation_events
 where conversation_id = 'a0000000-0000-4000-8000-000000000003' and kind = 'disconnected';
select 'taken off, Dra. Ruiz still sees who was added after her', count(*) = 1 from messaging.conversation_events
 where conversation_id = 'a0000000-0000-4000-8000-000000000003' and practitioner_id = 'd1000000-0000-4000-8000-000000000001';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}');
select 'the front desk sees every event', count(*) = 3 from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000003';
rollback;
reset role;

-- ============================================================ fixed gaps: closing with no reason, a message written already flagged
-- Found while writing these tests (11 Dec); both are fixed in the migration.
set role messaging_app;
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('closing needs a reason (22023)', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'closed')$q$, '22023');
select pg_temp.refused_with('closing with an explicit no reason (22023)', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'closed', null)$q$, '22023');
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused('nobody writes a message already flagged as urgent',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, flagged_at, flagged_by)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'x', now(), 'b1000000-0000-4000-8000-000000000001')$q$);
rollback;
reset role;

-- ============================================================ asks marked done
-- 9e..10 is Dr. López's team note asking the front desk (the clinic listing c1..01). Whoever may
-- end an ask is the person asked or whoever asked; the patient never sees asks or their ends.
set role messaging_app;
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'no ask is marked done to begin with', count(*) = 0 from messaging.asks_done;
select 'the front desk marks what was asked of it done, and it ended one ask', messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001') = 1;
select 'the row names the message, the listing and who ended it',
       count(*) = 1 and bool_and(message_id = '9e000000-0000-4000-8000-000000000010' and listing_id = 'c1000000-0000-4000-8000-000000000001'
                                 and done_by = 'f1000000-0000-4000-8000-000000000001' and done_at = now())
  from messaging.asks_done;
select 'it is one "ask_done" event: the listing asked, who ended it, no message and no reason',
       count(*) = 1 and bool_and(practitioner_id = 'c1000000-0000-4000-8000-000000000001' and actor_user_id = 'f1000000-0000-4000-8000-000000000001'
                                 and message_id is null and reason is null)
  from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001' and kind = 'ask_done';
select 'marking leaves the status and whose turn it is alone',
       status = 'open' and close_reason is null and needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
select 'marking again ends nothing', messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001') = 0;
select 'and records nothing more', (select count(*) from messaging.asks_done) = 1
       and (select count(*) from messaging.conversation_events where kind = 'ask_done') = 1;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000002', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the owner marking it too ends nothing', messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001') = 0;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'a listing nobody asked ends nothing', messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001') = 0;
select 'and records nothing', (select count(*) from messaging.asks_done) = 1 and (select count(*) from messaging.conversation_events where kind = 'ask_done') = 1;
-- Who sees what.
select 'the clinic side reads the ended ask', count(*) = 1 from messaging.asks_done;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'Dr. López, on the care team, reads it too', count(*) = 1 from messaging.asks_done;
select 'and the event', count(*) = 1 from messaging.conversation_events where kind = 'ask_done';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'the other clinic''s owner reads no ended ask', count(*) = 0 from messaging.asks_done;
select 'and no "ask_done" event', count(*) = 0 from messaging.conversation_events where kind = 'ask_done';
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'Ana reads no ended ask', count(*) = 0 from messaging.asks_done;
select 'Ana sees no "ask_done" event', count(*) = 0 from messaging.conversation_events where kind = 'ask_done';
select 'she still sees the events that are hers (the doctor joining)', count(*) >= 1 from messaging.conversation_events where kind = 'connected';
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select 'Luis reads no ended ask', count(*) = 0 from messaging.asks_done;
rollback;

-- The asker ends his own ask; a doctor who is neither asked nor the writer cannot end someone else's.
begin;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'Dr. López marks his own ask of the front desk done', messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001') = 1;
select 'it carries his name', count(*) = 1 and bool_and(done_by = 'e1000000-0000-4000-8000-000000000001' and message_id = '9e000000-0000-4000-8000-000000000010') from messaging.asks_done;
select 'with one event, for the front desk''s listing', count(*) = 1 and bool_and(practitioner_id = 'c1000000-0000-4000-8000-000000000001' and actor_user_id = 'e1000000-0000-4000-8000-000000000001')
  from messaging.conversation_events where kind = 'ask_done';
select 'and marking again ends nothing', messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001') = 0;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk finds it already ended', messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001') = 0;
select 'and nothing more was recorded', (select count(*) from messaging.asks_done) = 1 and (select count(*) from messaging.conversation_events where kind = 'ask_done') = 1;
rollback;

begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002') \g /dev/null
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'Dra. Ruiz, added, is not the one asked nor the writer: she ends nothing of the front desk''s',
       messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001') = 0;
select 'and records nothing', (select count(*) from messaging.asks_done) = 0 and (select count(*) from messaging.conversation_events where kind = 'ask_done') = 0;
select 'nor can she end an ask of Dr. López', messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001') = 0;
rollback;

-- Who may not mark at all.
begin;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused_with('the patient cannot mark an ask done', $q$select messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001')$q$, '42501');
select pg_temp.act_as('99999999-0000-4000-8000-000000000009') \g /dev/null
select pg_temp.refused_with('a stranger cannot', $q$select messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001')$q$, '42501');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused_with('the other clinic''s owner cannot', $q$select messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001')$q$, '42501');
select pg_temp.act_as('e1000000-0000-4000-8000-000000000003', '{d1000000-0000-4000-8000-000000000003}', '{d1000000-0000-4000-8000-000000000003:d1000000-0000-4000-8000-000000000003}') \g /dev/null
select pg_temp.refused_with('a doctor on none of it cannot', $q$select messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001')$q$, '42501');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('the front desk cannot in a conversation at the other clinic', $q$select messaging.mark_asks_done('a0000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000001')$q$, '42501');
select pg_temp.refused_with('a conversation that does not exist', $q$select messaging.mark_asks_done('a0000000-0000-4000-8000-0000000000ee', 'c1000000-0000-4000-8000-000000000001')$q$, '42501');
select pg_temp.refused_with('no listing named', $q$select messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', null)$q$, '42501');
-- Having left the clinic, Dr. López no longer answers for it.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused_with('a doctor who left the clinic cannot end even his own ask', $q$select messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001')$q$, '42501');
select 'and nothing was recorded', (select count(*) from messaging.asks_done) = 0;
select pg_temp.act_as('') \g /dev/null
select pg_temp.refused_with('nobody signed in cannot', $q$select messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001')$q$, '42501');
rollback;

-- An ask of a doctor: the front desk writes a team note mentioning Dr. López.
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
insert into messaging.messages (id, conversation_id, sender_user_id, sender_side, body, team_only, mentions)
    values ('9e000000-0000-4000-8000-0000000000a1', 'a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'clinic',
            'Doctor, please look at her allergy note. (Test team note.)', true, '{d1000000-0000-4000-8000-000000000001}');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000002', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the owner, neither asked nor the writer, ends nothing of Dr. López''s', messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001') = 0;
select 'and records nothing', (select count(*) from messaging.asks_done) = 0 and (select count(*) from messaging.conversation_events where kind = 'ask_done') = 0;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'Dr. López ends what was asked of him', messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001') = 1;
select 'the row is for that message and him',
       count(*) = 1 and bool_and(message_id = '9e000000-0000-4000-8000-0000000000a1' and listing_id = 'd1000000-0000-4000-8000-000000000001' and done_by = 'e1000000-0000-4000-8000-000000000001')
  from messaging.asks_done;
select 'the event is for his listing', count(*) = 1 and bool_and(practitioner_id = 'd1000000-0000-4000-8000-000000000001' and actor_user_id = 'e1000000-0000-4000-8000-000000000001')
  from messaging.conversation_events where kind = 'ask_done';
select 'again ends nothing', messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001') = 0;
select 'the front desk''s ask of him ended without touching the ask of the front desk',
       (select count(*) from messaging.asks_done where listing_id = 'c1000000-0000-4000-8000-000000000001') = 0;
rollback;

begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
insert into messaging.messages (id, conversation_id, sender_user_id, sender_side, body, team_only, mentions)
    values ('9e000000-0000-4000-8000-0000000000a1', 'a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'clinic',
            'Doctor, please look at her allergy note. (Test team note.)', true, '{d1000000-0000-4000-8000-000000000001}');
select 'the writer can end it herself, though she is not the one asked', messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001') = 1;
select 'it carries her name', count(*) = 1 and bool_and(done_by = 'f1000000-0000-4000-8000-000000000001' and message_id = '9e000000-0000-4000-8000-0000000000a1') from messaging.asks_done;
select 'her marking ended only her own ask, not the one of the front desk', (select count(*) from messaging.asks_done where listing_id = 'c1000000-0000-4000-8000-000000000001') = 0;
-- The writer ends only her own: a second ask, written by Dra. Ruiz of Dr. López, is not hers to end.
select messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002') \g /dev/null
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
insert into messaging.messages (id, conversation_id, sender_user_id, sender_side, body, sender_practitioner_id, team_only, mentions)
    values ('9e000000-0000-4000-8000-0000000000a2', 'a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000002', 'clinic',
            'Dr. López, can you cover? (Test team note.)', 'd1000000-0000-4000-8000-000000000002', true, '{d1000000-0000-4000-8000-000000000001}');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk is not the writer of Dra. Ruiz''s ask of Dr. López and cannot end it', messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001') = 0;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'Dr. López ends it', messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001') = 1;
select 'and two asks of him are now ended, by two people', count(*) = 2 and count(distinct done_by) = 2 from messaging.asks_done where listing_id = 'd1000000-0000-4000-8000-000000000001';
rollback;

-- A message taken back is no ask.
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
insert into messaging.messages (id, conversation_id, sender_user_id, sender_side, body, team_only, mentions)
    values ('9e000000-0000-4000-8000-0000000000a3', 'a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'clinic',
            'Wrong doctor. (Test team note.)', true, '{d1000000-0000-4000-8000-000000000001}');
select messaging.take_back_message('9e000000-0000-4000-8000-0000000000a3') \g /dev/null
select 'a taken-back asking message is recorded as nothing, even by its writer', messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001') = 0;
select 'no row and no event', (select count(*) from messaging.asks_done) = 0 and (select count(*) from messaging.conversation_events where kind = 'ask_done') = 0;
-- The seed's ask, taken back before anyone ends it (done here as the owner of the database), is not ended either.
reset role;
update messaging.messages set taken_back_at = now(), body = null where id = '9e000000-0000-4000-8000-000000000010';
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'an ask taken back before it was ended cannot be ended', messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001') = 0;
rollback;

-- Several open asks are ended together, by one call and one event.
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002') \g /dev/null
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, sender_practitioner_id, team_only, mentions)
    values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000002', 'clinic', 'Front desk, please book the room. (Test team note.)', 'd1000000-0000-4000-8000-000000000002', true, '{c1000000-0000-4000-8000-000000000001}');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk ends both asks made of it (Dr. López''s and Dra. Ruiz''s) in one call', messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001') = 2;
select 'two rows, one event', (select count(*) from messaging.asks_done) = 2 and (select count(*) from messaging.conversation_events where kind = 'ask_done') = 1;
rollback;

-- The table's own rules.
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused('the API cannot insert into asks_done',
    $q$insert into messaging.asks_done (message_id, listing_id, done_by) values ('9e000000-0000-4000-8000-000000000010', 'c1000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001')$q$);
select messaging.mark_asks_done('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused('nor update it', $q$update messaging.asks_done set done_by = 'f1000000-0000-4000-8000-000000000002'$q$);
select pg_temp.refused('nor delete from it', $q$delete from messaging.asks_done$q$);
select pg_temp.refused('nor write an "ask_done" event itself',
    $q$insert into messaging.conversation_events (conversation_id, kind, practitioner_id, actor_user_id) values ('a0000000-0000-4000-8000-000000000001', 'ask_done', 'c1000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001')$q$);
reset role;
select pg_temp.refused('an "ask_done" event needs the listing it was for',
    $q$insert into messaging.conversation_events (conversation_id, kind, actor_user_id) values ('a0000000-0000-4000-8000-000000000001', 'ask_done', 'f1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('one row per message and listing',
    $q$insert into messaging.asks_done (message_id, listing_id, done_by) values ('9e000000-0000-4000-8000-000000000010', 'c1000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000002')$q$);
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
insert into messaging.audit_log (actor_user_id, action, conversation_id, provider_id)
    values ('f1000000-0000-4000-8000-000000000001', 'conversation.ask_done', 'a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001');
select 'marking an ask done is an action the log knows', true;
rollback;
reset role;

-- ============================================================ closing by itself after 30 days (ADR 0021)
-- a..01 Ana/Juárez: the clinic wrote last, 31 days ago. a..02 Ana/Tijuana: the clinic wrote last, 29 days ago.
-- a..03 Luis/Juárez: the patient wrote last, 40 days ago. a..05 Luis/Soto: already closed (finished), clinic quiet 40 days.
begin;
reset role;
update messaging.conversations set status = 'open', close_reason = null, last_sender_side = 'clinic',
       last_clinic_message_at = now() - interval '31 days' where id = 'a0000000-0000-4000-8000-000000000001';
-- Its one open ask (the seed's team note to the front desk) is done: an open ask keeps a conversation open.
insert into messaging.asks_done (message_id, listing_id, done_by)
values ('9e000000-0000-4000-8000-000000000010', 'c1000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001')
on conflict do nothing;
update messaging.conversations set status = 'open', close_reason = null, last_sender_side = 'clinic',
       last_clinic_message_at = now() - interval '29 days' where id = 'a0000000-0000-4000-8000-000000000002';
update messaging.conversations set status = 'open', close_reason = null, last_sender_side = 'patient',
       last_clinic_message_at = now() - interval '45 days', last_patient_message_at = now() - interval '40 days' where id = 'a0000000-0000-4000-8000-000000000003';
update messaging.conversations set status = 'closed', close_reason = 'finished', last_sender_side = 'clinic',
       last_clinic_message_at = now() - interval '40 days' where id = 'a0000000-0000-4000-8000-000000000005';
set role messaging_app;
select pg_temp.refused('the API cannot set no_response by updating a conversation',
    $q$update messaging.conversations set status = 'closed', close_reason = 'no_response' where id = 'a0000000-0000-4000-8000-000000000002'$q$);
select 'with no user context, the sweep closes exactly one conversation and says so', messaging.close_quiet_conversations() = 1;
reset role;
select 'it was the one 31 days quiet, closed as no_response',
       (select status = 'closed' and close_reason = 'no_response' and not needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001');
select 'the 29-day, patient-last and already-closed ones are untouched',
       (select status = 'open' and close_reason is null from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000002')
       and (select status = 'open' and close_reason is null and needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003')
       and (select status = 'closed' and close_reason = 'finished' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000005');
select 'one closed event, reason no_response, by the nil actor, and no event elsewhere',
       (select count(*) = 1 and bool_and(reason = 'no_response' and actor_user_id = '00000000-0000-0000-0000-000000000000'::uuid
                                         and message_id is null and practitioner_id is null)
          from messaging.conversation_events where kind = 'closed' and conversation_id = 'a0000000-0000-4000-8000-000000000001')
       and (select count(*) = 0 from messaging.conversation_events where kind = 'closed' and conversation_id in ('a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000005'));
set role messaging_app;
select 'a second call closes nothing', messaging.close_quiet_conversations() = 0;
reset role;
select 'and records nothing more', (select count(*) = 1 from messaging.conversation_events where kind = 'closed' and conversation_id = 'a0000000-0000-4000-8000-000000000001');
set role messaging_app;
-- The patient does not see the closing.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'Ana does not see the "closed" event', count(*) = 0 from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001' and kind = 'closed';
-- The clinic does.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk sees it closed as no_response, with the event', status = 'closed' and close_reason = 'no_response'
       and (select count(*) = 1 from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001' and kind = 'closed' and reason = 'no_response')
       from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
select pg_temp.refused_with('no_response is not a reason anyone can give by hand', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000003', 'closed', 'no_response')$q$, '22023');
select pg_temp.refused_with('not even on a conversation that is already closed by it', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'closed', 'no_response')$q$, '22023');
select 'a refused reason changed nothing', status = 'open' and close_reason is null from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000003';
-- The patient writes: it reopens, the reason goes, and the event is the patient's.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body)
    values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'Sorry, I was away. (test)');
select 'her message reopens it and clears the reason', status = 'open' and close_reason is null and needs_response from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
reset role;
select 'recorded as reopened by her; the closing stays in the record',
       (select array_agg(kind order by id) = array['closed', 'reopened'] from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001' and kind in ('closed', 'reopened'))
       and (select actor_user_id = 'b1000000-0000-4000-8000-000000000001' from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001' and kind = 'reopened');
set role messaging_app;
select 'a patient-last conversation is no longer eligible, so the sweep finds nothing', messaging.close_quiet_conversations() = 0;
rollback;
reset role;

-- ============================================================ review fixes (11 Dec): server-set columns, context, alerts
set role messaging_app;
begin;
-- Times and flags are the database's.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused('Ana cannot date her own message',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, created_at)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'x', now() - interval '1 day')$q$);
select pg_temp.refused('nor open a conversation already closed',
    $q$insert into messaging.conversations (provider_id, patient_user_id, patient_display_name, opened_by, status)
       values ('c1000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000001', 'Ana', 'b1000000-0000-4000-8000-000000000001', 'closed')$q$);
-- A NULL in the request context is dropped: it neither opens anything nor makes a check unknown.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{NULL}') \g /dev/null
select 'a NULL clinic in the context is no clinic', messaging.app_provider_ids() = '{}'::uuid[] and (select count(*) = 0 from messaging.conversations);
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{NULL,c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'next to a real one it is simply left out', messaging.app_provider_ids() = '{c1000000-0000-4000-8000-000000000001}'::uuid[];
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{NULL}') \g /dev/null
select 'a NULL doctor link is no link', messaging.app_doctor_links() = '{}'::text[] and (select count(*) = 0 from messaging.conversations);
-- Asking whether a mention is valid tells an outsider nothing.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select 'Luis learns nothing about who is on Ana''s care team',
       not messaging.valid_mentions('a0000000-0000-4000-8000-000000000001', '{d1000000-0000-4000-8000-000000000001}')
       and not messaging.valid_mentions('a0000000-0000-4000-8000-000000000001', '{d1000000-0000-4000-8000-000000000002}');
-- Only whoever queued an alert records what became of it.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001', '{}') \g /dev/null
select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote')->'alerts'->0->>'id' as mine \gset
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.alert_sent(:'mine', null, false) \g /dev/null
select 'the front desk cannot mark Ana''s alert as sent', sent_at is null and send_error is null from messaging.alerts where id = :'mine';
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select messaging.alert_sent(:'mine', null, false) \g /dev/null
reset role;
select 'Ana, who queued it, can', sent_at is not null and queued_by = 'b1000000-0000-4000-8000-000000000001' from messaging.alerts where id = :'mine';
-- A ceiling: 60 alerts an hour to one recipient, whatever happens. An alert is counted once
-- however many contacts it went to: 59 alerts, each to 3 contacts, leave room for one more.
delete from messaging.alerts;
insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, created_at, cleared_at)
select 'a0000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000001', 'listing', 'c1000000-0000-4000-8000-000000000001',
       'patient_wrote', 'email', d, 'settings', now() - make_interval(secs => i), now()
  from generate_series(1, 59) i cross join (values ('a@clinica-demo.example'), ('b@clinica-demo.example'), ('c@clinica-demo.example')) v(d);
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001', '{}') \g /dev/null
select 'after 59 alerts to 3 contacts each, the 60th still goes', messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote')->>'status' <> 'capped';
reset role;
update messaging.alerts set cleared_at = now() where cleared_at is null;
insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, created_at, cleared_at)
values ('a0000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000001', 'listing', 'c1000000-0000-4000-8000-000000000001',
        'patient_wrote', 'email', 'recepcion@clinica-demo.example', 'settings', now() - interval '30 minutes', now());
select count(*) as before_cap from messaging.alerts \gset
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001', '{}') \g /dev/null
select 'after 60 in an hour, the clinic is not told again', messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote')->>'status' = 'capped';
reset role;
select 'and nothing more is recorded', count(*) = :before_cap from messaging.alerts;
set role messaging_app;
-- The time of the last message follows the messages: one taken back no longer counts.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select last_message_at as before_last from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001' \gset
insert into messaging.messages (id, conversation_id, sender_user_id, sender_side, body)
    values ('9e000000-0000-4000-8000-0000000000a1', 'a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'Wrong clinic, sorry. (test)');
select 'a new message moves the last message time', last_message_at = now() from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
select messaging.take_back_message('9e000000-0000-4000-8000-0000000000a1') \g /dev/null
select 'taken back, the last message time is the one before again', last_message_at = :'before_last' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
select pg_temp.refused_with('nobody sets the last message time (the database works it out)', $q$update messaging.conversations set last_message_at = now()$q$, '428C9');
rollback;
-- ============================================================ a patient's deletion request (ARCO)
begin;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'Ana asks for deletion: it is due in 7 days', messaging.request_erasure() between now() + interval '7 days' - interval '1 second' and now() + interval '7 days' + interval '1 second';
select 'asking again changes nothing', messaging.request_erasure() = (select due_at from messaging.erasure_requests) and (select count(*) from messaging.erasure_requests) = 1;
select 'nothing is deleted before it is due', messaging.erase_due() = 0 and (select count(*) from messaging.conversations) = 2;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select 'Luis sees no request of Ana''s', count(*) = 0 from messaging.erasure_requests;
select 'Luis has none to cancel', not messaging.cancel_erasure();
select pg_temp.refused('nobody writes a request straight into the table',
    $q$insert into messaging.erasure_requests (user_id, due_at) values ('b1000000-0000-4000-8000-000000000001', now() + interval '1 day')$q$);
select pg_temp.refused('nor moves one forward', $q$update messaging.erasure_requests set due_at = now()$q$);
select pg_temp.act_as('') \g /dev/null
select pg_temp.refused_with('nobody signed in cannot ask', $q$select messaging.request_erasure()$q$, '42501');
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'Ana cancels it', messaging.cancel_erasure();
select 'and asks again', messaging.request_erasure() is not null;
select 'a new request beside the cancelled one', count(*) = 2 from messaging.erasure_requests;
-- Opening a conversation takes the patient's deletion lock (shared), so it waits while their
-- messages are being deleted instead of slipping past it.
insert into messaging.conversations (provider_id, patient_user_id, patient_display_name, opened_by)
values ('d1000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-000000000001', 'Ana Prueba', 'b1000000-0000-4000-8000-000000000001');
select 'opening a conversation waits for a deletion in progress (holds the shared lock)',
       count(*) = 1 from pg_locks where locktype = 'advisory' and mode = 'ShareLock' and pid = pg_backend_pid();
-- Seven days pass (moved as the owner: the API role can't).
reset role;
update messaging.erasure_requests set requested_at = requested_at - interval '8 days', due_at = due_at - interval '8 days'
 where cancelled_at is null and completed_at is null;
-- An entry that only cites one of her messages (no text of its own): it must not stop the deletion.
insert into messaging.summary_entries (summary_id, section, kind, body, message_id, author_user_id, author_role)
values ('5a000000-0000-4000-8000-000000000001', 'symptom', 'entry', null, '9e000000-0000-4000-8000-000000000001',
        'f1000000-0000-4000-8000-000000000001', 'front_desk');
select count(*) as luis_messages from messaging.messages m join messaging.conversations c on c.id = m.conversation_id where c.patient_user_id = 'b1000000-0000-4000-8000-000000000002' \gset
select count(*) as audit_rows from messaging.audit_log \gset
set role messaging_app;
select pg_temp.act_as('') \g /dev/null
select 'the sweep carries out the one request that is due', messaging.erase_due() = 1;
select 'a second sweep does nothing', messaging.erase_due() = 0;
select 'none is failing', messaging.erasures_failing() = 0;
reset role;
select 'Ana''s conversations are gone, with their messages, care teams, history and alerts',
       (select count(*) from messaging.conversations where patient_user_id = 'b1000000-0000-4000-8000-000000000001') = 0
       and (select count(*) from messaging.messages where conversation_id in ('a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002')) = 0
       and (select count(*) from messaging.care_team where conversation_id = 'a0000000-0000-4000-8000-000000000001') = 0
       and (select count(*) from messaging.conversation_events where conversation_id = 'a0000000-0000-4000-8000-000000000001') = 0
       and (select count(*) from messaging.alerts where recipient_id = 'b1000000-0000-4000-8000-000000000001') = 0;
select 'her summary is gone, its entries and checks with it',
       (select count(*) from messaging.patient_summaries where patient_user_id = 'b1000000-0000-4000-8000-000000000001') = 0
       and (select count(*) from messaging.summary_entries where summary_id = '5a000000-0000-4000-8000-000000000001') = 0
       and (select count(*) from messaging.summary_entry_checks k where not exists (select 1 from messaging.summary_entries e where e.id = k.entry_id)) = 0;
select 'no summary is left without its conversation', count(*) = 0 from messaging.patient_summaries s
 where not exists (select 1 from messaging.conversations c where c.provider_id = s.provider_id and c.patient_user_id = s.patient_user_id);
select 'the conversation she opened while the request waited is gone too', count(*) = 0 from messaging.conversations
 where provider_id = 'd1000000-0000-4000-8000-000000000003' and patient_user_id = 'b1000000-0000-4000-8000-000000000001';
select 'her own alert e-mail is gone', count(*) = 0 from messaging.alert_contacts where owner_kind = 'patient' and owner_id = 'b1000000-0000-4000-8000-000000000001';
select 'her consent record stays, with a withdrawal added',
       (select kind from messaging.consents where user_id = 'b1000000-0000-4000-8000-000000000001' order by id desc limit 1) = 'withdrawn'
       and (select count(*) from messaging.consents where user_id = 'b1000000-0000-4000-8000-000000000001') = 2;
select 'the audit log is untouched', count(*) = :audit_rows from messaging.audit_log;
select 'the request is marked done, the cancelled one stays cancelled',
       (select count(*) from messaging.erasure_requests where completed_at is not null) = 1
       and (select count(*) from messaging.erasure_requests where cancelled_at is not null) = 1;
select 'Luis and his clinics keep everything', count(*) = :luis_messages from messaging.messages m join messaging.conversations c on c.id = m.conversation_id where c.patient_user_id = 'b1000000-0000-4000-8000-000000000002';
rollback;

-- ============================================================ someone at the clinic who is also its patient
-- Only the patient in their own conversation: no team notes about them, no clinic-side powers.
begin;
-- A doctor at the clinic can't open a conversation there as a patient (she'd read the team's notes about herself).
reset role;
insert into messaging.consents (user_id, kind, notice_version, language) values ('e1000000-0000-4000-8000-000000000002', 'given', messaging.current_notice(), 'en');
set role messaging_app;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '{d1000000-0000-4000-8000-000000000002}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002,d1000000-0000-4000-8000-000000000002:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused('a doctor at the clinic cannot become its patient there',
    $q$insert into messaging.conversations (provider_id, patient_user_id, patient_display_name, opened_by)
       values ('c1000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000002', 'Ruiz', 'e1000000-0000-4000-8000-000000000002')$q$);
-- Ana was a patient first, then joined the clinic: as its front desk, and as a doctor there.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'as front desk, she still sees no team note in her own conversation',
       count(*) = 0 from messaging.messages where conversation_id = 'a0000000-0000-4000-8000-000000000001' and team_only;
select 'and still reads her own messages', count(*) > 0 from messaging.messages where conversation_id = 'a0000000-0000-4000-8000-000000000001';
select pg_temp.refused('she cannot write a team note about herself',
    $q$insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, team_only)
       values ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'clinic', 'note', true)$q$);
select pg_temp.refused_with('she cannot close her own conversation', $q$select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'closed', 'finished')$q$, '42501');
select pg_temp.refused_with('she cannot flag her own message', $q$select messaging.flag_message('9e000000-0000-4000-8000-000000000005', true)$q$, '42501');
select pg_temp.refused_with('she cannot change her own care team', $q$select messaging.add_doctor('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002')$q$, '42501');
select pg_temp.refused('she cannot write in her own summary as the clinic',
    $q$insert into messaging.summary_entries (summary_id, section, kind, body, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'reason', 'entry', 'x', 'b1000000-0000-4000-8000-000000000001', 'front_desk')$q$);
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'as a doctor there, still no team note about her', count(*) = 0 from messaging.messages where conversation_id = 'a0000000-0000-4000-8000-000000000001' and team_only;
select pg_temp.refused('nor a doctor''s check on her own summary',
    $q$insert into messaging.summary_entry_checks (entry_id, doctor_user_id) values ('5e000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('nor an assessment of herself',
    $q$insert into messaging.summary_entries (summary_id, section, kind, body, author_user_id, author_role)
       values ('5a000000-0000-4000-8000-000000000001', 'assessment', 'entry', 'x', 'b1000000-0000-4000-8000-000000000001', 'doctor')$q$);
reset role;
insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source)
values ('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'listing', 'c1000000-0000-4000-8000-000000000001', 'urgent', 'phone', '+12025550000', 'settings');
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'as front desk, she sees no clinic alert about her own conversation', count(*) = 0 from messaging.alerts
 where conversation_id = 'a0000000-0000-4000-8000-000000000001' and recipient_kind = 'listing';
-- Her colleagues still see the clinic's side of her conversation.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk still sees the team note about her', count(*) = 1 from messaging.messages where conversation_id = 'a0000000-0000-4000-8000-000000000001' and team_only;
select 'and the alert about her', count(*) = 1 from messaging.alerts where conversation_id = 'a0000000-0000-4000-8000-000000000001' and reason = 'urgent';
rollback;

-- ============================================================ a deletion that fails is recorded, not lost
begin;
reset role;
insert into messaging.erasure_requests (user_id, requested_at, due_at)
values ('b1000000-0000-4000-8000-000000000002', now() - interval '8 days', now() - interval '1 day');
create function pg_temp.refuse_delete() returns trigger language plpgsql as $$ begin raise exception 'test failure'; end $$;
create trigger test_refuse_delete before delete on messaging.conversations for each row execute function pg_temp.refuse_delete();
set role messaging_app;
select pg_temp.act_as('') \g /dev/null
select 'a deletion that fails carries out nothing', messaging.erase_due() = 0;
select 'and is counted as failing', messaging.erasures_failing() = 1;
reset role;
select 'with its try and error code on the request, still open',
       (select failed_tries = 1 and last_error = 'P0001' and completed_at is null from messaging.erasure_requests where user_id = 'b1000000-0000-4000-8000-000000000002');
select 'and nothing of Luis deleted', count(*) = 2 from messaging.conversations where patient_user_id = 'b1000000-0000-4000-8000-000000000002';
rollback;

-- ============================================================ a doctor who left the clinic sees none of its alerts
begin;
reset role;
insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source)
values ('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'listing', 'd1000000-0000-4000-8000-000000000002', 'mentioned', 'email', 'ruiz@demo.example', 'listing');
set role messaging_app;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '{d1000000-0000-4000-8000-000000000002}',
    '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002,d1000000-0000-4000-8000-000000000002:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'Dra. Ruiz at the clinic sees the alert for her', count(*) = 1 from messaging.alerts where recipient_id = 'd1000000-0000-4000-8000-000000000002';
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '{d1000000-0000-4000-8000-000000000002}',
    '{d1000000-0000-4000-8000-000000000002:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'after leaving, she sees none of the clinic''s alerts', count(*) = 0 from messaging.alerts where provider_id = 'c1000000-0000-4000-8000-000000000001';
rollback;

-- ============================================================ an alert follows a message the caller just wrote
-- queue_alert() returns where to send, so without a message of theirs it tells nobody anything.
begin;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused_with('Ana has written nothing: no "patient wrote" alert, so no clinic contacts back',
    $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote')$q$, '42501');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('the front desk has answered nothing: no "clinic answered", so not Ana''s e-mail',
    $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'clinic_wrote')$q$, '42501');
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused_with('a message that names nobody does not alert Dr. López as "mentioned"',
    $q$select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'mentioned', '[]', null, 'd1000000-0000-4000-8000-000000000001')$q$, '42501');
-- Whether a listing has patients with doctors is asked only by that listing's own doctor.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select 'Luis can''t learn whether Clínica Juárez has patients with doctors', not messaging.listing_had_other_doctors('c1000000-0000-4000-8000-000000000001');
rollback;

-- ============================================================ a list records each conversation it showed, under its patient
begin;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.audit_list('{a0000000-0000-4000-8000-000000000001,a0000000-0000-4000-8000-000000000003,a0000000-0000-4000-8000-000000000002}', 'test-list') \g /dev/null
select messaging.audit_list('{a0000000-0000-4000-8000-000000000001}', 'test-list-again') \g /dev/null
reset role;
select 'the front desk''s list is recorded for Ana and for Luis, each under their patient',
       (select count(*) from messaging.audit_log where request_id like 'test-list%' and patient_user_id = 'b1000000-0000-4000-8000-000000000001') = 1
   and (select count(*) from messaging.audit_log where request_id like 'test-list%' and patient_user_id = 'b1000000-0000-4000-8000-000000000002') = 1;
select 'not for a conversation at another clinic it cannot read', count(*) = 0 from messaging.audit_log
 where request_id like 'test-list%' and conversation_id = 'a0000000-0000-4000-8000-000000000002';
select 'shown again within the hour: not recorded twice', count(*) = 2 from messaging.audit_log where request_id like 'test-list%';
set role messaging_app;
select pg_temp.act_as('') \g /dev/null
select pg_temp.refused_with('nobody signed in records nothing', $q$select messaging.audit_list('{a0000000-0000-4000-8000-000000000001}', 'x')$q$, '42501');
rollback;

-- ============================================================ fifth review: take-back, urgent past the cap, asks and auto-close
begin;
-- Ana writes; the front desk cites it in her summary; she can no longer take it back.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
insert into messaging.messages (id, conversation_id, sender_user_id, sender_side, body)
values ('9e000000-0000-4000-8000-0000000000f1', 'a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'I am allergic to latex. (test)');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
insert into messaging.summary_entries (summary_id, section, kind, body, message_id, author_user_id, author_role)
values ('5a000000-0000-4000-8000-000000000001', 'allergy', 'entry', null, '9e000000-0000-4000-8000-0000000000f1', 'f1000000-0000-4000-8000-000000000001', 'front_desk');
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused_with('a message in her summary can''t be taken back (the entry would go blank)',
    $q$select messaging.take_back_message('9e000000-0000-4000-8000-0000000000f1')$q$, '55000');
-- A flagged message she takes back: the clinic sees the flag cleared.
insert into messaging.messages (id, conversation_id, sender_user_id, sender_side, body)
values ('9e000000-0000-4000-8000-0000000000f2', 'a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'Never mind. (test)');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.flag_message('9e000000-0000-4000-8000-0000000000f2', true) \g /dev/null
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select messaging.take_back_message('9e000000-0000-4000-8000-0000000000f2') \g /dev/null
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'taking back a flagged message is shown to the clinic as the flag cleared',
       count(*) = 1 from messaging.conversation_events where message_id = '9e000000-0000-4000-8000-0000000000f2' and kind = 'unflagged';
rollback;

begin;
-- 60 alerts to the clinic this hour: an urgent flag still goes.
reset role;
insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, created_at)
select 'a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'listing', 'c1000000-0000-4000-8000-000000000001', 'patient_wrote', 'email', 'x@clinica-demo.example', 'settings', now() - make_interval(secs => i)
  from generate_series(1, 61) i;
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.flag_message('9e000000-0000-4000-8000-000000000005', true) \g /dev/null
select 'after 60 alerts in the hour, an urgent one still goes', messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')->>'status' = 'queued';
rollback;

begin;
-- A team note asks the front desk; 30 quiet days later the conversation stays open until it is done.
reset role;
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, team_only, mentions, sender_practitioner_id, created_at)
values ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'clinic', 'Book the X-ray, please. (test)', true, '{c1000000-0000-4000-8000-000000000001}', 'd1000000-0000-4000-8000-000000000001', now());
update messaging.conversations set last_sender_side = 'clinic', last_clinic_message_at = now() - interval '31 days' where id = 'a0000000-0000-4000-8000-000000000001';
set role messaging_app;
select pg_temp.act_as('') \g /dev/null
select messaging.close_quiet_conversations() \g /dev/null
reset role;
select 'quiet 30 days, with an ask still open: not closed', status = 'open' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
-- Every open ask in it marked done (the seed's own team note asks the front desk too).
insert into messaging.asks_done (message_id, listing_id, done_by)
select m.id, x, 'f1000000-0000-4000-8000-000000000001' from messaging.messages m, unnest(m.mentions) x
 where m.conversation_id = 'a0000000-0000-4000-8000-000000000001' and m.team_only
on conflict do nothing;
set role messaging_app;
select pg_temp.act_as('') \g /dev/null
select messaging.close_quiet_conversations() \g /dev/null
reset role;
select 'once the ask is marked done, it closes', status = 'closed' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
set role messaging_app;
rollback;

-- ============================================================ sixth review: urgent has its own ceiling; asks nobody sees don't hold a conversation open
begin;
reset role;
insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, created_at)
select 'a0000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000001', 'listing', 'c1000000-0000-4000-8000-000000000001', 'urgent', 'email', 'x@clinica-demo.example', 'settings', now() - make_interval(secs => 60 + i)
  from generate_series(1, 30) i;
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.flag_message('9e000000-0000-4000-8000-000000000005', true) \g /dev/null
select 'after 30 urgent alerts in the hour to one clinic, the next is held back', messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent')->>'status' = 'capped';
rollback;

begin;
reset role;
-- The seed's open ask is done; then only asks nobody sees: the front desk naming itself, and
-- a doctor taken off the care team. The conversation closes after 30 quiet days.
insert into messaging.asks_done (message_id, listing_id, done_by)
values ('9e000000-0000-4000-8000-000000000010', 'c1000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001') on conflict do nothing;
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, team_only, mentions)
values ('a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'Note to self. (test)', true, '{c1000000-0000-4000-8000-000000000001}');
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, team_only, mentions)
values ('a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'clinic', 'Dra. Ruiz, can you look? (test)', true, '{d1000000-0000-4000-8000-000000000002}');
update messaging.conversations set status = 'open', close_reason = null, last_sender_side = 'clinic', last_clinic_message_at = now() - interval '31 days' where id = 'a0000000-0000-4000-8000-000000000001';
set role messaging_app;
select pg_temp.act_as('') \g /dev/null
select messaging.close_quiet_conversations() \g /dev/null
reset role;
select 'asks nobody is shown (to oneself, of a doctor not on the care team) don''t keep it open', status = 'closed' from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
set role messaging_app;
rollback;

-- ============================================================ seventh review: what is kept, and for how long
begin;
reset role;
insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, created_at, cleared_at)
values ('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'listing', 'c1000000-0000-4000-8000-000000000001', 'patient_wrote', 'email', 'old@clinica-demo.example', 'settings', now() - interval '31 days', now() - interval '30 days'),
       ('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'listing', 'c1000000-0000-4000-8000-000000000001', 'patient_wrote', 'email', 'recent@clinica-demo.example', 'settings', now() - interval '29 days', now() - interval '29 days'),
       ('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'listing', 'c1000000-0000-4000-8000-000000000001', 'patient_wrote', 'email', 'waiting@clinica-demo.example', 'settings', now() - interval '40 days', null);
set role messaging_app;
select pg_temp.act_as('') \g /dev/null
select 'alerts that did their job over 30 days ago are forgotten, with their addresses', messaging.forget_old_alerts() >= 1;
reset role;
select 'a recent one is kept; older ones go, read or not (an unread one would alert again)',
       (select count(*) from messaging.alerts where destination = 'recent@clinica-demo.example') = 1
   and (select count(*) from messaging.alerts where destination in ('old@clinica-demo.example', 'waiting@clinica-demo.example')) = 0;
set role messaging_app;
-- A changed account e-mail is followed on a visit; someone who never wrote gets no row.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select messaging.remember_patient_email('ana.new@pacientes-demo.example', true) \g /dev/null
select 'Ana''s alert e-mail follows her account', value = 'ana.new@pacientes-demo.example' from messaging.alert_contacts where owner_kind = 'patient' and owner_id = 'b1000000-0000-4000-8000-000000000001';
select pg_temp.act_as('b1000000-0000-4000-8000-000000000003') \g /dev/null
select messaging.remember_patient_email('marta@pacientes-demo.example', true) \g /dev/null
reset role;
select 'Marta, who never wrote, gets no stored e-mail from a visit', count(*) = 0 from messaging.alert_contacts where owner_kind = 'patient' and owner_id = 'b1000000-0000-4000-8000-000000000003';
-- Taken-back words: the writer gets them back; nobody else.
insert into messaging.messages (id, conversation_id, sender_user_id, sender_side, body)
values ('9e000000-0000-4000-8000-0000000000f9', 'a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient', 'Sent by mistake (test)');
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select messaging.take_back_message('9e000000-0000-4000-8000-0000000000f9') \g /dev/null
select 'Ana gets her own taken-back words', count(*) = 1 from messaging.my_taken_back_texts() where body = 'Sent by mistake (test)';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk gets none', count(*) = 0 from messaging.my_taken_back_texts();
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select 'nor another patient', count(*) = 0 from messaging.my_taken_back_texts();
rollback;

-- ============================================================ eighth review: a failed send never silences a conversation; one address has a ceiling
begin;
reset role;
-- Earlier alerts to the clinic for Ana's conversation, unread: one failed, one a restart left unsent.
insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, created_at, send_error)
values ('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'listing', 'c1000000-0000-4000-8000-000000000001', 'patient_wrote', 'email', 'recepcion@clinica-demo.example', 'settings', now() - interval '20 minutes', 'ghl_send_503');
insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, created_at)
values ('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'listing', 'c1000000-0000-4000-8000-000000000001', 'patient_wrote', 'phone', '+12025550101', 'settings', now() - interval '10 minutes');
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001') \g /dev/null
select 'after a failed send and an unsent one, her next message alerts the clinic again', messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote')->>'status' = 'queued';
rollback;

begin;
reset role;
-- 90 alerts this hour to the front desk's e-mail, through other listings: it gets no more; the clinic's phone still does.
insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, created_at, cleared_at)
select 'a0000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000001', 'listing', 'd1000000-0000-4000-8000-000000000002', 'mentioned', 'email', 'recepcion@clinica-demo.example', 'clinic',
       now() - make_interval(secs => i), now()
  from generate_series(1, 90) i;
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001') \g /dev/null
select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote') as capped_one \gset
select 'an address that had 90 alerts this hour gets no more; the other contact does',
       jsonb_array_length((:'capped_one')::jsonb->'alerts') = 1
   and ((:'capped_one')::jsonb->'alerts'->0->>'to') <> 'recepcion@clinica-demo.example';
rollback;

-- ============================================================ council audit: one clinic can't silence another; urgent always goes; one number however written
select 'phones: +52 656, 52 1 656 and 0052 656 are one number', messaging.destination_key('phone', '+52 656 111 2222') = '6561112222'
   and messaging.destination_key('phone', '52 1 656 111 2222') = '6561112222'
   and messaging.destination_key('phone', '0052-656-111-2222') = '6561112222'
   and messaging.destination_key('phone', '(656) 111.2222') = '6561112222';
select 'e-mail: case and a +tag make no other inbox', messaging.destination_key('email', ' Recepcion+alerts@Clinica-Demo.example ') = 'recepcion@clinica-demo.example';
select 'Gmail: dots make no other inbox; other domains keep them', messaging.destination_key('email', 'a.na.p+x@GoogleMail.com') = 'anap@gmail.com'
   and messaging.destination_key('email', 'a.na@clinica-demo.example') = 'a.na@clinica-demo.example';

begin;
reset role;
-- Another clinic (Clínica Demo 2, through Ana's conversation there) sends 90 alerts this hour to
-- clinic 1's front-desk e-mail and phone, written other ways. Clinic 1's own alerts still go.
insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, created_at, cleared_at)
select 'a0000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000002', 'listing', 'c1000000-0000-4000-8000-000000000002', 'patient_wrote', ch, dest, 'settings',
       now() - make_interval(secs => i), now()
  from generate_series(1, 90) i, (values ('email', 'Recepcion+x@clinica-demo.example'), ('phone', '0012025550101')) d(ch, dest);
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001') \g /dev/null
select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote') as other_clinic \gset
select 'another clinic''s 90 alerts to this clinic''s numbers don''t hold back this clinic''s alert',
       (:'other_clinic')::jsonb->>'status' = 'queued' and jsonb_array_length((:'other_clinic')::jsonb->'alerts') = 2
   and not ((:'other_clinic')::jsonb->>'limited')::boolean;
rollback;

begin;
reset role;
-- This clinic itself sent 90 alerts this hour to both its contacts, written other ways (for a
-- doctor who keeps none, so they came to the clinic's: the front desk's own ceiling stays clear).
insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, created_at, cleared_at)
select 'a0000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000001', 'listing', 'd1000000-0000-4000-8000-000000000002', 'mentioned', ch, dest, 'clinic',
       now() - make_interval(secs => i), now()
  from generate_series(1, 90) i, (values ('email', 'RECEPCION+y@clinica-demo.example'), ('phone', '1 (202) 555-0101')) d(ch, dest);
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001') \g /dev/null
select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote',
       '[{"channel": "phone", "value": "+526560000000"}]'::jsonb) as own_full \gset
select 'the clinic''s own 90 alerts in other spellings fill its budget for those contacts; it says nobody was told, and why',
       (:'own_full')::jsonb->>'status' = 'nowhere' and ((:'own_full')::jsonb->>'limited')::boolean;
select 'and its alerts don''t spill over to the listing''s public numbers, which it didn''t choose',
       not exists (select 1 from messaging.alerts where destination = '+526560000000');
-- An urgent flag still reaches both contacts.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.flag_message('9e000000-0000-4000-8000-000000000005', true) \g /dev/null
select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent') as urgent_full \gset
select 'an urgent alert goes even when the budget for those contacts is used up',
       (:'urgent_full')::jsonb->>'status' = 'queued' and jsonb_array_length((:'urgent_full')::jsonb->'alerts') = 2;
rollback;

begin;
reset role;
-- Other clinics together sent 300 alerts this hour to clinic 1's front-desk e-mail (60 each, from five
-- listings that typed it in): it gets no more ordinary alerts from anyone; its phone still does.
insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, created_at, cleared_at)
select 'a0000000-0000-4000-8000-000000000002', ('c2000000-0000-4000-8000-00000000000' || p)::uuid, 'listing', 'c1000000-0000-4000-8000-000000000002', 'patient_wrote', 'email', 'recepcion@clinica-demo.example', 'settings',
       now() - make_interval(secs => i), now()
  from generate_series(1, 60) i, generate_series(1, 5) p;
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001') \g /dev/null
select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote') as shared_full \gset
select 'a number all clinics together sent 300 alerts this hour gets no more ordinary ones; the other contact does',
       (:'shared_full')::jsonb->>'status' = 'queued' and jsonb_array_length((:'shared_full')::jsonb->'alerts') = 1
   and ((:'shared_full')::jsonb->'alerts'->0->>'channel') = 'phone' and ((:'shared_full')::jsonb->>'limited')::boolean;
-- The last 60 are kept for urgent alerts.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.flag_message('9e000000-0000-4000-8000-000000000005', true) \g /dev/null
select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent') as urgent_shared \gset
select 'an urgent alert still reaches it: the last 60 of the hour are kept for urgent ones',
       (select count(*) = 2 from jsonb_array_elements((:'urgent_shared')::jsonb->'alerts') a where a->>'reason' = 'urgent');
rollback;

begin;
reset role;
-- 360 to that e-mail this hour: then not even an urgent alert goes there (the phone still gets it).
insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, created_at, cleared_at)
select 'a0000000-0000-4000-8000-000000000002', ('c2000000-0000-4000-8000-00000000000' || p)::uuid, 'listing', 'c1000000-0000-4000-8000-000000000002', 'patient_wrote', 'email', 'recepcion@clinica-demo.example', 'settings',
       now() - make_interval(secs => i), now()
  from generate_series(1, 60) i, generate_series(1, 6) p;
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.flag_message('9e000000-0000-4000-8000-000000000005', true) \g /dev/null
select messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'urgent') as urgent_capped \gset
select 'past 360 an hour to one number, even an urgent alert goes only to the clinic''s other contacts',
       jsonb_array_length((:'urgent_capped')::jsonb->'alerts') = 1 and ((:'urgent_capped')::jsonb->'alerts'->0->>'channel') = 'phone';
rollback;

begin;
reset role;
-- Another clinic's conversations sent 60 alerts this hour to clinic 1's listing as a recipient:
-- that doesn't use up clinic 1's own ceiling for it.
insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, created_at, cleared_at)
select 'a0000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000002', 'listing', 'c1000000-0000-4000-8000-000000000001', 'mentioned', 'email', 'elsewhere@clinica-demo.example', 'settings',
       now() - make_interval(secs => i), now()
  from generate_series(1, 60) i;
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.wrote('a0000000-0000-4000-8000-000000000001') \g /dev/null
select 'another clinic''s 60 alerts to a listing don''t use up this clinic''s ceiling for it',
       messaging.queue_alert('a0000000-0000-4000-8000-000000000001', 'patient_wrote')->>'status' = 'queued';
rollback;

begin;
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused('a listing can''t keep its front-desk phone twice, written another way',
    $q$insert into messaging.alert_contacts (owner_kind, owner_id, channel, value, added_by)
       values ('listing', 'c1000000-0000-4000-8000-000000000001', 'phone', '0012025550101', 'f1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('nor its e-mail with a +tag',
    $q$insert into messaging.alert_contacts (owner_kind, owner_id, channel, value, added_by)
       values ('listing', 'c1000000-0000-4000-8000-000000000001', 'email', 'recepcion+2@clinica-demo.example', 'f1000000-0000-4000-8000-000000000001')$q$);
rollback;

-- ============================================================ council audit: deletions one at a time; none fails unseen
begin;
reset role;
select 'erasing reads summary entries by the message they cite (an index), not all of them',
       exists (select 1 from pg_indexes where schemaname = 'messaging' and indexname = 'summary_entries_message_idx');
select 'and alerts by conversation, cleared ones too', exists (select 1 from pg_indexes where schemaname = 'messaging' and indexname = 'alerts_conversation_idx');
insert into messaging.erasure_requests (user_id, requested_at, due_at)
values ('b1000000-0000-4000-8000-000000000001', now() - interval '9 days', now() - interval '2 days'),
       ('b1000000-0000-4000-8000-000000000002', now() - interval '8 days', now() - interval '1 hour');
select id as ana_req from messaging.erasure_requests where user_id = 'b1000000-0000-4000-8000-000000000001' \gset
select id as luis_req from messaging.erasure_requests where user_id = 'b1000000-0000-4000-8000-000000000002' \gset
set role messaging_app;
select pg_temp.act_as('') \g /dev/null
select 'the sweep sees both requests that are due, oldest first',
       array(select messaging.erasures_due()) = array[:ana_req, :luis_req]::bigint[];
select 'a request due two days ago and still open counts as failing, though no try recorded a failure',
       messaging.erasures_failing() = 1;
-- A try the database could not record (the API cancelled it for time): the API records it.
select messaging.erasure_failed(:ana_req, '57014') \g /dev/null
select messaging.erasure_failed(:luis_req, 'not a code') \g /dev/null
reset role;
select 'a try cancelled for time is recorded on the request, with its code',
       (select failed_tries = 1 and last_error = '57014' from messaging.erasure_requests where id = :ana_req);
select 'anything that isn''t a code is kept as XX000', (select last_error = 'XX000' from messaging.erasure_requests where id = :luis_req);
set role messaging_app;
select pg_temp.act_as('') \g /dev/null
select 'one request carried out on its own', messaging.erase_one(:luis_req);
select 'carrying out the same request again does nothing', not messaging.erase_one(:luis_req);
select 'nor one that isn''t due', not messaging.erase_one(-1);
select messaging.erasure_failed(:luis_req, '57014') \g /dev/null
reset role;
select 'carrying out one request leaves the other untouched',
       (select count(*) = 2 from messaging.conversations where patient_user_id = 'b1000000-0000-4000-8000-000000000001')
   and (select count(*) = 0 from messaging.conversations where patient_user_id = 'b1000000-0000-4000-8000-000000000002');
select 'a failure recorded on a request already carried out changes nothing',
       (select completed_at is not null and failed_tries = 1 and last_error = 'XX000' from messaging.erasure_requests where id = :luis_req);
rollback;

-- ============================================================ appointments (0002, ADR 0025)
-- Juárez's settings and the two seeded appointments: af..01 Luis asks for a check-up with Dr. López
-- (Monday or Thursday), af..02 Ana's confirmed X-ray at Imaging.
reset role;
select times[1] as luis_t1, times[2] as luis_t2 from messaging.appointments where id = 'af000000-0000-4000-8000-000000000001' \gset
select starts_at as ana_at from messaging.appointments where id = 'af000000-0000-4000-8000-000000000002' \gset

-- Ask at Juárez as whoever is acting: a check-up unless said otherwise.
create function pg_temp.ask(times timestamptz[], calendar uuid default null, moves uuid default null, client uuid default gen_random_uuid(),
                            type_id uuid default 'ce000000-0000-4000-8000-000000000001', provider uuid default 'c1000000-0000-4000-8000-000000000001')
returns jsonb language sql as $$ select messaging.ask_appointment(provider, type_id, calendar, times, moves, 'Ana Prueba', client) $$;
grant execute on function pg_temp.ask(timestamptz[], uuid, uuid, uuid, uuid, uuid) to messaging_app;

begin;
set role messaging_app;
select 'appointments: nobody signed in sees none, nor any settings',
       (select count(*) = 0 from messaging.appointments) and (select count(*) = 0 from messaging.booking_types) and (select count(*) = 0 from messaging.booking_settings);
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'a patient sees only their own appointments', array_agg(id) = '{af000000-0000-4000-8000-000000000002}'::uuid[] from messaging.appointments;
select 'and what the clinic offers', count(*) = 5 from messaging.booking_types;
select 'and that a time is taken, never by whom', count(*) = 1 from messaging.booking_taken('c1000000-0000-4000-8000-000000000001', now(), now() + interval '60 days');
select pg_temp.act_as('b1000000-0000-4000-8000-000000000003') \g /dev/null
select 'another patient sees none of them', count(*) = 0 from messaging.appointments;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk sees its clinic''s', count(*) = 2 from messaging.appointments;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'every doctor at the clinic too, whoever they are with', count(*) = 2 from messaging.appointments;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'another clinic sees none', count(*) = 0 from messaging.appointments;
select pg_temp.refused('nor answers one', $q$select messaging.decline_appointment('af000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('nor cancels one', $q$select messaging.cancel_appointment('af000000-0000-4000-8000-000000000002')$q$);
select pg_temp.refused('nobody writes an appointment around the functions',
    $q$update messaging.appointments set status = 'confirmed'$q$);
select pg_temp.refused('nor the settings', $q$update messaging.booking_settings set accepting = false$q$);
select pg_temp.refused('nor calls the step the other functions share', $q$select messaging.clinic_appointment('af000000-0000-4000-8000-000000000001')$q$);
rollback;

-- Settings.
begin;
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select messaging.booking_ready('c1000000-0000-4000-8000-000000000002', 'America/Tijuana') \g /dev/null
select messaging.booking_ready('c1000000-0000-4000-8000-000000000002', 'America/Tijuana') \g /dev/null
select 'a clinic that set nothing up starts with one consultation, with the clinic as a whole, and closed',
       (select count(*) = 1 and bool_and(kind = 'consultation' and calendars = array[provider_id]) from messaging.booking_types where provider_id = 'c1000000-0000-4000-8000-000000000002')
   and (select version = 0 and not accepting from messaging.booking_settings where provider_id = 'c1000000-0000-4000-8000-000000000002')
   and not exists (select 1 from messaging.booking_open() o where o = 'c1000000-0000-4000-8000-000000000002');
select messaging.booking_ready('c1000000-0000-4000-8000-000000000002', 'America/Tijuana', array['d1000000-0000-4000-8000-000000000001']::uuid[]) \g /dev/null
select 'and, with its doctors known, with any of them too',
       (select calendars @> array['d1000000-0000-4000-8000-000000000001']::uuid[] and cardinality(calendars) = 2 from messaging.booking_types where provider_id = 'c1000000-0000-4000-8000-000000000002')
   and (select kind = 'doctor' from messaging.booking_calendars where provider_id = 'c1000000-0000-4000-8000-000000000002' and ref = 'd1000000-0000-4000-8000-000000000001');
select messaging.booking_ready('c1000000-0000-4000-8000-000000000001', 'America/Denver', array['d1000000-0000-4000-8000-000000000001']::uuid[]) \g /dev/null
select 'looking at a clinic that has set its own up changes nothing',
       (select time_zone = 'America/Denver' from messaging.booking_settings where provider_id = 'c1000000-0000-4000-8000-000000000001')
   and not exists (select 1 from messaging.booking_types where id = 'ce000000-0000-4000-8000-000000000004' and cardinality(calendars) > 1)
   and (select count(*) = 5 from messaging.booking_types where provider_id = 'c1000000-0000-4000-8000-000000000001');
select version as was_version from messaging.booking_settings where provider_id = 'c1000000-0000-4000-8000-000000000001' \gset
select messaging.booking_ready('c1000000-0000-4000-8000-000000000001', 'America/Tijuana') \g /dev/null
select 'once its listing is corrected its clock follows, what is booked keeps its own, and open settings screens stay good',
       (select time_zone = 'America/Tijuana' and version = :was_version from messaging.booking_settings where provider_id = 'c1000000-0000-4000-8000-000000000001')
   and (select count(*) = 0 from messaging.appointments where provider_id = 'c1000000-0000-4000-8000-000000000001' and time_zone <> 'America/Denver');
\set config '{"accepting":true,"noticeDays":3,"monthsAhead":6,"calendars":[{"ref":"c1000000-0000-4000-8000-000000000001","kind":"clinic","name":null,"hours":null,"capacity":1},{"ref":"ca000000-0000-4000-8000-000000000001","kind":"department","name":"Imaging","hours":null,"capacity":3}],"types":[{"id":"ce000000-0000-4000-8000-000000000004","kind":"xray","name":null,"minutes":25,"gapMinutes":10,"needsAppointment":true,"note":null,"calendars":["ca000000-0000-4000-8000-000000000001"]}],"closures":[{"ref":null,"from":"2027-01-01","to":"2027-01-02"}],"openings":[{"ref":null,"day":"2027-01-10","spans":[["09:00","12:00"]]},{"ref":"ca000000-0000-4000-8000-000000000001","day":"2027-01-10","spans":[["10:00","11:00"]]}]}'
select set_config('test.config', :'config', true) \g /dev/null
select pg_temp.refused('a patient can''t change a clinic''s settings',
    $q$select messaging.save_booking('c1000000-0000-4000-8000-000000000001', 1, current_setting('test.config')::jsonb)$q$);
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused('nor a doctor who only works there',
    $q$select messaging.save_booking('c1000000-0000-4000-8000-000000000001', 1, current_setting('test.config')::jsonb)$q$);
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused('nor another clinic',
    $q$select messaging.save_booking('c1000000-0000-4000-8000-000000000001', 1, current_setting('test.config')::jsonb)$q$);
select pg_temp.refused('nor may a clinic take over another''s appointment type',
    $q$select messaging.save_booking('c1000000-0000-4000-8000-000000000002', 0,
        '{"accepting":true,"noticeDays":1,"monthsAhead":12,"closures":[],"calendars":[{"ref":"c1000000-0000-4000-8000-000000000002","kind":"clinic","name":null,"hours":null,"capacity":1}],
          "types":[{"id":"ce000000-0000-4000-8000-000000000001","kind":"checkup","name":null,"minutes":30,"needsAppointment":true,"note":null,"calendars":["c1000000-0000-4000-8000-000000000002"]}]}')$q$);
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('a save from an out-of-date screen is refused',
    $q$select messaging.save_booking('c1000000-0000-4000-8000-000000000001', 0, current_setting('test.config')::jsonb)$q$, '55000');
select pg_temp.refused_with('a type with a calendar that isn''t in the list is refused',
    $q$select messaging.save_booking('c1000000-0000-4000-8000-000000000001', 1,
        jsonb_set(current_setting('test.config')::jsonb, '{types,0,calendars}', '["ca000000-0000-4000-8000-000000000009"]'))$q$, '22023');
select 'the front desk saves its settings', messaging.save_booking('c1000000-0000-4000-8000-000000000001', 1, current_setting('test.config')::jsonb) = 2;
select 'what is no longer listed is out of use, not gone',
       (select count(*) = 5 and count(*) filter (where archived_at is null) = 1 from messaging.booking_types where provider_id = 'c1000000-0000-4000-8000-000000000001')
   and (select count(*) = 5 and count(*) filter (where archived_at is null) = 2 from messaging.booking_calendars where provider_id = 'c1000000-0000-4000-8000-000000000001');
select 'and is one patients can ask at', exists (select 1 from messaging.booking_open() o where o = 'c1000000-0000-4000-8000-000000000001');
select 'the new values are stored', (select minutes = 25 from messaging.booking_types where id = 'ce000000-0000-4000-8000-000000000004')
   and (select notice_days = 3 and months_ahead = 6 from messaging.booking_settings where provider_id = 'c1000000-0000-4000-8000-000000000001')
   and (select count(*) = 1 from messaging.booking_closures where provider_id = 'c1000000-0000-4000-8000-000000000001');
select 'so are the time left free after one and the extra days', (select gap_minutes = 10 from messaging.booking_types where id = 'ce000000-0000-4000-8000-000000000004')
   and (select count(*) = 2 from messaging.booking_openings where provider_id = 'c1000000-0000-4000-8000-000000000001' and day = '2027-01-10');
select pg_temp.refused_with('one day can''t have two sets of hours for the same one',
    $q$select messaging.save_booking('c1000000-0000-4000-8000-000000000001', 2,
        jsonb_set(current_setting('test.config')::jsonb, '{openings,1,ref}', 'null'))$q$, '23505');
select pg_temp.refused_with('nor is more than two hours left free',
    $q$select messaging.save_booking('c1000000-0000-4000-8000-000000000001', 2,
        jsonb_set(current_setting('test.config')::jsonb, '{types,0,gapMinutes}', '121'))$q$, '23514');
select pg_temp.refused('nobody writes an extra day around the settings', $q$insert into messaging.booking_openings (provider_id, day, spans) values ('c1000000-0000-4000-8000-000000000001', '2027-01-11', '[["09:00","12:00"]]')$q$);
select 'an appointment keeps the type as it was when it was asked for', minutes = 20 and gap_minutes = 0 from messaging.appointments where id = 'af000000-0000-4000-8000-000000000002';
rollback;

-- A clinic opens to patients by its own first save, and by nothing else.
begin;
set role messaging_app;
select 'nobody signed in learns which clinics take requests, and nothing more',
       (select array_agg(o) = '{c1000000-0000-4000-8000-000000000001}'::uuid[] from messaging.booking_open() o)
   and (select count(*) = 0 from messaging.booking_settings);
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select messaging.booking_ready('c1000000-0000-4000-8000-000000000002', 'America/Tijuana') \g /dev/null
select set_config('test.type', (select id::text from messaging.booking_types where provider_id = 'c1000000-0000-4000-8000-000000000002'), true) \g /dev/null
select pg_temp.refused_with('a patient can''t ask at a clinic that hasn''t set its appointments up',
    $q$select messaging.ask_appointment('c1000000-0000-4000-8000-000000000002', current_setting('test.type')::uuid, null, array[now() + interval '20 days'], null, 'Ana Prueba', gen_random_uuid())$q$, '55000');
reset role;
select pg_temp.refused_with('and no code can open one that hasn''t',
    $q$update messaging.booking_settings set accepting = true where provider_id = 'c1000000-0000-4000-8000-000000000002'$q$, '23514');
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'its team saves, and opens it',
       messaging.save_booking('c1000000-0000-4000-8000-000000000002', 0, jsonb_build_object('accepting', true, 'noticeDays', 1, 'monthsAhead', 12, 'closures', '[]'::jsonb,
           'calendars', '[{"ref":"c1000000-0000-4000-8000-000000000002","kind":"clinic","name":null,"hours":null,"capacity":1}]'::jsonb,
           'types', jsonb_build_array(jsonb_build_object('id', current_setting('test.type'), 'kind', 'consultation', 'name', null, 'minutes', 30, 'needsAppointment', true, 'note', null,
                                                         'calendars', '["c1000000-0000-4000-8000-000000000002"]'::jsonb)))) = 1;
select 'so patients can ask there', exists (select 1 from messaging.booking_open() o where o = 'c1000000-0000-4000-8000-000000000002');
select 'with nothing left to come for, it is closed again',
       messaging.save_booking('c1000000-0000-4000-8000-000000000002', 1, '{"accepting":true,"noticeDays":1,"monthsAhead":12,"closures":[],"types":[],"calendars":[{"ref":"c1000000-0000-4000-8000-000000000002","kind":"clinic","name":null,"hours":null,"capacity":1}]}') = 2;
select 'and no longer listed', not exists (select 1 from messaging.booking_open() o where o = 'c1000000-0000-4000-8000-000000000002');
rollback;

-- Asking.
begin;
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000003') \g /dev/null
select pg_temp.refused('asking needs the agreement to the privacy notice', $q$select pg_temp.ask(array[now() + interval '20 days'])$q$);
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.give_consent(messaging.current_notice(), 'es') \g /dev/null
select pg_temp.refused('nobody asks for one at the clinic they work at', $q$select pg_temp.ask(array[now() + interval '20 days'])$q$);
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'a patient asks, with a second choice, no conversation needed',
       (pg_temp.ask(array[now() + interval '20 days', now() + interval '21 days'], null, null, 'cc000000-0000-4000-8000-000000000001')->>'changed')::boolean;
select 'the same request again is stored once',
       not (pg_temp.ask(array[now() + interval '20 days'], null, null, 'cc000000-0000-4000-8000-000000000001')->>'changed')::boolean;
select 'with no preference, whom it is with stays open', calendar is null and status = 'requested' from messaging.appointments where client_id = 'cc000000-0000-4000-8000-000000000001';
select 'with only one it can be with, it is with that one',
       (select calendar = 'ca000000-0000-4000-8000-000000000001' from messaging.appointments
         where id = (pg_temp.ask(array[now() + interval '25 days'], null, null, 'cc000000-0000-4000-8000-000000000002', 'ce000000-0000-4000-8000-000000000004')->>'id')::uuid);
select 'and it was stored so', calendar = 'ca000000-0000-4000-8000-000000000001' from messaging.appointments where client_id = 'cc000000-0000-4000-8000-000000000002';
select pg_temp.refused_with('not for a type patients just walk in for',
    $q$select pg_temp.ask(array[now() + interval '20 days'], null, null, gen_random_uuid(), 'ce000000-0000-4000-8000-000000000005')$q$, '55000');
select pg_temp.refused_with('not with someone who doesn''t do that type',
    $q$select pg_temp.ask(array[now() + interval '20 days'], 'ca000000-0000-4000-8000-000000000001')$q$, '55000');
select pg_temp.refused_with('not in the past', $q$select pg_temp.ask(array[now() - interval '1 day'])$q$, '22023');
select pg_temp.refused_with('not more than a year ahead', $q$select pg_temp.ask(array[now() + interval '14 months'])$q$, '22023');
select pg_temp.refused_with('not four times', $q$select pg_temp.ask(array[now() + interval '1 day', now() + interval '2 days', now() + interval '3 days', now() + interval '4 days'])$q$, '22023');
select pg_temp.refused_with('nobody moves an appointment that isn''t theirs',
    $q$select pg_temp.ask(array[now() + interval '20 days'], null, 'af000000-0000-4000-8000-000000000001')$q$, '55000');
select pg_temp.ask(array[now() + make_interval(days => 30 + i)]) from generate_series(1, 3) i \g /dev/null
select pg_temp.refused_with('five waiting at one clinic is the most', $q$select pg_temp.ask(array[now() + interval '40 days'])$q$, '54000');
reset role;
update messaging.booking_settings set accepting = false where provider_id = 'c1000000-0000-4000-8000-000000000001';
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select pg_temp.refused_with('a clinic that takes none for now gets none', $q$select pg_temp.ask(array[now() + interval '20 days'])$q$, '55000');
rollback;

-- Answering.
begin;
set role messaging_app;
select set_config('test.t1', :'luis_t1', true), set_config('test.t2', :'luis_t2', true) \g /dev/null
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select pg_temp.refused('the patient can''t confirm their own', $q$select messaging.confirm_appointment('af000000-0000-4000-8000-000000000001', current_setting('test.t1')::timestamptz, null)$q$);
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('the clinic confirms only a time asked for',
    $q$select messaging.confirm_appointment('af000000-0000-4000-8000-000000000001', now() + interval '9 days', null)$q$, '22023');
select pg_temp.refused_with('and only with someone it can be with',
    $q$select messaging.confirm_appointment('af000000-0000-4000-8000-000000000001', current_setting('test.t1')::timestamptz, 'd1000000-0000-4000-8000-000000000002')$q$, '22023');
select 'the front desk confirms the second choice', (messaging.confirm_appointment('af000000-0000-4000-8000-000000000001', :'luis_t2', null)->>'changed')::boolean;
select 'confirming it again changes nothing', not (messaging.confirm_appointment('af000000-0000-4000-8000-000000000001', :'luis_t2', null)->>'changed')::boolean;
select 'it stands at that time, with Dr. López', status = 'confirmed' and starts_at = :'luis_t2' and calendar = 'd1000000-0000-4000-8000-000000000001'
  from messaging.appointments where id = 'af000000-0000-4000-8000-000000000001';
select pg_temp.refused_with('an answered request can''t be declined', $q$select messaging.decline_appointment('af000000-0000-4000-8000-000000000001')$q$, '55000');
-- Ana asks for the same moment.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.ask(array[:'luis_t2'::timestamptz], 'd1000000-0000-4000-8000-000000000001')->>'id' as with_lopez \gset
select pg_temp.ask(array[:'luis_t2'::timestamptz])->>'id' as with_any \gset
select set_config('test.lopez', :'with_lopez', true) \g /dev/null
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('the same doctor can''t be given to two patients at once',
    $q$select messaging.confirm_appointment(current_setting('test.lopez')::uuid, current_setting('test.t2')::timestamptz, null)$q$, '23P01');
select messaging.confirm_appointment(:'with_any', :'luis_t2', null) \g /dev/null
select 'with no preference, whoever is free then takes it', calendar = 'd1000000-0000-4000-8000-000000000002' from messaging.appointments where id = :'with_any';
select 'declining can close the day, for that doctor only',
       (messaging.decline_appointment(:'with_lopez', array[(:'luis_t2'::timestamptz at time zone 'America/Denver')::date])->>'changed')::boolean;
select 'the day is closed', array_agg(ref) = '{d1000000-0000-4000-8000-000000000001}'::uuid[] from messaging.booking_closures where provider_id = 'c1000000-0000-4000-8000-000000000001';
select 'and open settings screens are out of date', version = 2 from messaging.booking_settings where provider_id = 'c1000000-0000-4000-8000-000000000001';
rollback;

begin;
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('only a day that was asked for can be closed that way',
    $q$select messaging.decline_appointment('af000000-0000-4000-8000-000000000001', array[current_date + 300])$q$, '22023');
rollback;

-- Days off from declining: as few rows as say it, and never more than can be saved.
begin;
insert into messaging.booking_types (id, provider_id, kind, minutes, calendars)
values ('ce000000-0000-4000-8000-0000000000aa', 'c1000000-0000-4000-8000-000000000001', 'consultation', 30, (select array_agg(ref) from messaging.booking_calendars where provider_id = 'c1000000-0000-4000-8000-000000000001'));
set role messaging_app;
select set_config('test.d', (date_trunc('day', now() at time zone 'America/Denver') + interval '30 days 10 hours')::text, true) \g /dev/null
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.ask(array[current_setting('test.d')::timestamp at time zone 'America/Denver', (current_setting('test.d')::timestamp + interval '1 day') at time zone 'America/Denver', (current_setting('test.d')::timestamp + interval '3 days') at time zone 'America/Denver'],
                   null, null, gen_random_uuid(), 'ce000000-0000-4000-8000-0000000000aa')->>'id' as anyone \gset
select pg_temp.ask(array[current_setting('test.d')::timestamp at time zone 'America/Denver', (current_setting('test.d')::timestamp + interval '1 day') at time zone 'America/Denver'])->>'id' as doctors \gset
select set_config('test.doctors', :'doctors', true) \g /dev/null
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
savepoint nothing_closed;
select messaging.decline_appointment(:'anyone', array[current_setting('test.d')::date, current_setting('test.d')::date + 1, current_setting('test.d')::date + 3]) \g /dev/null
select 'when everyone is, the clinic is closed: one row for days in a row, another for the day after a gap',
       array_agg((ref, from_day, to_day) order by from_day) = array[(null::uuid, current_setting('test.d')::date, current_setting('test.d')::date + 1), (null::uuid, current_setting('test.d')::date + 3, current_setting('test.d')::date + 3)]
  from messaging.booking_closures where provider_id = 'c1000000-0000-4000-8000-000000000001' and from_day >= current_setting('test.d')::date;
select messaging.decline_appointment(:'doctors', array[current_setting('test.d')::date]) \g /dev/null
select 'a day already closed isn''t closed again', count(*) = 2 from messaging.booking_closures where provider_id = 'c1000000-0000-4000-8000-000000000001' and from_day >= current_setting('test.d')::date;
rollback to nothing_closed;
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.decline_appointment(:'doctors', array[current_setting('test.d')::date, current_setting('test.d')::date + 1]) \g /dev/null
select 'when others there still take patients, each doctor has their own', count(*) = 2 and bool_and(ref is not null and to_day = from_day + 1)
  from messaging.booking_closures where provider_id = 'c1000000-0000-4000-8000-000000000001' and from_day >= current_setting('test.d')::date;
rollback to nothing_closed;
reset role;
insert into messaging.booking_closures (provider_id, ref, from_day, to_day)
select 'c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', current_date + 1, current_date + 1 from generate_series(1, 1999);
insert into messaging.booking_closures (provider_id, ref, from_day, to_day)
select 'c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', current_date - 9, current_date - 9 from generate_series(1, 50);
delete from messaging.booking_closures where provider_id = 'c1000000-0000-4000-8000-000000000001' and to_day > current_date + 1;
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('no more days off than the settings can be saved with', $q$select messaging.decline_appointment(current_setting('test.doctors')::uuid, array[current_setting('test.d')::date])$q$, '22023');
rollback;

-- Two at once where the clinic said two.
begin;
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select pg_temp.ask(array[:'ana_at'::timestamptz], null, null, gen_random_uuid(), 'ce000000-0000-4000-8000-000000000004')->>'id' as second \gset
select pg_temp.ask(array[:'ana_at'::timestamptz + interval '10 minutes'], null, null, gen_random_uuid(), 'ce000000-0000-4000-8000-000000000004')->>'id' as third \gset
select set_config('test.third', :'third', true), set_config('test.at', (:'ana_at'::timestamptz + interval '10 minutes')::text, true) \g /dev/null
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'Imaging takes two patients at once', (messaging.confirm_appointment(:'second', :'ana_at', null)->>'changed')::boolean;
select pg_temp.refused_with('but not three, even ten minutes later',
    $q$select messaging.confirm_appointment(current_setting('test.third')::uuid, current_setting('test.at')::timestamptz, null)$q$, '23P01');
rollback;

-- A long one beside short ones in a row: what counts is how many are there at the same moment.
begin;
update messaging.booking_types set minutes = 30, gap_minutes = 0 where id = 'ce000000-0000-4000-8000-000000000004';
insert into messaging.appointments (provider_id, patient_user_id, patient_name, type_id, kind, minutes, calendar, times, starts_at, time_zone, status, client_id, updated_by)
select 'c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'Ana Prueba', 'ce000000-0000-4000-8000-000000000004', 'xray', 30, 'ca000000-0000-4000-8000-000000000001',
       array[x], x, 'America/Denver', 'confirmed', gen_random_uuid(), 'b1000000-0000-4000-8000-000000000001'
  from unnest(array[:'ana_at'::timestamptz + interval '3 days', :'ana_at'::timestamptz + interval '3 days 30 minutes', :'ana_at'::timestamptz + interval '3 days 60 minutes']) x;
\set at_once 'messaging.booked_at_once(''c1000000-0000-4000-8000-000000000001'', ''ca000000-0000-4000-8000-000000000001'', '
select 'three in a row are one at a time', :at_once :'ana_at'::timestamptz + interval '3 days', :'ana_at'::timestamptz + interval '3 days 90 minutes', null) = 1;
select 'and none just before or after', :at_once :'ana_at'::timestamptz + interval '3 days -30 minutes', :'ana_at'::timestamptz + interval '3 days', null) = 0
   and :at_once :'ana_at'::timestamptz + interval '3 days 90 minutes', :'ana_at'::timestamptz + interval '3 days 120 minutes', null) = 0;
insert into messaging.appointments (provider_id, patient_user_id, patient_name, type_id, kind, minutes, calendar, times, starts_at, time_zone, status, client_id, updated_by)
select 'c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'Ana Prueba', 'ce000000-0000-4000-8000-000000000004', 'xray', 60, 'ca000000-0000-4000-8000-000000000001',
       array[x], x, 'America/Denver', 'confirmed', gen_random_uuid(), 'b1000000-0000-4000-8000-000000000001' from (select :'ana_at'::timestamptz + interval '3 days 15 minutes' as x) y;
insert into messaging.appointments (provider_id, patient_user_id, patient_name, type_id, kind, minutes, gap_minutes, calendar, times, starts_at, time_zone, status, client_id, updated_by)
select 'c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'Ana Prueba', 'ce000000-0000-4000-8000-000000000004', 'xray', 600, 120, 'ca000000-0000-4000-8000-000000000001',
       array[x], x, 'America/Denver', 'confirmed', gen_random_uuid(), 'b1000000-0000-4000-8000-000000000001' from (select :'ana_at'::timestamptz + interval '6 days' as x) y;
select 'the longest there can be counts to its last minute, and no longer',
       :at_once :'ana_at'::timestamptz + interval '6 days 11 hours 59 minutes', :'ana_at'::timestamptz + interval '6 days 13 hours', null) = 1
   and :at_once :'ana_at'::timestamptz + interval '6 days 12 hours', :'ana_at'::timestamptz + interval '6 days 13 hours', null) = 0;
select 'one that runs beside them makes two', :at_once :'ana_at'::timestamptz + interval '3 days', :'ana_at'::timestamptz + interval '3 days 90 minutes', null) = 2;
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused('the count itself is for the other functions only', $q$select messaging.booked_at_once('c1000000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000001', now(), now(), null)$q$);
rollback;

-- Time left free after each one: with 15 minutes after a cleaning of 45, the next can start an hour later.
begin;
update messaging.booking_types set gap_minutes = 15 where id = 'ce000000-0000-4000-8000-000000000002';
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select set_config('test.g1', (:'luis_t1'::timestamptz + interval '1 hour')::text, true), set_config('test.g2', (:'luis_t1'::timestamptz + interval '1 hour 45 minutes')::text, true),
       set_config('test.g3', (:'luis_t1'::timestamptz + interval '2 hours')::text, true), set_config('test.g0', (:'luis_t1'::timestamptz + interval '15 minutes')::text, true) \g /dev/null
select pg_temp.ask(array[current_setting('test.g1')::timestamptz], null, null, gen_random_uuid(), 'ce000000-0000-4000-8000-000000000002')->>'id' as gap1 \gset
select pg_temp.ask(array[current_setting('test.g2')::timestamptz, current_setting('test.g3')::timestamptz, current_setting('test.g0')::timestamptz], null, null, gen_random_uuid(),
                   'ce000000-0000-4000-8000-000000000002')->>'id' as gap2 \gset
select set_config('test.gap2', :'gap2', true) \g /dev/null
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.confirm_appointment(:'gap1', current_setting('test.g1')::timestamptz, null) \g /dev/null
select 'the time left free counts as taken', minutes = 60 from messaging.booking_taken('c1000000-0000-4000-8000-000000000001', now(), now() + interval '60 days')
 where ref = 'd1000000-0000-4000-8000-000000000002';
select pg_temp.refused_with('the next can''t start in the time left free after the last',
    $q$select messaging.confirm_appointment(current_setting('test.gap2')::uuid, current_setting('test.g2')::timestamptz, null)$q$, '23P01');
select pg_temp.refused_with('nor end with none left before the one that follows',
    $q$select messaging.confirm_appointment(current_setting('test.gap2')::uuid, current_setting('test.g0')::timestamptz, null)$q$, '23P01');
select 'but can right after it', (messaging.confirm_appointment(:'gap2', current_setting('test.g3')::timestamptz, null)->>'changed')::boolean;
rollback;

-- Moving one: the old one stands until the new one is confirmed.
begin;
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'the patient''s own time counts as free while they choose another',
       (select count(*) = 0 from messaging.booking_taken('c1000000-0000-4000-8000-000000000001', now(), now() + interval '60 days', 'af000000-0000-4000-8000-000000000002'));
select pg_temp.ask(array[:'ana_at'::timestamptz + interval '1 day'], null, 'af000000-0000-4000-8000-000000000002', gen_random_uuid(), 'ce000000-0000-4000-8000-000000000004')->>'id' as move1 \gset
select 'asking to move it leaves it standing', status = 'confirmed' from messaging.appointments where id = 'af000000-0000-4000-8000-000000000002';
select pg_temp.ask(array[:'ana_at'::timestamptz + interval '2 days'], null, 'af000000-0000-4000-8000-000000000002', gen_random_uuid(), 'ce000000-0000-4000-8000-000000000004')->>'id' as move2 \gset
select 'asking again replaces the first request', status = 'replaced' from messaging.appointments where id = :'move1';
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select 'nobody else sees that time as free',
       (select count(*) = 1 from messaging.booking_taken('c1000000-0000-4000-8000-000000000001', now(), now() + interval '60 days', 'af000000-0000-4000-8000-000000000002'));
savepoint before_answer;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.decline_appointment(:'move2') \g /dev/null
select 'a clinic that has no other time leaves the old one standing', status = 'confirmed' from messaging.appointments where id = 'af000000-0000-4000-8000-000000000002';
rollback to before_answer;
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.confirm_appointment(:'move2', :'ana_at'::timestamptz + interval '2 days', null) \g /dev/null
select 'confirming the new one ends the old one', status = 'replaced' from messaging.appointments where id = 'af000000-0000-4000-8000-000000000002';
rollback;

-- Cancelling.
begin;
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('the clinic declines a request, it doesn''t cancel it', $q$select messaging.cancel_appointment('af000000-0000-4000-8000-000000000001')$q$, '55000');
select messaging.cancel_appointment('af000000-0000-4000-8000-000000000002') \g /dev/null
select 'the clinic cancels a confirmed one, and it says who did', status = 'cancelled' and cancelled_by = 'clinic' from messaging.appointments where id = 'af000000-0000-4000-8000-000000000002';
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select messaging.withdraw_consent() \g /dev/null
select messaging.cancel_appointment('af000000-0000-4000-8000-000000000001') \g /dev/null
select 'a patient takes a request back even without the agreement', status = 'cancelled' and cancelled_by = 'patient' from messaging.appointments where id = 'af000000-0000-4000-8000-000000000001';
rollback;

begin;
reset role;
update messaging.appointments set times = array[now() - interval '1 hour'], starts_at = now() - interval '1 hour' where id = 'af000000-0000-4000-8000-000000000002';
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused_with('one that has started can''t be cancelled', $q$select messaging.cancel_appointment('af000000-0000-4000-8000-000000000002')$q$, '22008');
rollback;

-- Alerts and the audit log.
begin;
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused('nobody alerts about a step they didn''t just take', $q$select messaging.queue_appointment_alert('af000000-0000-4000-8000-000000000001')$q$);
select pg_temp.ask(array[now() + interval '20 days'])->>'id' as fresh \gset
select messaging.queue_appointment_alert(:'fresh') as out \gset
select 'the front desk is told, on the contacts it keeps',
       :'out'::jsonb->>'status' = 'queued' and jsonb_array_length(:'out'::jsonb->'alerts') = 2 and (:'out'::jsonb->'alerts'->0->>'reason') = 'appointment_patient';
select 'each step is told once', messaging.queue_appointment_alert(:'fresh')->>'status' = 'waiting';
select 'the patient doesn''t see the clinic''s alert', count(*) = 0 from messaging.alerts where appointment_id = :'fresh';
insert into messaging.audit_log (actor_user_id, action, appointment_id) values ('b1000000-0000-4000-8000-000000000001', 'appointment.ask', :'fresh');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk does', count(*) = 2 and bool_and(cleared_at is null) from messaging.alerts where appointment_id = :'fresh';
select messaging.audit_appointments(array['af000000-0000-4000-8000-000000000001', 'af000000-0000-4000-8000-000000000002', :'fresh']::uuid[], 'r1') \g /dev/null
select messaging.audit_appointments(array['af000000-0000-4000-8000-000000000001']::uuid[], 'r2') \g /dev/null
select messaging.clear_appointment_alerts('c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000002') \g /dev/null
select 'looking at another patient''s leaves it waiting', bool_and(cleared_at is null) from messaging.alerts where appointment_id = :'fresh';
select messaging.clear_appointment_alerts('c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'and looking at the list clears it', bool_and(cleared_at is not null) from messaging.alerts where appointment_id = :'fresh';
select messaging.confirm_appointment(:'fresh', (select times[1] from messaging.appointments where id = :'fresh'), null) \g /dev/null
select messaging.queue_appointment_alert(:'fresh') as told \gset
select 'the patient is told of the answer at their account''s e-mail',
       :'told'::jsonb->>'status' = 'queued' and :'told'::jsonb->'alerts'->0->>'to' = 'ana.prueba@pacientes-demo.example';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select messaging.audit_appointments(array['af000000-0000-4000-8000-000000000001']::uuid[], 'r3') \g /dev/null
reset role;
select 'each appointment looked at is recorded under its patient, once an hour',
       count(*) = 3 and count(*) filter (where patient_user_id = 'b1000000-0000-4000-8000-000000000002') = 1 from messaging.audit_log where action = 'appointment.list';
select 'and asking is recorded under the patient', bool_and(patient_user_id = 'b1000000-0000-4000-8000-000000000001') from messaging.audit_log where action = 'appointment.ask';
rollback;

begin;
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select messaging.booking_ready('c1000000-0000-4000-8000-000000000002', 'America/Tijuana') \g /dev/null
select id as tj_type from messaging.booking_types where provider_id = 'c1000000-0000-4000-8000-000000000002' \gset
reset role;
update messaging.booking_settings set version = 1, accepting = true where provider_id = 'c1000000-0000-4000-8000-000000000002';
set role messaging_app;
select pg_temp.ask(array[now() + interval '20 days'], null, null, gen_random_uuid(), :'tj_type', 'c1000000-0000-4000-8000-000000000002')->>'id' as tj \gset
select 'a clinic with no contacts of its own: the API is asked for its listing''s', messaging.queue_appointment_alert(:'tj')->>'status' = 'needs_listing';
select 'or the team is told in its place', messaging.queue_appointment_alert(:'tj', null, 'team@medsociety.example')->'alerts'->0->>'to' = 'team@medsociety.example';
rollback;

-- Asking for deletion calls off what is ahead at once, and takes no new ones meanwhile.
begin;
reset role;
insert into messaging.appointments (provider_id, patient_user_id, patient_name, type_id, kind, minutes, calendar, times, starts_at, time_zone, status, client_id, updated_by)
select v.provider_id, 'b1000000-0000-4000-8000-000000000001', 'Ana Prueba', v.type_id, v.kind, v.minutes, x.cal, array[x.at], x.at, v.time_zone, x.status, gen_random_uuid(), 'b1000000-0000-4000-8000-000000000001'
  from messaging.appointments v, (values (now() + interval '40 days', 'confirmed', 'c1000000-0000-4000-8000-000000000001'::uuid), (now() - interval '40 days', 'confirmed', 'c1000000-0000-4000-8000-000000000001'::uuid)) x (at, status, cal)
 where v.id = 'af000000-0000-4000-8000-000000000001';
select count(*) as others from messaging.appointments where patient_user_id <> 'b1000000-0000-4000-8000-000000000001' and status in ('requested', 'confirmed') \gset
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.ask(array[now() + interval '30 days'])->>'id' as open_one \gset
select messaging.request_erasure() \g /dev/null
select 'asking for deletion calls off a request and what is confirmed ahead, as the patient',
       (select status = 'cancelled' and cancelled_by = 'patient' from messaging.appointments where id = :'open_one')
   and (select count(*) = 0 from messaging.appointments where status = 'requested' or (status = 'confirmed' and starts_at > now()));
select 'what has already been stays as it was', count(*) = 1 from messaging.appointments where status = 'confirmed' and starts_at < now() - interval '39 days';
select pg_temp.refused_with('no new one while a deletion is waiting', $q$select pg_temp.ask(array[now() + interval '31 days'])$q$, '55006');
select pg_temp.refused_with('the app can''t call them off by itself', $q$select messaging.cancel_for_erasure()$q$, '42501');
select messaging.cancel_erasure() \g /dev/null
select 'taking the deletion back brings none back', status = 'cancelled' from messaging.appointments where id = :'open_one';
select 'and the patient can ask again', pg_temp.ask(array[now() + interval '31 days'])->>'id' is not null;
reset role;
select 'nobody else''s was touched', count(*) = :others from messaging.appointments where patient_user_id <> 'b1000000-0000-4000-8000-000000000001' and status in ('requested', 'confirmed');
rollback;

-- Deletion takes them too.
begin;
reset role;
insert into messaging.erasure_requests (user_id, requested_at, due_at) values ('b1000000-0000-4000-8000-000000000001', now() - interval '9 days', now() - interval '2 days');
select id as req from messaging.erasure_requests where user_id = 'b1000000-0000-4000-8000-000000000001' \gset
set role messaging_app;
select pg_temp.act_as('') \g /dev/null
select messaging.erase_one(:req) \g /dev/null
reset role;
select 'a deletion takes the patient''s appointments, and nobody else''s',
       (select count(*) = 0 from messaging.appointments where patient_user_id = 'b1000000-0000-4000-8000-000000000001')
   and (select count(*) = 1 from messaging.appointments where patient_user_id = 'b1000000-0000-4000-8000-000000000002');
rollback;

reset role;

-- ---------------------------------------------------------------- a clinic's Google Calendar (0003)

begin;
set role messaging_app;
\set jz 'c1000000-0000-4000-8000-000000000001'
\set lopez 'd1000000-0000-4000-8000-000000000001'
\set ruiz 'd1000000-0000-4000-8000-000000000002'
\set there '{d1000000-0000-4000-8000-000000000001,d1000000-0000-4000-8000-000000000002}'
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused('a patient can''t connect a calendar', $q$select messaging.calendar_connect('c1000000-0000-4000-8000-000000000001', repeat('x', 40), '{}')$q$);
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '{}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused('nor a doctor there who doesn''t keep its settings', $q$select messaging.calendar_connect('c1000000-0000-4000-8000-000000000001', repeat('x', 40), '{}')$q$);
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused('nor another clinic', $q$select messaging.calendar_connect('c1000000-0000-4000-8000-000000000001', repeat('x', 40), '{}')$q$);
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused_with('nothing to match before connecting', $q$select messaging.calendar_match('c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', 'a@x.example')$q$, '55000');
select messaging.calendar_connect(:'jz', repeat('x', 40), '{}') \g /dev/null
select 'the front desk matches one, once', messaging.calendar_match(:'jz', :'lopez', 'a@x.example') and not messaging.calendar_match(:'jz', :'lopez', 'a@x.example');
select pg_temp.refused_with('a department that sees two at once has no calendar', $q$select messaging.calendar_match('c1000000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000001', 'a@x.example')$q$, '55000');
select pg_temp.refused('the connection itself can''t be read from the table', $q$select token from messaging.calendar_links$q$);
select pg_temp.refused('nor whose is whose, with Google''s names', $q$select google_id from messaging.calendar_matches$q$);
select pg_temp.refused('nor written past the functions', $q$insert into messaging.calendar_matches values ('c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002', 'b@x.example')$q$);
select 'whoever connected it sees that it is, and whose is whose', (select mine and not broken from messaging.calendar_state(:'jz')) and (select google_id = 'a@x.example' from messaging.calendar_people(:'jz', :'there'));
select messaging.calendar_match(:'jz', :'ruiz', 'b@x.example') \g /dev/null
select pg_temp.act_as('f1000000-0000-4000-8000-000000000002', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'a colleague sees that it is, and for whom, never which calendar', (select not mine from messaging.calendar_state(:'jz'))
   and (select count(*) = 2 and bool_and(matched and google_id is null) from messaging.calendar_people(:'jz', :'there')) and messaging.calendar_token(:'jz') is null;
select pg_temp.refused_with('nor chooses in it', $q$select messaging.calendar_match('c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', null)$q$, '55000');
savepoint in_place;
select 'what it takes the place of isn''t handed back while either account isn''t known', messaging.calendar_connect(:'jz', repeat('z', 40), '{a@x.example}', repeat('b', 64)) is null;
select 'connecting in its place keeps only what they see too', count(*) = 1 and bool_and(ref = :'lopez' and google_id = 'a@x.example') from messaging.calendar_people(:'jz', :'there');
rollback to in_place;
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'a patient sees neither', (select count(*) = 0 from messaging.calendar_people(:'jz', :'there')) and (select count(*) = 0 from messaging.calendar_state(:'jz')) and messaging.calendar_token(:'jz') is null;
select 'yet the API can ask on their behalf', count(*) = 2 and not bool_or(broken or personal) from messaging.calendar_lookup(:'jz', :'there');
select messaging.calendar_broken(:'jz', now() - interval '1 day') \g /dev/null
select 'a refusal of an earlier connection changes nothing', not bool_or(broken) from messaging.calendar_lookup(:'jz', :'there');
select messaging.calendar_broken(:'jz', (select connected_at from messaging.calendar_lookup(:'jz', :'there') limit 1)) \g /dev/null
select 'one of this connection marks it', bool_and(broken) from messaging.calendar_lookup(:'jz', :'there');
select pg_temp.refused('and a patient can''t disconnect it', $q$select messaging.calendar_disconnect('c1000000-0000-4000-8000-000000000001')$q$);
select pg_temp.act_as('') \g /dev/null
select 'nobody signed in: nothing', count(*) = 0 from messaging.calendar_lookup(:'jz', :'there');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.calendar_connect(:'jz', repeat('w', 40), '{}', repeat('a', 64)) \g /dev/null
select 'the same account again: handed back, not to be forgotten', messaging.calendar_connect(:'jz', repeat('v', 40), '{}', repeat('a', 64)) = jsonb_build_object('token', repeat('w', 40), 'last', false);
select 'another account: the one before can be forgotten', messaging.calendar_connect(:'jz', repeat('u', 40), '{}', repeat('b', 64)) = jsonb_build_object('token', repeat('v', 40), 'last', true);
select pg_temp.refused('whether an account is in use isn''t for the app to ask', $q$select messaging.calendar_still_used('f1000000-0000-4000-8000-000000000001', repeat('b', 64))$q$);
select messaging.calendar_connect(:'jz', repeat('y', 40), '{}') \g /dev/null
select 'connecting again keeps what was matched', count(*) = 2 and not bool_or(broken) from messaging.calendar_lookup(:'jz', :'there');

-- A doctor's own: only theirs, and before the clinic's choice.
select pg_temp.refused('the clinic can''t connect a doctor''s', $q$select messaging.doctor_calendar_connect('d1000000-0000-4000-8000-000000000002', repeat('r', 40), '{r@x.example}')$q$);
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001,d1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused('not even one that manages the doctor''s listing', $q$select messaging.doctor_calendar_connect('d1000000-0000-4000-8000-000000000002', repeat('r', 40), '{r@x.example}')$q$);
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '{}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused('nor another doctor there', $q$select messaging.doctor_calendar_connect('d1000000-0000-4000-8000-000000000002', repeat('r', 40), '{r@x.example}')$q$);
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '{}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select messaging.doctor_calendar_connect(:'ruiz', repeat('r', 40), '{r@x.example}') \g /dev/null
select 'the doctor adds and takes out one of theirs, once each', messaging.doctor_calendar_choose(:'ruiz', 'home@x.example', true) and not messaging.doctor_calendar_choose(:'ruiz', 'home@x.example', true)
   and messaging.doctor_calendar_choose(:'ruiz', 'home@x.example', false) and (select mine and google_ids = '{r@x.example}' and token = repeat('r', 40) from messaging.doctor_calendar_state(:'ruiz'));
select pg_temp.refused('nor is it read from the table', $q$select google_ids from messaging.doctor_calendars$q$);
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001,d1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'the clinic sees that the doctor has one, its own choice still kept', own = 'on' and matched and google_id = 'b@x.example' from messaging.calendar_people(:'jz', :'there') where ref = :'ruiz';
select 'and nothing more, even managing the listing', count(*) = 0 from messaging.doctor_calendar_state(:'ruiz');
select pg_temp.refused('nor can it choose there', $q$select messaging.doctor_calendar_choose('d1000000-0000-4000-8000-000000000002', 'r@x.example', false)$q$);
select pg_temp.refused('or end it', $q$select messaging.doctor_calendar_disconnect('d1000000-0000-4000-8000-000000000002')$q$);
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'the doctor''s own is asked about in place of the clinic''s choice', count(*) = 1 and bool_and(personal and google_id = 'r@x.example') from messaging.calendar_lookup(:'jz', :'there') where ref = :'ruiz';
select 'not once they have left the clinic', count(*) = 0 from messaging.calendar_lookup(:'jz', array[:'lopez']::uuid[]) where personal;
select messaging.doctor_calendar_broken(:'ruiz', (select connected_at from messaging.calendar_lookup(:'jz', :'there') where personal)) \g /dev/null
select 'one Google refuses stays the one that counts, unread', bool_and(broken and personal) from messaging.calendar_lookup(:'jz', :'there') where ref = :'ruiz';
select pg_temp.act_as('e1000000-0000-4000-8000-000000000003', '{}', '{d1000000-0000-4000-8000-000000000002:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'whoever owns the listing next sees that there is one, not which', not mine and google_ids = '{}' and token is null from messaging.doctor_calendar_state(:'ruiz');
select pg_temp.refused_with('nor chooses in it', $q$select messaging.doctor_calendar_choose('d1000000-0000-4000-8000-000000000002', 'r@x.example', false)$q$, '55000');
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '{}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'the doctor ends it, and gets back what was kept', messaging.doctor_calendar_disconnect(:'ruiz') = jsonb_build_object('token', repeat('r', 40), 'last', true);
select 'then the clinic''s choice counts again', count(*) = 1 and not bool_or(personal) from messaging.calendar_lookup(:'jz', :'there') where ref = :'ruiz';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}', '{d1000000-0000-4000-8000-000000000003:d1000000-0000-4000-8000-000000000003}') \g /dev/null
select messaging.doctor_calendar_connect('d1000000-0000-4000-8000-000000000003', repeat('s', 40), '{}') \g /dev/null
select 'disconnecting hands back what was kept, takes the matches along, and says the person has another', messaging.calendar_disconnect(:'jz') = jsonb_build_object('token', repeat('y', 40), 'last', false);
select 'nothing is left', count(*) = 0 and messaging.calendar_disconnect(:'jz') is null from messaging.calendar_people(:'jz', :'there');
rollback;

reset role;

-- ---------------------------------------------------------------- the doctor's alert (0002)
begin;
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.ask(array[now() + interval '20 days'], 'd1000000-0000-4000-8000-000000000001')->>'id' as with_lopez \gset
select 'a request nobody has answered isn''t news to the doctor', messaging.queue_doctor_alert(:'with_lopez')->>'status' = 'nothing_new';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.confirm_appointment(:'with_lopez', (select times[1] from messaging.appointments where id = :'with_lopez'), null) \g /dev/null
select pg_temp.refused('only about a step this person took', $q$select messaging.queue_doctor_alert('af000000-0000-4000-8000-000000000001')$q$);
select pg_temp.refused('and only through that', $q$select messaging.appointment_step('af000000-0000-4000-8000-000000000001')$q$);
select 'a doctor with no contacts: the API is asked for their listing''s', (messaging.queue_doctor_alert(:'with_lopez')) = '{"status": "needs_listing", "listingId": "d1000000-0000-4000-8000-000000000001", "clinicId": "c1000000-0000-4000-8000-000000000001"}'::jsonb;
select 'the doctor is told', r->>'status' = 'queued' and r->'alerts'->0->>'reason' = 'appointment_doctor' and r->'alerts'->0->>'to' = 'dr@x.example'
  from messaging.queue_doctor_alert(:'with_lopez', '[{"channel":"email","value":"dr@x.example"}]') r;
select 'once', messaging.queue_doctor_alert(:'with_lopez', '[{"channel":"email","value":"dr@x.example"}]')->>'status' = 'waiting';
select 'and the patient all the same', messaging.queue_appointment_alert(:'with_lopez')->>'status' = 'queued';
select messaging.clear_appointment_alerts('c1000000-0000-4000-8000-000000000001') \g /dev/null
reset role;
select 'the front desk looking doesn''t open the doctor''s', cleared_at is null from messaging.alerts where appointment_id = :'with_lopez' and reason = 'appointment_doctor';
set role messaging_app;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '{}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.clear_appointment_alerts('c1000000-0000-4000-8000-000000000001') \g /dev/null
select 'the doctor looking does', cleared_at is not null from messaging.alerts where appointment_id = :'with_lopez' and reason = 'appointment_doctor';
select messaging.cancel_appointment(:'with_lopez') \g /dev/null
select 'their own step isn''t news to them', messaging.queue_doctor_alert(:'with_lopez')->>'status' = 'nothing_new';
rollback;

reset role;

-- ============================================================ a doctor's own hours (0005)
begin;
set role messaging_app;
\set juarez '''c1000000-0000-4000-8000-000000000001'''
\set lopez '''d1000000-0000-4000-8000-000000000001'''
\set ruiz '''d1000000-0000-4000-8000-000000000002'''
-- Saves Dr. López's (or p_doctor's) from an up-to-date screen, as whoever the test is acting as.
create function pg_temp.save_hours(p_config jsonb, p_doctor uuid default 'd1000000-0000-4000-8000-000000000001', p_clinic uuid default 'c1000000-0000-4000-8000-000000000001', p_stamp text default null)
returns boolean language sql as $$
    select messaging.save_doctor_hours(p_clinic, p_doctor, coalesce(p_stamp, messaging.doctor_hours_stamp(p_clinic, p_doctor)), jsonb_build_object('hours', null, 'types', '{}'::jsonb, 'closures', '[]'::jsonb, 'openings', '[]'::jsonb,
        'does', (select coalesce(jsonb_agg(x.id), '[]') from messaging.booking_types x where x.provider_id = p_clinic and x.archived_at is null and p_doctor = any (x.calendars))) || p_config);
$$;
-- The clinic's settings as its screen would send them back unchanged, with `p_hours` for one doctor, or without one.
create function pg_temp.clinic_saves(p_ref uuid default null, p_hours jsonb default null, p_without uuid default null) returns integer language sql as $$
    select messaging.save_booking(s.provider_id, s.version, jsonb_build_object('accepting', s.accepting, 'noticeDays', s.notice_days, 'monthsAhead', s.months_ahead,
        'calendars', (select jsonb_agg(jsonb_build_object('ref', c.ref, 'kind', c.kind, 'name', c.name, 'capacity', c.capacity, 'hours', case when c.ref = p_ref then p_hours else c.hours end))
                        from messaging.booking_calendars c where c.provider_id = s.provider_id and c.archived_at is null and c.ref is distinct from p_without),
        'types', (select jsonb_agg(jsonb_build_object('id', x.id, 'kind', x.kind, 'name', x.name, 'minutes', x.minutes, 'needsAppointment', x.needs_appointment, 'note', x.note, 'calendars', x.calendars))
                    from messaging.booking_types x where x.provider_id = s.provider_id and x.archived_at is null),
        'closures', (select coalesce(jsonb_agg(jsonb_build_object('ref', x.ref, 'from', x.from_day, 'to', x.to_day)), '[]') from messaging.booking_closures x where x.provider_id = s.provider_id and x.to_day >= current_date),
        'openings', (select coalesce(jsonb_agg(jsonb_build_object('ref', x.ref, 'day', x.day, 'spans', x.spans)), '[]') from messaging.booking_openings x where x.provider_id = s.provider_id and x.day >= current_date)))
      from messaging.booking_settings s where s.provider_id = 'c1000000-0000-4000-8000-000000000001';
$$;
select set_config('test.hours', jsonb_build_object('hours', '{"wed":[["10:00","15:00"]],"sat":[]}'::jsonb,
    'closures', jsonb_build_array(jsonb_build_object('from', current_date + 30, 'to', current_date + 40)),
    'openings', jsonb_build_array(jsonb_build_object('day', current_date + 50, 'spans', '[["09:00","12:00"]]'::jsonb)))::text, true) \g /dev/null

select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused('a patient can''t change a doctor''s hours', $q$select pg_temp.save_hours(current_setting('test.hours')::jsonb)$q$);
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '{}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused('nor can another doctor at the same clinic', $q$select pg_temp.save_hours(current_setting('test.hours')::jsonb)$q$);
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused('the front desk has its own way, with everything else', $q$select pg_temp.save_hours(current_setting('test.hours')::jsonb)$q$);
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '{}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused('a doctor can''t at a clinic they don''t work at', $q$select pg_temp.save_hours(current_setting('test.hours')::jsonb, p_clinic => 'c1000000-0000-4000-8000-000000000002')$q$);
select pg_temp.act_as('', '{}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused('nor can nobody', $q$select pg_temp.save_hours(current_setting('test.hours')::jsonb)$q$);
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '{}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null

select version as v from messaging.booking_settings where provider_id = :juarez \gset
select messaging.doctor_hours_stamp(:juarez, :lopez) as was \gset
select set_config('test.was', :'was', true) \g /dev/null
select 'a doctor changes their own hours, days off and extra days', pg_temp.save_hours(current_setting('test.hours')::jsonb);
select 'they are stored for them alone; the rest of the clinic stays as it was',
       (select hours = '{"wed":[["10:00","15:00"]],"sat":[]}' and capacity = 1 from messaging.booking_calendars where provider_id = :juarez and ref = :lopez)
   and (select hours is null from messaging.booking_calendars where provider_id = :juarez and ref = :ruiz)
   and (select array_agg(ref) = array[:lopez::uuid] from messaging.booking_closures where provider_id = :juarez)
   and (select array_agg(ref) = array[:lopez::uuid] from messaging.booking_openings where provider_id = :juarez)
   and (select count(*) = 5 from messaging.booking_types where provider_id = :juarez and archived_at is null);
select 'a settings screen opened before is now out of date', version = :v + 1 from messaging.booking_settings where provider_id = :juarez;
select 'it says what the doctor changed, and that it was them', count(*) = 1 and bool_and(by_doctor and ref = :lopez and what = '{hours,off,extra}') from messaging.booking_changes;
select pg_temp.refused_with('a second save from the first screen is refused', $q$select pg_temp.save_hours('{}', p_stamp => current_setting('test.was'))$q$, '55000');
select 'saving what is already there changes nothing', not pg_temp.save_hours(current_setting('test.hours')::jsonb)
   and (select version = :v + 1 from messaging.booking_settings where provider_id = :juarez) and (select count(*) = 1 from messaging.booking_changes);
select messaging.doctor_hours_stamp(:juarez, :lopez) as was \gset
select pg_temp.refused('who it was isn''t readable, only whether it was the doctor', 'select by_user from messaging.booking_changes');
select pg_temp.refused('nobody writes the list of changes', $q$insert into messaging.booking_changes (provider_id, ref, what, by_doctor) values ('c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', '{hours}', true)$q$);
select pg_temp.refused('nor reads what is kept to compare with', 'select * from messaging.booking_hours_kept');

select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk sees it', count(*) = 1 from messaging.booking_changes;
select 'its save of the same settings isn''t a change of anyone''s hours', pg_temp.clinic_saves() = :v + 2 and (select count(*) = 1 from messaging.booking_changes);
select 'nor does it get in the way of the doctor''s screen', messaging.doctor_hours_stamp(:juarez, :lopez) = :'was';
select pg_temp.clinic_saves(:lopez, '{"mon":[["09:00","10:00"]]}') \g /dev/null
select 'the front desk still changes a doctor''s hours, and that is told apart', (select what = '{hours}' and not by_doctor and ref = :lopez from messaging.booking_changes order by id desc limit 1) and (select count(*) = 2 from messaging.booking_changes);
select 'and that does put the doctor''s screen out of date', messaging.doctor_hours_stamp(:juarez, :lopez) <> :'was';
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '{}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'another doctor there sees nothing of it', count(*) = 0 from messaging.booking_changes;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'nor does a patient', count(*) = 0 from messaging.booking_changes;

-- A day closed while declining is a day off for that doctor, whoever declined.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.decline_appointment('af000000-0000-4000-8000-000000000001', array[(select (times[1] at time zone time_zone)::date from messaging.appointments where id = 'af000000-0000-4000-8000-000000000001')]) \g /dev/null
select 'a day closed while declining is on the list too', (select what = '{off}' and not by_doctor and ref = :lopez from messaging.booking_changes order by id desc limit 1);

-- Days that pass aren't changes.
reset role;
update messaging.booking_hours_kept set closures = jsonb_build_array(jsonb_build_object('from', current_date - 9, 'to', current_date - 5)) || closures where ref = :lopez;
set role messaging_app;
select count(*) as n from messaging.booking_changes \gset
select pg_temp.clinic_saves() \g /dev/null
select 'a day off that is over isn''t read as taken out', count(*) = :n from messaging.booking_changes;
-- Midnight, with My hours open: the day off that was today is yesterday's.
create function pg_temp.midnight() returns void language sql as $$
    delete from messaging.booking_closures where ref = 'd1000000-0000-4000-8000-000000000001';
    insert into messaging.booking_closures (provider_id, ref, from_day, to_day) select 'c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', d, d from (select (now() at time zone 'America/Denver')::date - 1) x (d);
    update messaging.booking_hours_kept set closures = (select jsonb_build_array(jsonb_build_object('from', d, 'to', d)) from (select (now() at time zone 'America/Denver')::date - 1) x (d)) where ref = 'd1000000-0000-4000-8000-000000000001';
$$;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '{}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.save_hours(jsonb_build_object('closures', jsonb_build_array(jsonb_build_object('from', d, 'to', d)))) from (select (now() at time zone 'America/Denver')::date) x (d) \g /dev/null
select messaging.doctor_hours_stamp(:juarez, :lopez) as was \gset
select set_config('test.was', :'was', true) \g /dev/null
select count(*) as n from messaging.booking_changes \gset
reset role;
select pg_temp.midnight() \g /dev/null
set role messaging_app;
select 'a day off that ended at midnight doesn''t put the doctor''s screen out of date', messaging.doctor_hours_stamp(:juarez, :lopez) = :'was';
select 'nor is a save without it a change', not pg_temp.save_hours('{}', p_stamp => current_setting('test.was')) and (select count(*) = :n from messaging.booking_changes);
reset role;
select pg_temp.midnight() \g /dev/null
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.clinic_saves() \g /dev/null
select 'nor does the clinic''s next save, which drops it', messaging.doctor_hours_stamp(:juarez, :lopez) = :'was' and not exists (select 1 from messaging.booking_closures where ref = :lopez);

-- Hours for one kind of appointment. Dr. López does check-ups and implant evaluations, not cleanings.
\set checkup '''ce000000-0000-4000-8000-000000000001'''
\set implant '''ce000000-0000-4000-8000-000000000003'''
create function pg_temp.types_of(p_ref uuid) returns jsonb language sql as $$
    select type_hours from messaging.booking_calendars where provider_id = 'c1000000-0000-4000-8000-000000000001' and ref = p_ref;
$$;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '{}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.save_hours('{}') \g /dev/null
select messaging.doctor_hours_stamp(:juarez, :lopez) as was \gset
select 'a doctor sets hours for one kind of appointment', pg_temp.save_hours('{"types":{"ce000000-0000-4000-8000-000000000001":{"mon":[["09:00","12:00"]],"sat":[]}}}')
   and pg_temp.types_of(:lopez) = '{"ce000000-0000-4000-8000-000000000001":{"mon":[["09:00","12:00"]],"sat":[]}}';
select 'it is told as that, and nothing else', (select what = '{types}' and by_doctor and ref = :lopez from messaging.booking_changes order by id desc limit 1);
select 'and puts other screens of those hours out of date', messaging.doctor_hours_stamp(:juarez, :lopez) <> :'was';
select messaging.doctor_hours_stamp(:juarez, :lopez) as was \gset
select 'the same hours, written with other closed days, are no change', not pg_temp.save_hours('{"types":{"ce000000-0000-4000-8000-000000000001":{"mon":[["09:00","12:00"]],"sun":[]}}}')
   and messaging.doctor_hours_stamp(:juarez, :lopez) = :'was';
select pg_temp.refused_with('hours for something the clinic doesn''t offer are refused', $q$select pg_temp.save_hours('{"types":{"ce000000-0000-4000-8000-0000000000ff":{"mon":[["09:00","12:00"]]}}}')$q$, '55000');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select count(*) as n from messaging.booking_changes \gset
select pg_temp.clinic_saves() \g /dev/null
select 'a settings screen that doesn''t know of them leaves them as they are', pg_temp.types_of(:lopez) ? :checkup and (select count(*) = :n from messaging.booking_changes);
-- The clinic's save as its screen sends it, with these hours for kinds of appointment, and without the types named.
create function pg_temp.clinic_types(p_ref uuid, p_types jsonb, p_without uuid default null) returns integer language sql as $$
    select messaging.save_booking(s.provider_id, s.version, jsonb_build_object('accepting', s.accepting, 'noticeDays', s.notice_days, 'monthsAhead', s.months_ahead, 'closures', '[]'::jsonb, 'openings', '[]'::jsonb,
        'calendars', (select jsonb_agg(jsonb_build_object('ref', c.ref, 'kind', c.kind, 'name', c.name, 'capacity', c.capacity, 'hours', c.hours, 'typeHours', case when c.ref = p_ref then p_types else c.type_hours end))
                        from messaging.booking_calendars c where c.provider_id = s.provider_id and c.archived_at is null),
        'types', (select jsonb_agg(jsonb_build_object('id', x.id, 'kind', x.kind, 'name', x.name, 'minutes', x.minutes, 'needsAppointment', x.needs_appointment, 'note', x.note, 'calendars', x.calendars))
                    from messaging.booking_types x where x.provider_id = s.provider_id and x.archived_at is null and x.id is distinct from p_without)))
      from messaging.booking_settings s where s.provider_id = 'c1000000-0000-4000-8000-000000000001';
$$;
select pg_temp.clinic_types(:lopez, '{"ce000000-0000-4000-8000-000000000001":{"mon":[["09:00","12:00"]]},"ce000000-0000-4000-8000-000000000003":{"mon":[["12:00","14:00"]]}}') \g /dev/null
select 'the clinic sets them too', (select count(*) = 2 from jsonb_object_keys(pg_temp.types_of(:lopez)))
   and (select what = '{types}' and not by_doctor and ref = :lopez from messaging.booking_changes order by id desc limit 1);
-- Taken off check-ups for a while: those hours wait, whatever the doctor saves meanwhile.
reset role;
update messaging.booking_types set calendars = array[:ruiz::uuid] where id = :checkup;
set role messaging_app;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '{}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.save_hours('{"types":{"ce000000-0000-4000-8000-000000000001":{"mon":[["09:00","12:00"]]}}}') \g /dev/null
select 'hours for what they don''t do now can wait for if they do again; what they do is as they left it', pg_temp.types_of(:lopez) ? :checkup and not pg_temp.types_of(:lopez) ? :implant;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.clinic_types(null, null, :checkup) \g /dev/null
select 'something the clinic no longer offers has no hours left', pg_temp.types_of(:lopez) = '{}';

-- What a doctor does there. Dr. López: implant evaluations, which nobody else does; Dra. Ruiz: cleanings, which only she does. Check-ups are gone, just above.
\set cleaning '''ce000000-0000-4000-8000-000000000002'''
create function pg_temp.does(p_type uuid) returns uuid[] language sql as $$ select calendars from messaging.booking_types where id = p_type $$;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '{}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select jsonb_agg(to_jsonb(x) - 'calendars' order by id)::text as rest from messaging.booking_types x where provider_id = :juarez \gset
select 'a doctor adds themself to something the clinic offers, beside who does it already',
       pg_temp.save_hours('{"does":["ce000000-0000-4000-8000-000000000002","ce000000-0000-4000-8000-000000000003"]}') and pg_temp.does(:cleaning) = array[:ruiz, :lopez]::uuid[] and pg_temp.does(:implant) = array[:lopez]::uuid[];
select 'nothing else about it changes', jsonb_agg(to_jsonb(x) - 'calendars' order by id)::text = :'rest' from messaging.booking_types x where provider_id = :juarez;
select 'the list of changes says so', (select what = '{does}' and by_doctor and ref = :lopez from messaging.booking_changes order by id desc limit 1);
select 'the same again changes nothing', not pg_temp.save_hours('{}');
select messaging.doctor_hours_stamp(:juarez, :lopez) as was \gset
select set_config('test.was', :'was', true) \g /dev/null
select 'and takes themself out', pg_temp.save_hours('{"does":["ce000000-0000-4000-8000-000000000003"]}') and pg_temp.does(:cleaning) = array[:ruiz]::uuid[];
select pg_temp.refused_with('not from a screen that shows what they did before', $q$select pg_temp.save_hours('{"does":["ce000000-0000-4000-8000-000000000003"]}', p_stamp => current_setting('test.was'))$q$, '55000');
select pg_temp.refused_with('the only one who does it can''t leave it with nobody', $q$select pg_temp.save_hours('{"does":[]}')$q$, '55000');
select pg_temp.refused_with('nor can they add themself to something the clinic took away', $q$select pg_temp.save_hours('{"does":["ce000000-0000-4000-8000-000000000001","ce000000-0000-4000-8000-000000000003"]}')$q$, '55000');
reset role;
insert into messaging.booking_settings (provider_id, time_zone) values ('c1000000-0000-4000-8000-000000000003', 'America/Denver') on conflict do nothing;
insert into messaging.booking_types (id, provider_id, kind, minutes, calendars) values ('ce000000-0000-4000-8000-0000000000aa', 'c1000000-0000-4000-8000-000000000003', 'xray', 20, '{c1000000-0000-4000-8000-000000000003}');
set role messaging_app;
select pg_temp.refused_with('nor to something of another clinic', $q$select pg_temp.save_hours('{"does":["ce000000-0000-4000-8000-0000000000aa","ce000000-0000-4000-8000-000000000003"]}')$q$, '55000');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused('nor can the front desk add a doctor this way', $q$select pg_temp.save_hours('{"does":["ce000000-0000-4000-8000-000000000002","ce000000-0000-4000-8000-000000000003"]}')$q$);
select 'who does what is still as it was', pg_temp.does(:cleaning) = array[:ruiz]::uuid[] and pg_temp.does(:implant) = array[:lopez]::uuid[];

-- What is booked stays.
reset role;
insert into messaging.appointments (provider_id, patient_user_id, patient_name, type_id, kind, minutes, calendar, times, starts_at, time_zone, status, client_id, updated_by)
select :juarez, 'b1000000-0000-4000-8000-000000000001', 'Ana Prueba', 'ce000000-0000-4000-8000-000000000001', 'checkup', 30, :lopez, array[x], x, 'America/Denver', 'confirmed', gen_random_uuid(), 'f1000000-0000-4000-8000-000000000001'
  from (select (current_date + 35 + time '10:00') at time zone 'America/Denver') y (x);
set role messaging_app;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '{}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.save_hours('{"hours":{}}') \g /dev/null
select 'what is booked stays booked, on a day off or out of hours', count(*) = 1 from messaging.appointments where calendar = :lopez and status = 'confirmed';

-- Limits, and a clinic that isn't ready.
select pg_temp.refused_with('no more days off than the clinic''s settings can hold',
    $q$select pg_temp.save_hours(jsonb_build_object('closures', (select jsonb_agg(jsonb_build_object('from', current_date + n, 'to', current_date + n)) from generate_series(1, 2001) n)))$q$, '22023');
select pg_temp.refused_with('nor extra days',
    $q$select pg_temp.save_hours(jsonb_build_object('openings', (select jsonb_agg(jsonb_build_object('day', current_date + n, 'spans', '[["09:00","10:00"]]'::jsonb)) from generate_series(1, 2001) n)))$q$, '22023');
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '{}', '{c1000000-0000-4000-8000-000000000002:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.booking_ready('c1000000-0000-4000-8000-000000000002', 'America/Tijuana') \g /dev/null
select pg_temp.refused_with('nothing to save at a clinic that hasn''t set its appointments up', $q$select pg_temp.save_hours('{}', p_clinic => 'c1000000-0000-4000-8000-000000000002')$q$, '55000');
select pg_temp.act_as('e1000000-0000-4000-8000-000000000003', '{d1000000-0000-4000-8000-000000000003}', '{d1000000-0000-4000-8000-000000000003:d1000000-0000-4000-8000-000000000003}') \g /dev/null
select pg_temp.refused('a doctor''s own listing keeps its settings page', $q$select pg_temp.save_hours('{}', 'd1000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000003')$q$);

-- One the clinic takes no appointments with yet: kept for when it does, and offered to nobody.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000003', '{}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000003}') \g /dev/null
select pg_temp.save_hours('{"hours":{"mon":[["09:00","10:00"]]}}', 'd1000000-0000-4000-8000-000000000003') \g /dev/null
select 'a doctor the clinic hasn''t added keeps their hours ready, and is in none of what patients can come for',
       (select kind = 'doctor' and archived_at is null from messaging.booking_calendars where provider_id = :juarez and ref = 'd1000000-0000-4000-8000-000000000003')
   and not exists (select 1 from messaging.booking_types where 'd1000000-0000-4000-8000-000000000003' = any (calendars));
select messaging.doctor_hours_stamp(:juarez, 'd1000000-0000-4000-8000-000000000003') as was \gset
select set_config('test.was', :'was', true) \g /dev/null
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.clinic_saves(p_without => 'd1000000-0000-4000-8000-000000000003') \g /dev/null
select pg_temp.act_as('e1000000-0000-4000-8000-000000000003', '{}', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000003}') \g /dev/null
select pg_temp.refused_with('once the clinic takes their hours out, an older screen doesn''t put them back',
    $q$select pg_temp.save_hours('{"hours":{"mon":[["09:00","11:00"]]}}', 'd1000000-0000-4000-8000-000000000003', p_stamp => current_setting('test.was'))$q$, '55000');
rollback;

reset role;

-- ============================================================ confirmation numbers, and what the e-mail about one may say (0006)
begin;
select set_config('test.luis', 'af000000-0000-4000-8000-000000000001', true) as luis \gset
select set_config('test.t1', times[1]::text, true) as t1 from messaging.appointments where id = :'luis' \gset
select 'a request has no number; one confirmed in the seed does', (select number is null from messaging.appointments where id = :'luis')
   and (select bool_and(number ~ '^[2-9B-DF-HJKMNP-TV-Z]{4}-[2-9B-DF-HJKMNP-TV-Z]{4}$') and count(*) > 0 from messaging.appointments where status = 'confirmed');
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.confirm_appointment(:'luis', :'t1', null) \g /dev/null
select set_config('test.number', number, true) as number from messaging.appointments where id = :'luis' \gset
select 'confirming gives it one', :'number' ~ '^[2-9B-DF-HJKMNP-TV-Z]{4}-[2-9B-DF-HJKMNP-TV-Z]{4}$';
select 'who agreed to the notice of 31 Dec may be told when and where, in the language they read it in', messaging.confirmation_language(:'luis') = 'es';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000002', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused('nobody else asks, not even a colleague who didn''t confirm it', $q$select messaging.confirmation_language(current_setting('test.luis')::uuid)$q$);
select pg_temp.refused('the API can''t give out numbers itself', $q$select messaging.confirmation_number(null)$q$);
select pg_temp.refused('nor change one', $q$update messaging.appointments set number = '2222-2222'$q$);
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
reset role;
insert into messaging.consents (user_id, kind, notice_version, language) values ('b1000000-0000-4000-8000-000000000002', 'given', '2026-12-30', 'es');
set role messaging_app;
select 'who agreed only to the one before may not', messaging.confirmation_language(:'luis') is null;
reset role;
insert into messaging.consents (user_id, kind, notice_version, language) values ('b1000000-0000-4000-8000-000000000002', 'given', '2026-12-31', 'en');
set role messaging_app;
select 'once they agree to it they may', messaging.confirmation_language(:'luis') = 'en';
reset role;
insert into messaging.consents (user_id, kind, notice_version, language) values ('b1000000-0000-4000-8000-000000000002', 'withdrawn', '2026-12-31', 'en');
set role messaging_app;
select 'nor who took their agreement back', messaging.confirmation_language(:'luis') is null;
reset role;
delete from messaging.consents where user_id = 'b1000000-0000-4000-8000-000000000002' and kind = 'withdrawn';
-- Moved twice: the same number all along. Cancelled: it keeps it, and there is nothing to tell.
insert into messaging.appointments (id, provider_id, patient_user_id, patient_name, type_id, kind, minutes, calendar, times, time_zone, moves_id, client_id, updated_by)
select m.id, v.provider_id, v.patient_user_id, v.patient_name, v.type_id, v.kind, v.minutes, v.calendar, array[v.starts_at + m.later], v.time_zone, m.moves, gen_random_uuid(), v.patient_user_id
  from messaging.appointments v cross join (values ('af000000-0000-4000-8000-0000000000e1'::uuid, :'luis'::uuid, interval '7 days'), ('af000000-0000-4000-8000-0000000000e2', 'af000000-0000-4000-8000-0000000000e1', interval '14 days')) m (id, moves, later)
 where v.id = :'luis';
set role messaging_app;
select messaging.confirm_appointment('af000000-0000-4000-8000-0000000000e1', :'t1'::timestamptz + interval '7 days', null) \g /dev/null
select messaging.confirm_appointment('af000000-0000-4000-8000-0000000000e2', :'t1'::timestamptz + interval '14 days', null) \g /dev/null
select 'moved to another time, twice, it keeps its number', bool_and(number = :'number') and count(*) = 3 from messaging.appointments
 where id in (:'luis', 'af000000-0000-4000-8000-0000000000e1', 'af000000-0000-4000-8000-0000000000e2');
select messaging.cancel_appointment('af000000-0000-4000-8000-0000000000e2') \g /dev/null
select 'cancelled, it still has it, and no e-mail says when and where', messaging.confirmation_language('af000000-0000-4000-8000-0000000000e2') is null
   and (select number = :'number' from messaging.appointments where id = 'af000000-0000-4000-8000-0000000000e2');
reset role;
select pg_temp.refused_with('two appointments never share one', $q$update messaging.appointments set number = current_setting('test.number') where id = 'af000000-0000-4000-8000-000000000002'$q$, '23505');
select pg_temp.refused_with('nor is one confirmed without', $q$update messaging.appointments set number = null where id = 'af000000-0000-4000-8000-000000000002'$q$, '23514');
rollback;

reset role;

-- ============================================================ the admins' alert list (0004)
begin;
insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, created_at, sent_at, sent_test, send_error, cleared_at)
values
    ('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'listing', 'd1000000-0000-4000-8000-000000000001', 'mentioned', 'email', 'equipo@medsociety-demo.example', 'team', now() + interval '1 hour', now(), false, null, null),
    ('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'patient', 'b1000000-0000-4000-8000-000000000001', 'clinic_wrote', 'email', 'ana@patient.example', 'account', now() + interval '2 hours', null, false, 'ghl_send_422', now()),
    ('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'listing', 'c1000000-0000-4000-8000-000000000001', 'urgent', 'phone', '+12025550000', 'settings', now() - interval '6 minutes', null, false, null, null);
set role messaging_app;
-- Marta: an account with no clinic, and no conversation.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000003') \g /dev/null
select pg_temp.refused('the alert list without being an admin', 'select * from messaging.team_alerts()');
select pg_temp.refused('nor its totals', 'select * from messaging.team_alert_counts()');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000002', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.refused('nor a clinic''s owner', 'select * from messaging.team_alerts()');
select pg_temp.act_as('') \g /dev/null
select set_config('app.admin', 'on', true) \g /dev/null
select pg_temp.refused('nor "an admin" who is nobody', 'select * from messaging.team_alerts()');
select pg_temp.act_as('b1000000-0000-4000-8000-000000000003') \g /dev/null
select 'an admin sees the newest first, whom each was for as a kind, and its result',
       (select array_agg(sent_to || ' ' || reason || ' ' || result order by at desc) = array['patient clinic_wrote failed', 'team mentioned sent'] from messaging.team_alerts('all', null, 2));
select 'the next page goes on after the last row',
       (select sent_to = 'team' from messaging.team_alerts('all', (select id from messaging.team_alerts('all', null, 1)), 1));
select 'problems: the failed one, and the one with no result after 5 minutes',
       (select array_agg(result order by at desc) = array['failed', 'none'] from messaging.team_alerts('problems'));
select 'not opened yet: only those', (select bool_and(opened_at is null) and count(*) >= 2 from messaging.team_alerts('unopened'));
select 'the totals say the same', sent = 1 and failed = 1 and unrecorded = 1 from messaging.team_alert_counts();
select 'the list names no conversation, patient, doctor or address',
       not exists (select 1 from messaging.team_alerts() t where t::text ~ '@|\+1202|a0000000-|b1000000-|d1000000-');
select 'being an admin opens no conversation, message, summary, contact or alert row',
       (select count(*) from messaging.conversations) + (select count(*) from messaging.messages) + (select count(*) from messaging.patient_summaries)
     + (select count(*) from messaging.alert_contacts) + (select count(*) from messaging.alerts) = 0;
rollback;

reset role;

-- ============================================================ live updates (0007)
-- What changes_since() tells since the mark, as "kind clinic-only user", oldest first.
create function pg_temp.told() returns text language sql as $$
    select coalesce(string_agg(concat_ws(' ', c->>'kind', case when (c->>'clinicOnly')::boolean then 'clinic' end, right(c->>'user', 4)), ', ' order by (c->>'id')::bigint), '')
      from messaging.changes_since() s, jsonb_array_elements(s.changes) c where (c->>'id')::bigint > coalesce(nullif(current_setting('test.mark', true), '')::bigint, 0);
$$;
create function pg_temp.mark() returns void language sql security definer as $$
    select set_config('test.mark', coalesce(max(id), 0)::text, true) from messaging.changes $$;
grant execute on function pg_temp.told(), pg_temp.mark() to messaging_app;
begin;
set role messaging_app;
select pg_temp.refused('the changes themselves', 'select * from messaging.changes');
select pg_temp.refused('who is looking', 'select * from messaging.presence');
select pg_temp.refused('saying that something changed', $q$select messaging.tell_thread('a0000000-0000-4000-8000-000000000001', false)$q$);
-- Ana writes in her conversation at the clinic in Juárez.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.mark() \g /dev/null
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body) values ('a0000000-0000-4000-8000-000000000001', messaging.app_user(), 'patient', 'live update test');
select 'a message is told to both sides', pg_temp.told() = 'thread';
select 'and never what it says', not exists (select 1 from messaging.changes_since() s where s.changes::text ~ 'live update');
insert into messaging.read_markers (conversation_id, user_id, last_read_at) values ('a0000000-0000-4000-8000-000000000001', messaging.app_user(), now())
    on conflict (conversation_id, user_id) do update set last_read_at = excluded.last_read_at;
select 'reading is told to who read', pg_temp.told() = 'thread, read 0001';
select pg_temp.refused('the patient typing', $q$select messaging.note_typing('a0000000-0000-4000-8000-000000000001', 'Ana')$q$);
-- The front desk.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.mark() \g /dev/null
insert into messaging.messages (conversation_id, sender_user_id, sender_side, body, team_only) values ('a0000000-0000-4000-8000-000000000001', messaging.app_user(), 'clinic', 'live note', true);
select 'a team note is told to the clinic only', pg_temp.told() = 'thread clinic';
select pg_temp.mark() \g /dev/null
select messaging.set_conversation_status('a0000000-0000-4000-8000-000000000001', 'closed', 'finished') \g /dev/null
select 'so is closing', pg_temp.told() = 'thread clinic';
select pg_temp.mark() \g /dev/null
select messaging.note_typing('a0000000-0000-4000-8000-000000000001', 'Front desk') \g /dev/null
select messaging.note_typing('a0000000-0000-4000-8000-000000000001', 'Front desk') \g /dev/null
select 'typing is told once, when it starts', pg_temp.told() = 'typing clinic 0001';
select 'not to oneself', count(*) = 0 from messaging.typing_others('a0000000-0000-4000-8000-000000000001');
select messaging.note_seen('a0000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the front desk has it open, for the front desk only',
       messaging.seems_open('a0000000-0000-4000-8000-000000000001', 'clinic', 'c1000000-0000-4000-8000-000000000001')
       and not messaging.seems_open('a0000000-0000-4000-8000-000000000001', 'clinic', 'd1000000-0000-4000-8000-000000000001')
       and not messaging.seems_open('a0000000-0000-4000-8000-000000000001', 'patient');
-- A doctor there sees who is typing; the patient and another clinic never do.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'a colleague sees who is typing', array_agg(t) = array['Front desk'] from messaging.typing_others('a0000000-0000-4000-8000-000000000001') t;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'the patient never does', count(*) = 0 from messaging.typing_others('a0000000-0000-4000-8000-000000000001');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'nor another clinic', count(*) = 0 from messaging.typing_others('a0000000-0000-4000-8000-000000000001');
select pg_temp.refused('another clinic typing', $q$select messaging.note_typing('a0000000-0000-4000-8000-000000000001', 'x')$q$);
select messaging.note_seen('a0000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'nor can it seem to be looking', not messaging.seems_open('a0000000-0000-4000-8000-000000000001', 'clinic', 'c1000000-0000-4000-8000-000000000002');
reset role;
select pg_temp.mark() \g /dev/null
update messaging.appointments set updated_at = now() where id = 'af000000-0000-4000-8000-000000000001';
select 'an appointment is told', pg_temp.told() = 'appointment';
delete from messaging.conversations where id = 'a0000000-0000-4000-8000-000000000001';
select 'so is a deleted conversation', pg_temp.told() = 'appointment, thread';
update messaging.changes set at = now() - interval '61 minutes';
select 'after an hour they are forgotten', messaging.forget_old_changes() > 0;
select 'all of them', not exists (select 1 from messaging.changes);
rollback;

-- ---------------------------------------------------------------- appointments, second version (0008)
-- Clínica Demo Juárez offers a check-up (30 minutes, 10 left free) with Dr. López and Dra. Ruiz, and an X-ray in a room.
-- Dr. López is also at Dental Demo Tijuana. Set up as the owner: the clinic's own way to do it comes with its screens.
begin;
insert into messaging.schedules (provider_id, time_zone, taking) values
    ('c1000000-0000-4000-8000-000000000001', 'America/Denver', true), ('c1000000-0000-4000-8000-000000000002', 'America/Tijuana', true);
insert into messaging.calendars (provider_id, calendar_id, kind, name) values
    ('c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', 'doctor', null),
    ('c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002', 'doctor', null),
    ('c1000000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000001', 'room', 'X-ray room'),
    ('c1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001', 'doctor', null);
insert into messaging.services (id, provider_id, kind, minutes, gap_minutes, needs_appointment) values
    ('5e100000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'checkup', 30, 10, true),
    ('5e100000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000001', 'xray', 15, 0, true),
    ('5e100000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000001', 'lab', 15, 0, false),
    ('5e100000-0000-4000-8000-000000000004', 'c1000000-0000-4000-8000-000000000002', 'cleaning', 60, 0, true);
insert into messaging.service_calendars (provider_id, service_id, calendar_id) values
    ('c1000000-0000-4000-8000-000000000001', '5e100000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001'),
    ('c1000000-0000-4000-8000-000000000001', '5e100000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002'),
    ('c1000000-0000-4000-8000-000000000001', '5e100000-0000-4000-8000-000000000002', 'ca000000-0000-4000-8000-000000000001'),
    ('c1000000-0000-4000-8000-000000000001', '5e100000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001'),
    ('c1000000-0000-4000-8000-000000000001', '5e100000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000001'),
    ('c1000000-0000-4000-8000-000000000002', '5e100000-0000-4000-8000-000000000004', 'd1000000-0000-4000-8000-000000000001');
-- Every day 9 to 12 and 13 to 15, for everything; the X-ray from 9 to 12 only.
insert into messaging.calendar_hours (provider_id, service_id, calendar_id, weekday, from_minute, to_minute)
select d.provider_id, d.service_id, d.calendar_id, w, h.a, h.b from messaging.service_calendars d cross join generate_series(1, 7) w
  cross join (values (540, 720), (780, 900)) h (a, b) where h.a = 540 or d.service_id <> '5e100000-0000-4000-8000-000000000002';

-- A day two weeks ahead, that time on the clinic's clock, and what is ready for it.
create function pg_temp.d(n integer default 0) returns date language sql as $$ select (now() at time zone 'America/Denver')::date + 14 + n $$;
create function pg_temp.at(t text, n integer default 0) returns timestamptz language sql as $$ select (pg_temp.d(n) + t::time) at time zone 'America/Denver' $$;
create function pg_temp.ready(cal text, service text default '1', n integer default 0) returns text language sql as $$
    select coalesce(string_agg(to_char(make_interval(mins => m), 'HH24:MI'), ' ' order by m), '') from messaging.openings o cross join unnest(o.minutes) m
     where o.calendar_id = cal::uuid and o.service_id = ('5e100000-0000-4000-8000-00000000000' || service)::uuid and o.day = pg_temp.d(n) $$;
create function pg_temp.held() returns bigint language sql security definer as $$ select count(*) from messaging.held_time $$;
create function pg_temp.steps(v uuid) returns text language sql security definer as $$ select string_agg(step, ' ' order by id) from messaging.visit_steps where visit_id = v $$;
-- Everything ready is what would be worked out again now.
create function pg_temp.true_openings() returns boolean language sql security definer set search_path = messaging, pg_temp as $$
    with again as (select c.provider_id, f.service_id, c.calendar_id, f.day, f.minutes from messaging.calendars c join messaging.schedules s using (provider_id)
                    cross join lateral messaging.free_starts(c.provider_id, c.calendar_id, (now() at time zone s.time_zone)::date, s.built_to) f)
    select not exists ((select * from again except select * from messaging.openings) union all (select * from messaging.openings except select * from again)) $$;
-- The same time again and again: a row of its own each time.
create function pg_temp.book(patient text, service text, cal text, t timestamptz, client uuid default gen_random_uuid(), clinic text default 'c1000000-0000-4000-8000-000000000001')
returns uuid language sql as $$ select (messaging.book_visit(clinic::uuid, patient::uuid, ('5e100000-0000-4000-8000-00000000000' || service)::uuid, cal::uuid, t, client)->>'id')::uuid $$;
grant execute on function pg_temp.held(), pg_temp.steps(uuid), pg_temp.true_openings() to messaging_app;
\set lopez '''d1000000-0000-4000-8000-000000000001'''
\set ruiz '''d1000000-0000-4000-8000-000000000002'''
\set room '''ca000000-0000-4000-8000-000000000001'''
\set juarez '''c1000000-0000-4000-8000-000000000001'''
\set tijuana '''c1000000-0000-4000-8000-000000000002'''

set role messaging_app;
do $$ begin for i in 1..26 loop perform messaging.extend_openings(); end loop; end $$;
select 'free times are made a month at a time, until none is left', not messaging.extend_openings();
select 'nobody signed in sees none of it', not exists (select 1 from messaging.schedules) and not exists (select 1 from messaging.openings) and not exists (select 1 from messaging.calendar_hours);
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'a day''s times leave the lunch break and the 10 minutes free', pg_temp.ready(:lopez) = '09:00 09:40 10:20 11:00 13:00 13:40 14:20';
select 'the room has its own', pg_temp.ready(:room, '2') = '09:00 09:15 09:30 09:45 10:00 10:15 10:30 10:45 11:00 11:15 11:30 11:45';
select 'walking in has no times', not exists (select 1 from messaging.openings where service_id = '5e100000-0000-4000-8000-000000000003');
select 'a year of them', max(day) = ((now() at time zone 'America/Denver')::date + interval '12 months')::date from messaging.openings where provider_id = :juarez;
select pg_temp.refused('whose time is taken', 'select * from messaging.held_time');
select pg_temp.refused('the record of steps', 'select * from messaging.visit_steps');
select pg_temp.refused('asking why a time isn''t free', $q$select messaging.time_state('c1000000-0000-4000-8000-000000000001', '5e100000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', now(), 30, 0)$q$);
select pg_temp.refused('holding a time without an appointment', $q$select messaging.give_time(gen_random_uuid(), 'c1000000-0000-4000-8000-000000000001', '5e100000-0000-4000-8000-000000000001', '{d1000000-0000-4000-8000-000000000001}', now(), 30, 0)$q$);
select pg_temp.refused('writing an appointment directly', $q$insert into messaging.visits (id) select id from messaging.visits$q$);
select pg_temp.refused('writing a patient directly', $q$insert into messaging.patients (provider_id, name, created_by) values ('c1000000-0000-4000-8000-000000000001', 'x', messaging.app_user())$q$);

-- The patient asks. It holds nothing until the clinic says yes.
create function pg_temp.ask(t timestamptz, cal text default null, moves uuid default null, client uuid default gen_random_uuid()) returns uuid language sql as $$
    select (messaging.ask_visit('c1000000-0000-4000-8000-000000000001', '5e100000-0000-4000-8000-000000000001', jsonb_build_array(jsonb_build_object('at', t, 'calendar', cal)), moves, 'Ana Prueba', client)->>'id')::uuid $$;
select pg_temp.ask(pg_temp.at('09:00'), :lopez, null, 'aa000000-0000-4000-8000-000000000001') as asked \gset
select 'a request sent twice is one', pg_temp.ask(pg_temp.at('09:00'), :lopez, null, 'aa000000-0000-4000-8000-000000000001') = :'asked' and count(*) = 1 from messaging.visits;
select 'it holds no time', pg_temp.held() = 0 and pg_temp.ready(:lopez) like '09:00 %';
select pg_temp.refused_with('a time outside the hours', $q$select pg_temp.ask(pg_temp.at('12:30'), 'd1000000-0000-4000-8000-000000000001')$q$, '23P01');
select pg_temp.refused_with('one that would end after closing', $q$select pg_temp.ask(pg_temp.at('14:40'), 'd1000000-0000-4000-8000-000000000001')$q$, '23P01');
select pg_temp.refused_with('one that has passed', $q$select pg_temp.ask(now() - interval '1 day')$q$, '22008');
select pg_temp.refused_with('today, when the clinic asks for a day''s notice', $q$select pg_temp.ask(pg_temp.at('23:55', -14))$q$, '22023');
select pg_temp.refused_with('further ahead than it takes', $q$select pg_temp.ask(pg_temp.at('09:00', 365))$q$, '22023');
select pg_temp.refused_with('seconds', $q$select pg_temp.ask(pg_temp.at('09:00:30'))$q$, '22023');
select pg_temp.refused_with('someone who doesn''t do it', $q$select pg_temp.ask(pg_temp.at('09:00'), 'ca000000-0000-4000-8000-000000000001')$q$, '55000');
select pg_temp.refused('the patient answering it', format('select messaging.confirm_visit(%L)', :'asked'));
select pg_temp.refused('the patient booking like the clinic', $q$select pg_temp.book(gen_random_uuid()::text, '1', null, pg_temp.at('09:00'))$q$);
select pg_temp.act_as('b1000000-0000-4000-8000-000000000003') \g /dev/null
select pg_temp.refused('asking before agreeing to the notice', $q$select pg_temp.ask(pg_temp.at('09:00'))$q$);
select 'another patient sees neither the appointment nor the person', not exists (select 1 from messaging.visits) and not exists (select 1 from messaging.patients);
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'nor does another clinic', not exists (select 1 from messaging.visits) and not exists (select 1 from messaging.patients);
select pg_temp.refused('another clinic answering it', format('select messaging.confirm_visit(%L)', :'asked'));

-- The front desk.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'the clinic sees it waiting', count(*) = 1 and bool_and(status = 'requested') from messaging.visits;
select pg_temp.refused('the front desk asking as a patient', $q$select pg_temp.ask(pg_temp.at('10:20'))$q$);
select messaging.confirm_visit(:'asked') \g /dev/null
select 'confirmed: it has a number, and its time is held', status = 'confirmed' and number is not null and pg_temp.held() = 1 from messaging.visits where id = :'asked';
select 'confirming twice changes nothing', not (messaging.confirm_visit(:'asked')->>'changed')::boolean and pg_temp.held() = 1;
select 'the time is gone, the 10 minutes after it too, and the rest stay', pg_temp.ready(:lopez) = '09:40 10:20 11:00 13:00 13:40 14:20' and pg_temp.ready(:ruiz) like '09:00 %';
select 'from everything else the same doctor does', pg_temp.ready(:lopez, '2') = '09:45 10:00 10:15 10:30 10:45 11:00 11:15 11:30 11:45';
-- Tijuana is an hour behind: 9:00 in Juárez is 8:00 there, so 9:00 there stays; see the next one.
select messaging.add_patient(:juarez, 'Rosa Inventada', '+52 656 000 0000', null, '1980-02-03', 'aa000000-0000-4000-8000-000000000003') as rosa \gset
select 'written down twice by a double click is one', messaging.add_patient(:juarez, 'Rosa Inventada', null, null, null, 'aa000000-0000-4000-8000-000000000003') = :'rosa' and count(*) = 1 from messaging.patients where name = 'Rosa Inventada';
select pg_temp.refused_with('the same time again', format('select pg_temp.book(%L, %L, %L, pg_temp.at(%L))', :'rosa', '1', 'd1000000-0000-4000-8000-000000000001', '09:00'), '23P01');
select pg_temp.refused_with('one that only overlaps', format('select pg_temp.book(%L, %L, %L, pg_temp.at(%L))', :'rosa', '2', 'd1000000-0000-4000-8000-000000000001', '09:30'), '23P01');
select pg_temp.refused_with('one in the lunch break', format('select pg_temp.book(%L, %L, %L, pg_temp.at(%L))', :'rosa', '1', 'd1000000-0000-4000-8000-000000000001', '12:30'), '22023');
select 'a refusal leaves nothing behind', count(*) = 1 and pg_temp.held() = 1 from messaging.visits;
select pg_temp.book(:'rosa', '1', null, pg_temp.at('09:00'), 'aa000000-0000-4000-8000-000000000002') as rosas \gset
select 'any doctor: the one who is free', calendar_id = :ruiz and status = 'confirmed' from messaging.visits where id = :'rosas';
select 'booked twice by a double click is one', pg_temp.book(:'rosa', '1', null, pg_temp.at('09:00'), 'aa000000-0000-4000-8000-000000000002') = :'rosas' and pg_temp.held() = 2;
select pg_temp.book(:'rosa', '1', :lopez, pg_temp.at('10:20')) as later \gset
select pg_temp.book(:'rosa', '1', null, pg_temp.at('13:00')) as roomy \gset
select 'any doctor: the one with more room that day', calendar_id = :ruiz from messaging.visits where id = :'roomy';
-- Moved by the clinic: it keeps its number, the old time is free again.
select number as had from messaging.visits where id = :'later' \gset
select messaging.move_visit(:'later', :lopez, pg_temp.at('10:30')) \g /dev/null
select 'moved over its own old time', number = :'had' and starts_at = pg_temp.at('10:30') from messaging.visits where id = :'later';
select pg_temp.refused_with('moving onto somebody', format('select messaging.move_visit(%L, %L, pg_temp.at(%L))', :'later', 'd1000000-0000-4000-8000-000000000001', '09:00'), '23P01');
select messaging.move_visit(:'later', :ruiz, pg_temp.at('14:20', 1)) \g /dev/null
select 'moved to another day and doctor', pg_temp.ready(:lopez) = '09:40 10:20 11:00 13:00 13:40 14:20' and pg_temp.ready(:ruiz, '1', 1) = '09:00 09:40 10:20 11:00 13:00 13:40' and pg_temp.held() = 4;
select 'its steps are kept', pg_temp.steps(:'later') = 'confirmed moved moved';
select pg_temp.refused_with('a no-show before its time', format('select messaging.mark_no_show(%L)', :'later'), '22008');

-- The same doctor at another clinic: taken, without saying why.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'Tijuana sees Dr. López without those times', pg_temp.ready(:lopez, '4') = case when pg_temp.at('09:00') = (pg_temp.d() + time '08:00') at time zone 'America/Tijuana' then '09:00 10:00 11:00 13:00 14:00' else 'other clocks' end;
select messaging.add_patient(:tijuana, 'Rosa Inventada', null, null, null, gen_random_uuid()) as rosa_there \gset
select pg_temp.book(:'rosa_there', '4', :lopez, pg_temp.at('10:00'), gen_random_uuid(), :tijuana) as there \gset
select pg_temp.refused_with('10:00 to 11:00 there, again', format('select pg_temp.book(%L, %L, %L, pg_temp.at(%L), gen_random_uuid(), %L)', :'rosa_there', '4', 'd1000000-0000-4000-8000-000000000001', '10:30', 'c1000000-0000-4000-8000-000000000002'), '23P01');
select pg_temp.refused('booking another clinic''s patient', format('select pg_temp.book(%L, %L, null, pg_temp.at(%L))', :'rosa', '1', '11:00'));
select pg_temp.refused('or one''s own clinic with their patient', format('select pg_temp.book(%L, %L, null, pg_temp.at(%L), gen_random_uuid(), %L)', :'rosa', '4', '13:00', 'c1000000-0000-4000-8000-000000000002'));
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'and Juárez finds him taken then, and nothing of whose it is', pg_temp.ready(:lopez) = '11:00 13:00 13:40 14:20' and not exists (select 1 from messaging.visits where id = :'there');
select 'two clinics have a row each for the same person', count(*) = 1 from messaging.patients where name = 'Rosa Inventada';

-- Doctors: their own calendar, and the patients who come to them.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'Dr. López knows Ana, and not Rosa, who has never come to him', array_agg(name) = array['Ana Prueba'] from messaging.patients;
select pg_temp.refused('answering or moving a colleague''s', format('select messaging.cancel_visit(%L)', :'rosas'));
select pg_temp.refused('booking a patient he doesn''t know', format('select pg_temp.book(%L, %L, null, pg_temp.at(%L))', :'rosa', '1', '11:00'));
select messaging.add_patient(:juarez, 'Hugo Inventado', null, 'hugo@x.example', null, gen_random_uuid()) as hugo \gset
select pg_temp.refused('booking on a colleague''s calendar', format('select pg_temp.book(%L, %L, %L, pg_temp.at(%L))', :'hugo', '1', 'd1000000-0000-4000-8000-000000000002', '11:00'));
select pg_temp.book(:'hugo', '1', null, pg_temp.at('11:00')) as hugos \gset
select 'any doctor, from a doctor, is that doctor', calendar_id = :lopez from messaging.visits where id = :'hugos';
select pg_temp.refused('another clinic''s, where he also works, without that clinic''s link', format('select messaging.cancel_visit(%L)', :'there'));
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null

-- The patient asks to move hers: both stand until the clinic answers.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select number as hers from messaging.visits where id = :'asked' \gset
select pg_temp.ask(pg_temp.at('13:00', 2), :lopez, :'asked') as first_ask \gset
select pg_temp.ask(pg_temp.at('09:20', 2), null, :'asked') as moved \gset
select 'the newer request counts, and hers still stands', (select status from messaging.visits where id = :'first_ask') = 'replaced' and (select status from messaging.visits where id = :'asked') = 'confirmed';
select pg_temp.refused_with('moving somebody else''s', format('select pg_temp.ask(pg_temp.at(%L), null, %L)', '13:00', :'rosas'), '55000');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.confirm_visit(:'moved', 1, :ruiz) \g /dev/null
select 'confirmed: the old one ends, its time is free, and the number stays', (select status from messaging.visits where id = :'asked') = 'replaced'
       and (select number = :'hers' and calendar_id = :ruiz from messaging.visits where id = :'moved') and pg_temp.ready(:lopez) = '09:00 13:00 13:40 14:20';
-- A first choice and two backups, each with whom they like.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
create function pg_temp.ask_all(c jsonb) returns uuid language sql as $$ select (messaging.ask_visit('c1000000-0000-4000-8000-000000000001', '5e100000-0000-4000-8000-000000000001', c, null, 'Ana Prueba', gen_random_uuid())->>'id')::uuid $$;
select jsonb_build_array(jsonb_build_object('at', pg_temp.at('09:00', 12), 'calendar', :lopez), jsonb_build_object('at', pg_temp.at('09:40', 12), 'calendar', :ruiz), jsonb_build_object('at', pg_temp.at('13:00', 12), 'calendar', null)) as three \gset
select pg_temp.ask_all(:'three') as many \gset
select 'the patient reads back the three', array_agg(starts_at order by position) = array[pg_temp.at('09:00', 12), pg_temp.at('09:40', 12), pg_temp.at('13:00', 12)] from messaging.visit_choices where visit_id = :'many';
select pg_temp.refused_with('four', format('select pg_temp.ask_all(%L::jsonb || %L::jsonb)', :'three', :'three'), '22023');
select pg_temp.refused_with('none', $q$select pg_temp.ask_all('[]')$q$, '22023');
select pg_temp.refused_with('the same time twice', format('select pg_temp.ask_all(%L::jsonb #- %L || (%L::jsonb->0))', :'three', '{2}', :'three'), '22023');
select pg_temp.refused_with('a backup that is not free', format('select pg_temp.ask_all(%L::jsonb || jsonb_build_object(%L, pg_temp.at(%L, 12)))', '[]', 'at', '12:30'), '23P01');
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select 'another patient reads none of it', not exists (select 1 from messaging.visit_choices);
select pg_temp.act_as('e1000000-0000-4000-8000-000000000002', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'Dra. Ruiz, a backup, knows who it is', count(*) = 1 from messaging.patients where name = 'Ana Prueba';
select pg_temp.refused('turning it down for her colleague too', format('select messaging.decline_visit(%L)', :'many'));
select pg_temp.refused('confirming her colleague''s time', format('select messaging.confirm_visit(%L, 1)', :'many'));
select pg_temp.refused_with('a time nobody asked for', format('select messaging.confirm_visit(%L, 4)', :'many'), '22023');
select pg_temp.refused_with('somebody else than the patient chose', format('select messaging.confirm_visit(%L, 2, %L)', :'many', 'd1000000-0000-4000-8000-000000000001'), '22023');
select messaging.confirm_visit(:'many', 2) \g /dev/null
select 'she confirms her own: that time, with her', starts_at = pg_temp.at('09:40', 12) and calendar_id = :ruiz and pg_temp.ready(:ruiz, '1', 12) = '09:00 10:20 11:00 13:00 13:40 14:20' and pg_temp.ready(:lopez, '1', 12) like '09:00 09:40 %' from messaging.visits where id = :'many';
select pg_temp.refused_with('confirming another of them after', format('select messaging.confirm_visit(%L, 3)', :'many'), '55000');
select messaging.cancel_visit(:'many') \g /dev/null
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
-- Called off by either side, and a request turned down.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.ask(pg_temp.at('14:20', 3)) as no \gset
select messaging.cancel_visit(:'moved') \g /dev/null
select 'the patient calls it off: free again', status = 'cancelled' and cancelled_by = 'patient' and pg_temp.ready(:ruiz, '1', 2) = '09:00 09:40 10:20 11:00 13:00 13:40 14:20' from messaging.visits where id = :'moved';
select pg_temp.ask(pg_temp.at('09:00', n), null) from generate_series(4, 7) n \g /dev/null
select pg_temp.refused_with('a sixth waiting', $q$select pg_temp.ask(pg_temp.at('09:00', 9))$q$, '54000');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.decline_visit(:'no') \g /dev/null
select pg_temp.refused_with('confirming one already declined', format('select messaging.confirm_visit(%L)', :'no'), '55000');
select pg_temp.refused_with('the clinic calling off a request instead of declining it', format('select messaging.cancel_visit(%L)', (select id from messaging.visits where status = 'requested' limit 1)), '55000');
select messaging.cancel_visit(:'rosas') \g /dev/null
select 'the clinic calls it off: free again', cancelled_by = 'clinic' and pg_temp.ready(:ruiz) like '09:00 %' from messaging.visits where id = :'rosas';
select 'everything ready is what it would be now', pg_temp.true_openings();

-- A request that came to nothing leaves the doctor nothing of who it was.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select (messaging.ask_visit(:juarez, '5e100000-0000-4000-8000-000000000001', jsonb_build_array(jsonb_build_object('at', pg_temp.at('09:00', 11), 'calendar', :lopez)), null, 'Luis Ejemplo', gen_random_uuid())->>'id')::uuid as luiss \gset
reset role;
delete from messaging.conversations where patient_user_id = 'b1000000-0000-4000-8000-000000000002' and provider_id = :juarez;
set role messaging_app;
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'while it waits, the doctor knows him', count(*) = 1 from messaging.patients where name = 'Luis Ejemplo';
select messaging.decline_visit(:'luiss') \g /dev/null
select 'turned down, no longer', count(*) = 0 from messaging.patients where name = 'Luis Ejemplo';
select 'turning it down twice changes nothing', not (messaging.decline_visit(:'luiss')->>'changed')::boolean;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null

-- Nor one that nobody answered, once its times have passed.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select (messaging.ask_visit(:juarez, '5e100000-0000-4000-8000-000000000001', jsonb_build_array(jsonb_build_object('at', pg_temp.at('09:40', 11))), null, 'Luis Ejemplo', gen_random_uuid())->>'id')::uuid as unanswered \gset
select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') \g /dev/null
select 'asking for any doctor, he is known to each who could be', count(*) = 1 from messaging.patients where name = 'Luis Ejemplo';
reset role;
update messaging.visit_choices set starts_at = now() - interval '1 minute' where visit_id = :'unanswered';
set role messaging_app;
select 'passed without an answer, no longer', count(*) = 0 from messaging.patients where name = 'Luis Ejemplo';
-- A doctor who doesn't know a patient isn't told that they are having their data deleted.
reset role;
select patient_id as luis_there from messaging.visits where id = :'unanswered' \gset
insert into messaging.erasure_requests (user_id, due_at) values ('b1000000-0000-4000-8000-000000000002', now() + interval '7 days');
set role messaging_app;
select pg_temp.refused_with('booking for somebody they don''t know', format('select pg_temp.book(%L, %L, %L, pg_temp.at(%L, 12))', :'luis_there', '1', 'd1000000-0000-4000-8000-000000000001', '10:20'), '42501');
reset role;
delete from messaging.erasure_requests where user_id = 'b1000000-0000-4000-8000-000000000002';
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null

-- Refused before the table would: its own refusal puts the whole row, with who it is, in the database's log.
select pg_temp.refused_with('a name too long', format('select messaging.add_patient(%L, repeat(%L, 121), null, null, null, gen_random_uuid())', 'c1000000-0000-4000-8000-000000000001', 'x'), '22023');
select pg_temp.refused_with('no name', format('select messaging.add_patient(%L, null, null, null, null, gen_random_uuid())', 'c1000000-0000-4000-8000-000000000001'), '22023');
select pg_temp.refused_with('a phone of two figures', format('select messaging.add_patient(%L, %L, %L, null, null, gen_random_uuid())', 'c1000000-0000-4000-8000-000000000001', 'Inventada', '12'), '22023');
select pg_temp.refused_with('born tomorrow', format('select messaging.add_patient(%L, %L, null, null, current_date + 1, gen_random_uuid())', 'c1000000-0000-4000-8000-000000000001', 'Inventada'), '22023');

-- What is asked with every booking, and by every patient, doesn't read all appointments there ever were.
create function pg_temp.reads_all(q text) returns boolean language plpgsql as $$
declare plan json;
begin
    perform set_config('enable_seqscan', 'off', true);
    execute 'explain (format json) ' || q into plan;
    perform set_config('enable_seqscan', 'on', true);
    return plan::text like '%Seq Scan%';
end $$;
reset role;
select 'a number is looked up by an index', not pg_temp.reads_all($q$select 1 from messaging.visits where number = 'BBBB-2222'$q$);
select 'and a patient''s appointments', exists (select 1 from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
  where i.indrelid = 'messaging.visits'::regclass and a.attname = 'patient_id' and i.indpred is null);
-- A clinic is removed with everything in it.
savepoint removed;
delete from messaging.schedules where provider_id = :juarez;
set constraints all immediate;
select 'a clinic can be removed', not exists (select 1 from messaging.visits where provider_id = :juarez);
rollback to savepoint removed;
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null

-- Days off and a day of its own hours count at once, whatever is kept ready.
reset role;
insert into messaging.days_off (provider_id, calendar_id, service_ids, from_day, to_day) values
    (:juarez, :ruiz, null, pg_temp.d(20), pg_temp.d(21)), (:juarez, null, null, pg_temp.d(22), pg_temp.d(22)),
    (:juarez, :lopez, '{5e100000-0000-4000-8000-000000000002}', pg_temp.d(23), pg_temp.d(23));
insert into messaging.calendar_hours (provider_id, service_id, calendar_id, day, from_minute, to_minute) values (:juarez, '5e100000-0000-4000-8000-000000000001', :lopez, pg_temp.d(24), 960, 1080);
select pg_temp.refused_with('hours that overlap their own', format('insert into messaging.calendar_hours (provider_id, service_id, calendar_id, weekday, from_minute, to_minute) values (%L, %L, %L, 1, 700, 800)',
    'c1000000-0000-4000-8000-000000000001', '5e100000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001'), '23P01');
set role messaging_app;
select pg_temp.refused_with('a day off', format('select pg_temp.book(%L, %L, %L, pg_temp.at(%L, 21))', :'rosa', '1', 'd1000000-0000-4000-8000-000000000002', '09:00'), '22023');
select pg_temp.refused_with('the whole clinic''s', format('select pg_temp.book(%L, %L, null, pg_temp.at(%L, 22))', :'rosa', '1', '09:00'), '22023');
select pg_temp.refused_with('one for that service', format('select pg_temp.book(%L, %L, %L, pg_temp.at(%L, 23))', :'rosa', '2', 'd1000000-0000-4000-8000-000000000001', '09:00'), '22023');
select pg_temp.refused_with('the usual hours on a day with its own', format('select pg_temp.book(%L, %L, %L, pg_temp.at(%L, 24))', :'rosa', '1', 'd1000000-0000-4000-8000-000000000001', '09:00'), '22023');
select 'the other service that day, and the day''s own hours', pg_temp.book(:'rosa', '1', :lopez, pg_temp.at('09:00', 23)) is not null and pg_temp.book(:'rosa', '1', :lopez, pg_temp.at('16:00', 24)) is not null;
reset role;
select messaging.build_openings(provider_id, calendar_id, pg_temp.d(20), pg_temp.d(24)) from messaging.calendars \g /dev/null
select 'built again, they say the same', pg_temp.ready(:ruiz, '1', 20) = '' and pg_temp.ready(:lopez, '1', 22) = '' and pg_temp.ready(:lopez, '2', 23) = '' and pg_temp.ready(:lopez, '1', 24) = '16:40 17:20' and pg_temp.true_openings();
-- The database's own refusal, whatever the code above it did.
select pg_temp.refused_with('two times of one person that overlap', $q$insert into messaging.held_time select gen_random_uuid(), calendar_id, during from messaging.held_time limit 1$q$, '23P01');
-- The hours the clocks change: none is offered that doesn't exist.
insert into messaging.calendar_hours (provider_id, service_id, calendar_id, weekday, from_minute, to_minute) values (:juarez, '5e100000-0000-4000-8000-000000000001', :ruiz, 7, 60, 240);
select 'the hour skipped in spring is not offered', count(*) filter (where m between 120 and 179) = 0 and count(*) > 0
  from messaging.free_starts(:juarez, :ruiz, '2027-03-14', '2027-03-14') f cross join unnest(f.minutes) m where f.service_id = '5e100000-0000-4000-8000-000000000001' and m < 240;
select messaging.build_openings(:juarez, :ruiz, current_date, current_date + 400) \g /dev/null

-- After its time: done unless somebody says otherwise.
update messaging.visits set starts_at = now() - interval '1 hour' where id = :'later';
select pg_temp.mark() \g /dev/null
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.mark_no_show(:'later') \g /dev/null
reset role;
select 'what is left of a no-show''s time is free', not exists (select 1 from messaging.held_time where visit_id = :'later');
set role messaging_app;
select 'a no-show, told to the clinic only', status = 'no_show' and pg_temp.told() = 'visit clinic' from messaging.visits where id = :'later';
select messaging.mark_no_show(:'later', true) \g /dev/null
reset role;
select 'undone, it is theirs again', lower(during) = (select starts_at from messaging.visits where id = :'later') from messaging.held_time where visit_id = :'later';
set role messaging_app;
select messaging.mark_no_show(:'later') \g /dev/null
reset role;
insert into messaging.held_time (visit_id, calendar_id, during) select v.id, l.calendar_id, tstzrange(l.starts_at, l.starts_at + interval '10 minutes') from messaging.visits l, messaging.visits v where l.id = :'later' and v.status = 'cancelled' limit 1;
set role messaging_app;
select messaging.mark_no_show(:'later', true) \g /dev/null
reset role;
select 'unless somebody has it by then', not exists (select 1 from messaging.held_time where visit_id = :'later');
delete from messaging.held_time h using messaging.visits v where v.id = h.visit_id and v.status = 'cancelled';
set role messaging_app;
select 'and undone', status = 'confirmed' and pg_temp.steps(:'later') like '% no_show confirmed no_show confirmed' from messaging.visits where id = :'later';
select pg_temp.refused_with('calling off one that has passed', format('select messaging.cancel_visit(%L)', :'later'), '22008');
select pg_temp.refused_with('moving one that has passed', format('select messaging.move_visit(%L, %L, pg_temp.at(%L, 5))', :'later', 'd1000000-0000-4000-8000-000000000002', '09:00'), '22008');

-- The new time is confirmed once the old appointment has begun: two appointments, a number each.
select pg_temp.act_as('b1000000-0000-4000-8000-000000000002') \g /dev/null
select (messaging.ask_visit(:juarez, '5e100000-0000-4000-8000-000000000001', jsonb_build_array(jsonb_build_object('at', pg_temp.at('09:00', 15), 'calendar', :lopez)), null, 'Luis Ejemplo', gen_random_uuid())->>'id')::uuid as began \gset
reset role;
update messaging.visits set status = 'confirmed', number = messaging.visit_number() where id = :'began';
set role messaging_app;
select (messaging.ask_visit(:juarez, '5e100000-0000-4000-8000-000000000001', jsonb_build_array(jsonb_build_object('at', pg_temp.at('09:00', 16), 'calendar', :lopez)), :'began', 'Luis Ejemplo', gen_random_uuid())->>'id')::uuid as after_it \gset
reset role;
update messaging.visits set starts_at = now() - interval '10 minutes' where id = :'began';
set role messaging_app;
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select messaging.confirm_visit(:'after_it') \g /dev/null
select 'both stand, with a number each', count(distinct number) = 2 and bool_and(status = 'confirmed') from messaging.visits where id in (:'began', :'after_it');

-- Live updates say which, and never who it is when there is no account.
select pg_temp.mark() \g /dev/null
select pg_temp.book(:'rosa', '1', :ruiz, pg_temp.at('09:00', 10)) as told \gset
select 'one of somebody without an account is told to the clinic', count(*) = 1 and bool_and(c->>'visit' = :'told' and c->>'patient' is null and c->>'clinic' = 'c1000000-0000-4000-8000-000000000001')
  from messaging.changes_since() s, jsonb_array_elements(s.changes) c where (c->>'id')::bigint > current_setting('test.mark')::bigint;

-- Ana asks for everything to be deleted: what is ahead is called off at once, and then all of it goes.
reset role;
update messaging.visits set status = 'confirmed', calendar_id = :ruiz, number = messaging.visit_number() where id = (select id from messaging.visits where status = 'requested' order by starts_at limit 1) returning id as ahead \gset
insert into messaging.held_time select id, calendar_id, tstzrange(starts_at, starts_at + interval '40 minutes') from messaging.visits where id = :'ahead';
insert into messaging.erasure_requests (user_id, requested_at, due_at) values ('b1000000-0000-4000-8000-000000000001', now() - interval '31 days', now() - interval '1 minute') returning id as wish \gset
select 'asking calls off what is ahead and frees its time', not exists (select 1 from messaging.visits v join messaging.patients p on p.id = v.patient_id where p.user_id = 'b1000000-0000-4000-8000-000000000001' and v.status in ('requested', 'confirmed'))
       and not exists (select 1 from messaging.held_time where visit_id = :'ahead') and pg_temp.true_openings();
set role messaging_app;
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused_with('asking for a time while it waits', $q$select pg_temp.ask(pg_temp.at('09:00', 9))$q$, '55006');
reset role;
select messaging.erase_one(:wish) \g /dev/null
select 'then she and her appointments are gone, and the others stay', not exists (select 1 from messaging.patients where user_id = 'b1000000-0000-4000-8000-000000000001')
       and not exists (select 1 from messaging.visits where id = :'asked') and exists (select 1 from messaging.visits where id = :'told');
set constraints all immediate;
rollback;

-- ---------------------------------------------------------------- hours and services (0009)
-- Clínica Demo Juárez from nothing, as its screens do it: its team, and Dr. López and Dra. Ruiz, who work there.
\set svc '''5e900000-0000-4000-8000-000000000001'''
\set svc2 '''5e900000-0000-4000-8000-000000000002'''
create function pg_temp.desk() returns void language sql as $$ select pg_temp.act_as('f1000000-0000-4000-8000-000000000001', '{c1000000-0000-4000-8000-000000000001}') $$;
create function pg_temp.drlopez() returns void language sql as $$ select pg_temp.act_as('e1000000-0000-4000-8000-000000000001', '', '{c1000000-0000-4000-8000-000000000001:d1000000-0000-4000-8000-000000000001}') $$;
create function pg_temp.service(n integer, minutes integer, people text, stamp text default null, name text default null, kind text default 'checkup') returns void language sql as $$
    select messaging.save_service('c1000000-0000-4000-8000-000000000001', ('5e900000-0000-4000-8000-00000000000' || n)::uuid, stamp, kind, name, minutes, 0, true, null, people::uuid[]) $$;
create function pg_temp.sstamp(n integer) returns text language sql as $$ select messaging.service_stamp('c1000000-0000-4000-8000-000000000001', ('5e900000-0000-4000-8000-00000000000' || n)::uuid) $$;
create function pg_temp.hstamp(cal text, n integer default 1) returns text language sql as $$ select messaging.hours_stamp('c1000000-0000-4000-8000-000000000001', ('5e900000-0000-4000-8000-00000000000' || n)::uuid, cal::uuid) $$;
create function pg_temp.hours(cal text, h jsonb, n integer default 1, stamp text default null) returns integer language sql as $$
    select messaging.save_hours('c1000000-0000-4000-8000-000000000001', ('5e900000-0000-4000-8000-00000000000' || n)::uuid, cal::uuid, coalesce(stamp, pg_temp.hstamp(cal, n)), h) $$;
-- Every day at the same hours, and nothing else.
create function pg_temp.daily(a integer, b integer, dates text default '[]', closed text default '[]') returns jsonb language sql as $$
    select jsonb_build_object('week', (select jsonb_agg(jsonb_build_array(w, a, b)) from generate_series(1, 7) w), 'dates', dates::jsonb, 'closed', closed::jsonb) $$;
create function pg_temp.d(n integer default 0) returns date language sql as $$ select (now() at time zone 'America/Denver')::date + 14 + n $$;
create function pg_temp.ready(cal text, n integer default 0, service integer default 1) returns text language sql as $$
    select coalesce(string_agg(to_char(make_interval(mins => m), 'HH24:MI'), ' ' order by m), '') from messaging.openings o cross join unnest(o.minutes) m
     where o.calendar_id = cal::uuid and o.service_id = ('5e900000-0000-4000-8000-00000000000' || service)::uuid and o.day = pg_temp.d(n) $$;
create function pg_temp.true_openings() returns boolean language sql security definer set search_path = messaging, pg_temp as $$
    with again as (select c.provider_id, f.service_id, c.calendar_id, f.day, f.minutes from messaging.calendars c join messaging.schedules s using (provider_id)
                    cross join lateral messaging.free_starts(c.provider_id, c.calendar_id, (now() at time zone s.time_zone)::date, s.built_to) f)
    select not exists ((select * from again except select * from messaging.openings) union all (select * from messaging.openings except select * from again)) $$;
create function pg_temp.off(cal text, services text, a integer, b integer) returns bigint language sql as $$
    select messaging.add_day_off('c1000000-0000-4000-8000-000000000001', cal::uuid, services::uuid[], pg_temp.d(a), pg_temp.d(b)) $$;
grant execute on function pg_temp.true_openings() to messaging_app;
begin;
set role messaging_app;

select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select pg_temp.refused('setup: a patient starting a clinic''s', $q$select messaging.setup_ready('c1000000-0000-4000-8000-000000000001', 'America/Denver', '{b1000000-0000-4000-8000-000000000001}')$q$);
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.refused('setup: another clinic''s team', $q$select messaging.setup_ready('c1000000-0000-4000-8000-000000000001', 'America/Denver', '{}')$q$);
select pg_temp.desk() \g /dev/null
select pg_temp.refused_with('setup: changing what isn''t started', $q$select pg_temp.off(null, null, 0, 0)$q$, '55000');
select pg_temp.refused_with('setup: nor adding a service to it', $q$select pg_temp.service(1, 30, '{}')$q$, '55000');
select messaging.setup_ready(:juarez, 'America/Denver', array[:juarez]::uuid[]) \g /dev/null
select 'setup: with no doctors yet, the clinic is booked as itself, and patients can''t ask until it says so', array_agg(calendar_id) = array[:juarez]::uuid[] and not (select taking from messaging.schedules where provider_id = :juarez) from messaging.calendars where provider_id = :juarez;
select pg_temp.service(1, 30, '{c1000000-0000-4000-8000-000000000001}') \g /dev/null
select pg_temp.hours(:juarez, pg_temp.daily(540, 600)) \g /dev/null
select 'setup: a clinic''s own hours give times at once, for a year', pg_temp.ready(:juarez) = '09:00 09:30' and pg_temp.true_openings()
       and (select max(day) = ((now() at time zone 'America/Denver')::date + interval '12 months')::date from messaging.openings);
select messaging.setup_ready(:juarez, 'America/Denver', array[:lopez, :ruiz]::uuid[]) \g /dev/null
select 'setup: its first doctors join it, and its own hours stay', count(*) = 3 and pg_temp.ready(:juarez) <> '' from messaging.calendars where provider_id = :juarez and archived_at is null;
select pg_temp.service(1, 30, '{d1000000-0000-4000-8000-000000000001}', pg_temp.sstamp(1)) \g /dev/null
select 'setup: whoever is taken off a service gives no more times for it', pg_temp.ready(:juarez) = '' and pg_temp.ready(:lopez) = '' and pg_temp.true_openings();
select messaging.setup_ready(:juarez, 'America/Denver', array[:lopez, :ruiz]::uuid[]) \g /dev/null
select 'setup: doing nothing in its own name, the clinic is no longer one of its people', array_agg(calendar_id order by calendar_id) = array[:lopez, :ruiz]::uuid[] from messaging.calendars where provider_id = :juarez and archived_at is null;

-- Hours: every week, on one date, a gap, closed on one date.
select pg_temp.hours(:lopez, pg_temp.daily(540, 660, format('[["%s", 600, 660], ["%s", 780, 840]]', pg_temp.d(1), pg_temp.d(1)), format('["%s"]', pg_temp.d(2)))) as none \gset
select 'setup: nobody was booked outside them', :none = 0;
select 'setup: every week, and one date with hours and a gap of its own', pg_temp.ready(:lopez) = '09:00 09:30 10:00 10:30' and pg_temp.ready(:lopez, 1) = '10:00 10:30 13:00 13:30';
select 'setup: closed on a date, for that service only', pg_temp.ready(:lopez, 2) = '' and pg_temp.ready(:lopez, 3) <> '' and pg_temp.true_openings()
       and (select count(*) = 1 from messaging.days_off where calendar_id = :lopez and service_ids = array[:svc]::uuid[]);
select pg_temp.hstamp(:lopez) as before \gset
select pg_temp.refused_with('setup: hours that overlap', format('select pg_temp.hours(%L, %L)', :lopez, '{"week": [[1, 540, 660], [1, 600, 720]], "dates": [], "closed": []}'), '22023');
select pg_temp.refused_with('setup: an end before the start', format('select pg_temp.hours(%L, %L)', :lopez, '{"week": [[1, 660, 540]], "dates": [], "closed": []}'), '22023');
select pg_temp.refused_with('setup: an eighth weekday', format('select pg_temp.hours(%L, %L)', :lopez, '{"week": [[8, 540, 660]], "dates": [], "closed": []}'), '22023');
select pg_temp.refused_with('setup: a day that isn''t one', format('select pg_temp.hours(%L, %L)', :lopez, '{"week": [], "dates": [["2027-02-31", 540, 660]], "closed": []}'), '22023');
select 'setup: a refusal leaves them as they were', pg_temp.hstamp(:lopez) = :'before' and pg_temp.ready(:lopez) = '09:00 09:30 10:00 10:30';
select pg_temp.refused_with('setup: hours for somebody who doesn''t work there', format('select pg_temp.hours(%L, pg_temp.daily(540, 660))', 'd1000000-0000-4000-8000-000000000003'), '55000');
select pg_temp.refused_with('setup: a service done by somebody who doesn''t work there', $q$select pg_temp.service(2, 15, '{d1000000-0000-4000-8000-000000000003}', null, 'Rayos', 'xray')$q$, '55000');

-- Dr. López: his own, and a service for everyone that starts with him.
select pg_temp.drlopez() \g /dev/null
select pg_temp.hours(:lopez, pg_temp.daily(480, 540)) \g /dev/null
select 'setup: a doctor changes their own hours', pg_temp.ready(:lopez) = '08:00 08:30' and pg_temp.ready(:lopez, 1) = '08:00 08:30' and pg_temp.ready(:lopez, 2) = '08:00 08:30';
select pg_temp.refused('setup: a doctor changing a colleague''s hours', format('select pg_temp.hours(%L, pg_temp.daily(540, 660))', :ruiz));
select pg_temp.refused('setup: a doctor changing a service', $q$select pg_temp.service(1, 45, '{d1000000-0000-4000-8000-000000000001}', pg_temp.sstamp(1))$q$);
select pg_temp.refused('setup: a doctor removing a service', $q$select messaging.remove_service('c1000000-0000-4000-8000-000000000001', '5e900000-0000-4000-8000-000000000001', pg_temp.sstamp(1))$q$);
select pg_temp.refused('setup: a doctor deciding whether patients can ask', $q$select messaging.save_online('c1000000-0000-4000-8000-000000000001', true, 0, 12)$q$);
select pg_temp.refused('setup: a doctor closing the clinic', 'select pg_temp.off(null, null, 4, 4)');
select pg_temp.refused('setup: a doctor giving a colleague a day off', format('select pg_temp.off(%L, null, 4, 4)', :ruiz));
select pg_temp.refused('setup: a doctor adding a service for a colleague', $q$select pg_temp.service(2, 15, '{d1000000-0000-4000-8000-000000000002}', null, 'Rayos', 'xray')$q$);
select pg_temp.refused('setup: or for both', $q$select pg_temp.service(2, 15, '{d1000000-0000-4000-8000-000000000001,d1000000-0000-4000-8000-000000000002}', null, 'Rayos', 'xray')$q$);
select pg_temp.service(2, 15, '{d1000000-0000-4000-8000-000000000001}', null, 'Rayos', 'xray'), pg_temp.service(2, 15, '{d1000000-0000-4000-8000-000000000001}', null, 'Rayos', 'xray') \g /dev/null
select 'setup: a doctor adds a service for the clinic, and sent twice it is one', count(*) = 2 and max(position) = 1 from messaging.services where provider_id = :juarez;
select pg_temp.hours(:lopez, pg_temp.daily(480, 510), 2) \g /dev/null
select 'setup: two services can share the same hours', pg_temp.ready(:lopez, 0, 2) = '08:00 08:15' and pg_temp.ready(:lopez) = '08:00 08:30';

-- The clinic again: a name once, an older screen, a longer service, who is booked outside new hours.
select pg_temp.desk() \g /dev/null
select pg_temp.refused_with('setup: two services with one name', $q$select pg_temp.service(3, 15, '{}', null, 'RAYOS', 'other')$q$, '22023');
select pg_temp.refused_with('setup: a service of no length', $q$select pg_temp.service(3, 0, '{}', null, 'Nada', 'other')$q$, '22023');
select pg_temp.refused_with('setup: a service saved over a newer change', $q$select pg_temp.service(1, 45, '{}', md5('older'))$q$, '55000');
select pg_temp.refused_with('setup: hours saved over a newer change', format('select pg_temp.hours(%L, pg_temp.daily(540, 660), 1, %L)', :lopez, :'before'), '55000');
select messaging.add_patient(:juarez, 'Rosa Inventada', null, null, null, gen_random_uuid()) as rosa \gset
select messaging.book_visit(:juarez, :'rosa', :svc, :lopez, (pg_temp.d() + time '08:30') at time zone 'America/Denver', gen_random_uuid())->>'id' as visit \gset
select pg_temp.service(1, 60, '{d1000000-0000-4000-8000-000000000001,d1000000-0000-4000-8000-000000000002}', pg_temp.sstamp(1)) \g /dev/null
select 'setup: a longer service changes its free times, and only its own', pg_temp.ready(:lopez) = '' and pg_temp.ready(:lopez, 1) = '08:00' and pg_temp.ready(:lopez, 1, 2) = '08:00 08:15' and pg_temp.true_openings();
select 'setup: shorter hours say how many are booked outside them', pg_temp.hours(:lopez, pg_temp.daily(540, 660)) = 1;
select 'setup: who was outside already isn''t told again, and stays booked', pg_temp.hours(:lopez, pg_temp.daily(600, 660)) = 0 and (select status = 'confirmed' from messaging.visits where id = :'visit') and pg_temp.true_openings();

-- Days off: one person's, everyone's, for one service; and taken back.
select pg_temp.off(:lopez, null, 3, 5) as his \gset
select 'setup: a day off takes those days away, and sent twice it is one', pg_temp.off(:lopez, null, 3, 5) = :his and pg_temp.ready(:lopez, 3) = '' and pg_temp.ready(:lopez, 5, 2) = '' and pg_temp.ready(:lopez, 6) <> '' and pg_temp.true_openings();
select pg_temp.off(null, '{5e900000-0000-4000-8000-000000000002}', 7, 7) as everyones \gset
select 'setup: everyone''s, for one service', pg_temp.ready(:lopez, 7, 2) = '' and pg_temp.ready(:lopez, 7) <> '' and pg_temp.true_openings();
select pg_temp.refused_with('setup: a day off that ends before it starts', 'select pg_temp.off(null, null, 5, 3)', '22023');
select pg_temp.refused_with('setup: a day off in the past', 'select pg_temp.off(null, null, -20, -18)', '22023');
select pg_temp.refused_with('setup: a day off for a service that isn''t theirs', $q$select pg_temp.off(null, '{5e900000-0000-4000-8000-000000000009}', 5, 5)$q$, '55000');
select pg_temp.drlopez() \g /dev/null
select pg_temp.refused('setup: a doctor opening the clinic again', format('select messaging.remove_day_off(%L, %s)', :juarez, :everyones));
select messaging.remove_day_off(:juarez, :his) \g /dev/null
select 'setup: taken back, the times are there again', pg_temp.ready(:lopez, 3) = '10:00' and pg_temp.ready(:lopez, 5, 2) <> '' and pg_temp.true_openings();

-- Somebody leaves and returns; a service and a person's part in one end; the clinic moves.
select pg_temp.desk() \g /dev/null
select messaging.setup_ready(:juarez, null, array[:ruiz]::uuid[]) \g /dev/null
select 'setup: who leaves the clinic gives no more times there', not exists (select 1 from messaging.openings where calendar_id = :lopez) and pg_temp.true_openings();
select pg_temp.refused_with('setup: nor gets hours there', format('select pg_temp.hours(%L, pg_temp.daily(540, 660))', :lopez), '55000');
select messaging.setup_ready(:juarez, null, array[:ruiz, :lopez]::uuid[]) \g /dev/null
select 'setup: who returns has their hours again', pg_temp.ready(:lopez, 1) = '10:00' and pg_temp.true_openings();
select messaging.setup_ready(:juarez, 'America/Tijuana', array[:ruiz, :lopez]::uuid[]) \g /dev/null
select 'setup: where the clinic is corrected, its clock follows', time_zone = 'America/Tijuana' and pg_temp.true_openings() from messaging.schedules where provider_id = :juarez;
select pg_temp.hours(:lopez, null, 2) \g /dev/null
select 'setup: no longer doing one, the service stays and his hours for it go', pg_temp.ready(:lopez, 1, 2) = '' and exists (select 1 from messaging.services where id = :svc2 and archived_at is null) and not exists (select 1 from messaging.calendar_hours where service_id = :svc2);
select messaging.remove_service(:juarez, :svc, pg_temp.sstamp(1)) \g /dev/null
select 'setup: a service no longer offered gives no times, and what is booked stays', not exists (select 1 from messaging.openings where service_id = :svc) and pg_temp.true_openings() and (select status = 'confirmed' from messaging.visits where id = :'visit');
select pg_temp.refused_with('setup: changing one no longer offered', $q$select pg_temp.service(1, 30, '{}', pg_temp.sstamp(1))$q$, '55000');
select messaging.save_online(:juarez, true, 0, 3) \g /dev/null
select 'setup: patients can ask, from today, three months ahead', taking and notice_days = 0 and months_ahead = 3 from messaging.schedules where provider_id = :juarez;
select pg_temp.refused_with('setup: thirteen months ahead', format('select messaging.save_online(%L, true, 0, 13)', :juarez), '22023');
select pg_temp.refused('setup: writing hours directly', $q$insert into messaging.calendar_hours (provider_id, service_id, calendar_id, weekday, from_minute, to_minute) values ('c1000000-0000-4000-8000-000000000001', '5e900000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002', 1, 0, 60)$q$);

-- A doctor with a listing of her own keeps all of it.
select pg_temp.act_as('e1000000-0000-4000-8000-000000000003', '', '{d1000000-0000-4000-8000-000000000003:d1000000-0000-4000-8000-000000000003}') \g /dev/null
select messaging.setup_ready('d1000000-0000-4000-8000-000000000003', 'America/Denver', '{d1000000-0000-4000-8000-000000000003}') \g /dev/null
select messaging.save_service('d1000000-0000-4000-8000-000000000003', '5e900000-0000-4000-8000-000000000008', null, 'consultation', null, 30, 0, true, null, '{d1000000-0000-4000-8000-000000000003}') \g /dev/null
select messaging.save_hours('d1000000-0000-4000-8000-000000000003', '5e900000-0000-4000-8000-000000000008', 'd1000000-0000-4000-8000-000000000003', messaging.hours_stamp('d1000000-0000-4000-8000-000000000003', '5e900000-0000-4000-8000-000000000008', 'd1000000-0000-4000-8000-000000000003'), pg_temp.daily(540, 600)) \g /dev/null
select 'setup: a practice of one sets everything up alone', count(*) > 300 from messaging.openings where provider_id = 'd1000000-0000-4000-8000-000000000003';
reset role;
set constraints all immediate;
rollback;

-- ---------------------------------------------------------------- the clinic's calendar (0010)
-- Finding a patient, to book again, and who may. The same clinic, with two doctors in all day.
begin;
set role messaging_app;
select pg_temp.desk() \g /dev/null
select messaging.setup_ready(:juarez, 'America/Denver', array[:lopez, :ruiz]::uuid[]) \g /dev/null
select pg_temp.service(1, 30, '{d1000000-0000-4000-8000-000000000001,d1000000-0000-4000-8000-000000000002}') \g /dev/null
select pg_temp.hours(:lopez, pg_temp.daily(540, 720)) \g /dev/null
select pg_temp.hours(:ruiz, pg_temp.daily(540, 720)) \g /dev/null
select messaging.add_patient(:juarez, 'Ángela Muñoz', '+52 (656) 555-0199', 'angie@mail.example', '1980-02-01', gen_random_uuid()) as angela \gset
select messaging.add_patient(:juarez, 'ANGELA MUNOZ', null, 'otra@mail.example', '1991-01-01', gen_random_uuid()) as angela2 \gset
create function pg_temp.found(how text, what text, born date default null) returns text language sql as $$
    select coalesce(string_agg(name, ', ' order by name, born), '') from messaging.find_patients('c1000000-0000-4000-8000-000000000001', how, what, born, 10, 0) $$;
select 'calendar: accents and case don''t matter in a name', pg_temp.found('name', 'munoz') = 'ANGELA MUNOZ, Ángela Muñoz' or pg_temp.found('name', 'munoz') = 'Ángela Muñoz, ANGELA MUNOZ';
select 'calendar: by phone digits, by e-mail, by what comes before the @; never by its domain', pg_temp.found('phone', '5550199') = 'Ángela Muñoz' and pg_temp.found('email', 'angie@') = 'Ángela Muñoz'
       and pg_temp.found('name', 'angie') = 'Ángela Muñoz' and pg_temp.found('name', 'example') = '' and pg_temp.found('name', '') = '';
select 'calendar: two with one name are said to be alike', bool_and(alike) and count(*) = 2 from messaging.find_patients(:juarez, 'name', 'munoz', null, 10, 0);
select 'calendar: the same name born another day is somebody else', pg_temp.found('same', 'angela munoz', '1980-02-01') = 'Ángela Muñoz' and pg_temp.found('same', 'angela munoz', '1999-09-09') = '';
select 'calendar: whoever writes to the clinic is found too, by their account', patient is null and account = 'b1000000-0000-4000-8000-000000000001' from messaging.find_patients(:juarez, 'name', 'ana prueba', null, 10, 0);
select messaging.patient_of_account(:juarez, 'b1000000-0000-4000-8000-000000000001') as ana \gset
select 'calendar: once a patient, always the same one, and found once', messaging.patient_of_account(:juarez, 'b1000000-0000-4000-8000-000000000001') = :'ana' and count(*) = 1 and min(patient::text) = :'ana' from messaging.find_patients(:juarez, 'name', 'ana prueba', null, 10, 0);
select pg_temp.refused('calendar: an account that never wrote to them', format('select messaging.patient_of_account(%L, %L)', :juarez, 'b1000000-0000-4000-8000-000000000003'));

select (messaging.book_visit(:juarez, :'angela', :svc, :lopez, (pg_temp.d() + time '09:00') at time zone 'America/Denver', gen_random_uuid()))->>'id' as hers \gset
select (messaging.book_visit(:juarez, :'angela2', :svc, :ruiz, (pg_temp.d() + time '09:00') at time zone 'America/Denver', gen_random_uuid()))->>'id' as others \gset
create function pg_temp.again() returns bigint language sql as $$ select count(*) from messaging.book_again('c1000000-0000-4000-8000-000000000001', null, null, null, null, null, 100) $$;
select 'calendar: nobody to book again while nobody cancelled', pg_temp.again() = 0;
select pg_temp.refused_with('calendar: letting go of one that stands', format('select messaging.let_go(%L)', :'hers'), '55000');
select messaging.cancel_visit(:'hers') \g /dev/null
select messaging.cancel_visit(:'others') \g /dev/null
select 'calendar: who cancelled is to book again', pg_temp.again() = 2;
select messaging.let_go(:'others') \g /dev/null
select 'calendar: not who doesn''t want to, until that is undone', pg_temp.again() = 1;
select messaging.let_go(:'others', true) \g /dev/null
select 'calendar: and then again', pg_temp.again() = 2;
select (messaging.book_visit(:juarez, :'angela', :svc, :lopez, (pg_temp.d(1) + time '09:00') at time zone 'America/Denver', gen_random_uuid()))->>'id' as next \gset
select 'calendar: nor who has a new date', pg_temp.again() = 1;

-- A doctor who isn't on the team: their own calendar and their own patients.
select pg_temp.drlopez() \g /dev/null
select 'calendar: a doctor finds his patients, not a colleague''s', pg_temp.found('name', 'munoz') = 'Ángela Muñoz' and not bool_or(alike) from messaging.find_patients(:juarez, 'name', 'munoz', null, 10, 0);
select 'calendar: nor in the search among appointments', messaging.patients_like(:juarez, 'name', 'munoz') = array[:'angela']::uuid[];
select 'calendar: nor who a colleague could book again', pg_temp.again() = 0;
select pg_temp.refused('calendar: nor lets go of a colleague''s', format('select messaging.let_go(%L)', :'others'));
-- Somebody else's clinic, and the patient themself.
select pg_temp.act_as('f1000000-0000-4000-8000-000000000003', '{c1000000-0000-4000-8000-000000000002}') \g /dev/null
select 'calendar: another clinic finds nobody, sees no request and nobody to book again', pg_temp.found('name', 'munoz') = '' and messaging.patients_like(:juarez, 'name', 'munoz') = '{}' and pg_temp.again() = 0
       and not exists (select 1 from messaging.waiting_visits(:juarez));
select pg_temp.refused('calendar: nor makes a patient of an account there', format('select messaging.patient_of_account(%L, %L)', :juarez, 'b1000000-0000-4000-8000-000000000001'));
select messaging.audit_visits(:juarez, array[:'hers']::uuid[], 'test') \g /dev/null
select pg_temp.act_as('b1000000-0000-4000-8000-000000000001') \g /dev/null
select 'calendar: a patient finds nobody', pg_temp.found('name', 'munoz') = '' and pg_temp.again() = 0;
select pg_temp.refused('calendar: nor lets go of any', format('select messaging.let_go(%L)', :'others'));
select pg_temp.refused('calendar: who looked isn''t for reading', 'select * from messaging.visit_views');
select pg_temp.desk() \g /dev/null
select messaging.audit_visits(:juarez, array[:'hers', :'others']::uuid[], 'one') \g /dev/null
select messaging.audit_visits(:juarez, array[:'hers', :'next']::uuid[], 'two') \g /dev/null
reset role;
select 'calendar: each look records only what that person hadn''t just seen, and nobody from elsewhere', array_agg(cardinality(visits) order by id) = array[2, 1] and bool_and(actor = 'f1000000-0000-4000-8000-000000000001') from messaging.visit_views;
set constraints all immediate;
rollback;
