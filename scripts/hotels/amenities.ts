/**
 * Fills public.hotels.facilities (migration 0060) from LiteAPI's hotel records.
 * See docs/hotels.md.
 *
 *   npx tsx scripts/hotels/amenities.ts            # dry run: prints what each hotel would get
 *   npx tsx scripts/hotels/amenities.ts --commit   # writes it
 *   npx tsx scripts/hotels/amenities.ts --only=<hotel id>,<hotel id>   # just these (a newly matched hotel)
 *
 * One call per hotel that has a LiteAPI match (api/hotel-rates.ts LITE_IDS),
 * spaced out. A hotel whose record cannot be read keeps what it had. Every run
 * has a UUIDv7 run ID, stored with the time on each row it writes.
 *
 * Needs NUITEE_API_KEY, VITE_SUPABASE_URL and, to write, SUPABASE_SERVICE_ROLE_KEY
 * (.env.local).
 */
import * as fs from 'fs';
import * as path from 'path';
import { createClient } from '@supabase/supabase-js';
import { uuidv7 } from '../sources/lib/snapshot';
import { LITE_IDS } from '../../api/hotel-rates';
import { facilitiesFrom, type SupplierRecord } from '../../src/utils/hotelAmenities';

const commit = process.argv.includes('--commit');
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');

function env(name: string): string {
    if (process.env[name]) return process.env[name] as string;
    const file = path.resolve('.env.local');
    const line = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/).find((l) => l.startsWith(`${name}=`)) : undefined;
    const value = line?.slice(name.length + 1).trim().replace(/^["']|["']$/g, '');
    if (!value) throw new Error(`${name} is not set`);
    return value;
}

async function main() {
    const runId = uuidv7();
    const key = env('NUITEE_API_KEY');
    const supabase = createClient(env('VITE_SUPABASE_URL'), env(commit ? 'SUPABASE_SERVICE_ROLE_KEY' : 'VITE_SUPABASE_ANON_KEY'), { auth: { persistSession: false } });
    console.log(`Hotel amenities · run ${runId} · ${commit ? 'COMMIT' : 'dry run (writes nothing)'}`);

    const { data: hotels, error } = await supabase.from('hotels').select('id, name').in('id', Object.keys(LITE_IDS).filter((id) => !only || only.includes(id))).order('name');
    if (error) throw error;

    let wrote = 0, failed = 0;
    for (const hotel of hotels ?? []) {
        const r = await fetch(`https://api.liteapi.travel/v3.0/data/hotel?hotelId=${LITE_IDS[hotel.id]}&timeout=8`, {
            headers: { 'X-API-Key': key }, signal: AbortSignal.timeout(15_000),
        }).catch(() => null);
        const record = r?.ok ? ((await r.json()) as { data?: SupplierRecord }).data : undefined;
        if (!record) { failed++; console.log(`  ✖ ${hotel.name}: no record (${r?.status ?? 'network'})`); continue; }
        const facilities = facilitiesFrom(record);
        console.log(`  ${hotel.name}: ${facilities.join(', ') || '(nothing listed)'}`);
        if (commit && facilities.length) {
            const { error: failedWrite } = await supabase.from('hotels')
                .update({ facilities, facilities_checked_at: new Date().toISOString(), facilities_run_id: runId })
                .eq('id', hotel.id);
            if (failedWrite) throw new Error(`${hotel.name}: ${failedWrite.message}`);
            wrote++;
        }
        await new Promise((done) => setTimeout(done, 350));
    }
    console.log(`\n${hotels?.length ?? 0} hotels with a LiteAPI match, ${failed} unread, ${commit ? `${wrote} written` : 'nothing written'}`);
}

main().catch((e) => { console.error('✖', e instanceof Error ? e.message : e); process.exit(1); });
