\set ON_ERROR_STOP on
-- 0097: a listing our team has not published gives its owner no voice in public.
-- Runs last. Each check prints t; refusals print a NOTICE.
\set NEWC '''00000000-0000-4000-8000-00000097a001'''
\set LIVE '''00000000-0000-4000-8000-00000097a002'''
\set DOCP '''00000000-0000-4000-8000-00000097a003'''
\set STRANGER '''00000000-0000-4000-8000-00000097b001'''
\set DOCTOR '''00000000-0000-4000-8000-00000097b002'''
\set GUEST '''00000000-0000-4000-8000-00000097b003'''
\set DESK '''00000000-0000-4000-8000-00000097b004'''

reset role;
insert into auth.users (id, email, email_confirmed_at) values
  (:STRANGER, 'stranger@new.test', now()), (:DOCTOR, 'doctor@live.test', now()),
  (:GUEST, 'guest@live.test', now()), (:DESK, 'desk@live.test', now());
insert into public.providers (id, name, source, specialty, city, lat, lng, status, kind) values
  (:NEWC, 'Hospital Inventado', 'self', '{general}', 'Tijuana', 32.5, -117.0, 'pending', 'clinic'),
  (:LIVE, 'Clínica Revisada', 'self', '{general}', 'Tijuana', 32.5, -117.0, 'live', 'clinic'),
  (:DOCP, 'Dra. Paz Revisada', 'self', '{general}', 'Tijuana', 32.5, -117.0, 'live', null);
insert into public.provider_owners (provider_id, user_id, role) values
  (:NEWC, :STRANGER, 'owner'), (:LIVE, :DOCTOR, 'owner'), (:LIVE, :DESK, 'staff');
alter table public.forum_threads enable row level security;
alter table public.forum_replies enable row level security;
grant select, insert on public.forum_threads, public.forum_replies to authenticated;
drop policy if exists "read threads" on public.forum_threads;
create policy "read threads" on public.forum_threads for select to anon, authenticated
  using ((not hidden or author_id = auth.uid()) and (forum = 'patients' or public.is_clinician()));
insert into public.forum_threads (id, author_id, provider_id, forum) values
  ('00000000-0000-4000-8000-00000097c001', :DOCTOR, :LIVE, 'society'),
  ('00000000-0000-4000-8000-00000097c002', :GUEST, null, 'patients');

-- The owner of the unreviewed listing.
set role authenticated;
select set_config('test.uid', :STRANGER, false) \g /dev/null
do $$ begin perform public.team_invite('00000000-0000-4000-8000-00000097a001', 'victim@else.test', 'staff');
  raise exception 'invited in the name of an unreviewed listing'; exception when insufficient_privilege then
  if sqlerrm <> 'clinic_not_live' then raise; end if; raise notice 'ok: no invitations before we publish it'; end $$;
do $$ begin insert into public.forum_threads (author_id, provider_id, forum) values
  ('00000000-0000-4000-8000-00000097b001', '00000000-0000-4000-8000-00000097a001', 'society');
  raise exception 'posted to the doctors'' forum'; exception when insufficient_privilege then raise notice 'ok: no post in the doctors'' forum'; end $$;
do $$ begin insert into public.forum_replies (thread_id, author_id, provider_id) values
  ('00000000-0000-4000-8000-00000097c002', '00000000-0000-4000-8000-00000097b001', '00000000-0000-4000-8000-00000097a001');
  raise exception 'answered a patient as a doctor'; exception when insufficient_privilege then raise notice 'ok: no answer to a patient as a doctor'; end $$;
select 'is not a clinician' as check, not public.is_clinician() as ok;
select 'sees nothing of the doctors'' forum' as check, not exists (select 1 from public.forum_threads where forum = 'society') as ok;
select 'still reads the patients'' forum' as check, exists (select 1 from public.forum_threads where forum = 'patients') as ok;
select 'still runs the listing itself' as check, public.manages_provider(:NEWC) and (public.team_overview(:NEWC))->>'my_role' = 'owner' as ok;
insert into public.forum_threads (author_id, forum) values (:STRANGER, 'patients');
select 'may still ask as a patient' as check, exists (select 1 from public.forum_threads where author_id = :STRANGER) as ok;

-- A reviewed clinic keeps everything.
select set_config('test.uid', :DOCTOR, false) \g /dev/null
select 'a live listing''s owner is a clinician and speaks as it' as check, public.is_clinician() and public.speaks_as_provider(:LIVE) as ok;
insert into public.forum_replies (thread_id, author_id, provider_id) values ('00000000-0000-4000-8000-00000097c002', :DOCTOR, :LIVE);
select 'and reads the doctors'' forum' as check, exists (select 1 from public.forum_threads where forum = 'society') as ok;
select (public.team_invite(:LIVE, 'guest@live.test', 'staff'))->>'token' as token \gset
select (public.practitioner_link(:LIVE, :DOCP))->>'status' as linked \gset
select (public.team_invite(:LIVE, 'paz@live.test', 'owner', :DOCP))->>'token' as doctoken \gset
select set_config('test.uid', :DESK, false) \g /dev/null
select 'front desk of a live listing is still no clinician' as check, not public.is_clinician() and not public.speaks_as_provider(:LIVE) as ok;
reset role;
select 'forum e-mails go to the live listing''s owner, not the unreviewed one''s' as check,
  bool_or(user_id = :DOCTOR) and not bool_or(user_id = :STRANGER) as ok from public.forum_clinician_recipients('digest');

-- We hide the clinic: its open invitations stop.
select set_config('test.token', :'token', false), set_config('test.doctoken', :'doctoken', false) \g /dev/null
update public.providers set status = 'hidden' where id = :LIVE;
select 'a hidden clinic''s invitation reads as withdrawn' as check, (public.invite_preview(:'token'))->>'state' = 'revoked' as ok;
set role authenticated;
select set_config('test.uid', :GUEST, false) \g /dev/null
do $$ begin perform public.invite_accept(current_setting('test.token')); raise exception 'joined a hidden clinic';
  exception when no_data_found then if sqlerrm <> 'invite_invalid' then raise; end if; raise notice 'ok: its invitation can''t be accepted'; end $$;
do $$ begin perform public.invite_accept(current_setting('test.doctoken')); raise exception 'a claim began from a hidden clinic''s invitation';
  exception when no_data_found then if sqlerrm <> 'invite_invalid' then raise; end if; raise notice 'ok: nor its invitation to a doctor'; end $$;
select set_config('test.uid', :DOCTOR, false) \g /dev/null
select 'its owner no longer speaks as it' as check, not public.is_clinician() and not public.speaks_as_provider(:LIVE) as ok;
reset role;

-- Published again: everything works again.
update public.providers set status = 'live' where id = :LIVE;
set role authenticated;
select set_config('test.uid', :GUEST, false) \g /dev/null
select 'published again, the invitation works' as check, (public.invite_preview(:'token'))->>'state' = 'valid'
  and (public.invite_accept(:'token'))->>'status' = 'accepted' as ok;
reset role;
update public.providers set status = 'hidden' where id = :LIVE;
set role authenticated;
select 'opening a used link again still just says so' as check, (public.invite_accept(:'token'))->>'status' = 'accepted'
  and (public.invite_preview(:'token'))->>'state' = 'used' as ok;
select set_config('test.uid', :DOCTOR, false) \g /dev/null
do $$ begin perform public.team_invite('00000000-0000-4000-8000-00000097a002', 'next@else.test', 'staff');
  raise exception 'a hidden clinic invited'; exception when insufficient_privilege then raise notice 'ok: a hidden clinic invites nobody'; end $$;
reset role;
