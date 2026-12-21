import type { ProviderService } from '../types/provider';

/** One doctor on a clinic's roster, with the services their own listing publishes. */
export interface DoctorServices {
    services: ProviderService[] | null | undefined;
}

/**
 * The service name a visitor reads, in the site's language: the English
 * translation when the site is in English and one exists, the clinic's own
 * published name otherwise (the same rule as ServiceList on a profile).
 */
export function serviceLabel(s: ProviderService, lang: string): string {
    const en = lang.startsWith('en') ? s.nameEn?.trim() : '';
    return en || (s.name ?? '').trim();
}

/**
 * "What its doctors offer" on a clinic's page: each service named once, in
 * the visitor's language, most common across the roster first, then A to Z.
 *
 * Why not `service_names`: that column (migration 0039) holds the Spanish
 * AND the English name of every service, so built from it the list showed
 * "Limpieza dental" and "Dental cleaning" side by side on both sites and
 * counted each service twice. A doctor offering the same service under two
 * spellings that read the same (case, spaces) counts once.
 */
export function clinicTreatments(doctors: DoctorServices[], lang: string): string[] {
    const count = new Map<string, { label: string; n: number }>();
    for (const d of doctors) {
        const mine = new Map<string, string>();
        for (const s of Array.isArray(d.services) ? d.services : []) {
            if (!s || typeof s !== 'object') continue;
            const label = serviceLabel(s, lang).replace(/\s+/g, ' ');
            if (!label) continue;
            const key = label.toLocaleLowerCase(lang);
            if (!mine.has(key)) mine.set(key, label);
        }
        for (const [key, label] of mine) {
            const seen = count.get(key);
            if (seen) seen.n += 1;
            else count.set(key, { label, n: 1 });
        }
    }
    return [...count.values()]
        .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label, lang))
        .map((e) => e.label);
}
