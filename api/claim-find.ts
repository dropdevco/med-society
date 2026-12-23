/**
 * GET /api/claim-find?cedula=1234567
 *
 * The cédula half of the find-and-claim page (/claim): which live listings
 * belong to the doctor who holds this cédula profesional in our registry.
 * Searching by name needs nothing from here; the page calls the public
 * matcher (bh_match_providers) for that.
 *
 * Why a function and not a query from the page: the registry tables
 * (doctor_cedulas, doctor_listings) are not readable with the anon key, and
 * should stay that way. This reads them with the service role and answers only
 * what the public listing pages already show: id, name, address, city,
 * country, specialties, photo, and whether the listing already has a team.
 * Never a phone, an e-mail, a website, the doctor's internal id or any other
 * cédula (AGENTS.md: contact data never comes from bulk reads; doctors.id is
 * internal).
 *
 * Only an exact cédula answers (6 to 9 digits, as doctor_cedulas stores them);
 * there is no partial or prefix match, so the endpoint cannot be used to list
 * cédulas. The cédula itself is never logged or echoed. At most 30 lookups per
 * address in 10 minutes (in memory, so a cold start resets it; that still stops
 * a script walking through numbers).
 *
 * Responds 200 {matches: [...]} (empty when the cédula is not on file),
 * 400 {error: 'bad_cedula'}, 429 {error: 'too_many'}, 503 {error: 'unavailable'}.
 *
 * ── Env (server-only) ─────────────────────────────────────────────────────────
 *   VITE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   already set
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

type Req = IncomingMessage & { query?: Record<string, string | string[] | undefined>; socket?: { remoteAddress?: string } };
type Res = ServerResponse & { status: (code: number) => Res; json: (body: unknown) => void };

export interface CedulaMatch {
    id: string;
    name: string;
    address: string;
    city: string;
    country: string;
    specialty: string[];
    imageUrl: string | null;
    owned: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LISTINGS = 5;

/** The cédula as doctor_cedulas stores it (digits only, 6 to 9), or null. Spaces and dashes are allowed in what was typed. */
export function normalizeCedula(raw: unknown): string | null {
    const s = String(raw ?? '').replace(/[\s.-]/g, '');
    return /^[0-9]{6,9}$/.test(s) ? s : null;
}

const HITS = new Map<string, number[]>();
const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_WINDOW = 30;

function rateLimited(ip: string): boolean {
    const now = Date.now();
    const seen = (HITS.get(ip) || []).filter((t) => now - t < WINDOW_MS);
    if (seen.length >= MAX_PER_WINDOW) return true;
    seen.push(now);
    HITS.set(ip, seen);
    if (HITS.size > 500) {
        for (const [k, v] of HITS) if (!v.some((t) => now - t < WINDOW_MS)) HITS.delete(k);
    }
    return false;
}

/** For the self-test: forget every address seen. */
export function resetRateLimit(): void { HITS.clear(); }

const cfg = () => ({
    url: (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').replace(/\/$/, ''),
    service: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
});

async function rest<T>(c: ReturnType<typeof cfg>, path: string): Promise<T> {
    const r = await fetch(`${c.url}/rest/v1/${path}`, {
        headers: { apikey: c.service, Authorization: `Bearer ${c.service}`, Accept: 'application/json' },
    });
    if (!r.ok) throw new Error(`status_${r.status}`);
    return (await r.json()) as T;
}

/** Live listings of the registry doctor holding this cédula, without contact fields. */
export async function findByCedula(cedula: string): Promise<CedulaMatch[]> {
    const c = cfg();
    if (!c.url || !c.service) throw new Error('not_configured');
    const holders = await rest<{ doctor_id: string }[]>(c, `doctor_cedulas?cedula=eq.${cedula}&select=doctor_id`);
    const doctorId = holders[0]?.doctor_id;
    if (!doctorId || !UUID.test(doctorId)) return [];

    const links = await rest<{ provider_id: string }[]>(c, `doctor_listings?doctor_id=eq.${doctorId}&select=provider_id`);
    const ids = links.map((l) => l.provider_id).filter((id) => UUID.test(id));
    if (ids.length === 0) return [];
    const inList = `in.(${ids.join(',')})`;

    const [rows, owners] = await Promise.all([
        rest<{ id: string; name: string | null; address: string | null; city: string | null; country: string | null; specialty: string[] | null; imageUrl: string | null }[]>(
            c, `providers?id=${inList}&status=eq.live&select=id,name,address,city,country,specialty,imageUrl&order=name&limit=${MAX_LISTINGS}`),
        rest<{ provider_id: string }[]>(c, `provider_owners?provider_id=${inList}&select=provider_id`),
    ]);
    const owned = new Set(owners.map((o) => o.provider_id));
    return rows.map((r) => ({
        id: r.id,
        name: r.name ?? '',
        address: r.address ?? '',
        city: r.city ?? '',
        country: r.country ?? '',
        specialty: r.specialty ?? [],
        imageUrl: r.imageUrl ?? null,
        owned: owned.has(r.id),
    }));
}

export default async function handler(req: Req, res: Res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' });

    const fwd = req.headers['x-forwarded-for'];
    const ip = (Array.isArray(fwd) ? fwd[0] : fwd || '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
    if (rateLimited(ip)) return res.status(429).json({ error: 'too_many' });

    const raw = req.query?.cedula ?? new URL(req.url || '/', 'http://x').searchParams.get('cedula');
    const cedula = normalizeCedula(Array.isArray(raw) ? raw[0] : raw);
    if (!cedula) return res.status(400).json({ error: 'bad_cedula' });

    try {
        return res.status(200).json({ matches: await findByCedula(cedula) });
    } catch (e) {
        // Never the cédula: only what went wrong.
        console.error('claim-find failed:', e instanceof Error ? e.message : 'unknown');
        return res.status(503).json({ error: 'unavailable' });
    }
}
