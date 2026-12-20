-- LOCAL DOCKER ONLY. The login the local API uses. Never run against AWS:
-- there the API signs in with IAM database auth, not a password.
do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'messaging_api') then
        create role messaging_api login password 'localdev' in role messaging_app;
    end if;
end $$;
