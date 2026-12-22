import { REGIONS } from '../../shared/region';
import { SPECIALTIES, errorText } from './addDoctorRules';
import { SpecialtyLabels, type Specialty } from '../types/provider';

/**
 * Correcting a listing at /admin → Clinic lookup: reading a pin somebody pasted, working out
 * what changed, and saying it in words. No network, so scripts/listing-correction-selftest.ts
 * can check it. The database has the last word (migration 0098).
 */

/** The fields our team can correct, as the listing holds them. */
export interface Fields { specialty: string[]; address: string; postalCode: string | null; lat: number; lng: number }
export interface Pin { lat: number; lng: number }

export function fieldsOf(p: Record<string, unknown>): Fields {
    return {
        specialty: Array.isArray(p.specialty) ? p.specialty.map(String) : [],
        address: typeof p.address === 'string' ? p.address : '',
        postalCode: typeof p.postalCode === 'string' ? p.postalCode : null,
        lat: Number(p.lat), lng: Number(p.lng),
    };
}

/** Margin around shared/region.ts's bounds. 0098 holds the same numbers; the self-test compares them. */
export const PIN_MARGIN = 0.1;
export const inArea = ({ lat, lng }: Pin): boolean => Object.values(REGIONS).some(({ bounds: b }) =>
    lat >= b.south - PIN_MARGIN && lat <= b.north + PIN_MARGIN && lng >= b.west - PIN_MARGIN && lng <= b.east + PIN_MARGIN);

const NUM = String.raw`(-?\d{1,3}(?:\.\d+)?)`;
/** Where a Google Maps link keeps the place, best first: the place itself, then what was searched, then the middle of the screen. */
const IN_LINK = [
    new RegExp(String.raw`!3d${NUM}!4d${NUM}`),
    new RegExp(String.raw`[?&](?:q|query|ll|destination|center)=(?:loc:)?${NUM}(?:,|%2C)[+\s]*(?:%20)*${NUM}`, 'i'),
    new RegExp(String.raw`@${NUM},${NUM}`),
];
const PLAIN = new RegExp(String.raw`^\(?\s*${NUM}\s*°?\s*[,;\s]\s*${NUM}\s*°?\s*\)?$`);

/** Reads "32.52, -117.02" or a full Google Maps link. The error is a sentence for the admin. */
export function parsePin(text: string): { pin: Pin } | { error: string } {
    const s = text.trim();
    if (/^(https?:\/\/)?(maps\.app\.goo\.gl|goo\.gl)\//i.test(s)) {
        return { error: 'That short link hides the place. Open it, then copy the long address from the browser’s address bar.' };
    }
    const link = /^https?:\/\//i.test(s);
    const m = link ? IN_LINK.map((re) => re.exec(s)).find(Boolean) : PLAIN.exec(s);
    if (!m) return { error: link ? 'No place found in that link. In Google Maps, right-click the building and copy the two numbers.' : 'Write it as two numbers, like 32.5290, -117.0190.' };
    let pin = { lat: Number(m[1]), lng: Number(m[2]) };
    if (!inArea(pin) && inArea({ lat: pin.lng, lng: pin.lat })) pin = { lat: pin.lng, lng: pin.lat };
    return inArea(pin) ? { pin } : { error: 'That place is outside the two border areas we cover.' };
}

export const pinText = (p: Pin) => `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`;
/** Six decimals is about 10 cm; a drag gives fifteen. */
export const roundPin = (p: Pin): Pin => ({ lat: Number(p.lat.toFixed(6)), lng: Number(p.lng.toFixed(6)) });

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Only what really changed, ready to send. */
export function changesOf(was: Fields, now: Fields): Partial<Fields> {
    const out: Partial<Fields> = {};
    if (was.specialty.join('|') !== now.specialty.join('|')) out.specialty = now.specialty;
    if (tidy(now.address) !== was.address) out.address = tidy(now.address);
    const code = now.postalCode?.trim() || null;
    if (code !== (was.postalCode || null)) out.postalCode = code;
    if (was.lat !== now.lat || was.lng !== now.lng) { out.lat = now.lat; out.lng = now.lng; }
    return out;
}

const isSpecialty = (k: string): k is Specialty => (SPECIALTIES as string[]).includes(k);
export const specialtyName = (k: string) => (isSpecialty(k) ? SpecialtyLabels[k] : k);

/** What stops a save, or null. */
export function problemOf(set: Partial<Fields>): string | null {
    if (set.specialty) {
        if (!set.specialty.length) return 'Pick at least one specialty.';
        const odd = set.specialty.find((k) => !isSpecialty(k));
        if (odd !== undefined) return `“${odd}” is not one of our specialties. Remove it.`;
    }
    if (set.address !== undefined && (set.address.length < 5 || set.address.length > 300)) return 'Write the address, 5 to 300 letters.';
    if (set.postalCode && !/^\d{5}$/.test(set.postalCode)) return 'A postal code has 5 digits. Leave it empty if you don’t know it.';
    if (set.lat !== undefined && !inArea({ lat: set.lat, lng: set.lng! })) return 'The pin is outside the two border areas we cover.';
    return null;
}

export interface ChangeLine { label: string; from: string; to: string }
/** A correction in words, for the confirmation and the history. `distance` is shared/geo.ts's distanceKm. */
export function changeLines(before: Partial<Fields>, after: Partial<Fields>, distance: (a: number, b: number, c: number, d: number) => number): ChangeLine[] {
    const lines: ChangeLine[] = [];
    if (after.specialty) lines.push({ label: 'Specialties', from: (before.specialty ?? []).map(specialtyName).join(', ') || 'none', to: after.specialty.map(specialtyName).join(', ') || 'none' });
    if ('address' in after) lines.push({ label: 'Address', from: before.address || 'none', to: after.address || 'none' });
    if ('postalCode' in after) lines.push({ label: 'Postal code', from: before.postalCode || 'none', to: after.postalCode || 'none' });
    if (after.lat !== undefined && after.lng !== undefined && before.lat !== undefined && before.lng !== undefined) {
        lines.push({ label: `Map pin, moved ${far(distance(before.lat, before.lng, after.lat, after.lng))}`, from: pinText(before as Pin), to: pinText(after as Pin) });
    }
    return lines;
}
export const far = (km: number) => (km < 1 ? `${Math.max(1, Math.round(km * 1000))} m` : `${km.toFixed(1)} km`);

const ERRORS: [RegExp, string][] = [
    [/changed_meanwhile/, 'This listing changed while you were looking at it, so nothing was saved. Open it again to see the new values.'],
    [/nothing_changed/, 'Nothing would change.'],
    [/already_undone/, 'That correction was already undone.'],
    [/bad_address/, 'Write the address, 5 to 300 letters.'],
    [/bad_postal/, 'A postal code has 5 digits.'],
    [/bad_pin/, 'The pin is outside the two border areas we cover.'],
    [/long_note/, 'Keep the reason under 300 letters.'],
    [/not authorized/, 'Only MedSociety admins can do this. Sign in with an admin account.'],
    [/could not find the function|PGRST202/i, 'Corrections are not switched on in the database yet (migration 0098).'],
];
export const correctionError = (message: string): string => ERRORS.find(([re]) => re.test(message))?.[1] ?? errorText(message);
