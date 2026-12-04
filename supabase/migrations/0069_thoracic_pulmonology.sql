-- Thoracic surgery & pulmonology as a specialty of its own.
--
-- Chest surgeons and pulmonologists were filed under 'general' or 'cardiology'.
-- The key lives in the Specialty union in src/types/provider.ts;
-- providers.specialty is a plain text[], so this only teaches the whitelists
-- that would otherwise turn a self-listed one back into 'general' (same step as
-- 0028). It re-tags no rows: apply it any time, and re-tag listings only after
-- the app that knows the key is deployed.

do $$
declare
    fn  text;
    def text;
begin
    foreach fn in array array[
        'public.bh_submit_listing(uuid,text,text[],text,text,text,text,text,text,text,double precision,double precision)',
        'public.practitioner_create(uuid,text,text[])',
        'public.admin_doctor_submit(jsonb)',
        'public.admin_doctor_request_update(uuid,jsonb)'
    ] loop
        -- The admin pair comes from 0068; skip whatever this database lacks.
        if to_regprocedure(fn) is null then continue; end if;
        def := pg_get_functiondef(to_regprocedure(fn));
        if def like '%''thoracic_pulmonology''%' then continue; end if;
        if position('''gastroenterology'')' in def) = 0 then
            raise exception 'specialty whitelist not found in %', fn;
        end if;
        execute replace(def, '''gastroenterology'')', '''gastroenterology'', ''thoracic_pulmonology'')');
    end loop;
end $$;
