import { useTranslation } from 'react-i18next';
import { useMessagingGet } from '../../../lib/messaging';
import { errorKey } from '../../../lib/appointments';
import { timeText } from '../../../lib/setup';
import { longDay, slotsOf, fitsAt, type CalendarDays, type Slot, type Visit } from '../../../lib/visits';
import { Sheet } from '../setup/Sheet';
import { Tiles } from '../setup/Tiles';
import type { Place } from '../setup/place';
import { CARD, placed } from './overlay';
import type { PathAt } from './useCalendar';
import type { Desk } from './words';

/** Which times somebody has left on a day; one of them starts a new appointment. */
export function SlotsCard({ desk, path, calendar, day, service, moving, at, onPick, onDay, onLeave }: {
    desk: Desk; path: PathAt; calendar: string; day: string; service: string | null; moving: Visit | null; at: Place | null; onPick: (slot: Slot) => void; onDay: () => void; onLeave: () => void;
}) {
    const { t } = useTranslation();
    const { words, setup } = desk;
    const read = useMessagingGet<CalendarDays>(path('calendar', { from: day, days: 1, calendar }));
    const fits = moving && read.data ? fitsAt(read.data, calendar, day, moving) : null;
    const slots = read.data ? slotsOf(read.data.open, calendar, day, service, (id) => setup.services.find((s) => s.id === id)?.minutes ?? 30).filter((s) => !fits || fits(s.from)) : null;
    const only = setup.services.find((s) => s.id === service);
    return (
        <Sheet title={longDay(day, words.lang)} {...placed(at, CARD.wide)} onLeave={onLeave}>
            <p className="ap-sub">{[words.personName(calendar), only ? words.serviceName(only) : t('appointments.setup.allServices')].join(' · ')}</p>
            {!slots ? <p className="ap-sub">{read.error ? t(errorKey(read.error.code)) : t('messaging.loading')}</p>
                : slots.length === 0 ? <p className="ap-sub">{t('appointments.calendar.noSlots')}</p>
                    : <Tiles label={t('appointments.calendar.openTimes')} across={3} on={[]} options={slots.map((s) => ({ id: s.from, text: timeText(s.from, words.lang) }))} onPick={(m) => onPick(slots.find((s) => s.from === m)!)} />}
            <button type="button" className="inq-link su-start" onClick={onDay}>{t('appointments.calendar.wholeDay')}</button>
        </Sheet>
    );
}
