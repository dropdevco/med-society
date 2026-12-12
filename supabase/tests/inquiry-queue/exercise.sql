-- 0072: the team records contacted / replied / closed. Made-up people only.
insert into auth.users values
    ('00000000-0000-0000-0000-0000000000ad', 'team@example.com', now()),
    ('00000000-0000-0000-0000-0000000000a1', 'ana@example.com', now());
insert into public.app_admins values ('team@example.com');
insert into public.patient_inquiries (id, created_at, provider_name, patient_name, contact, contact_kind, message, language, user_id) values
    ('10000000-0000-0000-0000-00000000000a', now() - interval '30 hours', 'Clinica Uno', 'Ana', 'ana@example.com', 'email', 'Do you take walk-ins?', 'en', '00000000-0000-0000-0000-0000000000a1'),
    ('10000000-0000-0000-0000-00000000000b', now() - interval '2 hours', 'Clinica Dos', 'Ana', 'ana@example.com', 'email', '¿Cuánto cuesta?', 'es', '00000000-0000-0000-0000-0000000000a1');

-- Strangers get nothing.
set role anon;
do $$ begin perform 1 from public.admin_inquiry_queue(); raise exception 'anon read the queue'; exception when insufficient_privilege then raise notice 'ok: anon cannot read the queue'; end $$;
reset role;
set role authenticated;
select set_config('test.uid', '00000000-0000-0000-0000-0000000000a1', false);
do $$ begin perform 1 from public.admin_inquiry_queue(); raise exception 'a patient read the queue'; exception when insufficient_privilege then raise notice 'ok: a patient cannot read the queue'; end $$;
do $$ begin perform public.admin_inquiry_record('10000000-0000-0000-0000-00000000000a', 'closed'); raise exception 'a patient closed a question'; exception when insufficient_privilege then raise notice 'ok: a patient cannot record a step'; end $$;
do $$ begin perform 1 from public.patient_inquiries; raise exception 'a patient read the table'; exception when insufficient_privilege then raise notice 'ok: the table stays closed to patients'; end $$;

-- The team.
select set_config('test.uid', '00000000-0000-0000-0000-0000000000ad', false);
select 'the admin sees both questions, newest first', count(*) = 2 and (array_agg(provider_name))[1] = 'Clinica Dos' from public.admin_inquiry_queue();
select 'the queue carries the message', bool_and(message is not null) from public.admin_inquiry_queue();
select 'the queue carries no contact details', pg_get_function_result('public.admin_inquiry_queue(integer)'::regprocedure) !~ '(contact |contact_kind|user_id)';

select public.admin_inquiry_record('10000000-0000-0000-0000-00000000000a', 'contacted', null, now() - interval '29 hours');
select 'contacted is stamped and status moves on', contacted_at is not null and status = 'contacted' and replied_at is null from public.admin_inquiry_queue() where id = '10000000-0000-0000-0000-00000000000a';

do $$ begin perform public.admin_inquiry_record('10000000-0000-0000-0000-00000000000a', 'replied', '   '); raise exception 'saved an empty reply'; exception when check_violation then raise notice 'ok: an empty reply is refused'; end $$;
do $$ begin perform public.admin_inquiry_record('10000000-0000-0000-0000-00000000000a', 'replied', 'Yes', now() + interval '1 day'); raise exception 'saved a future reply'; exception when check_violation then raise notice 'ok: a reply time in the future is refused'; end $$;
do $$ begin perform public.admin_inquiry_record('10000000-0000-0000-0000-00000000000a', 'replied', 'Yes', now() - interval '3 days'); raise exception 'saved a reply before the question'; exception when check_violation then raise notice 'ok: a reply time before the question is refused'; end $$;
do $$ begin perform public.admin_inquiry_record('10000000-0000-0000-0000-00000000000a', 'shouted'); raise exception 'took an unknown step'; exception when invalid_parameter_value then raise notice 'ok: an unknown step is refused'; end $$;
do $$ begin perform public.admin_inquiry_record('10000000-0000-0000-0000-0000000000ff', 'closed'); raise exception 'closed a missing question'; exception when no_data_found then raise notice 'ok: a missing question is refused'; end $$;

select public.admin_inquiry_record('10000000-0000-0000-0000-00000000000a', 'replied', '  Yes, mornings 9 to 1.  ', now() - interval '10 hours', 'Called on WhatsApp');
select 'the reply text is trimmed and stored with its time', clinic_reply = 'Yes, mornings 9 to 1.' and replied_at < now() - interval '9 hours' and notes = 'Called on WhatsApp' from public.admin_inquiry_queue() where id = '10000000-0000-0000-0000-00000000000a';
select 'reply time is measurable (20 hours after sending)', round(extract(epoch from replied_at - created_at) / 3600) = 20 from public.admin_inquiry_queue() where id = '10000000-0000-0000-0000-00000000000a';

-- Replying without a contacted step stamps contacted at the reply time.
select public.admin_inquiry_record('10000000-0000-0000-0000-00000000000b', 'replied', '$80 USD');
select 'a reply alone also marks the clinic contacted', contacted_at = replied_at and status = 'contacted' from public.admin_inquiry_queue() where id = '10000000-0000-0000-0000-00000000000b';

select public.admin_inquiry_record('10000000-0000-0000-0000-00000000000a', 'closed');
select 'closing stamps closed_at and status', status = 'closed' and closed_at is not null and clinic_reply is not null from public.admin_inquiry_queue() where id = '10000000-0000-0000-0000-00000000000a';
select public.admin_inquiry_record('10000000-0000-0000-0000-00000000000a', 'reopened');
select 'reopening goes back to contacted and keeps the reply', status = 'contacted' and closed_at is null and clinic_reply is not null from public.admin_inquiry_queue() where id = '10000000-0000-0000-0000-00000000000a';

select public.admin_inquiry_record('10000000-0000-0000-0000-00000000000b', 'note', null, null, '');
select 'an empty note clears it, status untouched', notes is null and status = 'contacted' from public.admin_inquiry_queue() where id = '10000000-0000-0000-0000-00000000000b';
reset role;
do $$ begin update public.patient_inquiries set replied_at = null where id = '10000000-0000-0000-0000-00000000000b'; raise exception 'left a reply without a time'; exception when check_violation then raise notice 'ok: a reply needs its time'; end $$;
select 'status keeps its three values', pg_get_constraintdef(oid) ~ 'new.*contacted.*closed' and pg_get_constraintdef(oid) !~ 'replied' from pg_constraint where conname = 'patient_inquiries_status_check';
