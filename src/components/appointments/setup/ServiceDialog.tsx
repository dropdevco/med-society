import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ClinicSetup, SetupService, Weekly } from '../../../lib/setup';
import { compareNames, nameMatches } from '../../../utils/nameSearch';
import { useLeaveGuard } from '../../../hooks/useLeaveGuard';
import { confirmDialog } from '../../form/confirm';
import { FindBox } from '../FindBox';
import { Sheet } from './Sheet';
import { Tiles } from './Tiles';
import { LENGTHS, kindNamed } from './serviceName';
import type { SetupWords } from './usePeople';

/** What is sent to save one: messaging/api/src/setup.ts, saveService(). */
export type ServiceBody = Pick<SetupService, 'id' | 'kind' | 'name' | 'minutes' | 'gapMinutes' | 'needsAppointment' | 'note'> & { stamp: string | null; people: string[] };
type Sort = 'on' | 'field' | 'name';

/** Asks before what was changed in an overlay goes: by a click outside it, Escape, a link or the browser's Back. */
function useAsk(dirty: boolean, busy: boolean, onClose: () => void) {
    const { t } = useTranslation();
    const [question, discard] = [t('appointments.settings.leave'), t('appointments.settings.discard')];
    useLeaveGuard(dirty, question, discard);
    return async () => { if (!busy && (!dirty || await confirmDialog(question, { confirm: discard, danger: true }))) onClose(); };
}

