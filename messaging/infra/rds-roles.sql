-- AWS ONLY (migrate.sh runs it after the migrations). The login the API uses on RDS: no
-- password, it signs in with the server's AWS identity (IAM database auth, ADR 0023).
do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'messaging_api') then
        create role messaging_api login in role messaging_app;
    end if;
end $$;
grant rds_iam to messaging_api;
