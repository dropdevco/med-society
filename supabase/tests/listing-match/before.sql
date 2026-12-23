\set ON_ERROR_STOP on
-- Production as it was before 0100 (0005d). Each line prints t when the leak is there.
-- A visitor cannot read the contact columns (0032) ...
set role anon;
do $$ begin
  perform phone from public.providers limit 1;
  raise exception 'a visitor read the phone column';
exception when insufficient_privilege then raise notice 'ok: a visitor cannot read phone directly';
end $$;
-- ... but the matcher answers for them: a made-up name and a phone number find whose phone it is.
select 'leak: a phone alone names its listing' as check,
       exists (select 1 from public.bh_match_providers('zzqx', null, '6645550101', null, null)
                where name = 'Consultorio Lucía Inventada Ruiz' and 'phone' = any (reasons)) as ok;
select 'leak: an e-mail alone names its listing' as check,
       exists (select 1 from public.bh_match_providers('zzqx', null, null, 'MONTES@ficticia.test', null)
                where name = 'Clínica Ficticia Montes' and 'email' = any (reasons)) as ok;
select 'leak: a wrong phone answers nothing, so guesses can be told apart' as check,
       not exists (select 1 from public.bh_match_providers('zzqx', null, '6645559999', null, null)) as ok;
reset role;
