-- The little of Supabase that 0009, 0026_patient_inquiries_user and 0072 need. Made-up people only.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated;
grant usage on schema public to anon, authenticated, service_role;
-- Admins, as in 0026_admin_dashboard.
create table public.app_admins (email text primary key);
create function public.is_app_admin() returns boolean language sql stable security definer set search_path = public, auth as $$
    select exists (select 1 from auth.users u join public.app_admins a on a.email = lower(u.email) where u.id = auth.uid() and u.email_confirmed_at is not null)
$$;
grant execute on function public.is_app_admin() to authenticated;
