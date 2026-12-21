/**
 * The rules behind organization badges, kept apart from the component so
 * scripts/badges-selftest.ts can check them without a browser.
 */
import type { ProviderBadge } from './provider.js';

export type BadgeGroup = 'credential' | 'affiliation' | 'facility';

const GROUP_OF: Record<ProviderBadge['kind'], BadgeGroup> = {
    consejo: 'credential',
    hospital: 'affiliation',
    colegio: 'affiliation',
    association: 'affiliation',
    cluster: 'affiliation',
    wellness_center: 'affiliation',
    regulator: 'facility',
    accreditor: 'facility',
};

/** The order groups appear in: what was verified comes before who someone belongs to. */
export const GROUPS: BadgeGroup[] = ['credential', 'facility', 'affiliation'];

export const groupOf = (b: ProviderBadge): BadgeGroup => GROUP_OF[b.kind] ?? 'affiliation';
export const idOf = (b: ProviderBadge) => `${b.org}:${b.label}`;

const SMALL_WORDS = new Set(['DE', 'DEL', 'LA', 'LAS', 'LOS', 'EL', 'Y', 'E', 'OF', 'THE', 'AND', 'FOR']);

/**
 * Letters for an organization whose logo we may not show yet, at most three:
 * "Joint Commission International" → JCI, "Star Médica" → SM, "CONACEM" → CON.
 * Small words are skipped: "Padrón Estatal de Salud" → PES.
 */
export function monogram(name: string): string {
    const words = name.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().split(/\s+/).filter((w) => w && !SMALL_WORDS.has(w));
    return words.length > 1 ? words.slice(0, 3).map((w) => w[0]).join('') : (words[0] ?? '').slice(0, 3);
}

/**
 * The picture on a tile. An organization with a seal per program (GHA) shows the seal of this
 * badge's program, else its logo. Both need the logo permission, which is what sets `logo`.
 */
export function badgeImage(b: ProviderBadge): string | null {
    if (!b.logo) return null;
    const seal = b.facts?.seal;
    return typeof seal === 'string' && /^[a-z0-9-]+$/.test(seal) ? `/logos/orgs/${b.org}/${seal}.png` : b.logo;
}

export interface BadgeLink {
    href: string;
    /**
     * 'source' shows this doctor or clinic; 'list' is an accreditor's public list of every place
     * it accredits; 'about' explains the organization (docs/badges.md).
     */
    kind: 'source' | 'list' | 'about';
}

/** These addresses come from scraped pages, so only web links may reach an href. */
export const isWebLink = (url: unknown): url is string => typeof url === 'string' && /^https?:\/\/[^\s]+$/i.test(url.trim());

export function badgeLink(b: ProviderBadge): BadgeLink | null {
    if (isWebLink(b.url)) return { href: b.url, kind: 'source' };
    if (isWebLink(b.info_url)) return { href: b.info_url, kind: b.kind === 'accreditor' ? 'list' : 'about' };
    return null;
}

/** UTC calendar day, the same day the database's current_date uses. */
export const today = (now = new Date()) => now.toISOString().slice(0, 10);

/**
 * The badges to show. The cache drops an expired certification only when it is
 * rebuilt, and nothing rebuilds it the day a certification ends, so the date is
 * checked again here.
 */
export function currentBadges(raw: unknown, day = today()): ProviderBadge[] {
    if (!Array.isArray(raw)) return [];
    return raw.filter((b): b is ProviderBadge => !!b && typeof b === 'object' && (typeof b.valid_to !== 'string' || b.valid_to >= day));
}

/** Names for the `org=` filter chip, which shows before any listing has loaded. Unknown slugs fall back to the slug. */
const ORG_NAMES: Record<string, string> = {
    'hospital-angeles': 'Hospital Ángeles',
    starmedica: 'Star Médica',
    conacem: 'CONACEM',
    'coepris-bc': 'COEPRIS Baja California',
    'padron-salud-bc': 'Padrón Estatal de Salud',
    'baja-health-cluster': 'Baja Health Cluster',
    'juarez-med-travel': 'Juárez Med Travel',
    // The two worldwide accreditors (migration 0058). Without these the chip read "Gha" and "Jci".
    gha: 'Global Healthcare Accreditation',
    jci: 'Joint Commission International',
};
export const orgName = (slug: string) => ORG_NAMES[slug] ?? slug.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

function mediumDate(iso: string | null | undefined, language: string): string | null {
    if (!iso) return null;
    const when = new Date(iso);
    if (Number.isNaN(when.getTime())) return null;
    const es = language.toLowerCase().startsWith('es');
    return when.toLocaleDateString(es ? 'es-MX' : 'en-US', { dateStyle: 'medium', timeZone: 'UTC' });
}

/**
 * "Verified as of Dec 9, 2026": the last time a source run (or a person)
 * confirmed the badge, `last_confirmed_at` in the database (migration 0044).
 * Replaces the old "Re-checked weekly" line, which promised a cadence the page
 * cannot show. Null when the date is missing or unreadable, so nothing is
 * claimed without a date behind it.
 *
 * The sentence is `badges.verifiedAsOf` in src/i18n/locales; pass the caller's
 * `t` from useTranslation(). This function only picks and formats the date.
 */
export function verifiedAsOf(
    iso: string | null | undefined,
    language: string,
    t: (key: 'badges.verifiedAsOf', options: { date: string }) => string,
): string | null {
    const date = mediumDate(iso, language);
    return date && t('badges.verifiedAsOf', { date });
}

/**
 * The sentence behind a doctor's Verified badge: where the licence was checked and
 * when (ADR 0005). Null without a date, so an undated badge never claims a check.
 */
export function licenceCheckedText(
    iso: string | null | undefined,
    language: string,
    t: (key: 'drawer.licenceChecked', options: { date: string }) => string,
): string | null {
    const date = mediumDate(iso, language);
    return date && t('drawer.licenceChecked', { date });
}

export const AFFILIATIONS_ON_CARD = 2;

/** The row on a search card: everything verified, a separator, two affiliations, then "+N". */
export function cardRow(badges: ProviderBadge[]) {
    const verified = badges.filter((b) => groupOf(b) !== 'affiliation');
    const affiliations = badges.filter((b) => groupOf(b) === 'affiliation');
    return {
        verified,
        shown: affiliations.slice(0, AFFILIATIONS_ON_CARD),
        hidden: Math.max(0, affiliations.length - AFFILIATIONS_ON_CARD),
    };
}
