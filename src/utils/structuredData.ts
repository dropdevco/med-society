import type { Provider, ProviderBadge, Specialty } from '../types/provider';
import { isWebLink } from './orgBadges';
import { ratingOf } from './rating';
import { SITE_ORIGIN } from './headTags';

/**
 * schema.org description of a provider, for the <head> of its page.
 *
 * api/agent.ts builds the same object on the server for the HTML a crawler or
 * agent fetches before any script runs (providerJsonLd there). This copy
 * covers the other half: a visitor who reached the profile by clicking through
 * the app, whose document was never re-requested. Keep the two in step —
 * scripts/agent-selftest.ts compares them.
 */

const MEDICAL_SPECIALTY: Partial<Record<Specialty, string>> = {
    obgyn: 'Gynecologic', optometry: 'Optometric', pediatrics: 'Pediatric', cardiology: 'Cardiovascular',
    urgent_care: 'Emergency', mental_health: 'Psychiatric', neurology: 'Neurologic', otolaryngology: 'Otolaryngologic',
    orthopedics: 'Musculoskeletal', gastroenterology: 'Gastroenterologic', plastic_surgery: 'PlasticSurgery',
    thoracic_pulmonology: 'Pulmonary', bariatric_surgery: 'Surgical', general_surgery: 'Surgical',
    general: 'PrimaryCare',
};

function schemaType(p: Provider): string {
    if (p.specialty.includes('pharmacy') && p.specialty.length === 1) return 'Pharmacy';
    // A clinic with several doctors is a clinic, whatever its first specialty or name.
    if (p.kind === 'clinic') return 'MedicalClinic';
    if (p.specialty[0] === 'dentist' || p.specialty[0] === 'orthodontist') return 'Dentist';
    if (p.specialty[0] === 'optometry') return 'Optician';
    return /^\s*(dr|dra|doctor|doctora)\b\.?/i.test(p.name) ? 'Physician' : 'MedicalClinic';
}

const httpUrl = (v: unknown) => (typeof v === 'string' && /^https?:\/\//i.test(v.trim()) ? v.trim() : null);

/** The clinic's doctors, or the doctor's clinics (provider_team, migration 0049). */
export interface JsonLdTeam {
    practitioners: { id: string; name: string }[];
    clinics: { id: string; name: string }[];
}

/** Certifications and registers are credentials; hospitals, clusters and associations are memberships. */
const CREDENTIAL_KINDS: readonly string[] = ['consejo', 'regulator', 'accreditor'];

/**
 * The organization a membership badge names. A hospital badge's label is the
 * hospital itself ("Hospital Angeles Tijuana"), part of the group in `name`.
 * Any other label is a role or a directory section ("Member doctor",
 * "Recovery centers"), not an organization, so the organization's name is used.
 * `url` is the organization's own page, never the doctor's page at the source.
 */
function membershipLd(b: ProviderBadge): Record<string, unknown> {
    const group = { '@type': 'Organization', name: b.name, ...(isWebLink(b.info_url) ? { url: b.info_url } : {}) };
    if (b.kind !== 'hospital' || !b.label || b.label === b.name) return group;
    return { '@type': 'Organization', name: b.label, parentOrganization: group };
}

/**
 * The rating marked up as `aggregateRating`, or null to leave it out.
 *
 * A Google-only listing's `rating` / `reviewCount` are Google's own figures,
 * copied at import. Google's terms let us store only the place ID and show the
 * rating fetched live, with attribution (the profile does that: profileRating.ts).
 * Handing the stored copy to search engines as our own rating breaks both, so
 * it is left out. api/agent.ts applies the same rule, and
 * scripts/agent-selftest.ts checks that the two agree.
 */
export function jsonLdRatingOf(p: Pick<Provider, 'rating' | 'reviewCount' | 'source'>): number | null {
    return p.source === 'google' ? null : ratingOf(p);
}

export function providerJsonLd(p: Provider, team?: JsonLdTeam): Record<string, unknown> {
    const url = `${SITE_ORIGIN}/providers/${p.id}`;
    const rating = jsonLdRatingOf(p);
    const specialties = p.specialty.map((s) => MEDICAL_SPECIALTY[s]).filter((s): s is string => Boolean(s));
    const offers = (p.services ?? []).filter((s) => typeof s.priceMxn === 'number').slice(0, 25).map((s) => ({
        '@type': 'Offer',
        itemOffered: { '@type': 'Service', name: s.nameEn ?? s.name },
        priceSpecification: { '@type': 'PriceSpecification', price: s.priceMxn, priceCurrency: 'MXN', ...(s.isFrom ? { minPrice: s.priceMxn } : {}) },
    }));
    const sameAs = [httpUrl(p.website), ...Object.values(p.socials ?? {}).map(httpUrl)].filter((u): u is string => Boolean(u));
    const image = httpUrl(p.imageUrl) ?? (p.imageUrl?.startsWith('//') ? `https:${p.imageUrl}` : null);
    const description = (p as Provider & { description?: string }).description;
    const badges = p.badges ?? [];
    const isCredential = (b: ProviderBadge) => CREDENTIAL_KINDS.includes(b.kind);
    const ref = (type: string) => (x: { id: string; name: string }) => ({
        '@type': type, '@id': `${SITE_ORIGIN}/providers/${x.id}#provider`, name: x.name, url: `${SITE_ORIGIN}/providers/${x.id}`,
    });
    const member = (team?.practitioners ?? []).map(ref('Physician'));
    const memberOf = [
        ...badges.filter((b) => !isCredential(b)).map(membershipLd),
        ...(team?.clinics ?? []).map(ref('MedicalClinic')),
    ];
    const hasCredential = badges.filter(isCredential).map((b) => ({
        '@type': 'EducationalOccupationalCredential',
        name: b.label,
        credentialCategory: b.kind === 'consejo' ? 'Board certification' : 'Health registration',
        recognizedBy: { '@type': 'Organization', name: b.facts?.consejo ?? b.name },
        ...(b.valid_to ? { expires: b.valid_to } : {}),
    }));

    return {
        '@context': 'https://schema.org',
        '@type': schemaType(p),
        '@id': `${url}#provider`,
        name: p.name,
        url,
        ...(image ? { image } : {}),
        ...(description ? { description } : {}),
        ...(p.phone ? { telephone: p.phone } : {}),
        address: {
            '@type': 'PostalAddress',
            streetAddress: p.address,
            addressLocality: p.city,
            ...(p.postalCode ? { postalCode: p.postalCode } : {}),
            addressCountry: p.country,
        },
        geo: { '@type': 'GeoCoordinates', latitude: p.lat, longitude: p.lng },
        ...(specialties.length ? { medicalSpecialty: specialties } : {}),
        ...(rating !== null ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: rating, reviewCount: p.reviewCount, bestRating: 5, worstRating: 1 } } : {}),
        ...(p.languagesConfirmed && p.languages.length ? { availableLanguage: p.languages } : {}),
        ...(sameAs.length ? { sameAs } : {}),
        ...(memberOf.length ? { memberOf } : {}),
        ...(hasCredential.length ? { hasCredential } : {}),
        ...(offers.length ? { makesOffer: offers } : {}),
        ...(member.length ? { member } : {}),
    };
}
