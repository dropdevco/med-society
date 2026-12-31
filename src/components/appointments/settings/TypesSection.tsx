import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { TYPE_KINDS, isTypeKind, type SettingsType, type TypeKind } from '../../../lib/appointments';
import { lengthChoices, onlyExtra, weekFor, type BookingDraft, type CalendarDraft } from '../../../lib/bookingDraft';
import { hoursText, type OpeningHours } from '../../../utils/openingHours';
import { LONG_LIST, nameMatches } from '../../../utils/nameSearch';
import { Select } from '../../form/Select';
import { FindBox } from '../FindBox';
import type { AppointmentWords } from '../words';
import { plus, type PartProps } from './parts';

const GAPS = [0, 5, 10, 15, 20, 30, 45, 60, 90, 120];

/** What patients can come for: each one a line, opened to change it. */
export function TypesSection({ d, listingHours, seeHours, words, problems, change }: PartProps & {
    listingHours: OpeningHours | null; /** Goes to where somebody's hours for one of these are set. */ seeHours: (ref: string, type: string) => void;
}) {
    const { t } = useTranslation();
    const [open, setOpen] = useState<string | null>(null);
    const set = (id: string, next: Partial<SettingsType>) => change({ types: d.types.map((x) => (x.id === id ? { ...x, ...next } : x)) });
    const nameOf = (x: SettingsType) => (x.kind === 'other' && !x.name?.trim() ? t('appointments.settings.newType') : words.typeName({ kind: x.kind, name: x.name?.trim() || null }));

    function add() {
        const id = crypto.randomUUID();
        const kind: TypeKind = TYPE_KINDS.find((k) => k !== 'other' && !d.types.some((x) => x.kind === k)) ?? 'other';
        change({ types: [...d.types, { id, kind, name: null, minutes: 30, gapMinutes: 0, needsAppointment: true, note: null, calendars: [d.calendars[0]!.ref] }] });
        setOpen(id);
    }

    return (
        <section className="ap-set">
            <h2>{t('appointments.settings.types')}</h2>
            <p className="ap-sub">{t('appointments.settings.typesHint')}</p>
            <ul className="ap-lines">
                {d.types.map((x) => {
                    const bad = problems.filter((p) => p.at === x.id);
                    const isOpen = open === x.id || bad.length > 0;
                    const whom = d.calendars.filter((c) => x.calendars.includes(c.ref)).map(words.withName);
                    return (
                        <li key={x.id}>
                            <button type="button" className="ap-line" aria-expanded={isOpen} onClick={() => setOpen(open === x.id ? null : x.id)}>
                                <span>
                                    <strong>{nameOf(x)}</strong>
                                    <small>{x.needsAppointment ? words.length(x.minutes) : t('appointments.settings.walkIn')} · {whom.length > 3 ? t('appointments.settings.nPlaces', { count: whom.length }) : whom.join(', ')}</small>
                                </span>
                                <em>{t(isOpen ? 'appointments.settings.close' : 'appointments.settings.edit')}</em>
                            </button>
                            {isOpen && (
                                <div className="ap-edit">
                                    <div className="ap-pair">
                                        <label className="ap-field">
                                            <span>{t('appointments.settings.kind')}</span>
                                            <Select value={x.kind} onChange={(v) => { if (isTypeKind(v)) set(x.id, { kind: v }); }}>
                                                {TYPE_KINDS.map((k) => <option key={k} value={k}>{t(`appointments.kind.${k}`)}</option>)}
                                            </Select>
                                        </label>
                                        <label className="ap-field">
                                            <span>{t(x.kind === 'other' ? 'appointments.settings.name' : 'appointments.settings.nameOptional')}</span>
                                            <input type="text" maxLength={80} value={x.name ?? ''} aria-invalid={bad.some((p) => p.key === 'name')} onChange={(e) => set(x.id, { name: e.target.value || null })} />
                                        </label>
                                    </div>
                                    {bad.some((p) => p.key === 'name') && <p className="acct-msg acct-msg--error">{t('appointments.settings.err.name')}</p>}
                                    <div className="ap-choices" role="radiogroup" aria-label={t('appointments.settings.need')}>
                                        {[true, false].map((need) => (
                                            <label key={String(need)} className={`ap-choice${x.needsAppointment === need ? ' is-on' : ''}`}>
                                                <input type="radio" name={`need-${x.id}`} checked={x.needsAppointment === need} onChange={() => set(x.id, { needsAppointment: need })} />
                                                <span><strong>{t(need ? 'appointments.settings.needs' : 'appointments.settings.walkIn')}</strong><small>{t(need ? 'appointments.settings.needsHint' : 'appointments.settings.walkInHint')}</small></span>
                                            </label>
                                        ))}
                                    </div>
                                    {x.needsAppointment && (
                                        <div className="ap-pair">
                                            <label className="ap-field">
                                                <span>{t('appointments.settings.length')}</span>
                                                <Select value={x.minutes} onChange={(v) => set(x.id, { minutes: Number(v) })}>
                                                    {lengthChoices(x.minutes).map((m) => <option key={m} value={m}>{words.length(m)}</option>)}
                                                </Select>
                                            </label>
                                            <label className="ap-field">
                                                <span>{t('appointments.settings.gap')}</span>
                                                <Select value={x.gapMinutes} onChange={(v) => set(x.id, { gapMinutes: Number(v) })}>
                                                    {plus(GAPS, x.gapMinutes).map((m) => <option key={m} value={m}>{m === 0 ? t('appointments.settings.noGap') : words.length(m)}</option>)}
                                                </Select>
                                            </label>
                                        </div>
                                    )}
                                    <Whom d={d} type={x} listingHours={listingHours} seeHours={(ref) => seeHours(ref, x.id)} words={words} onChange={(calendars) => set(x.id, { calendars })} />
                                    {bad.some((p) => p.key === 'who') && <p className="acct-msg acct-msg--error">{t('appointments.settings.err.who')}</p>}
                                    <label className="ap-field">
                                        <span>{t('appointments.settings.note')}</span>
                                        <input type="text" maxLength={300} value={x.note ?? ''} placeholder={t('appointments.settings.notePlaceholder')} onChange={(e) => set(x.id, { note: e.target.value || null })} />
                                    </label>
                                    <button type="button" className="inq-link ap-remove" onClick={() => change({ types: d.types.filter((y) => y.id !== x.id) })}>{t('appointments.settings.removeType', { name: nameOf(x) })}</button>
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
            {d.types.length === 0 && <p className="ap-note">{t('appointments.settings.noTypes')}</p>}
            {d.types.length < 40 && <button type="button" className="ms-mytrips-ghost" onClick={add}>{t('appointments.settings.addType')}</button>}
        </section>
    );
}

/** Who does it, among all the clinic has, and when each of them does: searchable once there are many, with those chosen counted. */
function Whom({ d, type, listingHours, seeHours, words, onChange }: {
    d: BookingDraft; type: SettingsType; listingHours: OpeningHours | null; seeHours: (ref: string) => void; words: AppointmentWords; onChange: (refs: string[]) => void;
}) {
    const { t, i18n } = useTranslation();
    const [all, chosen] = [d.calendars, type.calendars];
    function when(c: CalendarDraft): string {
        if (onlyExtra(d, c)) return t('appointments.settings.onlyExtra');
        return hoursText(weekFor(d, c, type.id, listingHours), i18n.language) || t(c.byType[type.id]?.on ? 'appointments.hours.kinds.never' : 'appointments.settings.noHoursYet');
    }
    const [find, setFind] = useState('');
    const nameOf = (c: CalendarDraft) => words.withName(c) || t('appointments.settings.newDepartment');
    const shown = words.inOrder(all).filter((c) => nameMatches(nameOf(c), find.trim()));
    const more = shown.filter((c) => c.kind !== 'clinic' && !chosen.includes(c.ref));
    return (
        <fieldset className="ap-who">
            <legend>{t('appointments.settings.with')}</legend>
            {all.length >= LONG_LIST && (
                <>
                    <FindBox value={find} onChange={setFind} label={words.search.label} />
                    <p className="ap-who-count">
                        <span aria-live="polite">{t('appointments.settings.chosen', { count: chosen.length })}</span>
                        {more.length > 1 && <button type="button" className="inq-link" onClick={() => onChange([...chosen, ...more.map((c) => c.ref)])}>{t(find.trim() ? 'appointments.settings.addShown' : 'appointments.settings.addAll', { count: more.length })}</button>}
                    </p>
                </>
            )}
            <div className="ap-who-list">
                {shown.map((c) => (
                    <div key={c.ref}>
                        <label className="ap-check">
                            <input type="checkbox" checked={chosen.includes(c.ref)} onChange={() => onChange(chosen.includes(c.ref) ? chosen.filter((r) => r !== c.ref) : [...chosen, c.ref])} />
                            {nameOf(c)}
                        </label>
                        {chosen.includes(c.ref) && (
                            <p className="ap-who-when">
                                {when(c)}{' '}
                                <button type="button" className="inq-link inq-link-inline" aria-label={`${t('appointments.settings.changeHours')}: ${nameOf(c)}`} onClick={() => seeHours(c.ref)}>{t('appointments.settings.changeHours')}</button>
                            </p>
                        )}
                    </div>
                ))}
                {shown.length === 0 && <p className="ap-sub">{words.search.none(find.trim())}</p>}
            </div>
        </fieldset>
    );
}
