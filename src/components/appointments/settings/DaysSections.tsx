import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { dayIn, dayLabel } from '../../../lib/appointments';
import { isOff, withExtraDays, type BookingDraft } from '../../../lib/bookingDraft';
import { spansText, timeChoices, timeLabel, type Span } from '../../../utils/openingHours';
import { addMonths, monthStart } from '../../../utils/monthGrid';
import { Select } from '../../form/Select';
import { MonthPicker } from '../MonthPicker';
import type { AppointmentWords } from '../words';
import type { PartProps } from './parts';

/** `own`: a doctor's My hours, where every day added is theirs and the whole clinic's are only to read. */
type DaysProps = Omit<PartProps, 'problems'> & { zone: string; own?: string };

/** Who a day is for, in the lists of extra days and days off. */
function useWho(d: BookingDraft, words: AppointmentWords) {
    const { t } = useTranslation();
    return {
        name: (ref: string | null) => (ref === null ? t('appointments.settings.everyone') : words.withName(d.calendars.find((c) => c.ref === ref) ?? { ref, kind: 'doctor', name: null }) || t('appointments.settings.newDepartment')),
        options: [
            <option key="" value="">{t('appointments.settings.everyone')}</option>,
            ...words.inOrder(d.calendars).filter((c) => c.kind !== 'clinic').map((c) => <option key={c.ref} value={c.ref}>{words.withName(c) || t('appointments.settings.newDepartment')}</option>),
        ],
    };
}

/** Days outside the usual week: tap one or more, say from when to when, and they are offered. */
export function ExtraDaysSection({ d, zone, words, change, own }: DaysProps) {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const [today] = useState(() => dayIn(Date.now(), zone));
    const [adding, setAdding] = useState(false);
    const [who, setWho] = useState(own ?? '');
    const [days, setDays] = useState<string[]>([]);
    const [span, setSpan] = useState<Span>(['09:00', '14:00']);
    const [month, setMonth] = useState(() => monthStart(today));
    const people = useWho(d, words);
    const wrong = span[1] <= span[0];
    // Days tapped for someone else stay; those this one is off are said, and not added.
    const off = days.filter((day) => isOff(d.closures, who || null, day));
    const on = days.filter((day) => !off.includes(day));
    const close = () => { setAdding(false); setDays([]); };

    return (
        <section className="ap-set">
            <h2>{t(own ? 'appointments.hours.extra' : 'appointments.settings.extra')}</h2>
            <p className="ap-sub">{t(own ? 'appointments.hours.extraHint' : 'appointments.settings.extraHint')}</p>
            <ul className="ap-rows">
                {d.openings.map((o) => (
                    <li key={`${o.ref}:${o.day}`}>
                        <span className="ap-row-main">
                            <strong>{dayLabel(o.day, lang)}</strong>
                            <small>{spansText(o.spans, lang)}{o.ref !== own && <> · {people.name(o.ref)}</>}</small>
                            {isOff(d.closures, o.ref, o.day) && <small className="acct-msg--error">{t('appointments.settings.extraOff')}</small>}
                        </span>
                        {(!own || o.ref === own) && <button type="button" className="inq-link" aria-label={t('appointments.settings.removeExtra', { when: dayLabel(o.day, lang), who: people.name(o.ref) })} onClick={() => change({ openings: d.openings.filter((x) => x !== o) })}>{t('appointments.remove')}</button>}
                    </li>
                ))}
            </ul>
            {adding ? (
                <div className="ap-edit">
                    {!own && <label className="ap-field">
                        <span>{t('appointments.settings.extraWho')}</span>
                        <Select value={who} onChange={setWho} search={words.search}>{people.options}</Select>
                    </label>}
                    <MonthPicker month={month} onMonth={setMonth} min={today} max={addMonths(today, 24)} isOpen={(day) => !isOff(d.closures, who || null, day)}
                        picked={(day) => on.includes(day)} onPick={(day) => setDays((s) => (s.includes(day) ? s.filter((x) => x !== day) : [...s, day].sort()))} />
                    <p className="ap-sub" aria-live="polite">{on.length > 0 ? on.map((day) => dayLabel(day, lang)).join(' · ') : t('appointments.settings.extraPick')}</p>
                    {off.length > 0 && <p className="ap-warn" role="status">{t('appointments.settings.extraSkipped', { who: people.name(who || null), days: off.map((day) => dayLabel(day, lang)).join(' · ') })}</p>}
                    <div className="ap-pair">
                        {(['from', 'to'] as const).map((end, k) => (
                            <label key={end} className="ap-field">
                                <span>{t(end === 'from' ? 'appointments.settings.extraFrom' : 'appointments.settings.extraTo')}</span>
                                <Select value={span[k]} onChange={(v) => setSpan((s) => (k === 0 ? [v, s[1]] : [s[0], v]))}>
                                    {timeChoices(end, span[k]).map((time) => <option key={time} value={time}>{time === '24:00' ? t('account.hours.midnight') : timeLabel(time, lang)}</option>)}
                                </Select>
                            </label>
                        ))}
                    </div>
                    {wrong && <p className="acct-msg acct-msg--error" role="alert">{t('account.hours.err.order')}</p>}
                    <div className="ap-actions">
                        <button type="button" className="ms-mytrips-primary" disabled={on.length === 0 || wrong} onClick={() => { change({ openings: withExtraDays(d.openings, who || null, on, span) }); close(); }}>{t('appointments.settings.offAdd')}</button>
                        <button type="button" className="ms-mytrips-ghost" onClick={close}>{t('appointments.back')}</button>
                    </div>
                </div>
            ) : <button type="button" className="ms-mytrips-ghost" onClick={() => setAdding(true)}>{t('appointments.settings.extraNew')}</button>}
        </section>
    );
}