/** One service of the clinic: its name, how long it takes, and who offers it. */
export function ServiceDialog({ setup, service, newId, hoursLink, words, busy, error, onSave, onRemove, onClose }: {
    setup: ClinicSetup; /** null: a new one. */ service: SetupService | null; newId: string; hoursLink: string; words: SetupWords; busy: boolean; error: string | null;
    onSave: (s: ServiceBody) => void; onRemove: () => void; onClose: () => void;
}) {
    const { t, i18n } = useTranslation();
    const solo = setup.people.length === 1 && setup.people[0]!.id === setup.listingId;
    const doing = new Map(setup.does.filter((d) => d.service === service?.id).map((d) => [d.calendar, d.week]));
    const start = {
        name: service ? words.serviceName(service) : '', walkIn: service ? !service.needsAppointment : false, minutes: service?.minutes ?? 30, note: service?.note ?? '',
        people: solo && !service ? [setup.listingId] : [...doing.keys()],
    };
    const [from] = useState(start);
    const [f, setF] = useState(start);
    const [find, setFind] = useState('');
    const [sort, setSort] = useState<Sort>('on');
    /** Who was ticked when it was last sorted: nobody moves while being ticked. */
    const [top, setTop] = useState<ReadonlySet<string>>(() => new Set(start.people));
    const set = (next: Partial<typeof f>) => setF({ ...f, ...next });
    const plain = (x: typeof f) => JSON.stringify({ ...x, people: [...x.people].sort() });
    const dirty = plain(f) !== plain(from);
    const leave = useAsk(dirty, busy, onClose);

    const on = new Set(f.people);
    const people = setup.people.map((p) => ({ id: p.id, name: words.personName(p.id), field: p.kind === 'room' ? t('appointments.setup.rooms') : words.field(p.id), specialty: p.kind === 'room' ? '' : words.specialty(p.id) }))
        .filter((p) => nameMatches(`${p.name} ${p.specialty || p.field}`, find))
        .sort((a, b) => (sort === 'on' ? Number(top.has(b.id)) - Number(top.has(a.id)) : 0) || compareNames(a.name, b.name));
    const groups = sort === 'field' ? [...new Set(people.map((p) => p.field))].sort(compareNames).map((field) => ({ field, people: people.filter((p) => p.field === field) })) : [{ field: '', people }];
    const tick = (ids: string[], add: boolean) => set({ people: add ? [...new Set([...f.people, ...ids])] : f.people.filter((id) => !ids.includes(id)) });
    const hoursOf = (week: readonly Weekly[] | undefined) => words.week(week ?? []);
    /** Their hours for it go with them. */
    const losing = [...doing].filter(([id, week]) => week.length > 0 && !on.has(id)).map(([id]) => words.personName(id));

    const typed = f.name.trim();
    function save() {
        const same = service && typed === words.serviceName(service);
        const kind = same ? null : kindNamed(typed, i18n);
        onSave({
            id: service?.id ?? newId, stamp: service?.stamp ?? null, ...(same ? { kind: service.kind, name: service.name } : kind ? { kind, name: null } : { kind: 'other' as const, name: typed }),
            minutes: f.minutes, gapMinutes: service?.gapMinutes ?? 0, needsAppointment: !f.walkIn, note: f.note.trim() || null, people: f.people,
        });
    }
    async function remove() {
        if (await confirmDialog(t('appointments.setup.removeSure', { service: words.serviceName(service!) }), { confirm: t('appointments.setup.removeService'), danger: true })) onRemove();
    }
    const lengths = [...new Set([...LENGTHS, from.minutes])].sort((a, b) => a - b);
    return (
        <Sheet title={service ? words.serviceName(service) : t('appointments.setup.newService')} wide onLeave={() => void leave()} foot={(
            <>
                {service && <button type="button" className="inq-link ap-remove" disabled={busy} onClick={() => void remove()}>{t('appointments.setup.removeService')}</button>}
                <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={onClose}>{t('appointments.setup.cancel')}</button>
                <button type="button" className="ms-mytrips-primary" disabled={busy || !typed || (service !== null && !dirty)} onClick={save}>{t(busy ? 'appointments.settings.saving' : 'appointments.setup.save')}</button>
            </>
        )}>
            <div className="su-two">
                <section>
                    <label className="ap-field">{t('appointments.setup.name')}<input type="text" autoComplete="off" maxLength={80} value={f.name} onChange={(e) => set({ name: e.target.value })} /></label>
                    <Tiles label={t('appointments.setup.howCome')} across={2} options={[{ id: 'booked', text: t('appointments.setup.byAppointment') }, { id: 'walk', text: t('appointments.setup.walkIn') }]} on={[f.walkIn ? 'walk' : 'booked']} onPick={(id) => set({ walkIn: id === 'walk' })} />
                    {!f.walkIn && <Tiles label={t('appointments.setup.howLong')} across={3} options={lengths.map((m) => ({ id: m, text: words.length(m) }))} on={[f.minutes]} onPick={(minutes) => set({ minutes })} />}
                    <label className="ap-field">{t('appointments.setup.note')}<input type="text" autoComplete="off" maxLength={300} placeholder={t('appointments.setup.noteHint')} value={f.note} onChange={(e) => set({ note: e.target.value })} /></label>
                </section>
                {!f.walkIn && !solo && (
                    <section>
                        <div className="su-who"><h3>{t('appointments.setup.who')}</h3><span>{t('appointments.setup.countOf', { n: f.people.length, all: setup.people.length })}</span></div>
                        <FindBox value={find} onChange={setFind} label={t('appointments.setup.findDoctor')} />
                        <div className="su-sort"><span>{t('appointments.setup.sortBy')}</span>
                            <div className="su-switch" role="group" aria-label={t('appointments.setup.sortBy')}>{(['on', 'field', 'name'] as const).map((id) => <button key={id} type="button" aria-pressed={sort === id} onClick={() => { setSort(id); setTop(on); }}>{t(`appointments.setup.sort.${id}`)}</button>)}</div></div>
                        <div className="su-scroll su-people">
                            {groups.map((g) => {
                                const ids = g.people.map((p) => p.id);
                                const ticked = ids.filter((id) => on.has(id)).length;
                                return (
                                    <div key={g.field}>
                                        {g.field && <div className="su-field"><strong>{g.field}</strong><span>{t('appointments.setup.countOf', { n: ticked, all: ids.length })}</span>{ids.length > 1 && <button type="button" className="inq-link" aria-label={t(ticked === ids.length ? 'appointments.setup.removeAllIn' : 'appointments.setup.addAllIn', { field: g.field })} onClick={() => tick(ids, ticked < ids.length)}>{t(ticked === ids.length ? 'appointments.setup.removeAll' : 'appointments.setup.addAll')}</button>}</div>}
                                        {g.people.map((p) => (
                                            <label key={p.id} className="ap-check"><input type="checkbox" checked={on.has(p.id)} onChange={() => tick([p.id], !on.has(p.id))} />
                                                <span><strong>{p.name}</strong><small>{[g.field ? '' : p.specialty, on.has(p.id) ? hoursOf(doing.get(p.id)) : ''].filter(Boolean).join('. ')}</small></span></label>
                                        ))}
                                    </div>
                                );
                            })}
                            {people.length === 0 && <p className="ap-sub">{t('appointments.find.none', { q: find.trim() })}</p>}
                        </div>
                        {losing.length > 0 && <p className="ap-note" role="status">{losing.length === 1 ? t('appointments.setup.losingOne', { name: losing[0] }) : t('appointments.setup.losing', { count: losing.length })}</p>}
                        <p className="ap-sub">{t('appointments.setup.timesIn')} <Link to={hoursLink}>{t('appointments.setup.hoursTab')}</Link>.</p>
                    </section>
                )}
            </div>
            {error && <p role="status" className="acct-msg--error">{error}</p>}
        </Sheet>
    );
}

