// A clinic's doctors: the doctor listings with an active link to the clinic in Supabase
// (clinic_practitioners). The messaging database can't see Supabase, so the API checks
// here that a doctor really works at the clinic before connecting them to a patient.
// Only public columns are read (the link and the listing's name), never contact details.
import { DEMO_LISTINGS } from './demo.js';
import { unavailable } from './errors.js';

export interface ClinicDoctor {
    doctorId: string;
    name: string | null;
}

export interface ClinicDoctors {
    list(clinicId: string): Promise<ClinicDoctor[]>;
}

/** LOCAL DEMO ONLY: Dr. López and Dra. Ruiz work at Clínica Demo Juárez (seed.sql). */
const DEMO_LINKS: Readonly<Record<string, readonly string[]>> = {
    'c1000000-0000-4000-8000-000000000001': [
        'd1000000-0000-4000-8000-000000000001',
        'd1000000-0000-4000-8000-000000000002',
    ],
};

export function demoDoctors(): ClinicDoctors {
    return {
        async list(clinicId) {
            return (DEMO_LINKS[clinicId] ?? []).map((doctorId) => ({ doctorId, name: DEMO_LISTINGS[doctorId] ?? null }));
        },
    };
}

export function supabaseDoctors(opts: { url: string; anonKey: string; fetch?: typeof fetch; ttlMs?: number }): ClinicDoctors {
    const doFetch = opts.fetch ?? globalThis.fetch;
    const ttlMs = opts.ttlMs ?? 60_000;
    const cache = new Map<string, { doctors: ClinicDoctor[]; expires: number }>();

    async function get(path: string): Promise<Record<string, unknown>[]> {
        let res: Response;
        try {
            res = await doFetch(`${opts.url}${path}`, {
                headers: { apikey: opts.anonKey, Authorization: `Bearer ${opts.anonKey}`, Accept: 'application/json' },
                signal: AbortSignal.timeout(5_000),
            });
        } catch {
            throw unavailable('Supabase');
        }
        const rows = res.ok ? await res.json().catch(() => null) : null;
        if (!Array.isArray(rows)) throw unavailable('Supabase');
        return rows as Record<string, unknown>[];
    }

    return {
        async list(clinicId) {
            const hit = cache.get(clinicId);
            if (hit && hit.expires > Date.now()) return hit.doctors;
            const links = await get(`/rest/v1/clinic_practitioners?select=practitioner_id&clinic_id=eq.${clinicId}&status=eq.active&order=sort`);
            const ids = links.map((l) => l.practitioner_id).filter((v): v is string => typeof v === 'string');
            const names = ids.length ? await get(`/rest/v1/providers?select=id,name&id=in.(${ids.join(',')})`) : [];
            const nameOf = new Map(names.map((p) => [p.id as string, typeof p.name === 'string' ? p.name : null]));
            const doctors = ids.map((doctorId) => ({ doctorId, name: nameOf.get(doctorId) ?? null }));
            cache.set(clinicId, { doctors, expires: Date.now() + ttlMs });
            if (cache.size > 5_000) cache.clear();
            return doctors;
        },
    };
}
