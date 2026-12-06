-- Exercises migration 0071 on top of 0068 to 0070, with made-up people. Each statement runs on its own, as
-- PostgREST runs each call. "ok: …" is a passed check; "FAIL: …" fails the run.
set search_path = "$user", public, extensions;

create function pg_temp.ok(l text, c boolean) returns void language plpgsql as $$
begin if c is true then raise notice 'ok: %', l; else raise notice 'FAIL: %', l; end if; end $$;

-- A statement that must be refused, optionally as a role; the error text must contain m.
create function pg_temp.refused(l text, q text, m text, r text default null) returns void language plpgsql as $$
declare got text;
begin
    begin
        if r is not null then execute 'set local role ' || r; end if;
        execute q;
        got := 'no error';
    exception when others then got := sqlerrm;
    end;
    if r is not null then execute 'reset role'; end if;
    perform pg_temp.ok(l || ' [' || got || ']', got like '%' || m || '%');
end $$;

-- A statement that returns jsonb, run as anon (what a connector call is).
create function pg_temp.as_anon_call(q text) returns jsonb language plpgsql as $$
declare out jsonb;
begin
    set local role anon;
    execute q into out;
    reset role;
    return out;
end $$;

create function pg_temp.persona(u uuid) returns void language plpgsql as $$
begin
    perform set_config('request.jwt.claim.sub', coalesce(u::text, ''), false);
    perform set_config('request.jwt.claims', case when u is null then '{"role":"anon"}' else jsonb_build_object('sub', u, 'role', 'authenticated')::text end, false);
end $$;

create function pg_temp.doc(n text, e text) returns jsonb language sql as $$
    select jsonb_build_object('kind', 'new', 'name', n, 'specialty', '["dentist"]'::jsonb, 'region', 'elpaso-juarez', 'country', 'MX',
                              'city', 'Ciudad Juárez', 'email', e, 'languages', '["es"]'::jsonb, 'lat', 10, 'lng', 10);
$$;

create temp table kv (k text primary key, v text);

insert into auth.users (id, email, email_confirmed_at) values
    ('00000000-0000-0000-0000-00000000000a', 'ana.admin@example.test', now()),
    ('00000000-0000-0000-0000-00000000000b', 'beto.admin@example.test', now()),
    ('00000000-0000-0000-0000-00000000000c', 'carla.teammate@example.test', now()),
    ('00000000-0000-0000-0000-00000000000d', 'dana.unconfirmed@example.test', null);
insert into public.app_admins (email) values ('ana.admin@example.test'), ('beto.admin@example.test'), ('dana.unconfirmed@example.test');

-- ── Keys ────────────────────────────────────────────────────────────────────
select pg_temp.persona('00000000-0000-0000-0000-00000000000a');
insert into kv select 'keyA', public.admin_connector_key_create('Ana laptop') ->> 'key';
select pg_temp.persona('00000000-0000-0000-0000-00000000000b');
insert into kv select 'keyB', public.admin_connector_key_create('Beto laptop') ->> 'key';
select pg_temp.persona(null);
select pg_temp.ok('a key is msd_ and 64 hex characters', (select v ~ '^msd_[0-9a-f]{64}$' from kv where k = 'keyA'));
select pg_temp.ok('only the hash is stored, never the key', (select count(*) = 0 from public.admin_connector_keys, kv where k = 'keyA' and key_hash = v)
    and (select count(*) = 1 from public.admin_connector_keys, kv where k = 'keyA' and key_hash = encode(extensions.digest(v, 'sha256'), 'hex')));

