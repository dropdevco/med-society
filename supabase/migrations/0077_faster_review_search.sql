-- Smart search stops timing out: read a small copy of the review vectors first.
--
-- match_reviews (0022) compared the question with every review vector of the
-- region. The comparing is quick (about 30 ms for all 22,000), but the vectors
-- fill 71 MB, and whenever that is not in memory the database needs 5 to 15
-- seconds to bring it back. The limit is 8 s, so the search failed and the page
-- said there were no doctors.
--
-- Now:
--   1. public.review_search_bits holds one bit per vector dimension (about 5 MB
--      in all). It picks the 800 nearest reviews of the region.
--   2. Only those 800 full vectors are read, to rank them exactly as before.
--
-- Measured on the 15,614 Tijuana reviews with 20 patient-style questions in both
-- languages: the 800 hold 99.1% of the old top 40 (97.5% in the worst case), in
-- the old order. With 400 it was 95.9% and 82.5%, so do not lower it.
--
-- Unchanged: the signature, the columns, and the rule of 0022 that the region is
-- filtered BEFORE ranking, so one region's reviews never crowd out the other's.
--
-- Rollback: re-run the match_reviews definition from 0022 as `create or replace`,
-- then: drop trigger review_search_bits_sync on public.review_embeddings;
--       drop function public.review_search_bits_sync();
--       drop table public.review_search_bits;
--       drop index public.providers_live_region_id_idx;

create table public.review_search_bits (
    review_id   uuid primary key references public.review_embeddings (review_id) on delete cascade,
    provider_id uuid not null,
    bits        bit(1024) not null
);
comment on table public.review_search_bits is
    'One bit per dimension of review_embeddings.embedding, kept by a trigger. Read only by match_reviews().';

-- Server only, like review_embeddings: no policies, no grants.
alter table public.review_search_bits enable row level security;
revoke all on public.review_search_bits from public, anon, authenticated;
grant select on public.review_search_bits to service_role;

create function public.review_search_bits_sync()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
    if new.embedding is null or new.provider_id is null then
        delete from public.review_search_bits where review_id = new.review_id;
    else
        insert into public.review_search_bits (review_id, provider_id, bits)
        values (new.review_id, new.provider_id, binary_quantize(new.embedding)::bit(1024))
        on conflict (review_id) do update set provider_id = excluded.provider_id, bits = excluded.bits;
    end if;
    return null;
end $$;
revoke all on function public.review_search_bits_sync() from public, anon, authenticated;

-- Trigger first, then the fill, so a row written in between is not missed.
create trigger review_search_bits_sync
    after insert or update of embedding, provider_id on public.review_embeddings
    for each row execute function public.review_search_bits_sync();

insert into public.review_search_bits (review_id, provider_id, bits)
select review_id, provider_id, extensions.binary_quantize(embedding)::bit(1024)
  from public.review_embeddings
 where embedding is not null and provider_id is not null
on conflict (review_id) do nothing;

-- Which listings are live in a region, without opening the (wide) listing rows.
create index if not exists providers_live_region_id_idx
    on public.providers (region, id) where status = 'live';

analyze public.review_search_bits;

create or replace function public.match_reviews(
    query_embedding extensions.vector(1024),
    p_region        text,
    match_count     int default 40
)
returns table (
    review_id   uuid,
    provider_id uuid,
    body        text,
    body_es     text,
    body_en     text,
    source_lang text,
    rating      numeric,
    symptoms    text[],
    outcome     text,
    similarity  double precision,
    region      text
)
language sql stable
set search_path = public, extensions
as $$
    with near as materialized (
        select b.review_id, p.region
        from public.review_search_bits b
        join public.providers p on p.id = b.provider_id
        where p.region = p_region
          and p.status = 'live'
        order by b.bits <~> binary_quantize(query_embedding::halfvec(1024))::bit(1024)
        limit 800   -- a constant, so the planner knows to fetch these by key
    )
    select e.review_id, e.provider_id, r.body, e.body_es, e.body_en, e.source_lang,
           r.rating, e.symptoms, e.outcome,
           1 - (e.embedding <=> query_embedding::halfvec(1024)) as similarity,
           near.region
    from near
    join public.review_embeddings e on e.review_id = near.review_id
    join public.doctoralia_reviews r on r.id = e.review_id
    order by e.embedding <=> query_embedding::halfvec(1024)
    limit least(match_count, 200);
$$;

-- `create or replace` keeps the grants of 0022; repeated so this file stands alone.
revoke all on function public.match_reviews(extensions.vector, text, int) from public, anon, authenticated;
