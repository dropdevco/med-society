-- Bariatric surgery and general surgery as specialties of their own.
--
-- Both were filed under 'general' (Primary & Family Care). The keys live in the
-- Specialty union in src/types/provider.ts; providers.specialty is a plain
-- text[], so this only teaches the whitelists that would otherwise turn a
-- self-listed one back into 'general' (same step as 0028 and 0070). It re-tags
-- no rows: apply it any time, and re-tag listings only after the app that knows
-- the keys is deployed.
--
-- Appends to the list 0070 ended with. Run it after 0070.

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
        if to_regprocedure(fn) is null then continue; end if;
        def := pg_get_functiondef(to_regprocedure(fn));
        if def like '%''bariatric_surgery''%' then continue; end if;
        if position('''thoracic_pulmonology'')' in def) = 0 then
            raise exception 'specialty whitelist not found in % (apply 0070 first)', fn;
        end if;
        execute replace(def, '''thoracic_pulmonology'')', '''thoracic_pulmonology'', ''bariatric_surgery'', ''general_surgery'')');
    end loop;
end $$;
