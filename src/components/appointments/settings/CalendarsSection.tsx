import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { dayIn, dayLabel, type BookingSettings, type HoursChange } from '../../../lib/appointments';
import { onlyExtra, typesOf, usualWeek, withoutCalendar, type CalendarDraft } from '../../../lib/bookingDraft';
import { hoursDraftOf, hoursText } from '../../../utils/openingHours';
import { LONG_LIST, nameMatches } from '../../../utils/nameSearch';
import { Select } from '../../form/Select';
import { FindBox } from '../FindBox';
import { HoursChanges } from './HoursChanges';
import { KindHours } from './KindHours';
import { hoursId, plus, type HoursAt, type PartProps } from './parts';
import { WeekChoice } from './WeekChoice';

/** How long a line says that the doctor changed their own hours; opened, it always does. */
const NEWS_FOR_MS = 30 * 86_400_000;
const AT_ONCE = [1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30, 50];

/** Who has the time: the clinic, each doctor, each department, with their hours and how many patients at once. */
export function CalendarsSection({ d, settings, changes, at, setAt, words, problems, change }: PartProps & {
    settings: BookingSettings; changes: readonly HoursChange[]; /** The one that is open: here, or from what patients can come for. */ at: HoursAt | null; setAt: (at: HoursAt | null) => void;
}) {
    const { t, i18n } = useTranslation();
    const open = at?.ref ?? null;
    const [now] = useState(() => Date.now());
    const set = (ref: string, next: Partial<CalendarDraft>) => change({ calendars: d.calendars.map((c) => (c.ref === ref ? { ...c, ...next } : c)) });
    const clinic = d.calendars[0]!;
    const [find, setFind] = useState('');
    // One that is open or needs fixing stays in view, whatever is typed. Departments keep their place, so a line doesn't jump while it is named.
    const rows = [...words.inOrder(d.calendars.filter((c) => c.kind !== 'department')), ...d.calendars.filter((c) => c.kind === 'department')].filter((c) => open === c.ref || problems.some((p) => p.at === c.ref) || nameMatches(words.withName(c) || t('appointments.settings.newDepartment'), find.trim()));
    /** The hours it has when it keeps none of its own. */
    const inherited = (c: CalendarDraft) => (c.kind === 'clinic' ? settings.listingHours : usualWeek(d, clinic, settings.listingHours));

    function summary(c: CalendarDraft): string {
        if (onlyExtra(d, c)) return t('appointments.settings.onlyExtra');
        const times = hoursText(usualWeek(d, c, settings.listingHours), i18n.language) || t('appointments.settings.noHours');
        return c.week === 'own' ? times : `${t(c.kind === 'clinic' ? 'appointments.settings.pageHours' : 'appointments.settings.clinicHours')}: ${times}`;
    }
    function add() {
        const ref = crypto.randomUUID();
        change({ calendars: [...d.calendars, { ref, kind: 'department', name: '', week: 'same', hours: hoursDraftOf(null), capacity: 1, byType: {} }] });
        setAt({ ref, type: null });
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
                    const does = typesOf(d, c.ref);
                    const limited = onlyExtra(d, c) ? 0 : does.filter((x) => c.byType[x.id]?.on).length;
                    const theirs = changes.filter((x) => x.ref === c.ref);
                    const news = theirs[0]?.byDoctor && now - Date.parse(theirs[0].at) < NEWS_FOR_MS ? theirs[0] : null;
                    return (
                        <li key={c.ref} id={hoursId(c.ref)}>
                            <button type="button" className="ap-line" aria-expanded={isOpen} onClick={() => setAt(open === c.ref ? null : { ref: c.ref, type: null })}>
                                <span>
                                    <strong>{name}</strong>
                                    <small>{summary(c)}{c.capacity > 1 && <> · {t('appointments.settings.atOnceShort', { count: c.capacity })}</>}{limited > 0 && <> · {t('appointments.hours.kinds.limited', { count: limited })}</>}</small>
                                    {news && <small>{t('appointments.hours.changed.short', { when: dayLabel(dayIn(Date.parse(news.at), settings.timeZone), i18n.language, undefined, 'short') })}</small>}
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
                                    <WeekChoice c={c} name={name} inherited={inherited(c)} bad={bad.some((p) => p.key === 'hours' && !p.type)} onChange={(next) => set(c.ref, next)} />
                                    {!onlyExtra(d, c) && (
                                        <KindHours c={c} who={name} types={does} week={usualWeek(d, c, settings.listingHours)} open={open === c.ref ? at!.type : null} setOpen={(type) => setAt({ ref: c.ref, type })}
                                            words={words} problems={bad} onChange={(byType) => set(c.ref, { byType })} />
                                    )}
                                    <label className="ap-field is-short">
                                        <span>{t('appointments.settings.atOnce')}</span>
                                        <Select value={c.capacity} onChange={(v) => set(c.ref, { capacity: Number(v) })}>
                                            {plus(AT_ONCE, c.capacity).map((n) => <option key={n} value={n}>{n}</option>)}
                                        </Select>
                                    </label>
                                    <HoursChanges changes={theirs} zone={settings.timeZone} />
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
