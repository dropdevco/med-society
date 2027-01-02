import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MessagingError, messagingApi } from '../../../lib/messaging';
import { dateText } from '../../../lib/setup';
import { bookBody, readyToBook, stepOf, type Draft, type Known, type Visit } from '../../../lib/visits';
import { Sheet } from '../setup/Sheet';
import type { Place } from '../setup/place';
import { PatientStep } from './PatientStep';
import { WhenSteps } from './WhenSteps';
import { FORM, placed } from './overlay';
import type { PathAt } from './useCalendar';
import { visitRefusal, type Desk } from './words';

/** A new appointment: what, with whom and when, then for whom. Nothing is saved before Book it. */
export function NewVisit({ desk, path, draft, at, today, onDraft, onTime, onBooked, onTaken, onBack, onLeave }: {
    desk: Desk; path: PathAt; draft: Draft; at: Place | null; today: string; onDraft: (d: Draft) => void; onTime?: (d: Draft) => void;
    /** `already`: it stood since an earlier try, whose answer never came, and is not what was sent now. `still`: this form is still open. */ onBooked: (v: Visit, already: boolean, still: boolean) => void;
    /** Somebody else was quicker: what is shown is old. */ onTaken: () => void; onBack?: () => void; onLeave: () => void;
}) {
    const { t } = useTranslation();
    const { lang } = desk.words;
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [same, setSame] = useState<Known[] | null>(null);
    const here = useRef(true);
    useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
    const change = (d: Draft) => { setError(''); setSame(null); onDraft(d); };
    const last = stepOf(draft) === null;

    async function book(d: Draft, sure = false) {
        setBusy(true);
        setError('');
        try {
            const r = await messagingApi<{ visit: Visit; already?: true } | { same: Known[] }>('POST', path('visits'), bookBody(d, sure));
            if ('same' in r) setSame(r.same); else onBooked(r.visit, r.already === true, here.current);
        } catch (err) {
            // Closed meanwhile, and nothing was booked: it doesn't come back.
            if (!here.current) return;
            const { code, field } = err instanceof MessagingError ? err : { code: undefined, field: undefined };
            setSame(null);
            setError(t(field && ['name', 'phone', 'email', 'born'].includes(field) ? `appointments.calendar.bad.${field}` : visitRefusal(err)));
            // The patient stays; only the time is chosen again.
            if (code === 'time_taken' || code === 'appointment_passed') { onDraft({ ...d, minute: null, calendar: null, edit: null, quick: false }); onTaken(); }
        } finally { setBusy(false); }
    }
    return (
        <Sheet title={t('appointments.calendar.newTitle')} {...placed(at, FORM.wide)} onLeave={onLeave} onBack={onBack}
            foot={last && !same ? <button type="button" className="ms-mytrips-primary" disabled={busy || !readyToBook(draft)} onClick={() => void book(draft)}>{t('appointments.calendar.bookIt')}</button> : undefined}>
            {error && <p className="acct-msg acct-msg--error" role="alert">{error}</p>}
            <WhenSteps desk={desk} path={path} draft={draft} today={today} onDraft={change} onTime={(d) => { setError(''); (onTime ?? onDraft)(d); }} />
            {last && !same && <PatientStep path={path} draft={draft} today={today} lang={lang} onDraft={change} />}
            {last && same && (
                <div className="cal-ask-box" role="status">
                    <strong>{t('appointments.calendar.same', { name: draft.name.trim() })}</strong>
                    <ul>{same.map((p) => (
                        <li key={p.id ?? p.account} className="cal-chosen">
                            <span><strong>{p.name}</strong><small>{p.born ? t('appointments.calendar.born', { day: dateText(p.born, lang, { year: 'numeric', month: 'long', day: 'numeric' }) }) : t('appointments.calendar.noBorn')}</small><small>{p.phone ?? p.email}</small></span>
                            <button type="button" className="ms-mytrips-primary" disabled={busy} aria-label={t('appointments.calendar.itsThemLabel', { name: p.name, phone: p.phone ?? p.email ?? '' })} onClick={() => { const d = { ...draft, patient: p, checked: true }; onDraft(d); void book(d); }}>{t('appointments.calendar.itsThem')}</button>
                        </li>
                    ))}</ul>
                    <div className="cal-two">
                        <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={() => void book(draft, true)}>{t('appointments.calendar.notThem')}</button>
                        <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={() => setSame(null)}>{t('appointments.calendar.goBack')}</button>
                    </div>
                </div>
            )}
        </Sheet>
    );
}
