/**
 * What a hotel has, from two places: `facilities` (migration 0060, filled by
 * scripts/hotels/amenities.ts: the booking supplier's list, except accessibility,
 * which comes from Google Maps only) and `amenities` (what an admin ticked from
 * the hotel's own statements, migration 0054).
 *
 * Present means yes. Absent means unknown, never "no": nothing on the site says
 * a hotel lacks something. api/agent.ts keeps a copy of the names, checked by
 * scripts/hotels-selftest.ts.
 */

/** In the order they are shown: what a patient travelling for care looks for first. */
export const AMENITY_KEYS = [
    // From admins only.
    'clinic_shuttle', 'border_shuttle', 'nurse_on_call', 'quiet_recovery', 'bilingual_staff',
    // Mostly from the supplier.
    'free_wifi', 'wifi', 'free_parking', 'parking', 'free_breakfast', 'breakfast',
    'pool', 'gym', 'airport_shuttle', 'shuttle', 'wheelchair', 'accessible_features', 'grab_rails', 'elevator',
    'kitchen', 'fridge', 'microwave', 'restaurant', 'room_service', 'bar', 'spa',
    'front_desk_24h', 'air_conditioning', 'laundry', 'pets', 'family_rooms',
] as const;
export type AmenityKey = (typeof AMENITY_KEYS)[number];

/** How admin-ticked values (0054) read in the combined list. */
const FROM_ADMIN: Record<string, AmenityKey> = { accessible: 'wheelchair', kitchenette: 'kitchen' };

/** The stronger statement hides the weaker one. */
const REPLACES: [AmenityKey, AmenityKey][] = [
    ['free_wifi', 'wifi'], ['free_parking', 'parking'], ['free_breakfast', 'breakfast'],
    ['wheelchair', 'accessible_features'], ['airport_shuttle', 'shuttle'],
];

export function amenitiesOf(hotel: { amenities?: readonly string[] | null; facilities?: readonly string[] | null }): AmenityKey[] {
    const have = new Set<string>([...(hotel.facilities ?? []), ...(hotel.amenities ?? []).map((a) => FROM_ADMIN[a] ?? a)]);
    for (const [strong, weak] of REPLACES) if (have.has(strong)) have.delete(weak);
    return AMENITY_KEYS.filter((k) => have.has(k));
}

/** The few shown under a hotel's photo: the ones that tell hotels apart and matter to patients. */
const ON_CARD: AmenityKey[] = [
    'clinic_shuttle', 'border_shuttle', 'nurse_on_call', 'free_breakfast', 'pool', 'gym', 'airport_shuttle',
    'free_parking', 'wheelchair', 'kitchen', 'free_wifi', 'restaurant', 'parking',
];
export function cardAmenities(hotel: Parameters<typeof amenitiesOf>[0], max = 4): AmenityKey[] {
    const have = new Set(amenitiesOf(hotel));
    return ON_CARD.filter((k) => have.has(k)).slice(0, max);
}

/** Filter chips: each matches any of its keys; choosing several narrows (all must match). */
export const AMENITY_FILTERS = {
    free_wifi: ['free_wifi'],
    free_parking: ['free_parking'],
    breakfast: ['free_breakfast', 'breakfast'],
    pool: ['pool'],
    gym: ['gym'],
    wheelchair: ['wheelchair'],
    airport_shuttle: ['airport_shuttle'],
    clinic_shuttle: ['clinic_shuttle'],
    border_shuttle: ['border_shuttle'],
    kitchen: ['kitchen'],
    restaurant: ['restaurant'],
    pets: ['pets'],
} satisfies Record<string, AmenityKey[]>;
export type AmenityFilter = keyof typeof AMENITY_FILTERS;

export function matchesFilters(hotel: Parameters<typeof amenitiesOf>[0], chosen: readonly AmenityFilter[]): boolean {
    const have = new Set(amenitiesOf(hotel));
    return chosen.every((f) => AMENITY_FILTERS[f].some((k) => have.has(k as AmenityKey)));
}

