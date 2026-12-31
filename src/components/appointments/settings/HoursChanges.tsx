import { useTranslation } from 'react-i18next';
import { whenLabel, type HoursChange } from '../../../lib/appointments';

/** Who last changed a doctor's hours, and what: the doctor or the clinic's team, never which person. `own`: said to that doctor. */
export function HoursChanges({ changes, zone, own = false }: { changes: readonly HoursChange[]; zone: string; own?: boolean }) {
    const { t, i18n } = useTranslation();
    if (changes.length === 0) return null;
    const said = (c: HoursChange) => t(`appointments.hours.changed.${c.byDoctor ? (own ? 'you' : 'doctor') : 'clinic'}`, {
        what: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(c.what.map((w) => t(`appointments.hours.what.${w}`))), when: whenLabel(c.at, zone, i18n.language, undefined, 'short'),
    });
    return (
        <div className="ap-changes">
            <strong>{t('appointments.hours.changed.title')}</strong>
            <ul>{changes.map((c) => <li key={c.at + c.what.join()}>{said(c)}</li>)}</ul>
        </div>
    );
}
