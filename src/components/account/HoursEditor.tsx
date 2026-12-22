import { useTranslation } from 'react-i18next';
import { Select } from '../form/Select';
import { IconClose } from '../icons/Icons';
import {
    DAYS, MAX_SPANS, addShift, anyOpen, dayError, dayLabel, timeChoices, timeLabel, toggleDay, type Day, type HoursDraft, type Span,
} from '../../utils/openingHours';

/**
 * "Opening hours" in the clinic's profile form: a tick per day, and one or two
 * shifts for the days it opens. Saved with the form's own Save; the rules are in
 * utils/openingHours.ts. A day ticked for the first time copies the day before,
 * so a normal week is one choice and six ticks.
 */
export function HoursEditor({ value, onChange, showErrors }: {
    value: HoursDraft;
    onChange: (next: HoursDraft) => void;
    showErrors: boolean;
}) {
    const { t, i18n } = useTranslation();
    const stated = anyOpen(value);
    const setSpans = (day: Day, spans: Span[]) => onChange({ ...value, [day]: { open: true, spans } });

    return (
        <div>
            <ul className="acct-days">
                {DAYS.map((day) => {
                    const d = value[day];
                    const name = dayLabel(day, i18n.language);
                    const err = showErrors ? dayError(d) : null;
                    const more = d.open && d.spans.length < MAX_SPANS ? addShift(d.spans) : null;
                    return (
                        <li key={day} className="acct-day">
                            <label className="acct-day-name">
                                <input type="checkbox" checked={d.open} onChange={() => onChange(toggleDay(value, day))} />
                                {name}
                            </label>
                            {!d.open ? (
                                stated && <span className="acct-hint">{t('account.hours.closed')}</span>
                            ) : (
                                <div className="acct-day-spans">
                                    {d.spans.map((span, i) => (
                                        <div key={i} className="acct-span" role="group" aria-label={t('account.hours.shiftN', { day: name, n: i + 1 })}>
                                            {(['from', 'to'] as const).map((end, k) => (
                                                <Select key={end} value={span[k]} aria-label={t(`account.hours.${end}N`, { day: name, n: i + 1 })}
                                                    onChange={(v) => setSpans(day, d.spans.map((s, j) => (j !== i ? s : k === 0 ? [v, s[1]] : [s[0], v]) as Span))}>
                                                    {timeChoices(end, span[k]).map((time) => (
                                                        <option key={time} value={time}>{time === '24:00' ? t('account.hours.midnight') : timeLabel(time, i18n.language)}</option>
                                                    ))}
                                                </Select>
                                            ))}
                                            {d.spans.length > 1 && (
                                                <button type="button" className="acct-iconbtn" onClick={() => setSpans(day, d.spans.filter((_, j) => j !== i))}
                                                    aria-label={t('account.hours.removeShift', { day: name, n: i + 1 })}>
                                                    <IconClose size={15} weight={2} />
                                                </button>
                                            )}
                                        </div>
                                    ))}
                                    {more && (
                                        <button type="button" className="acct-link" onClick={() => setSpans(day, more)}
                                            aria-label={t('account.hours.addShiftTo', { day: name })}>
                                            {t('account.hours.addShift')}
                                        </button>
                                    )}
                                    {err && <p className="acct-msg acct-msg--error" role="alert">{t(`account.hours.err.${err}`)}</p>}
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
            {!stated && <p className="acct-status is-empty">{t('account.hours.none')}</p>}
        </div>
    );
}
