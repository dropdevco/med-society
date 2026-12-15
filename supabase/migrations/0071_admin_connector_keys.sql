-- Adding a doctor by telling Claude: one revocable key per admin, good only for
-- looking a doctor up and adding one. api/add-doctor-mcp.ts, docs/add-doctor-claude.md.
--
-- A key is not a sign-in token. It opens exactly two functions below, and each
-- one, for the length of its own transaction, makes the key's admin the caller
-- and then runs the existing admin_doctor_lookup / admin_doctor_submit (0068),
-- so is_app_admin() and every rule of /add-doctor still apply. Every call
-- re-checks that the key is live and that its admin is still in app_admins.
-- Only a hash of the key is stored.
--
--   admin_connector_keys     one row per key
--   admin_connector_log      what each key did (also the daily limits)
--   admin_connector_key_*()  admins create, list and revoke keys
--   connector_*()            what the connector calls (key as the first argument)
--
-- Limits per key: 200 lookups an hour, 30 new listings a day, 60 existing
-- listings opened a day.
--
-- Rollback:
--   drop function public.connector_doctor_lookup(text, text, text, text, text),
--     public.connector_doctor_submit(text, jsonb), public.connector_whoami(text),
--     public.connector_actor(text, text), public.admin_connector_key_create(text),
--     public.admin_connector_keys(), public.admin_connector_key_revoke(uuid);
--   drop table public.admin_connector_log, public.admin_connector_keys;
--   (listings and requests made through a key stay; they carry the admin as requester.)

create table public.admin_connector_keys (
    id            uuid primary key default gen_random_uuid(),
    admin_user_id uuid not null references auth.users(id) on delete cascade,
    admin_email   text not null,
    label         text not null check (length(label) between 1 and 60),
    key_hash      text not null unique,
    key_hint      text not null,                       -- last 4 characters, to recognise a key
    created_at    timestamptz not null default now(),
    expires_at    timestamptz not null default now() + interval '90 days',
    last_used_at  timestamptz,
    revoked_at    timestamptz,
    revoked_by    uuid
);
comment on table public.admin_connector_keys is
    'Keys that let one admin add doctors by telling Claude (api/add-doctor-mcp.ts). Only the SHA-256 of the key is kept. Private: read through admin_connector_keys(). Migration 0071.';
alter table public.admin_connector_keys enable row level security;
revoke all on public.admin_connector_keys from anon, authenticated;

create table public.admin_connector_log (
    id          bigint generated always as identity primary key,
    key_id      uuid not null references public.admin_connector_keys(id) on delete cascade,
    at          timestamptz not null default now(),
    action      text not null check (action in ('lookup', 'create', 'open')),
    provider_id uuid,
    request_id  uuid
);
create index admin_connector_log_key_at on public.admin_connector_log (key_id, at desc);
alter table public.admin_connector_log enable row level security;
revoke all on public.admin_connector_log from anon, authenticated;

