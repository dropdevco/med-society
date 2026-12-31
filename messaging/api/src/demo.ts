// LOCAL DEMO ONLY. The invented people from messaging/db/seed.sql and the access each
// would get from Supabase. Used when MESSAGING_DEMO=1 (loopback only, never production)
// and by the "Sign in as" picker. No real person, clinic or doctor.

export interface DemoPerson {
    userId: string;
    name: string;
    /** The name colleagues see on this person's messages, when "name" is a role label. */
    sendsAs?: string;
    /** The account's e-mail (invented), where a patient is told the clinic answered. */
    email?: string;
    role: string;
    providerIds: readonly string[];
    doctorLinks: readonly string[];
}

const JUAREZ = 'c1000000-0000-4000-8000-000000000001';
const TIJUANA = 'c1000000-0000-4000-8000-000000000002';
// A listing nobody has claimed: it can be written to, and takes no appointments.
const UNCLAIMED = 'c1000000-0000-4000-8000-000000000003';
const LOPEZ = 'd1000000-0000-4000-8000-000000000001';
const RUIZ = 'd1000000-0000-4000-8000-000000000002';
const SOTO = 'd1000000-0000-4000-8000-000000000003';

/** Listing names live in Supabase in real use; the demo needs them without it. */
export const DEMO_LISTINGS: Readonly<Record<string, string>> = {
    [JUAREZ]: 'Clínica Demo Juárez',
    [TIJUANA]: 'Dental Demo Tijuana',
    [UNCLAIMED]: 'Clínica Demo Sin Reclamar',
    [LOPEZ]: 'Dr. Demo López',
    [RUIZ]: 'Dra. Demo Ruiz',
    [SOTO]: 'Dra. Demo Soto',
};

/**
 * The phone and e-mail on each invented listing, as its public page would carry them
 * (in real use they are read from Supabase). Invented numbers and addresses. Dra. Ruiz
 * has neither, so her alerts go to her clinic.
 */
export const DEMO_LISTING_CONTACTS: Readonly<Record<string, readonly { channel: 'phone' | 'email'; value: string }[]>> = {
    [JUAREZ]: [{ channel: 'phone', value: '+12025550100' }, { channel: 'email', value: 'contacto@clinica-demo.example' }],
    [TIJUANA]: [{ channel: 'phone', value: '+12135550100' }],
    [LOPEZ]: [{ channel: 'email', value: 'dr.lopez@clinica-demo.example' }],
    [RUIZ]: [],
    [SOTO]: [{ channel: 'phone', value: '+12135550177' }, { channel: 'email', value: 'dra.soto@consultorio-demo.example' }],
};

/** Each invented listing's clock and opening hours. Dra. Soto states none, so any day can be asked for. */
const WEEKDAYS = [['09:00', '14:00'], ['16:00', '19:00']];
export const DEMO_LISTING_PLACES: Readonly<Record<string, { timeZone: 'America/Denver' | 'America/Tijuana'; hours?: Record<string, string[][]> }>> = {
    [JUAREZ]: { timeZone: 'America/Denver', hours: { mon: WEEKDAYS, tue: WEEKDAYS, wed: WEEKDAYS, thu: WEEKDAYS, fri: WEEKDAYS, sat: [['09:00', '13:00']], sun: [] } },
    [TIJUANA]: { timeZone: 'America/Tijuana', hours: { mon: WEEKDAYS, tue: WEEKDAYS, wed: WEEKDAYS, thu: WEEKDAYS, fri: WEEKDAYS, sat: [], sun: [] } },
    [LOPEZ]: { timeZone: 'America/Denver' },
    [RUIZ]: { timeZone: 'America/Denver' },
    [SOTO]: { timeZone: 'America/Tijuana' },
};

/** Where each invented listing says it is; the rest say only the city. */
export const DEMO_ADDRESSES: Readonly<Record<string, { address: string; city: string }>> = {
    [JUAREZ]: { address: 'Av. Ejemplo 100', city: 'Ciudad Juárez' },
    [TIJUANA]: { address: 'Blvd. Ejemplo 200', city: 'Tijuana' },
};

export const DEMO_PEOPLE: readonly DemoPerson[] = [
    { userId: 'b1000000-0000-4000-8000-000000000001', name: 'Ana Prueba', role: 'Patient', providerIds: [], doctorLinks: [], email: 'ana.prueba@pacientes-demo.example' },
    { userId: 'b1000000-0000-4000-8000-000000000002', name: 'Luis Ejemplo', role: 'Patient', providerIds: [], doctorLinks: [], email: 'luis.ejemplo@pacientes-demo.example' },
    // Has an account and has never written: her first message asks her to agree to the privacy notice.
    { userId: 'b1000000-0000-4000-8000-000000000003', name: 'Marta Nueva', role: 'Patient · has not written yet', providerIds: [], doctorLinks: [], email: 'marta.nueva@pacientes-demo.example' },
    { userId: 'f1000000-0000-4000-8000-000000000001', name: 'Front desk, Juárez', sendsAs: 'Sofía Demo', role: 'Front desk · Clínica Demo Juárez', providerIds: [JUAREZ], doctorLinks: [] },
    { userId: 'f1000000-0000-4000-8000-000000000002', name: 'Owner, Juárez', sendsAs: 'Marco Demo', role: 'Owner · Clínica Demo Juárez', providerIds: [JUAREZ], doctorLinks: [] },
    { userId: 'e1000000-0000-4000-8000-000000000001', name: 'Dr. Demo López', role: 'Doctor · Clínica Demo Juárez', providerIds: [], doctorLinks: [`${JUAREZ}:${LOPEZ}`] },
    { userId: 'e1000000-0000-4000-8000-000000000002', name: 'Dra. Demo Ruiz', role: 'Doctor · Clínica Demo Juárez', providerIds: [], doctorLinks: [`${JUAREZ}:${RUIZ}`] },
    { userId: 'e1000000-0000-4000-8000-000000000003', name: 'Dra. Demo Soto', role: 'Doctor with her own listing', providerIds: [SOTO], doctorLinks: [`${SOTO}:${SOTO}`] },
    { userId: 'f1000000-0000-4000-8000-000000000003', name: 'Owner, Tijuana', sendsAs: 'Elena Demo', role: 'Owner · Dental Demo Tijuana', providerIds: [TIJUANA], doctorLinks: [] },
];
