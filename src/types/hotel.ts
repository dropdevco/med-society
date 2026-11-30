import type { RegionId } from '../utils/region';

/** The closed list in migration 0054 (`hotels.amenities` check). Keep both in step. */
export const HOTEL_AMENITIES = [
    'clinic_shuttle',
    'airport_shuttle',
    'border_shuttle',
    'accessible',
    'kitchenette',
    'quiet_recovery',
    'nurse_on_call',
    'bilingual_staff',
    'parking',
] as const;
export type HotelAmenity = (typeof HOTEL_AMENITIES)[number];

export type HotelStatus = 'live' | 'pending' | 'hidden';

/** A curated hotel near the clinics (public.hotels, migration 0054). */
export interface Hotel {
    id: string;
    name: string;
    description: { en?: string; es?: string };
    address: string | null;
    city: string;
    country: 'MX' | 'US';
    lat: number;
    lng: number;
    region: RegionId;
    phone: string | null;
    website: string | null;
    /** The hotel's Booking.com page; the affiliate id is added by `bookingHref`. */
    booking_url: string | null;
    /** 1 = budget … 4 = luxury. */
    price_band: number | null;
    /** Google's rating, 0–5, when the hotel came from Google Places (migration 0056). */
    rating: number | null;
    /** How many Google reviews the rating is from. */
    review_count: number | null;
    /** Google place ID: how /api/place-photo serves the cover photo, never stored itself. */
    google_place_id: string | null;
    amenities: HotelAmenity[];
    /** What the booking supplier lists (migration 0060, utils/hotelAmenities.ts). Never edited by hand. */
    facilities?: string[];
    facilities_checked_at?: string | null;
    photo_url: string | null;
    status: HotelStatus;
    source: string;
    created_at: string;
    updated_at: string;
}

/** A hotel with its distance from the provider it was looked up for. */
export interface NearbyHotel extends Hotel {
    distanceKm: number;
}