/** Holidays and absences: tap the first day and the last, for everyone or for one of them. */
export function DaysOffSection({ d, zone, words, change, own }: DaysProps) {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const [today] = useState(() => dayIn(Date.now(), zone));
    const [adding, setAdding] = useState(false);
    const [who, setWho] = useState(own ?? '');
    const [range, setRange] = useState<{ from: string; to: string } | null>(null);
    const [month, setMonth] = useState(() => monthStart(today));
    const people = useWho(d, words);
    const span = (c: { from: string; to: string }) => (c.from === c.to ? dayLabel(c.from, lang) : t('appointments.settings.fromTo', { from: dayLabel(c.from, lang), to: dayLabel(c.to, lang) }));
    // The first tap is one day off; a later day after it makes it a run of days.
    const pick = (day: string) => setRange((r) => (r && r.from === r.to && day > r.from ? { from: r.from, to: day } : { from: day, to: day }));

    return (
        <section className="ap-set">
            <h2>{t(own ? 'appointments.hours.off' : 'appointments.settings.off')}</h2>
            <p className="ap-sub">{t(own ? 'appointments.hours.offHint' : 'appointments.settings.offHint')}</p>
            <ul className="ap-rows">
                {d.closures.map((c, i) => (
                    <li key={`${c.ref}:${c.from}:${c.to}:${i}`}>
                        <span className="ap-row-main"><strong>{span(c)}</strong>{c.ref !== own && <small>{people.name(c.ref)}</small>}</span>
                        {(!own || c.ref === own) && <button type="button" className="inq-link" aria-label={t('appointments.settings.removeOff', { when: span(c), who: people.name(c.ref) })} onClick={() => change({ closures: d.closures.filter((_, j) => j !== i) })}>{t('appointments.remove')}</button>}
                    </li>
                ))}
            </ul>
            {adding ? (
                <div className="ap-edit">
                    {!own && <label className="ap-field">
                        <span>{t('appointments.settings.offWho')}</span>
                        <Select value={who} onChange={setWho} search={words.search}>{people.options}</Select>
                    </label>}
                    <MonthPicker month={month} onMonth={setMonth} min={today} max={addMonths(today, 24)} isOpen={() => true}
                        picked={(day) => range !== null && day >= range.from && day <= range.to} onPick={pick} />
                    <p className="ap-sub" aria-live="polite">{range ? span(range) : t('appointments.settings.offPick')}</p>
                    <div className="ap-actions">
                        <button type="button" className="ms-mytrips-primary" disabled={!range} onClick={() => {
                            change({ closures: [...d.closures, { ref: who || null, ...range! }].sort((a, b) => a.from.localeCompare(b.from)) });
                            setAdding(false);
                            setRange(null);
                        }}>{t('appointments.settings.offAdd')}</button>
                        <button type="button" className="ms-mytrips-ghost" onClick={() => { setAdding(false); setRange(null); }}>{t('appointments.back')}</button>
                    </div>
                </div>
            ) : <button type="button" className="ms-mytrips-ghost" onClick={() => setAdding(true)}>{t('appointments.settings.offNew')}</button>}
        </section>
    );
}
