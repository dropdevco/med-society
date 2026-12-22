/**
 * The pure half of finding a listing to claim (/claim), with no browser or
 * network code so scripts/claim-find-selftest.ts can run it. See findClaim.ts.
 */
export interface ListingToClaim {
    id: string;
    name: string;
    address: string;
    city: string;
    specialty: string[];
    imageUrl: string | null;
    /** Someone already runs this listing: a new person joins by invitation. */
    owned: boolean;
}

export type ClaimRegion = 'any' | 'tijuana' | 'juarez';

export type FindResult =
    | { kind: 'ok'; by: 'name' | 'cedula'; matches: ListingToClaim[] }
    | { kind: 'failed'; reason: 'too_many' | 'unavailable' };

/** What a typed query is: a cédula (6 to 9 digits, spaces and dashes allowed), a name, or too short to search. */
export function queryKind(raw: string): 'cedula' | 'name' | 'short' {
    const q = raw.trim();
    const digits = q.replace(/[\s.-]/g, '');
    if (/^\d+$/.test(digits)) return /^\d{6,9}$/.test(digits) ? 'cedula' : 'short';
    return q.replace(/[^\p{L}\p{N}]/gu, '').length >= 3 ? 'name' : 'short';
}

/** The city hint the matcher scores a little higher (bh_match_providers p_city). */
export const REGION_CITY: Record<ClaimRegion, string | null> = { any: null, tijuana: 'Tijuana', juarez: 'Juarez' };

type Row = Partial<ListingToClaim> & { id?: unknown };

/** Rows from either source, cleaned, without duplicates and without anything else they might carry. */
export function toListings(rows: unknown): ListingToClaim[] {
    if (!Array.isArray(rows)) return [];
    const seen = new Set<string>();
    const out: ListingToClaim[] = [];
    for (const r of rows as Row[]) {
        if (!r || typeof r.id !== 'string' || seen.has(r.id)) continue;
        seen.add(r.id);
        out.push({
            id: r.id,
            name: String(r.name ?? ''),
            address: String(r.address ?? ''),
            city: String(r.city ?? ''),
            specialty: Array.isArray(r.specialty) ? r.specialty.map(String) : [],
            imageUrl: typeof r.imageUrl === 'string' ? r.imageUrl : null,
            owned: Boolean(r.owned),
        });
    }
    return out;
}

