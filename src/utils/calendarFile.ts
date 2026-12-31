/**
 * What a ticket shows (the shape of api/booking-record.ts's `details`) and its
 * calendar file. No browser or database imports, so the self-test can run it.
 */
export interface TripLeg { from: string; to: string; depart: string; arrive: string; airline: string; flight: string }
export interface TripDetails {
    title: string;
    travellers?: number;
    legs?: TripLeg[];
    airlineCodes?: { airline: string; code: string }[];
    fare?: string;
    address?: string;
    city?: string;
    room?: string;
    board?: string;
    checkin?: string;
    checkout?: string;
    atHotel?: number;
    freeCancelUntil?: string;
    photo?: string;
}
const stamp = (v: string) => v.slice(0, 16).replace(/[-:]/g, '').replace(/T(\d{4})$/, 'T$100');
/** Text as a calendar file writes it. */
export const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');

/**
 * The reservation as a calendar file: one event a flight, or one all-day event
 * for a stay. Flight times carry no zone, so each shows as the airport wrote it.
 */
export function calendarFile(trip: { reference: string; details: TripDetails }, now = new Date()): string {
    const d = trip.details;
    const made = `${now.toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
    const event = (n: number, lines: string[]) => ['BEGIN:VEVENT', `UID:${trip.reference}-${n}@medsociety.one`, `DTSTAMP:${made}`, ...lines, 'END:VEVENT'];
    const events = d.legs?.length
        ? d.legs.flatMap((l, i) => event(i, [
            `DTSTART:${stamp(l.depart)}`, `DTEND:${stamp(l.arrive)}`,
            `SUMMARY:${icsText(`${l.from} → ${l.to} ${l.flight}`.trim())}`,
            `DESCRIPTION:${icsText([l.airline, `Booking ${trip.reference}`, ...(d.airlineCodes ?? []).map((a) => `${a.airline}: ${a.code}`)].filter(Boolean).join('\n'))}`,
        ]))
        : d.checkin && d.checkout
            ? event(0, [
                `DTSTART;VALUE=DATE:${d.checkin.replace(/-/g, '')}`, `DTEND;VALUE=DATE:${d.checkout.replace(/-/g, '')}`,
                `SUMMARY:${icsText(d.title)}`,
                ...(d.address ? [`LOCATION:${icsText(d.address)}`] : []),
                `DESCRIPTION:${icsText([d.room, `Booking ${trip.reference}`].filter(Boolean).join('\n'))}`,
            ])
            : [];
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MedSociety//Reservations//EN', ...events, 'END:VCALENDAR', ''].join('\r\n');
}

export const downloadCalendar = (trip: { reference: string; details: TripDetails }) =>
    downloadIcs(`medsociety-${trip.reference.replace(/[^\w-]/g, '')}.ics`, calendarFile(trip));

/** Saves a calendar file on the person's own device. */
export function downloadIcs(name: string, file: string) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([file], { type: 'text/calendar;charset=utf-8' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
