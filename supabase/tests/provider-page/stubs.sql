-- Stand-ins for the production objects provider_page (0101) calls, in a throwaway Postgres.
-- The three functions it wraps and manages_provider are production's definitions, read with
-- pg_get_functiondef on 24 Dec 2026 (they match 0032, 0049 and 0027 as committed). The tables
-- carry only the columns those functions touch.
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;

create table public.providers (
    id uuid primary key, name text, specialty text[] default '{}', city text, region text default 'sandiego-tijuana',
    "imageUrl" text, rating numeric, "reviewCount" integer, badges jsonb default '[]', service_names text[] default '{}',
    status text not null default 'live', email text, phone text, website text, socials jsonb,
    phone_norm text, name_norm text, city_norm text, updated_by uuid, description text);
-- As 0032 leaves it for the browser key: contact columns are not readable in bulk.
grant select (id, name, specialty, city, region, "imageUrl", rating, "reviewCount", badges, service_names, status, description)
    on public.providers to anon, authenticated;

create table public.provider_owners (provider_id uuid, user_id uuid, role text default 'owner', primary key (provider_id, user_id));
create table public.clinic_practitioners (
    clinic_id uuid, practitioner_id uuid, status text default 'active', managed boolean default false, sort integer default 0,
    primary key (clinic_id, practitioner_id));
create table public.doctoralia_doctors (doctoralia_id text primary key, provider_id uuid);
create table public.doctoralia_reviews (id bigserial primary key, doctoralia_id text, author text, rating numeric, published_at timestamptz, body text);
create table public.review_embeddings (review_id bigint primary key, body_es text, body_en text, source_lang text);

-- As 0032 creates it.
create table public.provider_read_throttle (
    ip     text        not null,
    minute timestamptz not null,
    n      integer     not null default 0,
    primary key (ip, minute));
alter table public.provider_read_throttle enable row level security;
revoke all on public.provider_read_throttle from anon, authenticated;

CREATE OR REPLACE FUNCTION public.manages_provider(target uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    select exists (
        select 1 from public.provider_owners
        where provider_id = target and user_id = auth.uid()
    ) or exists (
        select 1
        from public.clinic_practitioners l
        join public.provider_owners o on o.provider_id = l.clinic_id
        where l.practitioner_id = target
          and l.status = 'active' and l.managed
          and o.user_id = auth.uid()
    );
$function$;
revoke all on function public.manages_provider(uuid) from public, anon;
grant execute on function public.manages_provider(uuid) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.provider_public(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
    h        jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
    claims   jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
    v_ip     text;
    v_xff    text[];
    v_now    timestamptz := date_trunc('minute', now());
    v_minute integer;
    v_hour   integer;
    v_row    jsonb;
begin
    if h is not null and coalesce(claims ->> 'role', '') <> 'service_role' then
        v_ip := nullif(btrim(h ->> 'cf-connecting-ip'), '');
        if v_ip is null and coalesce(h ->> 'x-forwarded-for', '') <> '' then
            v_xff := regexp_split_to_array(btrim(h ->> 'x-forwarded-for'), '\s*,\s*');
            v_ip  := nullif(v_xff[array_length(v_xff, 1)], '');
        end if;
    end if;

    if v_ip is not null then
        insert into public.provider_read_throttle as t (ip, minute, n)
        values (v_ip, v_now, 1)
        on conflict (ip, minute) do update set n = t.n + 1
        returning t.n into v_minute;

        select coalesce(sum(n), 0) into v_hour
          from public.provider_read_throttle
         where ip = v_ip and minute > v_now - interval '1 hour';

        if v_minute > 90 or v_hour > 1500 then
            raise sqlstate 'PT429' using
                message = 'Too many profile requests. Try again in a minute.',
                detail  = 'rate_limited';
        end if;

        if random() < 0.01 then
            delete from public.provider_read_throttle where minute < now() - interval '2 hours';
        end if;
    end if;

    select to_jsonb(p) - 'updated_by' - 'phone_norm' - 'name_norm' - 'city_norm'
      into v_row
      from public.providers p
     where p.id = p_id
       and (p.status = 'live' or public.manages_provider(p.id));

    return v_row;
end;
$function$;
revoke all on function public.provider_public(uuid) from public;
grant execute on function public.provider_public(uuid) to anon, authenticated;

CREATE OR REPLACE FUNCTION public.provider_team(p_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    select jsonb_build_object(
        'practitioners', coalesce((
            select jsonb_agg(jsonb_build_object(
                       'id', p.id, 'name', p.name, 'specialty', p.specialty, 'imageUrl', p."imageUrl",
                       'city', p.city, 'rating', p.rating, 'reviewCount', p."reviewCount",
                       'badges', p.badges, 'serviceNames', p.service_names)
                   order by l.sort, p.name)
              from public.clinic_practitioners l
              join public.providers p on p.id = l.practitioner_id and p.status = 'live'
             where l.clinic_id = p_id and l.status = 'active'), '[]'::jsonb),
        'clinics', coalesce((
            select jsonb_agg(jsonb_build_object(
                       'id', c.id, 'name', c.name, 'city', c.city, 'imageUrl', c."imageUrl",
                       'specialty', c.specialty, 'rating', c.rating, 'reviewCount', c."reviewCount")
                   order by c.name)
              from public.clinic_practitioners l
              join public.providers c on c.id = l.clinic_id and c.status = 'live'
             where l.practitioner_id = p_id and l.status = 'active'), '[]'::jsonb)
    )
    where exists (select 1 from public.providers where id = p_id and status = 'live');
$function$;
revoke all on function public.provider_team(uuid) from public;
grant execute on function public.provider_team(uuid) to anon, authenticated;

CREATE OR REPLACE FUNCTION public.provider_reviews(p_provider_id uuid, p_limit integer DEFAULT 10)
 RETURNS TABLE(author_label text, rating numeric, published_at timestamp with time zone, body text, body_es text, body_en text, source_lang text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    select
        case
            when btrim(coalesce(r.author, '')) = ''
              or r.author ~* 'an[oó]nim|eliminad|deleted|anonymous' then null
            when btrim(r.author) ~ '^([[:alpha:]]\.\s*)+[[:alpha:]]?\.?$' then upper(btrim(r.author))
            when array_length(tk.t, 1) = 1 then initcap(lower(tk.t[1]))
            else initcap(lower(tk.t[1])) || ' ' || upper(left(tk.t[array_length(tk.t, 1)], 1)) || '.'
        end,
        r.rating,
        r.published_at,
        r.body,
        e.body_es,
        e.body_en,
        e.source_lang
    from public.doctoralia_reviews r
    join public.doctoralia_doctors d on d.doctoralia_id = r.doctoralia_id
    join public.providers p on p.id = d.provider_id and p.status = 'live'
    left join public.review_embeddings e on e.review_id = r.id
    cross join lateral (select regexp_split_to_array(btrim(coalesce(r.author, '')), '\s+') as t) tk
    where p.id = p_provider_id
      and length(btrim(r.body)) >= 5
    order by r.published_at desc nulls last, r.id
    limit greatest(1, least(coalesce(p_limit, 10), 20));
$function$;
revoke all on function public.provider_reviews(uuid, integer) from public;
grant execute on function public.provider_reviews(uuid, integer) to anon, authenticated;
