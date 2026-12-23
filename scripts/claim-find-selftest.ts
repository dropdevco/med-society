/**
 * Checks for the find-and-claim page (/claim): what the search box treats as a
 * cédula or a name (src/lib/findClaimRules.ts), and api/claim-find.ts, which
 * answers a cédula with the listings of the registry doctor holding it.
 * Runs the real handler with `fetch` stubbed, so nothing reaches Supabase.
 * Every person and number here is made up.
 *
 *   npx tsx scripts/claim-find-selftest.ts
 */
import handler, { normalizeCedula, resetRateLimit } from '../api/claim-find';
import { queryKind, toListings } from '../src/lib/findClaimRules';

process.env.VITE_SUPABASE_URL = 'https://stub.supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-test';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

// ── what the search box sends where ─────────────────────────────────────────
check('7 digits is a cédula', queryKind('1234567') === 'cedula');
check('a cédula typed with spaces or dashes is a cédula', queryKind(' 12-345 678 ') === 'cedula');
check('5 digits is too short to search', queryKind('12345') === 'short');
check('10 digits is not a cédula (a phone number)', queryKind('6641234567') === 'short');
check('a name is a name', queryKind('Dra. Ana López') === 'name');
check('two letters are too short', queryKind(' Al ') === 'short');
check('an accented name counts its letters', queryKind('Íñi') === 'name');
check('normalizeCedula keeps digits only', normalizeCedula('12 345.678') === '12345678');
check('normalizeCedula refuses a partial number', normalizeCedula('12345') === null);
check('normalizeCedula refuses a pattern', normalizeCedula('123*') === null && normalizeCedula('1234567,1') === null);

const cleaned = toListings([
    { id: 'a', name: 'Uno', address: 'Calle 1', city: 'Tijuana', specialty: ['dentist'], imageUrl: null, owned: false, phone: '664', email: 'x@y.z', score: 0.9 },
    { id: 'a', name: 'Uno again' },
    { name: 'no id' },
    null,
]);
check('toListings drops duplicates and rows without an id', cleaned.length === 1);
check('toListings keeps no field beyond the public ones', JSON.stringify(Object.keys(cleaned[0]).sort())
    === JSON.stringify(['address', 'city', 'id', 'imageUrl', 'name', 'owned', 'specialty']), Object.keys(cleaned[0]));

// ── the stubbed database ────────────────────────────────────────────────────
const DOCTOR = '11111111-1111-4111-8111-111111111111';
const L1 = '22222222-2222-4222-8222-222222222222';
const L2 = '33333333-3333-4333-8333-333333333333';
const cedulas: Record<string, string> = { '7654321': DOCTOR };
const listings: Record<string, string[]> = { [DOCTOR]: [L1, L2] };
const live = new Set([L1]); // L2 is hidden: it must not come back
const owners = new Set<string>();
let calls: string[] = [];
let failNext = false;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url.pathname + url.search);
    const h = new Headers(init?.headers);
    if (h.get('apikey') !== 'service-test') return new Response('{}', { status: 401 });
    if (failNext) { failNext = false; return new Response('{"message":"down"}', { status: 500 }); }
    const q = url.searchParams;
    const ids = (q.get('id') ?? q.get('provider_id') ?? '').replace(/^in\.\(|\)$/g, '').split(',').filter(Boolean);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    switch (url.pathname) {
        case '/rest/v1/doctor_cedulas': {
            const c = (q.get('cedula') ?? '').replace(/^eq\./, '');
            return json(cedulas[c] ? [{ doctor_id: cedulas[c] }] : []);
        }
        case '/rest/v1/doctor_listings':
            return json((listings[(q.get('doctor_id') ?? '').replace(/^eq\./, '')] ?? []).map((provider_id) => ({ provider_id })));
        case '/rest/v1/providers':
            return json(ids.filter((id) => live.has(id)).map((id) => ({
                id, name: 'Dra. Prueba Inventada', address: 'Av. Ficticia 1', city: 'Tijuana', country: 'MX', specialty: ['dentist'], imageUrl: null,
            })));
        case '/rest/v1/provider_owners':
            return json(ids.filter((id) => owners.has(id)).map((provider_id) => ({ provider_id })));
    }
    throw new Error(`unexpected fetch ${url.pathname}`);
}) as typeof fetch;

