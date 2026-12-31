import { useTranslation } from 'react-i18next';
import type { CalendarDraft, Week } from '../../../lib/bookingDraft';
import { anyOpen, hoursDraftOf, hoursText, type OpeningHours } from '../../../utils/openingHours';
import { HoursEditor } from '../../account/HoursEditor';

/** Whose usual week it is: the clinic's (for the clinic, its page's), one of their own, or none. For the clinic's settings and for a doctor's My hours. */
export function WeekChoice({ c, name, inherited, bad, own = false, onChange }: {
    c: CalendarDraft; name: string; /** The hours it has when it keeps none of its own. */ inherited: OpeningHours | null; bad: boolean;
    /** Said to the doctor whose week it is, on a page that doesn't show the clinic's hours otherwise. */
    own?: boolean; onChange: (next: Partial<CalendarDraft>) => void;
}) {
    const { t, i18n } = useTranslation();
    const label: Record<Week, string> = {
        same: t(c.kind === 'clinic' ? 'appointments.settings.pageHours' : 'appointments.settings.clinicHours'), own: t(own ? 'appointments.hours.ownHours' : 'appointments.settings.ownHours'), none: t('appointments.settings.onlyExtra'),
    };
    const hint: Record<Week, string | null> = { same: own ? hoursText(inherited, i18n.language) || t('appointments.settings.noHours') : null, own: null, none: t(own ? 'appointments.hours.onlyExtraHint' : 'appointments.settings.onlyExtraHint') };
    // Starting from the hours it had: usually only a day or two are different.
    const choose = (week: Week) => onChange({ week, hours: week === 'own' && !anyOpen(c.hours) ? hoursDraftOf(inherited) : c.hours });
    return (
        <>
            <div className="ap-choices" role="radiogroup" aria-label={t('appointments.settings.hoursOf', { name })}>
                {(['same', 'own', 'none'] as const).map((week) => (
                    <label key={week} className={`ap-choice${c.week === week ? ' is-on' : ''}`}>
                        <input type="radio" name={`hours-${c.ref}`} checked={c.week === week} onChange={() => choose(week)} />
                        <span>
                            <strong>{label[week]}</strong>
                            {hint[week] && <small>{hint[week]}</small>}
                        </span>
                    </label>
                ))}
            </div>
            {c.week === 'own' && <HoursEditor value={c.hours} onChange={(hours) => onChange({ hours })} showErrors />}
            {bad && <p className="acct-msg acct-msg--error">{t('appointments.settings.err.hours')}</p>}
        </>
    );
}
