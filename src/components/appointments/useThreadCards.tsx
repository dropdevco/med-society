import { useEffect, useRef, useState, type ReactNode } from 'react';
import { clinicsOf, useMessagingGet, useVisibleInterval, type Me, type Thread } from '../../lib/messaging';
import type { Appointment, ClinicAppointments } from '../../lib/appointments';
import { AppointmentCard } from './AppointmentCard';
import { ClinicAppointmentCard } from './ClinicAppointmentCard';

const REFRESH_MS = 30_000;

/** An appointment shown among a conversation's messages, at the time it last changed. */
export interface ThreadCard { id: string; at: string; node: ReactNode; /** Clinic side: it waits for their answer. */ toAnswer: boolean }
export const cardAnchor = (id: string) => `ap-${id}`;

/**
 * The appointments to show in a conversation. For the patient, their own at that clinic (`own`), only to
 * read. For the clinic's team and its doctors, that patient's, to answer or cancel in place.
 * `said`: what was just done, for a screen reader.
 */
export function useThreadCards(me: Me | null, thread: Thread | null, own: readonly Appointment[], now: number, onChanged: () => void): { cards: ThreadCard[]; said: string } {
    const clinicSide = Boolean(me && thread && thread.me.role !== 'patient' && clinicsOf(me).includes(thread.listingId));
    const list = useMessagingGet<ClinicAppointments>(clinicSide ? `/listings/${thread!.listingId}/appointments?patient=${thread!.patient.userId}&u=${me!.userId}` : null);
    const { data, reload } = list;
    useVisibleInterval(reload, REFRESH_MS, clinicSide);
    const [said, setSaid] = useState('');

    // Once answered, a card moves down to now: whoever answered it is taken along with it.
    const follow = useRef<{ id: string; was: string } | null>(null);
    useEffect(() => {
        const went = follow.current;
        const a = went && data ? [...data.requests, ...data.booked, ...data.over].find((x) => x.id === went.id) : undefined;
        if (!went || !a || a.status === went.was) return;
        follow.current = null;
        document.getElementById(cardAnchor(a.id))?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, [data]);

    if (!me || !thread) return { cards: [], said };
    if (thread.me.role === 'patient') {
        // One that was moved is told by the one that took its place.
        const cards = own.filter((a) => a.listingId === thread.listingId && a.status !== 'replaced')
            .map((a) => ({ id: a.id, at: a.updatedAt, toAnswer: false, node: <AppointmentCard a={a} now={now} /> }));
        return { cards, said };
    }
    const requests = new Map((data?.requests ?? []).map((r) => [r.id, r]));
    const cards = (data ? [...data.requests, ...data.booked, ...data.over] : []).map((a) => ({
        id: a.id, at: a.updatedAt, toAnswer: requests.has(a.id),
        node: <ClinicAppointmentCard a={a} request={requests.get(a.id) ?? null} now={now} onStale={reload}
            onDone={(text) => { follow.current = { id: a.id, was: a.status }; setSaid(text); reload(); onChanged(); }} />,
    }));
    return { cards, said };
}
