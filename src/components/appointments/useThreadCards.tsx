import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { News } from '../../lib/liveUpdates';
import { clinicsOf, useMessagingGet, useNews, type Me, type Thread } from '../../lib/messaging';
import type { Appointment, PatientAppointments } from '../../lib/appointments';
import { AppointmentCard } from './AppointmentCard';
import { ClinicAppointmentCard } from './ClinicAppointmentCard';
import { useAppointmentWords } from './words';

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
    const list = useMessagingGet<PatientAppointments>(clinicSide ? `/listings/${thread!.listingId}/appointments?patient=${thread!.patient.userId}&u=${me!.userId}` : null);
    const { data, reload } = list;
    const listing = thread?.listingId;
    const patient = thread?.patient.userId;
    useNews(reload, useCallback((n: News) => n.kind === 'appointment' && n.listing === listing && n.patient === patient, [listing, patient]), clinicSide, list.error);
    const [said, setSaid] = useState('');

    const mine = thread?.me.role === 'patient' ? own.filter((a) => a.listingId === thread.listingId && a.status !== 'replaced') : [];
    const theirs = data ? [...data.requests, ...data.booked, ...data.over] : [];
    // Every doctor named on any card, asked for once.
    const people = [...[...mine, ...theirs].flatMap((a) => (a.with ? [a.with] : [])), ...(data?.requests ?? []).flatMap((r) => r.choices)];
    const words = useAppointmentWords([...new Set(people.filter((c) => c.kind === 'doctor').map((c) => c.ref))]);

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
        const cards = mine.map((a) => ({ id: a.id, at: a.updatedAt, toAnswer: false, node: <AppointmentCard a={a} now={now} words={words} /> }));
        return { cards, said };
    }
    const requests = new Map((data?.requests ?? []).map((r) => [r.id, r]));
    const cards = theirs.map((a) => ({
        id: a.id, at: a.updatedAt, toAnswer: requests.has(a.id),
        node: <ClinicAppointmentCard a={a} request={requests.get(a.id) ?? null} now={now} words={words} onStale={reload}
            onDone={(text) => { follow.current = { id: a.id, was: a.status }; setSaid(text); reload(); onChanged(); }} />,
    }));
    return { cards, said };
}
