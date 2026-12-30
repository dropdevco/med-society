/**
 * LOCAL DEMO ONLY (VITE_MESSAGING_DEMO=on). The invented clinics and doctors of
 * messaging/db/seed.sql as listings, so the real listing page can show them and
 * its message box can write to them. No real clinic, doctor or person; nothing
 * here reaches Supabase. Used only when the demo switch is on.
 */
import type { Provider } from '../types/provider';
import type { ProviderTeam, TeamClinic, TeamDoctor } from '../hooks/useProviderTeam';
import { MESSAGING_DEMO } from '../lib/messaging';

const JUAREZ = 'c1000000-0000-4000-8000-000000000001';
const TIJUANA = 'c1000000-0000-4000-8000-000000000002';
const UNCLAIMED = 'c1000000-0000-4000-8000-000000000003';
const LOPEZ = 'd1000000-0000-4000-8000-000000000001';
const RUIZ = 'd1000000-0000-4000-8000-000000000002';
const SOTO = 'd1000000-0000-4000-8000-000000000003';

function listing(p: Pick<Provider, 'id' | 'name' | 'specialty' | 'country' | 'city' | 'address' | 'lat' | 'lng'> & Partial<Provider>): Provider {
    return {
        rating: 0,
        reviewCount: 0,
        languages: ['es', 'en'],
        languagesConfirmed: true,
        promoted: false,
        verified: false,
        tier: 'basic',
        licensed: false,
        source: 'manual',
        clicks: 0,
        ...p,
    };
}

const PROVIDERS: Provider[] = [
    listing({ id: JUAREZ, kind: 'clinic', name: 'Clínica Demo Juárez', specialty: ['dentist'], country: 'MX', city: 'Ciudad Juárez',
        address: 'Demo address, Ciudad Juárez (invented)', lat: 31.7198, lng: -106.4425, region: 'elpaso-juarez' }),
    listing({ id: TIJUANA, kind: 'clinic', name: 'Dental Demo Tijuana', specialty: ['dentist'], country: 'MX', city: 'Tijuana',
        address: 'Demo address, Tijuana (invented)', lat: 32.5149, lng: -117.0382, region: 'sandiego-tijuana' }),
    listing({ id: UNCLAIMED, kind: 'clinic', name: 'Clínica Demo Sin Reclamar', specialty: ['dentist'], country: 'MX', city: 'Ciudad Juárez',
        address: 'Demo address, Ciudad Juárez (invented)', lat: 31.7298, lng: -106.4525, region: 'elpaso-juarez' }),
    listing({ id: LOPEZ, name: 'Dr. Demo López', specialty: ['dentist'], country: 'MX', city: 'Ciudad Juárez',
        address: 'Clínica Demo Juárez (invented)', lat: 31.7198, lng: -106.4425, region: 'elpaso-juarez' }),
    listing({ id: RUIZ, name: 'Dra. Demo Ruiz', specialty: ['dentist'], country: 'MX', city: 'Ciudad Juárez',
        address: 'Clínica Demo Juárez (invented)', lat: 31.7198, lng: -106.4425, region: 'elpaso-juarez' }),
    listing({ id: SOTO, name: 'Dra. Demo Soto', specialty: ['orthopedics'], country: 'MX', city: 'Tijuana',
        address: 'Demo address, Tijuana (invented)', lat: 32.5249, lng: -117.0282, region: 'sandiego-tijuana' }),
];

const doctor = (p: Provider): TeamDoctor => ({
    id: p.id, name: p.name, specialty: p.specialty, imageUrl: null, city: p.city, rating: null, reviewCount: null, badges: [], serviceNames: [],
});
const clinic = (p: Provider): TeamClinic => ({
    id: p.id, name: p.name, city: p.city, imageUrl: null, specialty: p.specialty, rating: null, reviewCount: null,
});

/** A demo listing by id, or undefined (always undefined when the demo is off). */
export function demoProvider(id: string): Provider | undefined {
    return MESSAGING_DEMO ? PROVIDERS.find((p) => p.id === id) : undefined;
}

/** Who works where among the demo listings: Dr. López and Dra. Ruiz at Clínica Demo Juárez. */
export function demoTeam(id: string): ProviderTeam | undefined {
    if (!MESSAGING_DEMO || !PROVIDERS.some((p) => p.id === id)) return undefined;
    const byId = (x: string) => PROVIDERS.find((p) => p.id === x)!;
    if (id === JUAREZ) return { practitioners: [doctor(byId(LOPEZ)), doctor(byId(RUIZ))], clinics: [] };
    if (id === LOPEZ || id === RUIZ) return { practitioners: [], clinics: [clinic(byId(JUAREZ))] };
    return { practitioners: [], clinics: [] };
}

/** Whether somebody runs a demo listing, as DEMO_PEOPLE in messaging/api has it: only those take appointments. */
export const demoClaimed = (id: string): boolean => [JUAREZ, TIJUANA, SOTO].includes(id);

export const DEMO_LISTING_IDS = PROVIDERS.map((p) => p.id);