select pg_temp.persona('00000000-0000-0000-0000-00000000000c');
select pg_temp.refused('a non-admin cannot create a key', $$select public.admin_connector_key_create('x')$$, 'not_admin');
select pg_temp.refused('a non-admin cannot list keys', $$select public.admin_connector_keys()$$, 'not_admin');
select pg_temp.persona('00000000-0000-0000-0000-00000000000d');
select pg_temp.refused('an admin whose e-mail is unconfirmed cannot create a key', $$select public.admin_connector_key_create('x')$$, 'not_admin');
select pg_temp.persona(null);
select pg_temp.refused('anon cannot call key creation at all', $$select public.admin_connector_key_create('x')$$, 'permission denied', 'anon');
select pg_temp.refused('anon cannot read the key table', $$select * from public.admin_connector_keys$$, 'permission denied', 'anon');
select pg_temp.refused('a signed-in user cannot read the key table', $$select * from public.admin_connector_keys$$, 'permission denied', 'authenticated');
select pg_temp.refused('a signed-in user cannot read the log', $$select * from public.admin_connector_log$$, 'permission denied', 'authenticated');
select pg_temp.refused('nobody can call connector_actor directly', $$select public.connector_actor('x')$$, 'permission denied', 'anon');
select pg_temp.refused('anon cannot call admin_doctor_submit directly', $$select public.admin_doctor_submit('{"kind":"new"}')$$, 'permission denied', 'anon');
select pg_temp.refused('anon cannot call admin_doctor_lookup directly', $$select * from public.admin_doctor_lookup('x')$$, 'permission denied', 'anon');

select pg_temp.persona('00000000-0000-0000-0000-00000000000a');
select pg_temp.ok('the key list has state and no secret', public.admin_connector_keys()::text like '%"state": "active"%'
    and public.admin_connector_keys()::text not like '%key_hash%' and public.admin_connector_keys()::text not like '%msd_%');
select pg_temp.persona(null);

-- ── The connector: key as the credential ────────────────────────────────────
select pg_temp.ok('whoami with a good key names it', (select pg_temp.as_anon_call(format('select public.connector_whoami(%L)', v)) ->> 'label' = 'Ana laptop' from kv where k = 'keyA'));
select pg_temp.ok('the caller is not left changed after a connector call', auth.uid() is null);
select pg_temp.refused('a wrong key is refused', $$select public.connector_whoami('msd_0000')$$, 'bad_key', 'anon');
select pg_temp.refused('a key with one character changed is refused', (select format('select public.connector_whoami(%L)', left(v, 67) || case when right(v, 1) = 'a' then 'b' else 'a' end) from kv where k = 'keyA'), 'bad_key', 'anon');
select pg_temp.refused('an empty key is refused', $$select public.connector_doctor_lookup(null, 'Prueba')$$, 'bad_key', 'anon');

select pg_temp.ok('lookup before anything exists finds nobody', (select jsonb_array_length(pg_temp.as_anon_call(format('select public.connector_doctor_lookup(%L, %L)', v, 'Dra. Prueba Uno'))) = 0 from kv where k = 'keyA'));

-- create (a map pin sent by the caller is ignored)
insert into kv select 'create1', pg_temp.as_anon_call(format('select public.connector_doctor_submit(%L, %L::jsonb)', (select v from kv where k = 'keyA'), pg_temp.doc('Dra. Prueba Uno', 'uno@example.test')))::text;
select pg_temp.ok('a new doctor is created', (select v::jsonb ->> 'status' = 'ok' and (v::jsonb ->> 'repeat') is null from kv where k = 'create1'));
select pg_temp.ok('the listing is live, source outreach, pin on the city centre not the sent pin', (
    select p.status = 'live' and p.source = 'outreach' and round(p.lat::numeric, 2) = 31.69 and round(p.lng::numeric, 2) = -106.42
      from public.providers p, kv where kv.k = 'create1' and p.id = (kv.v::jsonb ->> 'provider_id')::uuid));
select pg_temp.ok('the request names the admin who owns the key', (
    select r.requested_by = '00000000-0000-0000-0000-00000000000a' and r.requester_email = 'ana.admin@example.test' and r.status = 'to_check'
      from public.doctor_requests r, kv where kv.k = 'create1' and r.id = (kv.v::jsonb ->> 'request_id')::uuid));
select pg_temp.ok('nothing is e-mailed', (select count(*) = 0 from public.doctor_request_emails));
select pg_temp.ok('the use is logged', (select count(*) = 1 from public.admin_connector_log where action = 'create'));

