-- Confirmation numbers, and an e-mail that says when and where (ADR 0025).
--
--   appointments.number      given when the clinic confirms, such as K7M4-Q2XR. An appointment moved to
--                            another time keeps the one it had, so what the patient wrote down still finds it.
--   privacy notice of 31 Dec it says that the e-mail about a confirmed appointment has the clinic, the
--                            time, the doctor and that number, and that the e-mail company receives them.
--   confirmation_language()  whether this patient agreed to that, and the language they read it in.
--                            Whoever hasn't gets the e-mail that says only that there is news, as before.
--
-- A number opens nothing: it is for a person to read out, and whoever has it still has to sign in.
--
-- Safe to run twice. Needs 0002_appointments.sql.

-- As in 0002: for a week the wording before still counts, so nobody is stopped while the site goes out.
insert into messaging.privacy_notices (version, only_from) values ('2026-12-31', now() + interval '7 days') on conflict do nothing;

alter table messaging.appointments add column if not exists number text;

-- The number of the one it takes the place of, else a new one: drawn at random, so it says nothing about
-- how many a clinic has. No vowels (it spells nothing) and nothing that reads like something else: 0, 1, I, L, O.
create or replace function messaging.confirmation_number(p_moves uuid)
returns text language plpgsql volatile security definer set search_path = messaging, pg_temp
as $$
declare
    letters constant text := '23456789BCDFGHJKMNPQRSTVWXYZ';
    found   text;
begin
    select v.number into found from messaging.appointments v where v.id = p_moves;
    while found is null loop
        select string_agg(substr(letters, 1 + floor(random() * length(letters))::int, 1), '') into found from generate_series(1, 8);
        found := left(found, 4) || '-' || right(found, 4);
        if exists (select 1 from messaging.appointments v where v.number = found) then
            found := null;
        end if;
    end loop;
    return found;
end $$;

-- Whatever confirms it: no way to be confirmed without a number.
create or replace function messaging.number_confirmed()
returns trigger language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    new.number := messaging.confirmation_number(new.moves_id);
    return new;
end $$;
drop trigger if exists appointments_number on messaging.appointments;
create trigger appointments_number
    before insert or update of status on messaging.appointments
    for each row when (new.status = 'confirmed' and new.number is null)
    execute function messaging.number_confirmed();

-- Those confirmed before there were numbers, the older first: one that was moved passes its own on.
do $$
declare
    v record;
begin
    for v in select id, moves_id from messaging.appointments where starts_at is not null and number is null order by created_at, id loop
        update messaging.appointments set number = messaging.confirmation_number(v.moves_id) where id = v.id;
    end loop;
end $$;

alter table messaging.appointments drop constraint if exists appointments_numbered;
alter table messaging.appointments add constraint appointments_numbered check (
    (number is null or number ~ '^[2-9B-DF-HJKMNP-TV-Z]{4}-[2-9B-DF-HJKMNP-TV-Z]{4}$') and (status <> 'confirmed' or number is not null));
-- One number, one appointment, however many times it was moved.
create unique index if not exists appointments_number_idx on messaging.appointments (number) where moves_id is null;
create index if not exists appointments_find_number_idx on messaging.appointments (provider_id, number text_pattern_ops) where number is not null;

-- For the step this person just took (appointment_step() in 0002): a confirmation whose patient agreed to
-- having it in an e-mail, and in which language they read that; null for any other.
create or replace function messaging.confirmation_language(p_id uuid)
returns text language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    v messaging.appointments%rowtype := messaging.appointment_step(p_id);
begin
    return (select case when c.kind = 'given' and c.notice_version >= '2026-12-31' and v.status = 'confirmed' then c.language end
              from messaging.consents c where c.user_id = v.patient_user_id order by c.id desc limit 1);
end $$;

revoke all on function messaging.confirmation_number(uuid), messaging.number_confirmed(), messaging.confirmation_language(uuid) from public;
-- confirmation_number() and number_confirmed() are for the trigger above only.
grant execute on function messaging.confirmation_language(uuid) to messaging_app;
