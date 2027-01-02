import { useCallback, useEffect, useState } from 'react';
import { myDoctorIds, type Me } from '../../../lib/messaging';
import { compareNames } from '../../../utils/nameSearch';
import { useClinicSetup } from '../setup/useClinicSetup';
import { useSetupWords } from '../setup/usePeople';
import type { Desk } from './words';

/** What the calendar and the history are for, for this person: the whole clinic, or a doctor's own. Null until it is known. */
export function useDesk(me: Me, listingId: string, narrow: boolean) {
    const { setup, error } = useClinicSetup(listingId, me.userId);
    const [others, setOthers] = useState<readonly string[]>([]);
    const meet = useCallback((ids: readonly string[]) => setOthers((o) => (ids.every((id) => o.includes(id)) ? o : [...new Set([...o, ...ids])])), []);
    const words = useSetupWords(setup, others);
    if (!setup) return { desk: null, error };
    const mine = myDoctorIds(me, listingId);
    const people = setup.people.map((p) => p.id).filter((id) => setup.all || mine.includes(id)).sort((a, b) => compareNames(words.personName(a), words.personName(b)));
    const desk: Desk = { setup, words, userId: me.userId, people, alone: people.length === 1, narrow, meet };
    return { desk, error };
}

/** Whoever these are with can be named, also a doctor who has left the clinic. */
export function useNamesOf({ setup, meet }: Desk, calendars: readonly string[]) {
    const key = [...new Set(calendars)].filter((id) => !setup.people.some((p) => p.id === id)).sort().join(',');
    useEffect(() => { if (key) meet(key.split(',')); }, [key, meet]);
}