-- ── Admins: create, list, revoke ────────────────────────────────────────────
-- The key is returned once and cannot be read again.
create function public.admin_connector_key_create(p_label text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
    v_uid   uuid := auth.uid();
    v_label text := btrim(coalesce(p_label, ''));
    v_key   text;
    v_row   public.admin_connector_keys%rowtype;
begin
    if not public.is_app_admin() then
        raise exception 'not_admin' using errcode = '42501';
    end if;
    if length(v_label) < 1 or length(v_label) > 60 then
        raise exception 'bad_label' using errcode = '22023';
    end if;
    if (select count(*) from public.admin_connector_keys k
         where k.admin_user_id = v_uid and k.revoked_at is null and k.expires_at > now()) >= 5 then
        raise exception 'too_many_keys' using errcode = '55000';
    end if;
    v_key := 'msd_' || encode(extensions.gen_random_bytes(32), 'hex');
    insert into public.admin_connector_keys (admin_user_id, admin_email, label, key_hash, key_hint)
    values (v_uid, (select lower(u.email) from auth.users u where u.id = v_uid), v_label,
            encode(extensions.digest(v_key, 'sha256'), 'hex'), right(v_key, 4))
    returning * into v_row;
    return jsonb_build_object('id', v_row.id, 'key', v_key, 'expires_at', v_row.expires_at);
end;
$$;
revoke all on function public.admin_connector_key_create(text) from public, anon;
grant execute on function public.admin_connector_key_create(text) to authenticated;

create function public.admin_connector_keys()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
    if not public.is_app_admin() then
        raise exception 'not_admin' using errcode = '42501';
    end if;
    return coalesce((
        select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (
            select k.id, k.admin_email, k.label, k.key_hint, k.created_at, k.expires_at, k.last_used_at, k.revoked_at,
                   case when k.revoked_at is not null then 'revoked'
                        when k.expires_at <= now() then 'expired' else 'active' end as state,
                   (select count(*) from public.admin_connector_log l where l.key_id = k.id and l.at > now() - interval '1 day' and l.action <> 'lookup') as added_24h
              from public.admin_connector_keys k
             order by k.created_at desc
             limit 100) x), '[]'::jsonb);
end;
$$;
revoke all on function public.admin_connector_keys() from public, anon;
grant execute on function public.admin_connector_keys() to authenticated;

-- Any admin can revoke any key.
create function public.admin_connector_key_revoke(p_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
    if not public.is_app_admin() then
        raise exception 'not_admin' using errcode = '42501';
    end if;
    update public.admin_connector_keys
       set revoked_at = now(), revoked_by = auth.uid()
     where id = p_id and revoked_at is null;
end;
$$;
revoke all on function public.admin_connector_key_revoke(uuid) from public, anon;
grant execute on function public.admin_connector_key_revoke(uuid) to authenticated;

-- ── The connector ───────────────────────────────────────────────────────────
-- Checks the key, enforces the limit for p_action ('lookup', 'create', 'open';
-- null checks nothing), and makes the key's admin the caller until the end of
-- this transaction (auth.uid() reads these settings). Not callable from outside.
create function public.connector_actor(p_key text, p_action text default null)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
    k public.admin_connector_keys%rowtype;
    v_used int;
begin
    select * into k from public.admin_connector_keys
     where key_hash = encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex')
       and revoked_at is null and expires_at > now();
    if k.id is null then
        raise exception 'bad_key' using errcode = '28000';
    end if;
    -- Still an admin today, with a confirmed e-mail: same test as is_app_admin().
    if not exists (select 1 from auth.users u
                     join public.app_admins a on a.email = lower(u.email)
                    where u.id = k.admin_user_id and u.email_confirmed_at is not null) then
        raise exception 'not_admin' using errcode = '42501';
    end if;
    if p_action is not null then
        select count(*) into v_used from public.admin_connector_log l
         where l.key_id = k.id and l.action = p_action
           and l.at > now() - case when p_action = 'lookup' then interval '1 hour' else interval '1 day' end;
        if v_used >= (case p_action when 'lookup' then 200 when 'create' then 30 else 60 end) then
            raise exception 'limit_reached' using errcode = '53400';
        end if;
    end if;
    update public.admin_connector_keys set last_used_at = now() where id = k.id;
    perform set_config('request.jwt.claim.sub', k.admin_user_id::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', k.admin_user_id, 'role', 'authenticated', 'aud', 'authenticated')::text, true);
    return k.id;
end;
$$;
revoke all on function public.connector_actor(text, text) from public, anon, authenticated;

-- Is this key good? For the connector's start-up, so a wrong key fails when it is added.
create function public.connector_whoami(p_key text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
    v_id uuid := public.connector_actor(p_key, null);
begin
    return (select jsonb_build_object('label', label, 'expires_at', expires_at)
              from public.admin_connector_keys where id = v_id);
end;
$$;
revoke all on function public.connector_whoami(text) from public, anon;
grant execute on function public.connector_whoami(text) to anon, authenticated;

-- Is the doctor listed? Same answer as admin_doctor_lookup.
create function public.connector_doctor_lookup(p_key text, p_name text default null, p_phone text default null,
                                               p_email text default null, p_doctoralia text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
    v_id uuid := public.connector_actor(p_key, 'lookup');
begin
    insert into public.admin_connector_log (key_id, action) values (v_id, 'lookup');
    return coalesce((select jsonb_agg(to_jsonb(x))
                       from public.admin_doctor_lookup(p_name, p_phone, p_email, p_doctoralia) x), '[]'::jsonb);
end;
$$;
revoke all on function public.connector_doctor_lookup(text, text, text, text, text) from public, anon;
grant execute on function public.connector_doctor_lookup(text, text, text, text, text) to anon, authenticated;

-- Create the listing or open the existing one: admin_doctor_submit's payload,
-- without a map pin (the pin goes on the city centre).
create function public.connector_doctor_submit(p_key text, p jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
    v_action text := case p->>'kind' when 'new' then 'create' when 'existing' then 'open' end;
    v_id     uuid;
    v_out    jsonb;
begin
    if v_action is null then
        raise exception 'bad_kind' using errcode = '22023';
    end if;
    v_id := public.connector_actor(p_key, v_action);
    v_out := public.admin_doctor_submit((p - 'lat') - 'lng');
    if v_out->>'status' = 'ok' and coalesce((v_out->>'repeat')::boolean, false) is not true then
        insert into public.admin_connector_log (key_id, action, provider_id, request_id)
        values (v_id, v_action, (v_out->>'provider_id')::uuid, (v_out->>'request_id')::uuid);
    end if;
    return v_out;
end;
$$;
revoke all on function public.connector_doctor_submit(text, jsonb) from public, anon;
grant execute on function public.connector_doctor_submit(text, jsonb) to anon, authenticated;
