import { useCallback, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useMessagingGet, useVisibleInterval } from '../../lib/messaging';
import { planLines, timeLabel, type CalendarRef, type ClinicAppointment, type ClinicDay } from '../../lib/appointments';
import type { useAppointmentWords } from './words';

const REFRESH_MS = 60_000;

/**
 * One person's day, or what is left of today: what is booked, when Google Calendar says they are busy, and the free time
 * between, in order. Free time is only named when it is known; until then, or if it can't be read, what is booked stands alone.
 */
export function DayPlan({ listingId, userId, who, day, items, row, words }: {
    listingId: string; userId: string; who: CalendarRef; day: string; items: readonly ClinicAppointment[]; row: (a: ClinicAppointment) => ReactNode;
    words: ReturnType<typeof useAppointmentWords>;
}) {
    const { t, i18n } = useTranslation();
    // `n`: asked again as soon as what is booked changes, with the last answer in sight until then (one of these per person and day: see its key).
    const { data, reload } = useMessagingGet<ClinicDay>(`/listings/${listingId}/appointments/day?calendar=${who.ref}&day=${day}&u=${userId}&n=${items.length}.${Math.max(0, ...items.map((a) => Date.parse(a.updatedAt)))}`, { keepWhileLoading: true });
    useVisibleInterval(useCallback(() => reload(), [reload]), REFRESH_MS);
    const lines = planLines(items, data);
    const clock = (iso: string) => timeLabel(iso, data!.timeZone, i18n.language);
    const minutes = (s: { from: string; to: string }) => Math.round((Date.parse(s.to) - Date.parse(s.from)) / 60_000);
    const free = data?.free?.reduce((sum, s) => sum + minutes(s), 0) ?? null;
    const off = data?.hours?.length === 0;

    return (
        <>
            {(data || items.length === 0) && (
                <p className="ap-sub">
                    {items.length > 0 ? t('appointments.clinic.dayCount', { count: items.length }) : t('appointments.clinic.plan.none')}
                    {off ? <> · {t('appointments.clinic.plan.off')}</> : free !== null && <> · {free > 0 ? t('appointments.clinic.plan.freeFor', { time: words.length(free) }) : t('appointments.clinic.plan.noFree')}</>}
                </p>
            )}
            {data?.googleUnread && <p className="ap-sub">{t('appointments.clinic.plan.unread', { who: words.withName(who) })}</p>}
            {lines.length > 0 && (
                <ul className="ap-folds">
                    {lines.map((l) => (l.what === 'booked' ? row(l.a) : (
                        <li key={`${l.what}${l.from}`} className={`ap-gap is-${l.what}`}>
                            <time className="ap-line-lead" dateTime={l.from}>{clock(l.from)}</time>
                            <span><strong>{t(`appointments.clinic.plan.${l.what}`)}</strong> <small>{t('appointments.clinic.plan.until', { time: clock(l.to), length: words.length(minutes(l)) })}</small></span>
                        </li>
                    )))}
                </ul>
            )}
        </>
    );
}