-- the same again: same request, not counted twice
insert into kv select 'create1b', pg_temp.as_anon_call(format('select public.connector_doctor_submit(%L, %L::jsonb)', (select v from kv where k = 'keyA'), pg_temp.doc('Dra. Prueba Uno', 'uno@example.test')))::text;
select pg_temp.ok('the same doctor again is a repeat of the same request', (select (b.v::jsonb ->> 'repeat') = 'true' and b.v::jsonb ->> 'request_id' = a.v::jsonb ->> 'request_id' from kv a, kv b where a.k = 'create1' and b.k = 'create1b'));
select pg_temp.ok('a repeat is not logged again', (select count(*) = 1 from public.admin_connector_log where action = 'create'));

-- duplicate: same name and city, other e-mail
select pg_temp.ok('the same name in the same city stops as a duplicate', (select pg_temp.as_anon_call(format('select public.connector_doctor_submit(%L, %L::jsonb)', v, pg_temp.doc('Dra. Prueba Uno', 'otro@example.test'))) ->> 'status' = 'duplicate' from kv where k = 'keyA'));
select pg_temp.ok('a duplicate creates nothing', (select count(*) = 1 from public.providers));

-- lookup finds it
select pg_temp.ok('lookup by name finds the new listing', (select (pg_temp.as_anon_call(format('select public.connector_doctor_lookup(%L, %L)', k.v, 'Dra. Prueba Uno')) -> 0 ->> 'id')::uuid = (c.v::jsonb ->> 'provider_id')::uuid from kv k, kv c where k.k = 'keyA' and c.k = 'create1'));
select pg_temp.ok('lookup by e-mail finds it too', (select jsonb_array_length(pg_temp.as_anon_call(format('select public.connector_doctor_lookup(%L, null, null, %L)', v, 'uno@example.test'))) >= 1 from kv where k = 'keyA'));

-- open an existing listing that has no request yet (key B: a second admin)
insert into public.providers (name, specialty, country, city, address, lat, lng, source, status)
    values ('Dr. Importado Prueba', '{dentist}', 'MX', 'Ciudad Juárez', 'Ciudad Juárez', 31.69, -106.42, 'doctoralia', 'live');
insert into kv select 'open1', pg_temp.as_anon_call(format('select public.connector_doctor_submit(%L, %L::jsonb)', (select v from kv where k = 'keyB'),
    jsonb_build_object('kind', 'existing', 'provider_id', (select id from public.providers where name = 'Dr. Importado Prueba'), 'email', 'imp@example.test')))::text;
select pg_temp.ok('an existing listing is opened', (select v::jsonb ->> 'status' = 'ok' and (v::jsonb ->> 'repeat') is null from kv where k = 'open1'));
select pg_temp.ok('opening one is logged as open, for key B', (select count(*) = 1 from public.admin_connector_log l join public.admin_connector_keys k on k.id = l.key_id where l.action = 'open' and k.label = 'Beto laptop'));
select pg_temp.ok('opening one that already has a request is a repeat', (select pg_temp.as_anon_call(format('select public.connector_doctor_submit(%L, %L::jsonb)', (select v from kv where k = 'keyB'),
    jsonb_build_object('kind', 'existing', 'provider_id', (select v::jsonb ->> 'provider_id' from kv where k = 'create1'))))  ->> 'repeat' = 'true'));
select pg_temp.refused('an unknown action is refused', (select format('select public.connector_doctor_submit(%L, %L::jsonb)', v, '{"kind":"hide"}') from kv where k = 'keyA'), 'bad_kind', 'anon');
select pg_temp.refused('the rules of 0068 still apply: no e-mail', (select format('select public.connector_doctor_submit(%L, %L::jsonb)', v, (pg_temp.doc('Dr. Sin Correo', 'x@example.test') - 'email')::text) from kv where k = 'keyA'), 'need_email', 'anon');
select pg_temp.refused('the rules of 0068 still apply: no specialty', (select format('select public.connector_doctor_submit(%L, %L::jsonb)', v, (pg_temp.doc('Dr. Sin Area', 'y@example.test') || '{"specialty":[]}')::text) from kv where k = 'keyA'), 'bad_specialty', 'anon');
select pg_temp.ok('the specialty list of 0070 is in force', (select pg_temp.as_anon_call(format('select public.connector_doctor_submit(%L, %L::jsonb)', v, (pg_temp.doc('Dr. Pecho Prueba', 'z@example.test') || '{"specialty":["thoracic_pulmonology"]}')::text)) ->> 'status' = 'ok' from kv where k = 'keyA'));