let ip = 0;
async function get(query: string, method = 'GET', sameIp = false) {
    if (!sameIp) ip++;
    const url = `/api/claim-find${query}`;
    const req = { method, url, headers: { 'x-forwarded-for': `10.9.0.${ip}` }, query: Object.fromEntries(new URL(url, 'http://x').searchParams) };
    const out: { status: number; json: Record<string, unknown> | null; headers: Record<string, string> } = { status: 0, json: null, headers: {} };
    const res = {
        setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; return res; },
        status(code: number) { out.status = code; return res; },
        json(b: unknown) { out.json = b as Record<string, unknown>; },
    };
    calls = [];
    await handler(req as unknown as Parameters<typeof handler>[0], res as unknown as Parameters<typeof handler>[1]);
    return out;
}

const matches = (o: { json: Record<string, unknown> | null }) => (o.json?.matches ?? []) as Record<string, unknown>[];

{
    const o = await get('?cedula=7654321');
    check('a known cédula answers 200', o.status === 200, o);
    check('only the live listing comes back', matches(o).length === 1 && matches(o)[0].id === L1, matches(o));
    check('the answer is never cached', o.headers['cache-control'] === 'no-store');
    const keys = Object.keys(matches(o)[0] ?? {}).sort();
    check('no contact field, cédula or doctor id in the answer', JSON.stringify(keys)
        === JSON.stringify(['address', 'city', 'country', 'id', 'imageUrl', 'name', 'owned', 'specialty']), keys);
    check('the answer does not echo the cédula or the doctor id', !JSON.stringify(o.json).includes('7654321') && !JSON.stringify(o.json).includes(DOCTOR));
    check('cédula is matched exactly (eq.), never by pattern', calls.some((c) => c.includes('cedula=eq.7654321')) && !calls.some((c) => /like|ilike|fts/.test(c)), calls);
    check('only live listings are asked for', calls.some((c) => c.startsWith('/rest/v1/providers') && c.includes('status=eq.live')), calls);
    check('the providers read names its columns (no select=*)', calls.some((c) => c.startsWith('/rest/v1/providers') && c.includes('select=id,name,address,city,country,specialty,imageUrl')), calls);
}
{
    owners.add(L1);
    const o = await get('?cedula=7654321');
    check('a listing with a team says owned', matches(o)[0]?.owned === true, matches(o));
    owners.clear();
}
{
    const o = await get('?cedula=1112223');
    check('an unknown cédula answers 200 with no matches', o.status === 200 && matches(o).length === 0, o);
    check('an unknown cédula reads nothing else', calls.length === 1, calls);
}
{
    const o = await get('?cedula=12345');
    check('a partial cédula is refused before any read', o.status === 400 && calls.length === 0, o);
    const p = await get('?cedula=1234567*');
    check('a wildcard is refused', p.status === 400 && calls.length === 0, p);
    const q = await get('');
    check('no cédula is refused', q.status === 400, q);
}
{
    const o = await get('?cedula=7654321', 'POST');
    check('only GET', o.status === 405, o);
}
{
    failNext = true;
    const errors: unknown[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => { errors.push(a); };
    const o = await get('?cedula=7654321');
    console.error = orig;
    check('a database failure answers 503, never "no matches"', o.status === 503 && o.json?.error === 'unavailable', o);
    check('the failure log does not contain the cédula', !JSON.stringify(errors).includes('7654321'), errors);
}
{
    resetRateLimit();
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await get('?cedula=1112223', 'GET', true)).status;
    check('the 31st lookup from one address in 10 minutes is refused', last === 429, last);
    const other = await get('?cedula=1112223');
    check('another address is still answered', other.status === 200, other);
}
{
    const saved = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const orig = console.error;
    console.error = () => {};
    const o = await get('?cedula=7654321');
    console.error = orig;
    process.env.SUPABASE_SERVICE_ROLE_KEY = saved;
    check('without the service key it answers 503', o.status === 503, o);
}

if (failures) {
    console.log(`\n${failures} check(s) failed`);
    process.exit(1);
}
console.log('\nclaim-find: all passing');
