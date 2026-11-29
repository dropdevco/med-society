/**
 * A reservation as the site shows it: on the ticket after booking and under
 * "My reservations". The shape of `details` is api/booking-record.ts's.
 */
import { supabase } from '../lib/supabase';
import type { TripDetails, TripLeg } from './calendarFile';

/** Reservations are kept and listed only in builds with VITE_BOOKING_RECORDS=on (needs migration 0061). */
export const RECORDS_ON = import.meta.env?.VITE_BOOKING_RECORDS === 'on';
/** My trips (/trips) is on in builds with VITE_TRIPS=on (needs migrations 0061 and 0062). It takes over the menu entry. */
export const TRIPS_ON = import.meta.env?.VITE_TRIPS === 'on';

export type { TripDetails, TripLeg };
export { downloadCalendar } from './calendarFile';
export interface Reservation {
    id: string;
    kind: 'flight' | 'hotel';
    supplier_booking_id: string;
    reference: string;
    status: string;
    is_test: boolean;
    details: TripDetails;
    total: number | null;
    manage_token: string;
    email: string;
    created_at: string;
}

export const isCancelled = (status: string) => /cancel/i.test(status);

export interface Recorded { saved: boolean; emailed: boolean }

/** Saves (or refreshes) a booking on our side. Never throws: the booking itself is already made. */
export async function recordBooking(input: {
    kind: 'flight' | 'hotel'; bookingId: string; token: string; email?: string; lang: string; details?: TripDetails;
}): Promise<Recorded> {
    const none = { saved: false, emailed: false };
    if (!RECORDS_ON) return none;
    try {
        const access = (await supabase?.auth.getSession())?.data.session?.access_token;
        const r = await fetch('/api/booking-record', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(access ? { Authorization: `Bearer ${access}` } : {}) },
            body: JSON.stringify({ ...input, lang: input.lang.startsWith('es') ? 'es' : 'en' }),
        });
        const b = (await r.json()) as { ok?: boolean; saved?: boolean; emailed?: boolean };
        return b.ok ? { saved: Boolean(b.saved), emailed: Boolean(b.emailed) } : none;
    } catch {
        return none;
    }
}

export async function myReservations(): Promise<Reservation[]> {
    if (!supabase) throw new Error('not configured');
    const { data, error } = await supabase.rpc('my_travel_bookings');
    if (error) throw error;
    return (data ?? []) as Reservation[];
}
