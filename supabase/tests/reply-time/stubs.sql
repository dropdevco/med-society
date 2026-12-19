-- The little of Supabase that 0009, 0026, 0072 and 0075 need (as in
-- supabase/tests/inquiry-queue/stubs.sql). Not production's definitions.
-- The table itself comes from the real migrations (run.sh), so every queue
-- step in rows.sql goes through 0072's own admin_inquiry_mark.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated;
grant usage on schema public to anon, authenticated, service_role;
-- Admins, as in 0026.
create table public.app_admins (email text primary key);
create function public.is_app_admin() returns boolean language sql stable security definer set search_path = public, auth as $$
    select exists (select 1 from auth.users u join public.app_admins a on a.email = lower(u.email) where u.id = auth.uid() and u.email_confirmed_at is not null)
$$;
grant execute on function public.is_app_admin() to authenticated;
-- A made-up admin who presses the queue's buttons in rows.sql.
insert into auth.users values ('00000000-0000-0000-0000-00000000000a', 'admin@example.com', now());
insert into public.app_admins values ('admin@example.com');
