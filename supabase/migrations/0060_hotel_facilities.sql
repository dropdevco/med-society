-- What each hotel has (pool, gym, free Wi-Fi…), as the booking supplier reports
-- it. Filled by scripts/hotels/amenities.ts, never by hand: `amenities` (0054)
-- stays the short list an admin ticks from what the hotel itself states.
--
-- A key present means "the supplier says yes". A key absent means unknown, not
-- "no". The list is closed and kept in step with src/utils/hotelAmenities.ts.

alter table public.hotels
    add column if not exists facilities text[] not null default '{}',
    add column if not exists facilities_checked_at timestamptz,
    add column if not exists facilities_run_id uuid;

alter table public.hotels drop constraint if exists hotels_facilities_known;
alter table public.hotels add constraint hotels_facilities_known check (facilities <@ array[
    'free_wifi', 'wifi', 'free_parking', 'parking', 'free_breakfast', 'breakfast',
    'restaurant', 'bar', 'room_service', 'pool', 'gym', 'spa',
    'airport_shuttle', 'shuttle', 'wheelchair', 'accessible_features', 'grab_rails', 'elevator',
    'kitchen', 'fridge', 'microwave', 'front_desk_24h', 'air_conditioning', 'laundry', 'pets', 'family_rooms'
]::text[]);
