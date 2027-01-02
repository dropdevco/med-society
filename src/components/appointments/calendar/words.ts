import { useTranslation } from 'react-i18next';
import { MessagingError } from '../../../lib/messaging';
import { errorKey } from '../../../lib/appointments';
import { colourOf, type ClinicSetup } from '../../../lib/setup';
import type { CalendarVisit, Offers } from '../../../lib/visits';
import type { SetupWords } from '../setup/usePeople';

/** Whom and what this person books for, and how the calendar says it. */
export interface Desk {
    setup: ClinicSetup; words: SetupWords; userId: string;
    /** Whose calendars they see here, by name: everyone's, or a doctor's own. */
    people: string[];
    /** Only one person's: they aren't named. Whoever has left still is. */
    alone: boolean; narrow: boolean;
    /** Learns the names of doctors who aren't there any more. */
    meet: (ids: readonly string[]) => void;
}
/** What can be booked here, and with whom. */
export function offersOf({ setup, people }: Desk): { services: string[]; offers: Offers } {
    const offers: Offers = (service) => people.filter((id) => setup.does.some((d) => d.service === service && d.calendar === id));
    return { services: setup.services.filter((s) => s.needsAppointment && offers(s.id).length > 0).map((s) => s.id), offers };
}

type Named = Pick<CalendarVisit, 'service' | 'kind' | 'name'>;

export function useDeskWords({ setup, words, people, alone }: Desk) {
    const { t } = useTranslation();
    /** What no longer is on the clinic's list keeps its name, in gray. */
    const colour = (service: string) => { const s = setup.services.find((x) => x.id === service); return s ? colourOf(s) : 'cal-gone'; };
    /** Whether to say whose it is. */
    const named = (calendar: string | null) => !alone || (calendar !== null && !people.includes(calendar));
    const what = (v: Named) => words.serviceName(v);
    const withWhom = (v: Named & { calendar: string | null }) => (!named(v.calendar) ? what(v) : v.calendar === null ? t('appointments.calendar.anyDoctorOf', { service: what(v) }) : t('appointments.calendar.serviceWith', { service: what(v), who: words.personName(v.calendar) }));
    return { colour, what, named, withWhom, who: (v: { patient: string | null }) => v.patient ?? t('appointments.calendar.aPatient') };
}

/** Why a change to an appointment was refused, as the wording's key. */
export function visitRefusal(err: unknown): string {
    const code = err instanceof MessagingError ? err.code : undefined;
    return code === 'deletion_scheduled' ? 'appointments.calendar.deleting' : code === 'time_taken' ? 'appointments.calendar.taken' : errorKey(code);
}
