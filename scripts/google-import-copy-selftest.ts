/**
 * The Google importers keep the place ID and drop Google's rating and review
 * count (issue #79, step 3). Google's terms let us store the place ID only; the
 * profile fetches the rating live (google-rating-selftest.ts).
 *
 * Each importer is run as its own process, the way a person runs it, with
 * `fetch` replaced before it loads. Google Places calls get a synthetic answer
 * that carries a rating (4.6 from 212), and Supabase REST calls get synthetic
 * rows. Every write is recorded and checked. No network, no keys:
 *   - scripts/doctoralia/sweep.ts collect --target=san-diego --commit --limit=1
 *     (the staging upsert into google_places_san_diego)
 *   - scripts/doctoralia/promote-google.ts --commit (Juárez → providers)
 *   - scripts/doctoralia/promote-google.ts --target=tijuana-recovery --commit
 *   - scripts/seed-providers.ts (the first Google seed → providers)
 * Cache files the runs add under scripts/.cache and scripts/doctoralia/.cache
 * are removed afterwards; files that were already there are left alone.
 *   npx tsx scripts/google-import-copy-selftest.ts
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RECOVERY_ALLOWLIST } from './doctoralia/recovery-allowlist';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SUPABASE = 'http://supabase.selftest.invalid';
const RATING = 4.6;
const COUNT = 212;

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};

// The stub loads before the importer and answers every fetch it makes.
const STUB = `
import { appendFileSync } from 'node:fs';
const fx = JSON.parse(process.env.SELFTEST_FIXTURES);
const log = (e) => appendFileSync(process.env.SELFTEST_LOG, JSON.stringify(e) + '\\n');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url ?? String(input));
  const method = (init.method ?? 'GET').toUpperCase();
  if (url.hostname === 'maps.googleapis.com') {
    log({ kind: 'google', path: url.pathname, fields: url.searchParams.get('fields') });
    if (url.pathname.endsWith('/textsearch/json')) return json({ status: 'OK', results: [fx.place] });
    if (url.pathname.endsWith('/details/json')) return json({ status: 'OK', result: fx.details });
    return json({ status: 'INVALID_REQUEST' });
  }
  if (url.origin === ${JSON.stringify(SUPABASE)}) {
    const table = url.pathname.replace('/rest/v1/', '');
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    log({ kind: 'supabase', method, table, select: url.searchParams.get('select'), body });
    if (method === 'GET' || method === 'HEAD') return json(fx.tables[table] ?? []);
    return json([], 201);
  }
  log({ kind: 'other', url: url.origin });
  return new Response('not found', { status: 404 });
};
`;

type Logged =
    | { kind: 'google'; path: string; fields: string | null }
    | { kind: 'supabase'; method: string; table: string; select: string | null; body?: unknown }
    | { kind: 'other'; url: string };

const work = mkdtempSync(join(tmpdir(), 'google-import-copy-'));
const stubFile = join(work, 'stub.mjs');
writeFileSync(stubFile, STUB);
const tsx = import.meta.resolve('tsx');

// Cache folders the importers write to: note what is there, remove only what the runs add.
const CACHES = [join(ROOT, 'scripts', '.cache'), join(ROOT, 'scripts', 'doctoralia', '.cache', 'places')];
/** Every file and folder under `dir`, deepest first, so folders come after what they hold. */
const listFiles = (dir: string): string[] => {
    if (!existsSync(dir)) return [];
    return [...readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        return statSync(p).isDirectory() ? listFiles(p) : [p];
    }), dir];
};
const before = new Set(CACHES.flatMap(listFiles));

