import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SettingsType } from '../../../lib/appointments';
import { LONG_LIST, nameMatches } from '../../../utils/nameSearch';
import { FindBox } from '../FindBox';
import type { AppointmentWords } from '../words';

/** Which of the clinic's services patients can come to this doctor for, ticked by the doctor. One nobody else does can't be left. */
export function ServicesChoice({ types, own, words, onChange }: { /** All the clinic offers. */ types: readonly SettingsType[]; own: string; words: AppointmentWords; onChange: (types: SettingsType[]) => void }) {
    const { t } = useTranslation();
    const id = useId();
    const [find, setFind] = useState('');
    const shown = types.filter((x) => nameMatches(words.typeName(x), find.trim()));
    const tick = (type: string, on: boolean) => onChange(types.map((x) => (x.id === type ? { ...x, calendars: on ? [...x.calendars, own] : x.calendars.filter((c) => c !== own) } : x)));
    return (
        <section className="ap-set">
            <h2>{t('appointments.hours.does.title')}</h2>
            <p className="ap-sub">{t(types.length > 0 ? 'appointments.hours.does.hint' : 'appointments.hours.does.none')}</p>
            {types.length >= LONG_LIST && <FindBox value={find} onChange={setFind} label={t('appointments.hours.kinds.find')} />}
            {shown.length === 0 && find.trim() && <p className="ap-sub">{t('appointments.find.none', { q: find.trim() })}</p>}
            <div className="ap-who-list">
                {shown.map((x) => {
                    const [on, only] = [x.calendars.includes(own), x.calendars.length === 1 && x.calendars[0] === own];
                    return (
                        <div key={x.id}>
                            <label className="ap-check">
                                <input type="checkbox" checked={on} disabled={only} aria-describedby={`${id}-${x.id}`} onChange={() => tick(x.id, !on)} />
                                {words.typeName(x)}
                            </label>
                            <p className="ap-who-when" id={`${id}-${x.id}`}>{only ? t('appointments.hours.does.only') : x.needsAppointment ? words.length(x.minutes) : t('appointments.settings.walkIn')}</p>
                        </div>
                    );
                })}
            </div>
        </section>
    );
}
