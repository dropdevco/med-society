import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMessagingGet } from '../../../lib/messaging';
import { errorKey } from '../../../lib/appointments';
import { canSearch, whenText, type CalendarVisit } from '../../../lib/visits';
import { FindBox } from '../FindBox';
import { useNamesOf } from './useDesk';
import { useSettled, type PathAt } from './useCalendar';
import { useDeskWords, type Desk } from './words';

/** Finds an appointment by its patient, their phone or its number, the next ones first. Nothing is asked before something is typed. */
export function FindVisit({ desk, path, today, onPick }: { desk: Desk; path: PathAt; today: string; onPick: (v: CalendarVisit, box: Element) => void }) {
    const { t } = useTranslation();
    const { withWhom, who } = useDeskWords(desk);
    const [text, setText] = useState('');
    const q = useSettled(text.trim());
    const ask = canSearch(q) && canSearch(text);
    const read = useMessagingGet<{ visits: CalendarVisit[] }>(ask ? path('visits/find', { q }) : null);
    useNamesOf(desk, read.data?.visits.map((v) => v.calendar) ?? []);
    return (
        <div className="cal-find" role="search" onKeyDown={(e) => { if (e.key === 'Escape' && text) { e.stopPropagation(); setText(''); } }}>
            <FindBox value={text} onChange={setText} label={t('appointments.find.patient')} />
            {ask && (
                <div className="cal-found" role="group" aria-label={t('appointments.calendar.found')}>
                    {read.data?.visits.map((v) => (
                        <button key={v.id} type="button" onClick={(e) => { const box = e.currentTarget.closest('.cal-find')!; setText(''); onPick(v, box); }}>
                            <strong>{who(v)}</strong><small>{whenText(v, desk.words.lang, today)} · {withWhom(v)}{v.status === 'confirmed' ? '' : ` · ${t(`appointments.calendar.status.${v.status}`)}`}</small>
                        </button>
                    ))}
                    {!(read.data && read.data.visits.length > 0) && <p role="status">{read.error ? t(errorKey(read.error.code)) : read.data ? t('appointments.calendar.noneFound') : t('messaging.loading')}</p>}
                </div>
            )}
        </div>
    );
}
