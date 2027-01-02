import { useTranslation } from 'react-i18next';
import { useMessagingGet } from '../../../lib/messaging';
import { errorKey } from '../../../lib/appointments';
import { dateText } from '../../../lib/setup';
import { canSearch, shortDay, type Draft, type Known, type KnownPage } from '../../../lib/visits';
import { BirthDateField } from '../../form/BirthDateField';
import { IconChevronLeft, IconChevronRight } from '../../icons/Icons';
import type { PathAt } from './useCalendar';

const isMail = (text: string) => text.includes('@');
const isPhone = (text: string) => /^[\d\s()+.-]+$/.test(text.trim());

/** Who it is for: one of the clinic's patients, looked for only when asked to, or someone new. What was typed stays when going between the two. */
export function PatientStep({ path, draft: d, today, lang, onDraft }: { path: PathAt; draft: Draft; today: string; lang: string; onDraft: (d: Draft) => void }) {
    const { t } = useTranslation();
    const searching = !d.patient && !d.fresh && d.sought !== null;
    const read = useMessagingGet<KnownPage>(searching ? path('visits/patients', { q: d.sought, page: d.page }) : null, { keepWhileLoading: true });
    const born = (x: Known) => (x.born ? t('appointments.calendar.born', { day: dateText(x.born, lang, { year: 'numeric', month: 'long', day: 'numeric' }) }) : t('appointments.calendar.noBorn'));
    const line = (x: Known) => [born(x), x.phone ?? x.email].filter(Boolean).join(' · ');
    const why = (x: Known) => (x.next ? t('appointments.calendar.nextAppt', { day: shortDay(x.next, lang, today) }) : x.last ? t('appointments.calendar.lastAppt', { day: shortDay(x.last, lang, today) }) : x.account ? t('appointments.calendar.writes') : '');

    if (d.patient) {
        const p = d.patient;
        const proof = p.born ? { ask: 'askBorn', is: dateText(p.born, lang, { year: 'numeric', month: 'long', day: 'numeric' }) } : p.phone ? { ask: 'askPhone', is: p.phone } : p.email ? { ask: 'askEmail', is: p.email } : { ask: 'askNothing', is: '' };
        const other = () => onDraft({ ...d, patient: null, checked: false });
        return (
            <section className="cal-patient">
                <h3>{t('appointments.calendar.patient')}</h3>
                <div className="cal-chosen"><span><strong>{p.name}</strong><small>{line(p)}</small></span><button type="button" className="inq-link" aria-label={t('appointments.calendar.changePatient')} onClick={other}>{t('appointments.calendar.change')}</button></div>
                {p.alike && !d.checked && (
                    <div className="cal-ask-box" role="status">
                        <strong>{t('appointments.calendar.alike')}</strong>
                        <p>{t(`appointments.calendar.${proof.ask}`)}</p>
                        {proof.is && <strong className="cal-proof">{proof.is}</strong>}
                        <div className="cal-two"><button type="button" className="ms-mytrips-primary" onClick={() => onDraft({ ...d, checked: true })}>{t('appointments.calendar.matches')}</button><button type="button" className="ms-mytrips-ghost" onClick={other}>{t('appointments.calendar.matchesNot')}</button></div>
                    </div>
                )}
            </section>
        );
    }
    const q = d.sought ?? '';
    const by = isMail(q) ? 'email' : isPhone(q) ? 'phone' : 'name';
    const seek = () => { if (canSearch(d.find)) { if (d.sought === d.find.trim() && d.page === 0) read.reload(); else onDraft({ ...d, sought: d.find.trim(), page: 0 }); } };
    const got = searching && read.data ? read.data : null;
    return (
        <section className="cal-patient">
            <h3>{t('appointments.calendar.patient')}</h3>
            <div className="su-tiles cal-halves" role="group" aria-label={t('appointments.calendar.patient')}>
                <button type="button" aria-pressed={!d.fresh} onClick={() => onDraft({ ...d, fresh: false })}>{t('appointments.calendar.find')}</button>
                <button type="button" aria-pressed={d.fresh} onClick={() => onDraft({ ...d, fresh: true })}>{t('appointments.calendar.someoneNew')}</button>
            </div>
            {d.fresh ? (
                <>
                    <label className="ap-field">{t('appointments.calendar.name')}<input autoComplete="off" maxLength={120} value={d.name} onChange={(e) => onDraft({ ...d, name: e.target.value })} /></label>
                    <BirthDateField label={t('appointments.calendar.bornLabel')} value={d.born} onChange={(iso) => onDraft({ ...d, born: iso })} />
                    <label className="ap-field">{t('appointments.calendar.phone')}<input type="tel" autoComplete="off" maxLength={40} value={d.phone} onChange={(e) => onDraft({ ...d, phone: e.target.value })} /></label>
                    <label className="ap-field">{t('appointments.calendar.email')}<input type="email" autoComplete="off" maxLength={254} value={d.email} onChange={(e) => onDraft({ ...d, email: e.target.value })} /></label>
                    <small>{t('appointments.calendar.oneOfTwo')}</small>
                </>
            ) : (
                <>
                    <form className="cal-seek" noValidate onSubmit={(e) => { e.preventDefault(); seek(); }}>
                        <input autoComplete="off" maxLength={100} aria-label={t('appointments.calendar.findPatient')} placeholder={t('appointments.calendar.findHint')} value={d.find} onChange={(e) => onDraft({ ...d, find: e.target.value })} />
                        <button type="submit" className="ms-mytrips-ghost" disabled={!canSearch(d.find)}>{t('appointments.calendar.search')}</button>
                    </form>
                    {searching && !got && <p className="ap-sub" role="status">{read.error ? t(errorKey(read.error.code)) : t('messaging.loading')}</p>}
                    {got && got.patients.length > 0 && (
                        <ul className={`cal-list${read.loading ? ' is-old' : ''}`} aria-label={t('appointments.calendar.foundPatients')}>{got.patients.map((p) => (
                            <li key={p.id ?? p.account}><button type="button" className="cal-pick" onClick={() => onDraft({ ...d, patient: p, checked: false })}><span><strong>{p.name}</strong><small>{line(p)}</small>{by === 'email' && p.email && p.phone && <small>{p.email}</small>}<small className="is-soon">{why(p)}</small></span></button></li>
                        ))}</ul>
                    )}
                    {got && (got.more || d.page > 0) && (
                        <div className="cal-pages">
                            <button type="button" className="su-round" aria-label={t('appointments.calendar.pageBefore')} disabled={d.page === 0 || read.loading} onClick={() => onDraft({ ...d, page: d.page - 1 })}><IconChevronLeft size={17} /></button>
                            <span aria-live="polite">{t('appointments.calendar.page', { n: d.page + 1 })}</span>
                            <button type="button" className="su-round" aria-label={t('appointments.calendar.pageAfter')} disabled={!got.more || read.loading} onClick={() => onDraft({ ...d, page: d.page + 1 })}><IconChevronRight size={17} /></button>
                        </div>
                    )}
                    {got && got.patients.length === 0 && d.page === 0 && !read.loading && (
                        <div className="ap-note" role="status">{t(`appointments.calendar.nobody.${by}`, { q })}<br />
                            <button type="button" className="inq-link su-start" onClick={() => onDraft({ ...d, fresh: true, ...(by === 'phone' ? { phone: q } : by === 'email' ? { email: q } : { name: q }) })}>{t(`appointments.calendar.add.${by}`, { q })}</button>
                        </div>
                    )}
                </>
            )}
        </section>
    );
}
