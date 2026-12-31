import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BookingSettings } from '../../../lib/appointments';
import { withoutCalendar, type CalendarDraft, type Week } from '../../../lib/bookingDraft';
import { anyOpen, hoursColumn, hoursDraftOf, hoursText } from '../../../utils/openingHours';
import { LONG_LIST, nameMatches } from '../../../utils/nameSearch';
import { HoursEditor } from '../../account/HoursEditor';
import { Select } from '../../form/Select';
import { FindBox } from '../FindBox';
import { plus, type PartProps } from './parts';

const AT_ONCE = [1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30, 50];

/** Who has the time: the clinic, each doctor, each department, with their hours and how many patients at once. */
export function CalendarsSection({ d, settings, words, problems, change }: PartProps & { settings: BookingSettings }) {
    const { t, i18n } = useTranslation();
    const [open, setOpen] = useState<string | null>(null);
    const set = (ref: string, next: Partial<CalendarDraft>) => change({ calendars: d.calendars.map((c) => (c.ref === ref ? { ...c, ...next } : c)) });
    const clinic = d.calendars[0]!;
    const [find, setFind] = useState('');
    // One that is open or needs fixing stays in view, whatever is typed. Departments keep their place, so a line doesn't jump while it is named.
    const rows = [...words.inOrder(d.calendars.filter((c) => c.kind !== 'department')), ...d.calendars.filter((c) => c.kind === 'department')].filter((c) => open === c.ref || problems.some((p) => p.at === c.ref) || nameMatches(words.withName(c) || t('appointments.settings.newDepartment'), find.trim()));
    /** The hours it has when it keeps none of its own. */
    const inherited = (c: CalendarDraft) => (c.kind === 'clinic' || clinic.week === 'same' ? settings.listingHours : clinic.week === 'own' ? hoursColumn(clinic.hours) : null);

    function summary(c: CalendarDraft): string {
        if (c.week === 'none' || (c.week === 'same' && c.kind !== 'clinic' && clinic.week === 'none')) return t('appointments.settings.onlyExtra');
        const hours = c.week === 'own' ? hoursColumn(c.hours) : inherited(c);
        const times = hoursText(hours, i18n.language) || t('appointments.settings.noHours');
        return c.week === 'own' ? times : `${t(c.kind === 'clinic' ? 'appointments.settings.pageHours' : 'appointments.settings.clinicHours')}: ${times}`;
    }
    function setWeek(c: CalendarDraft, week: Week) {
        // Starting from the hours it had: usually only a day or two are different.
        set(c.ref, { week, hours: week === 'own' && !anyOpen(c.hours) ? hoursDraftOf(inherited(c)) : c.hours });
    }
    function add() {
        const ref = crypto.randomUUID();
        change({ calendars: [...d.calendars, { ref, kind: 'department', name: '', week: 'same', hours: hoursDraftOf(null), capacity: 1 }] });
        setOpen(ref);
    }

    return (
        <section className="ap-set">
            <h2>{t('appointments.settings.people')}</h2>
            <p className="ap-sub">{t('appointments.settings.peopleHint')}</p>
            {d.calendars.length >= LONG_LIST && <FindBox value={find} onChange={setFind} label={words.search.label} />}
            {rows.length === 0 && <p className="ap-sub">{words.search.none(find.trim())}</p>}
            <ul className="ap-lines">
                {rows.map((c) => {
                    const bad = problems.filter((p) => p.at === c.ref);
                    const isOpen = open === c.ref || bad.length > 0;
                    const name = words.withName(c) || t('appointments.settings.newDepartment');
                    return (
                        <li key={c.ref}>
                            <button type="button" className="ap-line" aria-expanded={isOpen} onClick={() => setOpen(open === c.ref ? null : c.ref)}>
                                <span>
                                    <strong>{name}</strong>
                                    <small>{summary(c)}{c.capacity > 1 && <> · {t('appointments.settings.atOnceShort', { count: c.capacity })}</>}</small>
                                </span>
                                <em>{t(isOpen ? 'appointments.settings.close' : 'appointments.settings.edit')}</em>
                            </button>
                            {isOpen && (
                                <div className="ap-edit">
                                    {c.kind === 'department' && (
                                        <label className="ap-field">
                                            <span>{t('appointments.settings.departmentName')}</span>
                                            <input type="text" maxLength={80} value={c.name ?? ''} placeholder={t('appointments.settings.departmentPlaceholder')} aria-invalid={bad.some((p) => p.key === 'department')} onChange={(e) => set(c.ref, { name: e.target.value })} />
                                        </label>
                                    )}
                                    {bad.some((p) => p.key === 'department') && <p className="acct-msg acct-msg--error">{t('appointments.settings.err.department')}</p>}
                                    <div className="ap-choices" role="radiogroup" aria-label={t('appointments.settings.hoursOf', { name })}>
                                        {(['same', 'own', 'none'] as const).map((week) => (
                                            <label key={week} className={`ap-choice${c.week === week ? ' is-on' : ''}`}>
                                                <input type="radio" name={`hours-${c.ref}`} checked={c.week === week} onChange={() => setWeek(c, week)} />
                                                <span>
                                                    <strong>{t(week === 'own' ? 'appointments.settings.ownHours' : week === 'none' ? 'appointments.settings.onlyExtra' : c.kind === 'clinic' ? 'appointments.settings.pageHours' : 'appointments.settings.clinicHours')}</strong>
                                                    {week === 'none' && <small>{t('appointments.settings.onlyExtraHint')}</small>}
                                                </span>
                                            </label>
                                        ))}
                                    </div>
                                    {c.week === 'own' && <HoursEditor value={c.hours} onChange={(hours) => set(c.ref, { hours })} showErrors />}
                                    {bad.some((p) => p.key === 'hours') && <p className="acct-msg acct-msg--error">{t('appointments.settings.err.hours')}</p>}
                                    <label className="ap-field is-short">
                                        <span>{t('appointments.settings.atOnce')}</span>
                                        <Select value={c.capacity} onChange={(v) => set(c.ref, { capacity: Number(v) })}>
                                            {plus(AT_ONCE, c.capacity).map((n) => <option key={n} value={n}>{n}</option>)}
                                        </Select>
                                    </label>
                                    {c.kind === 'department' && <button type="button" className="inq-link ap-remove" onClick={() => change(withoutCalendar(d, c.ref))}>{t('appointments.settings.removeDepartment', { name })}</button>}
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
            <button type="button" className="ms-mytrips-ghost" onClick={add}>{t('appointments.settings.addDepartment')}</button>
        </section>
    );
}