/** Whether patients can ask for a time themselves, how soon, and how far ahead. */
export function OnlineDialog({ setup, busy, error, onSave, onClose }: { setup: ClinicSetup; busy: boolean; error: string | null; onSave: (o: Pick<ClinicSetup, 'taking' | 'noticeDays' | 'monthsAhead'>) => void; onClose: () => void }) {
    const { t } = useTranslation();
    const { taking, noticeDays, monthsAhead } = setup;
    const [o, setO] = useState({ taking, noticeDays, monthsAhead });
    const leave = useAsk(o.taking !== taking || o.noticeDays !== noticeDays || o.monthsAhead !== monthsAhead, busy, onClose);
    const withOwn = (all: number[], own: number) => [...new Set([...all, own])].sort((a, b) => a - b);
    return (
        <Sheet title={t('appointments.setup.online')} onLeave={() => void leave()} foot={(
            <>
                <button type="button" className="ms-mytrips-primary" disabled={busy} onClick={() => onSave(o)}>{t(busy ? 'appointments.settings.saving' : 'appointments.setup.save')}</button>
                <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={onClose}>{t('appointments.setup.cancel')}</button>
            </>
        )}>
            <Tiles label={t('appointments.setup.canAsk')} across={2} options={[{ id: 'yes', text: t('appointments.setup.yes') }, { id: 'no', text: t('appointments.setup.no') }]} on={[o.taking ? 'yes' : 'no']} onPick={(id) => setO({ ...o, taking: id === 'yes' })} />
            {o.taking && <Tiles label={t('appointments.setup.soonest')} across={3} options={withOwn([0, 1, 2, 3, 7, 14], setup.noticeDays).map((n) => ({ id: n, text: n === 0 ? t('appointments.setup.sameDay') : t('appointments.setup.days', { count: n }) }))} on={[o.noticeDays]} onPick={(n) => setO({ ...o, noticeDays: n })} />}
            {o.taking && <Tiles label={t('appointments.setup.furthest')} across={4} options={withOwn([1, 3, 6, 12], setup.monthsAhead).map((n) => ({ id: n, text: t('appointments.setup.months', { count: n }) }))} on={[o.monthsAhead]} onPick={(n) => setO({ ...o, monthsAhead: n })} />}
            {error && <p role="status" className="acct-msg--error">{error}</p>}
        </Sheet>
    );
}
