import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SettingsType } from '../../../lib/appointments';
import type { CalendarDraft, DraftProblem } from '../../../lib/bookingDraft';
import { anyOpen, halfOf, hoursColumn, hoursDraftOf, hoursText, isWithin, within, type OpeningHours } from '../../../utils/openingHours';
import { LONG_LIST, nameMatches } from '../../../utils/nameSearch';
import { HoursEditor } from '../../account/HoursEditor';
import { FindBox } from '../FindBox';
import type { AppointmentWords } from '../words';
import { hoursId } from './parts';

/**
 * When each thing somebody does is offered: any time in their usual week, or only at certain hours of it (check-ups in
 * the morning, X-rays in the evening). Nothing is shown for someone who does one thing: that is their usual week. Nor is
 * it for whom only extra days are set (onlyExtra), which the caller sees to.
 */
export function KindHours({ c, who, types, week, open, setOpen, words, problems, onChange }: {
    c: CalendarDraft; /** Whose they are, when that isn't the reader. */ who?: string; /** What they do. */ types: readonly SettingsType[]; /** Their usual week; null: nobody has said. */ week: OpeningHours | null;
    open: string | null; setOpen: (type: string | null) => void; words: AppointmentWords; problems: readonly DraftProblem[]; onChange: (byType: CalendarDraft['byType']) => void;
}) {
    const { t, i18n } = useTranslation();
    const [find, setFind] = useState('');
    if (types.length < 2 && !types.some((x) => c.byType[x.id]?.on)) return null;
    const nameOf = (x: SettingsType) => (x.kind === 'other' && !x.name?.trim() ? t('appointments.settings.newType') : words.typeName({ kind: x.kind, name: x.name?.trim() || null }));
    // Somebody in only in the mornings has nothing to part.
    const [mornings, afternoons] = [halfOf(week, 'morning'), halfOf(week, 'afternoon')];
    const isBad = (x: SettingsType) => problems.some((p) => p.type === x.id);
    return (
        <>
            <h3 className="ap-kinds">{t('appointments.hours.kinds.title')}</h3>
            <p className="ap-sub">{t('appointments.hours.kinds.hint')}</p>
            {types.length >= LONG_LIST && <FindBox value={find} onChange={setFind} label={t('appointments.hours.kinds.find')} />}
            <ul className="ap-lines">
                {types.filter((x) => open === x.id || isBad(x) || nameMatches(nameOf(x), find.trim())).map((x) => {
                    const { on, hours } = c.byType[x.id] ?? { on: false, hours: hoursDraftOf(null) };
                    const own = hoursColumn(hours);
                    const isOpen = open === x.id || isBad(x);
                    const offered = hoursText(within(week, own ?? {}), i18n.language);
                    const set = (next: Partial<{ on: boolean; hours: typeof hours }>) => onChange({ ...c.byType, [x.id]: { on, hours, ...next } });
                    return (
                        <li key={x.id} id={hoursId(c.ref, x.id)}>
                            <button type="button" className="ap-line" aria-expanded={isOpen} onClick={() => setOpen(open === x.id ? null : x.id)}>
                                <span>
                                    <strong>{nameOf(x)}</strong>
                                    {/* Whose, where a link can lead straight here with their name out of sight. */}
                                    <small>{isOpen && who && `${who} · `}{on ? offered || t('appointments.hours.kinds.never') : t('appointments.hours.kinds.any')}</small>
                                </span>
                                <em>{t(isOpen ? 'appointments.settings.close' : 'appointments.settings.edit')}</em>
                            </button>
                            {isOpen && (
                                <div className="ap-edit">
                                    <div className="ap-choices" role="radiogroup" aria-label={t('appointments.settings.hoursOf', { name: nameOf(x) })}>
                                        {[false, true].map((certain) => (
                                            <label key={String(certain)} className={`ap-choice${on === certain ? ' is-on' : ''}`}>
                                                {/* Starting from their week; what was set before is there again if they come back to it. */}
                                                <input type="radio" name={`kind-${c.ref}-${x.id}`} checked={on === certain} onChange={() => set({ on: certain, hours: certain && !anyOpen(hours) ? hoursDraftOf(week) : hours })} />
                                                <strong>{t(certain ? 'appointments.hours.kinds.certain' : 'appointments.hours.kinds.any')}</strong>
                                            </label>
                                        ))}
                                    </div>
                                    {on && (
                                        <>
                                            {mornings && afternoons && (
                                                <div className="ap-actions">
                                                    <button type="button" className="ms-mytrips-ghost" onClick={() => set({ hours: hoursDraftOf(mornings) })}>{t('appointments.hours.kinds.morning')}</button>
                                                    <button type="button" className="ms-mytrips-ghost" onClick={() => set({ hours: hoursDraftOf(afternoons) })}>{t('appointments.hours.kinds.afternoon')}</button>
                                                </div>
                                            )}
                                            <HoursEditor value={hours} onChange={(next) => set({ hours: next })} showErrors />
                                            {own && !isWithin(week, own) && <p className="ap-note">{t(offered ? 'appointments.hours.kinds.outside' : 'appointments.hours.kinds.allOutside')}</p>}
                                        </>
                                    )}
                                    {isBad(x) && <p className="acct-msg acct-msg--error">{t('appointments.settings.err.hours')}</p>}
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
        </>
    );
}
