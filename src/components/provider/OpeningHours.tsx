import { useTranslation } from 'react-i18next';
import { IconClock } from '../icons/Icons';
import { allDay, dayLabel, hoursLines, hoursOf, timeLabel, todayAt } from '../../utils/openingHours';

/**
 * The hours a clinic set in its dashboard, today's line in bold on the clinic's
 * own clock. Nothing when it has stated none. No "open now": the week says
 * nothing about holidays, and a patient may be about to cross the border on it.
 */
export function OpeningHours({ hours: raw, region }: { hours: unknown; region?: string }) {
    const { t, i18n } = useTranslation();
    const hours = hoursOf(raw);
    if (!hours) return null;
    const today = todayAt(region);
    const lang = i18n.language;

    return (
        <div data-section="hours" className="ms-hours">
            <IconClock size={17} />
            <div>
                <h3>{t('providerPage.hours')}</h3>
                <dl>
                    {hoursLines(hours).map(({ days, spans }) => (
                        <div key={days[0]} className={days.includes(today) ? 'is-today' : undefined}>
                            <dt>
                                {dayLabel(days[0], lang, 'short')}
                                {days.length > 1 && ` – ${dayLabel(days[days.length - 1], lang, 'short')}`}
                            </dt>
                            <dd>
                                {spans.length === 0 ? t('providerPage.closed')
                                    : allDay(spans) ? t('providerPage.open24')
                                        : spans.map(([from, to]) => <span key={from}>{timeLabel(from, lang)} – {timeLabel(to, lang)}</span>)}
                            </dd>
                        </div>
                    ))}
                </dl>
            </div>
        </div>
    );
}
