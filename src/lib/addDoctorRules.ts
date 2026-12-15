import type { Specialty } from '../types/provider';

/**
 * The rules behind /add-doctor, with no Supabase in them so the self-test
 * (scripts/add-doctor-selftest.ts) can load them. The database (migration
 * 0068) enforces the same rules again; these exist so the page can say what
 * is missing before anything is sent.
 */

export type RegionKey = 'elpaso-juarez' | 'sandiego-tijuana';
export type Country = 'MX' | 'US';

export const REGIONS: { key: RegionKey; label: string }[] = [
    { key: 'elpaso-juarez', label: 'El Paso – Ciudad Juárez' },
    { key: 'sandiego-tijuana', label: 'San Diego – Tijuana' },
];

/** The cities offered per region; anything else is typed in as "Other". */
export const CITIES: Record<RegionKey, { city: string; country: Country }[]> = {
    'elpaso-juarez': [
        { city: 'Ciudad Juárez', country: 'MX' },
        { city: 'El Paso', country: 'US' },
    ],
    'sandiego-tijuana': [
        { city: 'Tijuana', country: 'MX' },
        { city: 'Rosarito', country: 'MX' },
        { city: 'Tecate', country: 'MX' },
        { city: 'Ensenada', country: 'MX' },
        { city: 'San Diego', country: 'US' },
        { city: 'Chula Vista', country: 'US' },
    ],
};

/** Same list, same order as the database whitelist in admin_doctor_submit. */
export const SPECIALTIES: Specialty[] = [
    'dentist', 'orthodontist', 'plastic_surgery', 'aesthetician', 'obgyn', 'physical_therapy', 'massage',
    'optometry', 'general', 'pediatrics', 'cardiology', 'urgent_care', 'mental_health', 'pharmacy',
    'telehealth', 'neurology', 'otolaryngology', 'orthopedics', 'gastroenterology', 'thoracic_pulmonology',
    'bariatric_surgery', 'general_surgery',
];
export const MAX_SPECIALTIES = 5;

export interface DoctorDraft {
    name: string;
    specialty: Specialty[];
    region: RegionKey;
    country: Country;
    city: string;
    address: string;
    phone: string;
    email: string;
    website: string;
    doctoraliaUrl: string;
    languages: ('es' | 'en')[];
    notes: string;
}

export const emptyDraft = (region: RegionKey = 'elpaso-juarez'): DoctorDraft => ({
    name: '', specialty: [], region, country: CITIES[region][0].country, city: CITIES[region][0].city,
    address: '', phone: '', email: '', website: '', doctoraliaUrl: '', languages: ['es'], notes: '',
});

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
/** Mirrors the database check: any doctoralia.* host, nothing that only mentions it. */
const DOCTORALIA_RE = /^https?:\/\/([a-z0-9-]+\.)*doctoralia\.[a-z.]+(\/|$)/i;

export const isEmail = (s: string) => EMAIL_RE.test(s.trim());
export const isDoctoraliaUrl = (s: string) => DOCTORALIA_RE.test(s.trim());
/** A share link (/z/<code>). Our import records hold profile addresses, so it cannot be matched with them. */
export const isShortDoctoraliaUrl = (s: string) => isDoctoraliaUrl(s) && /^https?:\/\/[^/]+\/z\//i.test(s.trim());
/** Digits only, for "is this a phone at all". */
export const phoneDigits = (s: string) => s.replace(/\D/g, '');

export interface Missing {
    /** Without these the listing cannot be created. */
    blocking: string[];
    /** Creatable without them, but worth finding out. */
    ask: string[];
}

/**
 * What is still missing. Blocking ones match the database's refusals: a name, a
 * specialty, a city and the e-mail the doctor's link will go to.
 */
export function missingFor(d: DoctorDraft): Missing {
    const blocking: string[] = [];
    const ask: string[] = [];
    if (d.name.trim().length < 3) blocking.push('the doctor’s full name');
    if (d.specialty.length === 0) blocking.push('a specialty');
    if (!d.city.trim()) blocking.push('the city');
    if (!d.email.trim()) blocking.push('the doctor’s e-mail (their link goes there)');
    else if (!isEmail(d.email)) blocking.push('a valid e-mail (this one looks mistyped)');
    if (d.phone.trim() && phoneDigits(d.phone).length < 7) blocking.push('a full phone number (this one is too short)');
    if (d.doctoraliaUrl.trim() && !isDoctoraliaUrl(d.doctoraliaUrl)) blocking.push('a Doctoralia link that starts with https://www.doctoralia…');

    if (!d.doctoraliaUrl.trim()) ask.push('Doctoralia link, to check the details against');
    if (!d.phone.trim()) ask.push('phone or WhatsApp');
    if (!d.address.trim()) ask.push('street address (for the map pin)');
    if (!d.languages.includes('en')) ask.push('whether they speak English (most patients come from the US)');
    return { blocking, ask };
}

