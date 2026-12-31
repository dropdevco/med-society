import { useCallback, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useMessagingGet, useVisibleInterval } from '../../lib/messaging';
import { errorKey, groupByDay, type CalendarRef, type ClinicAppointment, type ClinicBooked } from '../../lib/appointments';
import type { AppointmentWords } from './words';

const REFRESH_MS = 30_000;
/** How many at least at first, and how many more each time; the API lists no more than MAX, and whole days where it can. */
const STEP = 30;
const MAX = 500;

/** What is booked, day by day from today: with `who` (one of these per person: see its key), or with everyone. */
export function BookedList({ listingId, userId, who, changes, today, headOf, row, plan, words }: {
    listingId: string; userId: string; who: CalendarRef | null;
    /** Goes up each time something here was answered or cancelled, to ask again. */
    changes: number;
    today: string; headOf: (day: string) => string; row: (a: ClinicAppointment) => ReactNode;
    /** With one person chosen: their day in full, in place of only what is booked. */
    plan?: (day: string, items: ClinicAppointment[]) => ReactNode;
    words: AppointmentWords;
}) {
    const { t } = useTranslation();
    const [count, setCount] = useState(STEP);
    const { data, error, loading, reload } = useMessagingGet<ClinicBooked>(`/listings/${listingId}/appointments/booked?u=${userId}&calendar=${who?.ref ?? ''}&n=${changes}&count=${count}`, { keepWhileLoading: true });
    useVisibleInterval(useCallback(() => reload(), [reload]), REFRESH_MS);
    if (!data) return error ? <p className="ap-note">{t(errorKey(error.code))}</p> : <p className="ap-sub">{t('messaging.loading')}</p>;

    const days = groupByDay(data.booked);
    const shown = days.has(today) ? days : new Map([[today, [] as ClinicAppointment[]], ...days]);
    return (
        <>
            {[...shown].map(([d, items]) => (
                <div key={d} className="ap-day">
                    <h3>{headOf(d)}</h3>
                    {d === today && plan ? plan(d, items) : items.length > 0 ? <ul className="ap-folds">{items.map(row)}</ul> : <p className="ap-sub">{t('appointments.clinic.dayEmpty')}</p>}
                </div>
            ))}
            {shown.size === 1 && who && !data.later && <p className="ap-sub">{t('appointments.clinic.nothingWith', { who: words.withName(who) })}</p>}
            {data.later && (data.booked.length < MAX
                ? <button type="button" className="inq-link ap-more-rows" disabled={loading} onClick={() => setCount(Math.min(MAX, data.booked.length + STEP))}>{t('appointments.clinic.showLater')}</button>
                : <p className="ap-sub">{t('appointments.clinic.listFull', { count: data.booked.length })}</p>)}
        </>
    );
}