/** The full list on a hotel's own page, grouped. */
export const AMENITY_GROUPS: { id: 'care' | 'getting' | 'food' | 'stay'; keys: AmenityKey[] }[] = [
    { id: 'care', keys: ['nurse_on_call', 'quiet_recovery', 'bilingual_staff', 'wheelchair', 'accessible_features', 'grab_rails', 'elevator'] },
    { id: 'getting', keys: ['clinic_shuttle', 'border_shuttle', 'airport_shuttle', 'shuttle', 'free_parking', 'parking'] },
    { id: 'food', keys: ['free_breakfast', 'breakfast', 'restaurant', 'room_service', 'bar', 'kitchen', 'fridge', 'microwave'] },
    { id: 'stay', keys: ['free_wifi', 'wifi', 'pool', 'gym', 'spa', 'air_conditioning', 'front_desk_24h', 'laundry', 'pets', 'family_rooms'] },
];

// ── From LiteAPI's hotel record (GET /data/hotel) ───────────────────────────

export interface SupplierRecord {
    facilities?: { facilityId?: number }[] | null;
    /** 'FREE', 'PAID', 'NOT_AVAILABLE' or empty. */
    parking?: string | null;
    rooms?: { roomAmenities?: { amenitiesId?: number }[] | null }[] | null;
}

const BY_FACILITY: Partial<Record<AmenityKey, number[]>> = {
    free_wifi: [107], wifi: [47, 164],
    free_breakfast: [529, 1054, 729, 733, 730], breakfast: [24, 43],
    restaurant: [3], bar: [7], room_service: [5],
    pool: [301, 104, 103, 192, 195, 120], gym: [11, 492, 1725], spa: [54, 236],
    airport_shuttle: [17, 139, 140, 209, 210, 690], shuttle: [304, 128, 129, 594, 595, 1869],
    // No accessibility here (wheelchair, accessible_features, grab_rails, elevator):
    // decided 29 Nov 2026 (open question H1) to take it from Google Maps only, below.
    front_desk_24h: [8], air_conditioning: [109], laundry: [22], pets: [4], family_rooms: [28],
};
const BY_ROOM: Partial<Record<AmenityKey, number[]>> = { kitchen: [186], fridge: [281, 215], microwave: [214] };
const PARKING_IDS = [2, 161, 181, 52, 46, 674];

/** The keys that only Google Maps may set. A LiteAPI record never yields one. */
export const ACCESSIBILITY_KEYS = ['wheelchair', 'accessible_features', 'grab_rails', 'elevator'] as const satisfies readonly AmenityKey[];

/** The keys a supplier record supports, accessibility excepted. Room items count when any room has them. */
export function facilitiesFrom(record: SupplierRecord): AmenityKey[] {
    const ids = new Set((record.facilities ?? []).map((f) => f.facilityId));
    const inRooms = new Set((record.rooms ?? []).flatMap((r) => (r.roomAmenities ?? []).map((a) => a.amenitiesId)));
    const have = new Set<AmenityKey>();
    for (const [key, list] of Object.entries(BY_FACILITY)) if (list.some((id) => ids.has(id))) have.add(key as AmenityKey);
    for (const [key, list] of Object.entries(BY_ROOM)) if (list.some((id) => inRooms.has(id))) have.add(key as AmenityKey);
    // The record's own parking field wins; when it says there is none, a listed "Parking" is not repeated.
    const parking = record.parking ?? '';
    if (parking === 'FREE') have.add('free_parking');
    else if (parking === 'PAID') have.add('parking');
    else if (parking !== 'NOT_AVAILABLE') {
        if (ids.has(46) || ids.has(674)) have.add('free_parking');
        else if (PARKING_IDS.some((id) => ids.has(id))) have.add('parking');
    }
    return amenitiesOf({ facilities: [...have] });
}

// ── From Google Maps (Places API (New), field mask accessibilityOptions) ─────

/** Google's `accessibilityOptions`. Each is true, false or missing (Google does not know). */
export interface GoogleAccessibility {
    wheelchairAccessibleEntrance?: boolean | null;
    wheelchairAccessibleRestroom?: boolean | null;
    wheelchairAccessibleSeating?: boolean | null;
    wheelchairAccessibleParking?: boolean | null;
}

/**
 * Accessibility only when Google says yes: a wheelchair-accessible entrance is
 * `wheelchair`; a yes on restroom, seating or parking alone is the weaker
 * `accessible_features`. False and missing both leave it unset (unknown).
 */
export function accessibilityFrom(options: GoogleAccessibility | null | undefined): AmenityKey[] {
    if (!options) return [];
    if (options.wheelchairAccessibleEntrance === true) return ['wheelchair'];
    const other = [options.wheelchairAccessibleRestroom, options.wheelchairAccessibleSeating, options.wheelchairAccessibleParking];
    return other.some((v) => v === true) ? ['accessible_features'] : [];
}