/** The JSON admin_doctor_submit takes for a new doctor. */
export function submitPayload(d: DoctorDraft, point: { lat: number; lng: number } | null, allowDuplicate = false): Record<string, unknown> {
    const t = (s: string) => s.trim() || null;
    return {
        kind: 'new',
        name: d.name.trim(),
        specialty: d.specialty.slice(0, MAX_SPECIALTIES),
        region: d.region,
        country: d.country,
        city: d.city.trim(),
        address: t(d.address),
        phone: t(d.phone),
        email: t(d.email)?.toLowerCase() ?? null,
        website: t(d.website),
        doctoralia_url: t(d.doctoraliaUrl),
        languages: d.languages,
        notes: t(d.notes),
        lat: point?.lat ?? null,
        lng: point?.lng ?? null,
        allow_duplicate: allowDuplicate,
    };
}

export interface ProfileMessage { subject: string; body: string }

/**
 * The profile link as plain text, for an admin who sends it themselves (their
 * own mail, WhatsApp). The e-mail the site sends says the same
 * (renderDoctorEmail in api/claim-notify.ts; that file cannot import this one).
 */
export function profileMessage(name: string, listingUrl: string, claimUrl: string | null, country: Country | string | null): ProfileMessage {
    const es = [
        `Hola ${name}:`,
        `Su perfil ya está en MedSociety, un directorio para pacientes que buscan atención médica en la frontera: ${listingUrl}`,
        claimUrl ? `Para administrarlo usted mismo (fotos, horarios, servicios), verifique su identidad una sola vez: ${claimUrl}` : '',
        'Si algún dato está mal, o si no desea aparecer, respóndanos y lo corregimos o lo quitamos.',
    ].filter(Boolean).join('\n\n');
    const en = [
        `Hi ${name},`,
        `Your profile is on MedSociety, a directory for patients looking for care across the border: ${listingUrl}`,
        claimUrl ? `To manage it yourself (photos, hours, services), verify your identity once: ${claimUrl}` : '',
        'If anything is wrong, or you would rather not be listed, reply and we will fix it or take it down.',
    ].filter(Boolean).join('\n\n');
    const us = country === 'US';
    return {
        subject: us ? 'Your MedSociety profile' : 'Su perfil en MedSociety',
        body: (us ? [en, es] : [es, en]).join('\n\n———\n\n'),
    };
}

export const mailtoLink = (to: string, m: ProfileMessage) =>
    `mailto:${encodeURIComponent(to.trim()).replace('%40', '@')}?subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.body)}`;
export const whatsappShare = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`;

const ERRORS: Record<string, string> = {
    not_admin: 'Only MedSociety admins can do this. Sign in with an admin account.',
    need_email: 'Add the doctor’s e-mail: their link goes there.',
    bad_name: 'The doctor’s name looks too short.',
    bad_city: 'Pick or type the city.',
    bad_specialty: 'Pick at least one specialty.',
    bad_email: 'The e-mail looks mistyped.',
    bad_doctoralia: 'That doesn’t look like a Doctoralia link.',
    bad_provider: 'That listing is no longer available. Search again.',
    claimed: 'This listing is claimed: its owner edits it now.',
    not_live: 'The listing isn’t live, so the link would not open. Make it live first.',
    just_sent: 'That address was sent the link in the last 10 minutes.',
    sending: 'It is being sent right now. Wait a moment and reload.',
    is_hidden: 'This listing is hidden. Put it back first.',
    need_note: 'Write why you are hiding it.',
    too_many_keys: 'You already have 5 active Claude keys. Revoke one first.',
    bad_label: 'Give the key a name (up to 60 characters).',
};
/** Turns a database error into something a person can act on. */
export function errorText(message: string | null | undefined): string {
    const m = message ?? '';
    if (/statement timeout/i.test(m)) return 'The database took too long. Try again.';
    const code = Object.keys(ERRORS).find((k) => new RegExp(`\\b${k}\\b`).test(m));
    return code ? ERRORS[code] : `Something went wrong${m ? `: ${m}` : ''}.`;
}

/** Why the last automatic send failed, in words. */
export function mailErrorText(e: string): string {
    if (/Invalid Private Integration token|GHL .* 401/i.test(e)) return 'GHL rejected our e-mail token. Replace GHL_PIT_MEDSOCIETY in Vercel, or send it yourself below.';
    return `The e-mail did not go out: ${e}`;
}
