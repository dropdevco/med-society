/**
 * Fills public.hotels.facilities (migration 0060). See docs/hotels.md.
 *
 *   npx tsx scripts/hotels/amenities.ts            # dry run: prints what each hotel would get
 *   npx tsx scripts/hotels/amenities.ts --commit   # writes it
 *   npx tsx scripts/hotels/amenities.ts --only=<hotel id>,<hotel id>   # just these (a newly matched hotel)
 *
 * Two sources, one call each per hotel, spaced out:
 *   - LiteAPI's hotel record (GET /data/hotel) for hotels with a match
 *     (api/hotel-rates.ts LITE_IDS): pool, gym, Wi-Fi, parking and the rest.
 *   - Google Places (New) Place Details with the field mask
 *     `accessibilityOptions` only, for hotels with a google_place_id:
 *     accessibility comes from Google alone (decided 29 Nov 2026, open question H1).
 *
 * When LiteAPI cannot be read for a hotel, its other amenities stay as they were.
 * When Google cannot be read, or has no yes, accessibility is left unset (unknown),
 * so a claim from an older source never lingers. But when Google refuses the key or
 * quota, or every call fails, the run writes nothing at all and exits with an error.
 * Every run
 * has a UUIDv7 run ID, stored with the time on each row it writes. Runs weekly
 * from .github/workflows/hotel-amenities.yml.
 *
 * Needs NUITEE_API_KEY, GOOGLE_PLACES_SERVER_KEY, VITE_SUPABASE_URL and, to write,
 * SUPABASE_SERVICE_ROLE_KEY (the environment, else .env.local). A dry run with no
 * Places key skips accessibility and says so; --commit refuses to run without it.
 */
import * as fs from 'fs';
import * as path from 'path';
import { createClient } from '@supabase/supabase-js';
import { uuidv7 } from '../sources/lib/snapshot';
import { LITE_IDS } from '../../api/hotel-rates';
import {
    ACCESSIBILITY_KEYS, accessibilityFrom, amenitiesOf, facilitiesFrom,
    type AmenityKey, type GoogleAccessibility, type SupplierRecord,
} from '../../src/utils/hotelAmenities';
import { googleRefused } from './googleRefused';

const commit = process.argv.includes('--commit');
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');