-- ── Revoking, expiring, losing admin ────────────────────────────────────────
select pg_temp.persona('00000000-0000-0000-0000-00000000000a');
select public.admin_connector_key_revoke(id) from public.admin_connector_keys where label = 'Beto laptop';   -- any admin can revoke any key
select pg_temp.persona(null);
select pg_temp.refused('a revoked key stops working at once', (select format('select public.connector_whoami(%L)', v) from kv where k = 'keyB'), 'bad_key', 'anon');
select pg_temp.persona('00000000-0000-0000-0000-00000000000c');
select pg_temp.refused('a non-admin cannot revoke', $$select public.admin_connector_key_revoke(id) from public.admin_connector_keys limit 1$$, 'not_admin');
select pg_temp.persona(null);

update public.admin_connector_keys set expires_at = now() - interval '1 minute' where label = 'Ana laptop';
select pg_temp.refused('an expired key stops working', (select format('select public.connector_whoami(%L)', v) from kv where k = 'keyA'), 'bad_key', 'anon');
update public.admin_connector_keys set expires_at = now() + interval '90 days' where label = 'Ana laptop';
select pg_temp.ok('and works again once it is not expired (test setup)', (select pg_temp.as_anon_call(format('select public.connector_whoami(%L)', v)) ->> 'label' = 'Ana laptop' from kv where k = 'keyA'));

delete from public.app_admins where email = 'ana.admin@example.test';
select pg_temp.refused('a key stops working when its admin is no longer an admin: whoami', (select format('select public.connector_whoami(%L)', v) from kv where k = 'keyA'), 'not_admin', 'anon');
select pg_temp.refused('a key stops working when its admin is no longer an admin: submit', (select format('select public.connector_doctor_submit(%L, %L::jsonb)', v, pg_temp.doc('Dr. Fuera Prueba', 'f@example.test')::text) from kv where k = 'keyA'), 'not_admin', 'anon');
insert into public.app_admins (email) values ('ana.admin@example.test');

-- ── Limits ──────────────────────────────────────────────────────────────────
insert into public.admin_connector_log (key_id, action) select k.id, 'create' from public.admin_connector_keys k, generate_series(1, 27) where k.label = 'Ana laptop';
select pg_temp.ok('the 30th new listing of the day is allowed', (select pg_temp.as_anon_call(format('select public.connector_doctor_submit(%L, %L::jsonb)', v, pg_temp.doc('Dr. Limite Prueba', 'l1@example.test'))) ->> 'status' = 'ok' from kv where k = 'keyA'));
select pg_temp.refused('the 31st is refused', (select format('select public.connector_doctor_submit(%L, %L::jsonb)', v, pg_temp.doc('Dr. Limite Dos', 'l2@example.test')::text) from kv where k = 'keyA'), 'limit_reached', 'anon');
select pg_temp.ok('lookups are not stopped by the listing limit', (select jsonb_typeof(pg_temp.as_anon_call(format('select public.connector_doctor_lookup(%L, %L)', v, 'Prueba'))) = 'array' from kv where k = 'keyA'));
insert into public.admin_connector_log (key_id, action) select k.id, 'lookup' from public.admin_connector_keys k, generate_series(1, 200) where k.label = 'Ana laptop';
select pg_temp.refused('200 lookups in an hour is the limit', (select format('select public.connector_doctor_lookup(%L, %L)', v, 'Prueba') from kv where k = 'keyA'), 'limit_reached', 'anon');

-- ── Nothing leaks ───────────────────────────────────────────────────────────
select pg_temp.persona(null);
select pg_temp.ok('after all of that, a plain call is still nobody', auth.uid() is null and not public.is_app_admin());
