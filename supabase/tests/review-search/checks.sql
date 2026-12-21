\set ON_ERROR_STOP on
-- 0077 in a throwaway Postgres: smart search reads a small copy first. Made-up reviews, random vectors.

do $$ begin
    if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
    if not exists (select from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;
create schema if not exists extensions;
create extension if not exists vector schema extensions;
create table public.providers (id uuid primary key, region text, status text not null default 'live');
create table public.doctoralia_reviews (id uuid primary key, body text, rating numeric);
create table public.review_embeddings (
    review_id uuid primary key references public.doctoralia_reviews(id) on delete cascade,
    provider_id uuid references public.providers(id) on delete set null,
    symptoms text[] not null default '{}', outcome text, source_lang text, body_es text, body_en text,
    embedding extensions.halfvec(1024)
);

create function public.random_vec(center int) returns extensions.halfvec language sql volatile as $$
    -- Reviews cluster around topics, as real ones do.
    select array_agg((sin(center * i) + random() * 2 - 1)::real order by i)::extensions.vector(1024)::extensions.halfvec(1024)
    from generate_series(1, 1024) i;
$$;
select setseed(0.42);
insert into public.providers select gen_random_uuid(), case when g % 3 = 0 then 'elpaso-juarez' else 'sandiego-tijuana' end,
    case when g % 10 = 0 then 'hidden' else 'live' end from generate_series(1, 60) g;
insert into public.doctoralia_reviews select gen_random_uuid(), 'review ' || g, 5 from generate_series(1, 3000) g;
insert into public.review_embeddings (review_id, provider_id, embedding)
    select r.id, (select array_agg(id order by id) from public.providers)[1 + (r.rn % 60)], public.random_vec((r.rn % 25)::int)
    from (select id, row_number() over (order by body) rn from public.doctoralia_reviews) r;
update public.review_embeddings set embedding = null where review_id in (select review_id from public.review_embeddings order by review_id limit 5);

\i /migrations/0077_faster_review_search.sql

-- The old way (0022), to compare with.
create function public.exact_ids(q extensions.vector, reg text, n int) returns uuid[] language sql stable set search_path = public, extensions as $$
    select array_agg(review_id order by d) from (
        select e.review_id, e.embedding <=> q::halfvec(1024) d from public.review_embeddings e join public.providers p on p.id = e.provider_id
        where p.region = reg and p.status = 'live' and e.embedding is not null order by 2 limit n) x;
$$;
create function public.new_ids(q extensions.vector, reg text, n int) returns uuid[] language sql stable set search_path = public, extensions as $$
    select array_agg(review_id order by o) from public.match_reviews(q, reg, n) with ordinality m(review_id, provider_id, body, body_es, body_en, source_lang, rating, symptoms, outcome, similarity, region, o);
$$;
create table public.questions as
    select g, case when g % 2 = 0 then 'elpaso-juarez' else 'sandiego-tijuana' end reg, public.random_vec(g)::extensions.vector(1024) q from generate_series(1, 20) g;

select 'the copy holds every review that has a vector and a listing' as check,
  (select count(*) from public.review_search_bits) = (select count(*) from public.review_embeddings where embedding is not null and provider_id is not null) as ok;
select 'the 10 best are the old 10 best, in the same order' as check,
  (select bool_and(public.new_ids(q, reg, 10) = public.exact_ids(q, reg, 10)) from public.questions) as ok;
select 'at least 97% of the old top 40' as check,
  (select avg(cardinality(array(select unnest(public.new_ids(q, reg, 40)) intersect select unnest(public.exact_ids(q, reg, 40)))) / 40.0) >= 0.97 from public.questions) as ok;
select '40 rows, all from the region asked for, all from live listings' as check,
  (select bool_and(n = 40 and good) from public.questions,
     lateral (select count(*) n, bool_and(m.region = reg and p.region = reg and p.status = 'live') good
              from public.match_reviews(q, reg) m join public.providers p on p.id = m.provider_id) x) as ok;
select 'no region, no rows' as check, (select count(*) = 0 from public.questions, lateral public.match_reviews(q, null)) as ok;

-- Kept in step by the trigger.
create table public.pick as select review_id from public.review_embeddings where embedding is not null order by review_id desc limit 1;
update public.review_embeddings set embedding = (select q::extensions.halfvec(1024) from public.questions where g = 1),
    provider_id = (select id from public.providers where region = 'sandiego-tijuana' and status = 'live' limit 1) where review_id = (select review_id from public.pick);
select 'a changed vector is found at once' as check,
  (select (public.new_ids(q, reg, 1))[1] = (select review_id from public.pick) from public.questions where g = 1) as ok;
update public.review_embeddings set provider_id = null where review_id = (select review_id from public.pick);
select 'a review with no listing leaves the copy' as check, not exists (select from public.review_search_bits where review_id = (select review_id from public.pick)) as ok;
delete from public.doctoralia_reviews where id = (select review_id from public.review_search_bits order by 1 limit 1);
select 'a deleted review leaves the copy' as check,
  (select count(*) from public.review_search_bits b left join public.review_embeddings e using (review_id) where e.review_id is null) = 0 as ok;

select 'visitors can read neither the copy nor the search' as check,
  not has_table_privilege('anon', 'public.review_search_bits', 'select') and not has_table_privilege('authenticated', 'public.review_search_bits', 'select')
  and not has_function_privilege('anon', 'public.match_reviews(extensions.vector, text, int)', 'execute')
  and not has_function_privilege('anon', 'public.review_search_bits_sync()', 'execute') as ok;
select 'the server can read the copy' as check, has_table_privilege('service_role', 'public.review_search_bits', 'select') as ok;