function env(name: string, required = true): string | undefined {
    if (process.env[name]) return process.env[name] as string;
    const file = path.resolve('.env.local');
    const line = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/).find((l) => l.startsWith(`${name}=`)) : undefined;
    const value = line?.slice(name.length + 1).trim().replace(/^["']|["']$/g, '');
    if (!value && required) throw new Error(`${name} is not set`);
    return value || undefined;
}

const isAccessibility = (k: string) => (ACCESSIBILITY_KEYS as readonly string[]).includes(k);
const pause = () => new Promise((done) => setTimeout(done, 350));

/** LiteAPI's list for one hotel, accessibility excepted; null when it cannot be read or lists nothing. */
async function fromLiteApi(liteId: string, key: string): Promise<{ keys: AmenityKey[] | null; why: string }> {
    const r = await fetch(`https://api.liteapi.travel/v3.0/data/hotel?hotelId=${encodeURIComponent(liteId)}&timeout=8`, {
        headers: { 'X-API-Key': key }, signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    const record = r?.ok ? ((await r.json()) as { data?: SupplierRecord }).data : undefined;
    if (!record) return { keys: null, why: `no record (${r?.status ?? 'network'})` };
    const keys = facilitiesFrom(record);
    return keys.length ? { keys, why: '' } : { keys: null, why: 'nothing listed' };
}

/** Google's accessibility for one place; null when it cannot be read. An empty list means Google has no yes. */
async function fromGoogle(placeId: string, key: string): Promise<{ keys: AmenityKey[] | null; why: string; status: number }> {
    // The key goes in a header, never the URL, so no error message can carry it.
    const r = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`, {
        headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'accessibilityOptions' }, signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (!r?.ok) return { keys: null, why: `Google ${r?.status ?? 'network'}`, status: r?.status ?? 0 };
    const place = (await r.json()) as { accessibilityOptions?: GoogleAccessibility };
    return { keys: accessibilityFrom(place.accessibilityOptions), why: '', status: 200 };
}

async function main() {
    const runId = uuidv7();
    const liteKey = env('NUITEE_API_KEY') as string;
    const placesKey = env('GOOGLE_PLACES_SERVER_KEY', false);
    if (commit && !placesKey) throw new Error('GOOGLE_PLACES_SERVER_KEY is not set; --commit needs it so accessibility is not left stale');
    const supabase = createClient(env('VITE_SUPABASE_URL') as string, env(commit ? 'SUPABASE_SERVICE_ROLE_KEY' : 'VITE_SUPABASE_ANON_KEY') as string, { auth: { persistSession: false } });
    console.log(`Hotel amenities · run ${runId} · ${commit ? 'COMMIT' : 'dry run (writes nothing)'}`);
    if (!placesKey) console.log('  ! GOOGLE_PLACES_SERVER_KEY not set: accessibility not checked, each hotel keeps what it has');

    const { data, error } = await supabase.from('hotels').select('id, name, google_place_id, facilities').order('name');
    if (error) throw error;
    const hotels = (data ?? []).filter((h) => (LITE_IDS[h.id] || h.google_place_id) && (!only || only.includes(h.id)));

    // Everything is read before anything is written, so a refused key changes no row.
    const updates: { id: string; name: string; facilities: AmenityKey[]; checkedAt: string }[] = [];
    const statuses: number[] = [];
    let unread = 0;
    for (const hotel of hotels) {
        const before: string[] = hotel.facilities ?? [];
        const lite = LITE_IDS[hotel.id] ? await fromLiteApi(LITE_IDS[hotel.id], liteKey) : { keys: null, why: 'no LiteAPI match' };
        let google: { keys: AmenityKey[] | null; why: string } = { keys: null, why: placesKey ? 'no google_place_id' : 'not checked' };
        if (placesKey && hotel.google_place_id) {
            const answer = await fromGoogle(hotel.google_place_id, placesKey);
            statuses.push(answer.status);
            google = answer;
        }

        if (!lite.keys && !google.keys) {
            unread++;
            console.log(`  ✖ ${hotel.name}: nothing read (${lite.why}; ${google.why}), keeps what it has`);
            await pause();
            continue;
        }
        // Each part from its own source. Unread LiteAPI keeps its part; unread Google means
        // unknown (unset), except in a dry run with no Places key, which only shows what is there.
        const supplier = lite.keys ?? before.filter((k) => !isAccessibility(k));
        const access = google.keys ?? (placesKey ? [] : before.filter(isAccessibility));
        const facilities = amenitiesOf({ facilities: [...supplier, ...access] });
        const notes = [lite.keys ? '' : `LiteAPI kept as was: ${lite.why}`, google.keys ? '' : `accessibility ${placesKey ? 'unset' : 'kept as was'}: ${google.why}`].filter(Boolean);
        console.log(`  ${hotel.name}: ${facilities.join(', ') || '(nothing listed)'}${notes.length ? `  [${notes.join('; ')}]` : ''}`);
        updates.push({ id: hotel.id, name: hotel.name, facilities, checkedAt: new Date().toISOString() });
        await pause();
    }

    const refused = googleRefused(statuses);
    if (refused) throw new Error(`${refused}. Nothing written; check GOOGLE_PLACES_SERVER_KEY · run ${runId}`);

    let wrote = 0;
    for (const u of commit ? updates : []) {
        const { error: failedWrite } = await supabase.from('hotels')
            .update({ facilities: u.facilities, facilities_checked_at: u.checkedAt, facilities_run_id: runId })
            .eq('id', u.id);
        if (failedWrite) throw new Error(`${u.name}: ${failedWrite.message}`);
        wrote++;
    }
    console.log(`
${hotels.length} hotels, ${unread} unread, ${statuses.length} Google Place Details calls, ${commit ? `${wrote} written` : 'nothing written'} · run ${runId}`);
}

main().catch((e) => { console.error('✖', e instanceof Error ? e.message : e); process.exit(1); });