function runImporter(name: string, script: string, args: string[], fixtures: unknown): Logged[] {
    const logFile = join(work, `${name}.log`);
    writeFileSync(logFile, '');
    const res = spawnSync(process.execPath, ['--import', tsx, '--import', pathToFileURL(stubFile).href, join(ROOT, script), ...args], {
        // Run from an empty folder, so no .env or .env.local is read, with only the settings below.
        cwd: work,
        env: {
            PATH: process.env.PATH ?? '',
            HOME: work,
            VITE_SUPABASE_URL: SUPABASE,
            SUPABASE_SERVICE_ROLE_KEY: 'selftest-not-a-key',
            VITE_GOOGLE_MAPS_API_KEY: 'selftest-not-a-key',
            SELFTEST_FIXTURES: JSON.stringify(fixtures),
            SELFTEST_LOG: logFile,
        },
        encoding: 'utf-8',
        timeout: 60_000,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = `${res.stdout ?? ''}${res.stderr ?? ''}`;
    check(`${name}: the importer ran to the end (exit 0)`, res.status === 0 && !res.error,
        res.error ? String(res.error) : out.split('\n').slice(-8).join('\n'));
    return readFileSync(logFile, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Logged);
}

const writes = (log: Logged[], table: string) =>
    log.flatMap((e) => (e.kind === 'supabase' && e.method === 'POST' && e.table === table
        ? (Array.isArray(e.body) ? e.body : [e.body]) as Record<string, unknown>[]
        : []));
const mentionsCopy = (row: unknown) => JSON.stringify(row).match(new RegExp(`\\b(${RATING}|${COUNT})\\b`));
const noCopy = (rows: Record<string, unknown>[], ratingKey: string, countKey: string, empty: unknown) =>
    rows.length > 0 && rows.every((r) => r[ratingKey] === empty && r[countKey] === empty && !mentionsCopy(r));

try {
    // 1. sweep.ts: a San Diego place whose search and Details answers both carry a rating.
    const sdPlace = {
        place_id: 'selftest-place-sd', name: 'Synthetic Family Clinic', formatted_address: '100 Test St, San Diego, CA 92101, USA',
        geometry: { location: { lat: 32.72, lng: -117.16 } }, rating: RATING, user_ratings_total: COUNT,
        types: ['doctor', 'health'], business_status: 'OPERATIONAL',
    };
    const sdDetails = {
        ...sdPlace, international_phone_number: '+1 619-555-0100', website: 'https://clinic.example',
        address_components: [
            { long_name: 'San Diego', short_name: 'San Diego', types: ['locality'] },
            { long_name: '92101', short_name: '92101', types: ['postal_code'] },
            { long_name: 'United States', short_name: 'US', types: ['country'] },
        ],
    };
    const sweepLog = runImporter('sweep.ts', 'scripts/doctoralia/sweep.ts',
        ['collect', '--target=san-diego', '--commit', '--limit=1', '--refetch'], { place: sdPlace, details: sdDetails, tables: {} });
    const staged = writes(sweepLog, 'google_places_san_diego');
    check('sweep.ts: the place is staged with its place ID', staged.some((r) => r.place_id === 'selftest-place-sd'), staged);
    check('sweep.ts: staged rating and review_count are null, not Google\'s 4.6 from 212', noCopy(staged, 'rating', 'review_count', null), staged);
    check('sweep.ts: contact details from Details are still staged', staged.some((r) => r.phone === '+1 619-555-0100' && r.website === 'https://clinic.example'), staged);

    // 2. promote-google.ts, Juárez: a staged row that still holds an old copy of the rating.
    const stagedRow = {
        place_id: 'selftest-place-jz', name: 'Consultorio Sintético', formatted_address: 'Av. Prueba 1, Ciudad Juárez, Chih., México',
        lat: 31.7, lng: -106.45, phone: '+52 656 555 0100', website: null, rating: RATING, review_count: COUNT,
        types: ['doctor'], business_status: 'OPERATIONAL',
    };
    const promoteLog = runImporter('promote-google.ts (juarez)', 'scripts/doctoralia/promote-google.ts', ['--commit'],
        { place: null, details: null, tables: { google_places_juarez: [stagedRow], providers: [] } });
    const promoted = writes(promoteLog, 'providers');
    check('promote-google.ts (juarez): the listing is inserted with its googlePlaceId',
        promoted.some((r) => r.googlePlaceId === 'selftest-place-jz' && r.source === 'google'), promoted);
    check('promote-google.ts (juarez): rating and reviewCount are 0, not the staged 4.6 from 212', noCopy(promoted, 'rating', 'reviewCount', 0), promoted);
    const stagedReads = promoteLog.filter((e) => e.kind === 'supabase' && e.table === 'google_places_juarez');
    check('promote-google.ts (juarez): the staging read no longer asks for rating or review_count',
        stagedReads.length > 0 && stagedReads.every((e) => e.kind === 'supabase' && !/\b(rating|review_count)\b/.test(e.select ?? '')),
        stagedReads);

    // 3. promote-google.ts, Tijuana recovery houses: the allow-list path inserts its own row shape.
    const recoveryId = RECOVERY_ALLOWLIST['tijuana-recovery'][0].placeId;
    const recoveryRow = { ...stagedRow, place_id: recoveryId, name: 'Casa de Recuperación Sintética', formatted_address: 'Calle Prueba 2, Tijuana, B.C., México', lat: 32.5, lng: -117.01 };
    const recoveryLog = runImporter('promote-google.ts (tijuana-recovery)', 'scripts/doctoralia/promote-google.ts',
        ['--target=tijuana-recovery', '--commit'], { place: null, details: null, tables: { google_places_tijuana: [recoveryRow], providers: [] } });
    const recovery = writes(recoveryLog, 'providers');
    check('promote-google.ts (tijuana-recovery): the house is inserted, pending, with its googlePlaceId',
        recovery.some((r) => r.googlePlaceId === recoveryId && r.status === 'pending'), { recovery, tables: recoveryLog.filter((e) => e.kind === 'supabase').map((e) => e.kind === 'supabase' && e.table) });
    check('promote-google.ts (tijuana-recovery): rating and reviewCount are 0', noCopy(recovery, 'rating', 'reviewCount', 0), recovery);

    // 4. seed-providers.ts: the original seed, one synthetic place for each of its searches.
    const seedPlace = { ...sdPlace, place_id: 'selftest-place-seed', formatted_address: '200 Test Ave, El Paso, TX 79901, USA', geometry: { location: { lat: 31.76, lng: -106.49 } } };
    const seedDetails = {
        ...seedPlace, international_phone_number: '+1 915-555-0100',
        address_components: [{ long_name: 'El Paso', short_name: 'El Paso', types: ['locality'] }, { long_name: 'United States', short_name: 'US', types: ['country'] }],
    };
    const seedLog = runImporter('seed-providers.ts', 'scripts/seed-providers.ts', [], { place: seedPlace, details: seedDetails, tables: { providers: [] } });
    const seeded = writes(seedLog, 'providers');
    check('seed-providers.ts: listings are inserted with their googlePlaceId', seeded.some((r) => r.googlePlaceId === 'selftest-place-seed'), seeded.length);
    check('seed-providers.ts: rating and reviewCount are 0, not Google\'s 4.6 from 212', noCopy(seeded, 'rating', 'reviewCount', 0), seeded.slice(0, 1));

    // Nothing left the machine.
    const other = [...sweepLog, ...promoteLog, ...recoveryLog, ...seedLog].filter((e) => e.kind === 'other');
    check('no call went anywhere but the stubbed Google and Supabase', other.length === 0, other);
} finally {
    for (const f of CACHES.flatMap(listFiles)) if (!before.has(f)) rmSync(f, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
}

if (failures) {
    console.log(`\n${failures} check(s) FAILED`);
    process.exit(1);
}
console.log('\nall checks passed');
