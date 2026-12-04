-- Two fixes to the /add-doctor lookup (0068), both found on its first real use.
--
-- 1. It timed out (8 s) on a cold database: it scored the name of every live
--    listing, and looked up the Doctoralia slug and the e-mail without an index.
--    Candidates now come from indexes, and only those are scored.
-- 2. A Doctoralia short link (/z/<code>) was read as the slug "z", so any two
--    short links looked like the same doctor. The code is now the key. A short
--    link cannot be matched against our import records (those hold profile
--    slugs, and nothing is fetched from Doctoralia, ADR 0002); a full profile
--    link can.
--
-- Rollback: re-run the doctor_url_slug and admin_doctor_lookup definitions from
-- 0068, then drop index public.doctoralia_doctors_slug_idx, public.providers_email_norm_idx.

create index if not exists doctoralia_doctors_slug_idx on public.doctoralia_doctors (slug);
create index if not exists providers_email_norm_idx on public.providers (lower(btrim(email))) where email is not null;

-- loads pg_trgm, so its thresholds can be set on the function below
select extensions.similarity('a', 'a');

create or replace function public.doctor_url_slug(p_url text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
    select case
               when lower(s[1]) = 'z' then 'z/' || nullif(s[2], '')      -- short code, case matters
               when lower(s[1]) in ('perfil', 'clinicas') then nullif(lower(s[2]), '')
               else nullif(lower(s[1]), '')
           end
      from (select string_to_array(
                regexp_replace(
                    regexp_replace(btrim(coalesce(p_url, '')), '[?#].*$', ''),
                    '^(https?://)?([a-z0-9-]+\.)*doctoralia\.[a-z.]+/', '', 'i'),
                '/') as s) x
     where btrim(coalesce(p_url, '')) ~* '^(https?://)?([a-z0-9-]+\.)*doctoralia\.[a-z.]+/';
$$;

create or replace function public.admin_doctor_lookup(p_name text default null, p_phone text default null,
                                                      p_email text default null, p_doctoralia text default null)
returns table (id uuid, name text, city text, country text, region text, specialty text[], status text,
               claimed boolean, by_link boolean, score real)
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
set pg_trgm.similarity_threshold = '0.5'
set pg_trgm.strict_word_similarity_threshold = '0.555'   -- 0.5 after the 0.9 weighting below
as $$
#variable_conflict use_column
declare
    v_slug  text := public.doctor_url_slug(p_doctoralia);
    v_name  text := case when length(btrim(coalesce(p_name, ''))) >= 3 then nullif(public.bh_norm(p_name), '') end;
    v_phone text := case when length(public.bh_phone(p_phone)) >= 7 then public.bh_phone(p_phone) end;
    v_email text := nullif(lower(btrim(p_email)), '');
begin
    if not public.is_app_admin() then
        raise exception 'not_admin' using errcode = '42501';
    end if;
    return query
    with candidates as (
        select p.id as pid from public.providers p where v_name is not null and p.name_norm % v_name
        union
        select p.id from public.providers p where length(v_name) >= 5 and v_name <<% p.name_norm
        union
        select p.id from public.providers p where v_phone is not null and p.phone_norm = v_phone
        union
        select p.id from public.providers p where v_email is not null and p.email is not null and lower(btrim(p.email)) = v_email
    ), hits as (
        select dd.provider_id as pid, true as link, 1::real as sc
          from public.doctoralia_doctors dd
         where v_slug is not null and dd.slug = v_slug and dd.provider_id is not null
        union all
        select r.provider_id, true, 1::real
          from public.doctor_requests r
         where v_slug is not null and r.provider_id is not null and public.doctor_url_slug(r.doctoralia_url) = v_slug
        union all
        select p.id, false,
               (greatest(coalesce(similarity(p.name_norm, v_name), 0),
                         case when length(v_name) >= 5 then coalesce(strict_word_similarity(v_name, p.name_norm), 0) * 0.9 else 0 end)
                + case when p.phone_norm = v_phone then 1 else 0 end
                + case when lower(btrim(p.email)) = v_email then 1 else 0 end)::real
          from candidates c
          join public.providers p on p.id = c.pid
    ), best as (
        select h.pid, bool_or(h.link) as link, max(h.sc) as sc from hits h group by h.pid
    )
    select p.id, p.name, p.city, p.country, p.region, p.specialty, p.status,
           exists (select 1 from public.provider_owners o where o.provider_id = p.id),
           b.link, b.sc
      from best b
      join public.providers p on p.id = b.pid
     where b.link or p.status <> 'hidden'
     order by b.link desc, b.sc desc
     limit 8;
end;
$$;
