import { useTranslation } from 'react-i18next';
import { useListingNames } from '../../lib/messaging';
import { compareNames } from '../../utils/nameSearch';
import { CLOCK_NAME, type CalendarRef, type TypeKind } from '../../lib/appointments';

export type AppointmentWords = ReturnType<typeof useAppointmentWords>;

/** How an appointment's type, length, person and clinic are said, in the site's language. */
export function useAppointmentWords(listingIds: readonly string[]) {
    const { t } = useTranslation();
    const names = useListingNames(listingIds);
    const withName = (c: CalendarRef) => (c.kind === 'department' ? c.name ?? '' : c.kind === 'clinic' ? t('appointments.theClinic') : names[c.ref] ?? t('messaging.aDoctor'));
    return {
        /** The clinic's own words when it has some, else the common name of the kind. */
        typeName: (x: { kind: TypeKind; name: string | null }) => x.name ?? t(`appointments.kind.${x.kind}`),
        withName,
        /** The clinic, its doctors by name, then its departments by name. */
        inOrder: <T extends CalendarRef>(all: readonly T[]): T[] => [
            ...all.filter((c) => c.kind === 'clinic'), ...(['doctor', 'department'] as const).flatMap((kind) => all.filter((c) => c.kind === kind).sort((a, b) => compareNames(withName(a), withName(b)))),
        ],
        /** The search box of a long list of people (Select's `search`). */
        search: { label: t('appointments.find.name'), none: (q: string) => t('appointments.find.none', { q }) },
        clinicName: (id: string) => names[id] ?? t('messaging.aClinic'),
        length: (minutes: number) => {
            const h = Math.floor(minutes / 60);
            const m = minutes % 60;
            return h === 0 ? t('appointments.length.min', { m }) : m === 0 ? t('appointments.length.h', { h }) : t('appointments.length.hMin', { h, m });
        },
        clock: (zone: string) => t(`appointments.clock.${CLOCK_NAME[zone] ?? 'juarez'}`),
    };
}
