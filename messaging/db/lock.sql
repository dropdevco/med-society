-- Before the migrations, in the same transaction (infra/migrate.sh): takes every table there is. Taken one by
-- one as the migrations come to them, they could wait in a circle with somebody booking at that moment, and the
-- whole release would be undone.
--
-- visits first, as a booking does: whoever is halfway finishes, and the next ones wait here. Where it is a
-- circle all the same, this lets go of everything well before Postgres (after 1 second) would end one of the
-- two, and tries again, for a minute.
do $$
declare
    tables text := (select string_agg(format('%I.%I', schemaname, tablename), ', ' order by tablename <> 'visits', tablename) from pg_tables where schemaname = 'messaging');
    until  timestamptz := clock_timestamp() + interval '1 minute';
    before text := current_setting('lock_timeout');
begin
    if tables is null then
        return;
    end if;
    perform set_config('lock_timeout', '300ms', true);
    loop
        begin
            execute 'lock table ' || tables || ' in access exclusive mode';
            exit;
        exception when lock_not_available then
            if clock_timestamp() > until then
                raise exception 'the tables were in use for a whole minute; nothing was applied. Run it again.' using errcode = '55P03';
            end if;
            perform pg_sleep(0.05 + random() * 0.1);
        end;
    end loop;
    perform set_config('lock_timeout', before, true);
end $$;
