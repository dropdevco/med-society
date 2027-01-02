import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { demoProvider } from '../../../data/messagingDemo';
import { MESSAGING_DEMO, MessagingError, useDemoPeople } from '../../../lib/messaging';
import { errorKey } from '../../../lib/appointments';
import type { ClinicSetup, SetupService, Weekly } from '../../../lib/setup';
import { weekText } from '../../../lib/setup';
import { supabase } from '../../../lib/supabase';

/** How many listings one question to Supabase names: they travel in its address. */
const AT_ONCE = 100;
type Found = Record<string, { name: string; specialty: string[] }>;

/** Doctors' names and specialties: public listing columns, or the demo's invented ones. */
function useDoctors(ids: readonly string[]): Found {
    const demo = useDemoPeople();
    const [found, setFound] = useState<Found>({});
    const wanted = [...new Set(ids)].filter((id) => !(id in found)).sort().join(',');
    useEffect(() => {
        if (!wanted || MESSAGING_DEMO || !supabase) return;
        const db = supabase;
        const all = wanted.split(',');
        let live = true;
        void Promise.all(Array.from({ length: Math.ceil(all.length / AT_ONCE) }, (_, i) => db.from('providers').select('id,name,specialty').in('id', all.slice(i * AT_ONCE, (i + 1) * AT_ONCE)))).then((answers) => {
            if (!live) return;
            const rows = answers.flatMap(({ data }) => (data ?? []) as { id: string; name: string; specialty: unknown }[]);
            if (rows.length > 0) setFound((n) => ({ ...n, ...Object.fromEntries(rows.map((r) => [r.id, { name: r.name, specialty: Array.isArray(r.specialty) ? r.specialty.filter((s): s is string => typeof s === 'string') : [] }])) }));
        });
        return () => { live = false; };
    }, [wanted]);
    return MESSAGING_DEMO ? Object.fromEntries(ids.filter((id) => demo?.listings[id]).map((id) => [id, { name: demo!.listings[id]!, specialty: demoProvider(id)?.specialty ?? [] }])) : found;
}

export type SetupWords = ReturnType<typeof useSetupWords>;

/** How the people, services and hours of a clinic's setup are said, in the site's language. `also`: doctors to name who aren't in it. */
export function useSetupWords(setup: Pick<ClinicSetup, 'listingId' | 'people'> | null, also: readonly string[] = []) {
    const { t, i18n } = useTranslation();
    const found = useDoctors([...(setup?.people.filter((p) => p.kind === 'doctor').map((p) => p.id) ?? []), ...also]);
    const specialties = (id: string) => (found[id]?.specialty ?? []).map((s) => t(`specialties.${s}`, { defaultValue: s }));
    return {
        lang: i18n.language,
        personName: (id: string) => setup?.people.find((p) => p.id === id)?.name ?? found[id]?.name ?? t('messaging.aDoctor'),
        /** "Dentist · Orthodontist", or '' while it isn't known. */
        specialty: (id: string) => specialties(id).join(' · '),
        /** The first: what somebody is listed under when the list goes by specialty. */
        field: (id: string) => specialties(id)[0] ?? t('appointments.setup.noSpecialty'),
        /** "45 min", "1 h 30 min". */
        length: (m: number) => t(m < 60 ? 'appointments.length.min' : m % 60 === 0 ? 'appointments.length.h' : 'appointments.length.hMin', { m: m % 60, h: Math.floor(m / 60) }),
        serviceName: (s: Pick<SetupService, 'kind' | 'name'>) => s.name ?? t(`appointments.kind.${s.kind}`),
        week: (week: readonly Weekly[]) => weekText(week, i18n.language, { to: t('appointments.setup.to'), and: t('appointments.setup.and') }) || t('appointments.setup.noHours'),
    };
}

/** Why a save was refused, as the wording's key. */
export function refusal(err: unknown): string {
    const { code, field } = err instanceof MessagingError ? err : { code: undefined, field: undefined };
    if (code === 'settings_changed') return 'appointments.setup.changedSince';
    if (code === 'too_many') return 'appointments.setup.tooMany';
    if (field === 'same_name') return 'appointments.setup.sameName';
    return errorKey(code);
}
