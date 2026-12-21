import type { ProviderService } from '../types/provider';

/**
 * Services and prices a clinic types into its dashboard (ClinicProfileForm),
 * turned into the `services` and `"priceFromMxn"` columns the profile, cards
 * and price filter already read.
 *
 * The "From $X" rule lives here once, for imports and clinics alike:
 * scripts/doctoralia/backfill-services.ts re-exports `priceFromOf` from this
 * file. Checked by scripts/service-edits-selftest.ts.
 */

/**
 * Prices under this are placeholders ("$1"), not fees. Twenty Doctoralia
 * listings publish a cheapest price under $50 MXN against a $300 first decile,
 * so $50 sits in a real gap and no plausible consultation fee is near it.
 */
export const MIN_CREDIBLE_PRICE_MXN = 50;
export const MAX_SERVICES = 40;
export const MAX_SERVICE_NAME = 120;

/** How many services this listing may have: imported lists run past MAX_SERVICES, and a clinic must be able to
 *  correct one price without deleting rows first. It may keep the number it has, not add to it. */
export const serviceLimit = (saved: ServiceDraft[]): number => Math.max(MAX_SERVICES, saved.length);

/** Cheapest credible price (MXN), or null when nothing credible is priced. */
export function priceFromOf(services: { priceMxn?: number | null }[]): number | null {
    const credible = services
        .map((s) => s.priceMxn)
        .filter((p): p is number => p != null && p >= MIN_CREDIBLE_PRICE_MXN);
    return credible.length ? Math.min(...credible) : null;
}

/** One row of the editor, as typed. */
export interface ServiceDraft {
    name: string;
    /** Whole pesos as typed ("1,500", "$800"); empty for no price. */
    price: string;
    isFrom: boolean;
    /** The stored service this row started from, so an untouched name keeps its English translation. */
    from?: ProviderService;
}

export type ServiceRowError = 'name' | 'price' | 'tooLow';

export function draftsOf(services: ProviderService[] | undefined): ServiceDraft[] {
    return (services ?? []).map((s) => ({
        name: s.name,
        price: s.priceMxn != null ? String(s.priceMxn) : '',
        isFrom: Boolean(s.isFrom && s.priceMxn != null),
        from: s,
    }));
}

/** "1,500", "$1500", " 1 500 " → 1500. Null when empty; NaN when not a whole number. */
export function parsePrice(raw: string): number | null {
    const s = raw.replace(/[\s,$]/g, '').replace(/mxn$/i, '');
    if (!s) return null;
    return /^\d{1,7}$/.test(s) ? Number(s) : NaN;
}

const priceText = (mxn: number, isFrom: boolean) => `${isFrom ? 'Desde ' : ''}$${mxn.toLocaleString('en-US')}`;

/**
 * Checks and tidies the editor's rows.
 *
 * Fully empty rows are dropped. A price needs a name; a price is a whole number
 * of pesos, 0 (free) or at least MIN_CREDIBLE_PRICE_MXN; "from" only with a
 * price. `errors[i]` matches `rows[i]`. `services` keeps the clinic's order.
 */
export function tidyServices(rows: ServiceDraft[], limit = MAX_SERVICES): {
    services: ProviderService[];
    priceFromMxn: number | null;
    errors: (ServiceRowError | null)[];
    tooMany: boolean;
} {
    const errors: (ServiceRowError | null)[] = [];
    const services: ProviderService[] = [];
    for (const r of rows) {
        const name = r.name.trim().replace(/\s+/g, ' ').slice(0, MAX_SERVICE_NAME);
        const price = parsePrice(r.price);
        if (!name && price === null) { errors.push(null); continue; }
        if (!name) { errors.push('name'); continue; }
        if (price !== null && Number.isNaN(price)) { errors.push('price'); continue; }
        if (price !== null && price > 0 && price < MIN_CREDIBLE_PRICE_MXN) { errors.push('tooLow'); continue; }
        errors.push(null);
        const keepEn = r.from && r.from.name === name && r.from.nameEn;
        const isFrom = price !== null && r.isFrom;
        services.push({
            name,
            ...(keepEn ? { nameEn: r.from!.nameEn } : {}),
            ...(price !== null ? { priceMxn: price, priceText: priceText(price, isFrom), isFrom } : {}),
        });
    }
    return { services, priceFromMxn: priceFromOf(services), errors, tooMany: services.length > limit };
}

/**
 * What ClinicProfileForm adds to its `providers` update: both columns together
 * when the list was edited, nothing when it was not (so saving other fields
 * never rewrites an imported list).
 */
export function servicesPatch(draft: ServiceDraft[], saved: ServiceDraft[]): { services: ProviderService[]; priceFromMxn: number | null } | null {
    if (sameServices(draft, saved)) return null;
    const { services, priceFromMxn } = tidyServices(draft);
    return { services, priceFromMxn };
}

/**
 * Same rows as typed (blank rows and surrounding spaces aside)? Drives "unsaved
 * changes" and whether a save sends `services` at all, so saving other fields
 * never rewrites an imported list. Invalid rows count, so they can be saved
 * and shown as errors.
 */
export function sameServices(a: ServiceDraft[], b: ServiceDraft[]): boolean {
    const key = (rows: ServiceDraft[]) => JSON.stringify(rows
        .map((r) => [r.name.trim(), r.price.trim(), r.isFrom && r.price.trim() !== ''])
        .filter(([n, p]) => n || p));
    return key(a) === key(b);
}
