/**
 * The browser half of the test booking (api/hotel-book.ts): LiteAPI's payment
 * form, and what must survive the trip to payment and back.
 */

import type { Occupancy } from './hotelLinks';

const env = ((import.meta as unknown as { env?: Record<string, string | undefined> }).env) ?? {};

/** Test booking is off unless this is set. The server has its own switch and refuses live keys. */
export const BOOKING_ON = env.VITE_HOTEL_BOOKING === 'on';

/** Our booking page for a hotel; dates and guests go along when there are any. */
export function bookPath(hotel: { id: string; region: string; country: string }, stay?: { checkin?: string; checkout?: string }, guests?: Occupancy): string {
    const p = new URLSearchParams({ hotel: hotel.id, region: hotel.region, side: hotel.country === 'US' ? 'us' : 'mx' });
    if (stay?.checkin && stay.checkout) { p.set('checkin', stay.checkin); p.set('checkout', stay.checkout); }
    if (guests) { p.set('adults', String(guests.adults)); p.set('children', String(guests.children)); p.set('rooms', String(guests.rooms)); }
    return `/hotels/book?${p}`;
}

/** The one form a rooms query takes; the server refuses any other (api/hotel-book.ts `roomsQuery`). */
export function roomsQuery(q: { hotel: string; checkin: string; checkout: string; adults: number; children: number; rooms: number }): string {
    return new URLSearchParams({
        hotel: q.hotel, checkin: q.checkin, checkout: q.checkout,
        adults: String(q.adults), children: String(q.children), rooms: String(q.rooms),
    }).toString();
}

export const PENDING_KEY = 'ms-hotel-booking';

export interface Pending {
    prebookId: string;
    transactionId: string;
    rooms: number;
    /** Dropped as soon as the booking is made. */
    holder?: { firstName: string; lastName: string; email: string; phone: string };
    hotelName: string;
    roomName: string;
    checkin: string;
    checkout: string;
    payNow: number;
    atHotel: number;
    freeCancelUntil: string | null;
    back: string;
    /** For the ticket and the confirmation e-mail. */
    email?: string;
    address?: string;
    board?: string;
    photo?: string;
    guests?: number;
    done?: unknown;
    cancelled?: unknown;
}

/** sessionStorage: this tab only, gone when it closes. */
export function savePending(p: Pending): boolean {
    try { sessionStorage.setItem(PENDING_KEY, JSON.stringify(p)); return true; } catch { return false; }
}

export function readPending(): Pending | null {
    try { return JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null') as Pending | null; } catch { return null; }
}

const SCRIPT = 'https://payment-wrapper.liteapi.travel/dist/liteAPIPayment.js?v=a1';

type PaymentCtor = new (config: Record<string, unknown>) => { handlePayment: () => void | Promise<void> };

function loadScript(): Promise<PaymentCtor> {
    const ready = () => (window as unknown as { LiteAPIPayment?: PaymentCtor }).LiteAPIPayment;
    const have = ready();
    if (have) return Promise.resolve(have);
    return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = SCRIPT;
        s.onload = () => { const c = ready(); if (c) resolve(c); else reject(new Error('no payment form')); };
        s.onerror = () => { s.remove(); reject(new Error('no payment form')); };
        document.head.appendChild(s);
    });
}

/** The card fields are LiteAPI's: card numbers never pass through our page or server. */
export async function loadPaymentForm(opts: { secretKey: string; target: string; returnUrl: string }): Promise<void> {
    const LiteAPIPayment = await loadScript();
    await new LiteAPIPayment({
        publicKey: 'sandbox',
        appearance: { theme: document.documentElement.dataset.theme === 'dark' ? 'night' : 'flat' },
        options: { business: { name: 'MedSociety' } },
        targetElement: opts.target,
        secretKey: opts.secretKey,
        returnUrl: opts.returnUrl,
    }).handlePayment();
}
