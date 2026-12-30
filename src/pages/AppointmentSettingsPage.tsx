import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MessagingError, clinicsOf, messagingApi, useMessagingGet, type Me } from '../lib/messaging';
import { TYPE_KINDS, dayIn, dayLabel, errorKey, isTypeKind, type BookingSettings, type SettingsType, type TypeKind } from '../lib/appointments';
import { bodyOf, draftOf, isOff, lengthChoices, problemsOf, withExtraDays, withoutCalendar, type BookingDraft, type CalendarDraft, type DraftProblem, type Week } from '../lib/bookingDraft';
import { anyOpen, dayLabel as weekdayLabel, hoursColumn, hoursDraftOf, hoursLines, timeChoices, timeLabel as clockLabel, type Span } from '../utils/openingHours';
import { addMonths, monthStart } from '../utils/monthGrid';
import { Select } from '../components/form/Select';
import { confirmDialog } from '../components/form/confirm';
import { HoursEditor } from '../components/account/HoursEditor';
import { AppointmentPage } from '../components/appointments/AppointmentPage';
import { ClinicAppointmentTabs } from '../components/appointments/ClinicAppointmentTabs';
import { MonthPicker } from '../components/appointments/MonthPicker';
import { GoogleCalendarBox } from '../components/appointments/GoogleCalendarBox';
import { FindBox } from '../components/appointments/FindBox';
import { useAppointmentWords } from '../components/appointments/words';
import { LONG_LIST, nameMatches } from '../utils/nameSearch';

type Words = ReturnType<typeof useAppointmentWords>;
const NOTICE = [0, 1, 2, 3, 5, 7, 14, 30, 60];
const AHEAD = [1, 2, 3, 6, 9, 12];
const GAPS = [0, 5, 10, 15, 20, 30, 45, 60, 90, 120];
const AT_ONCE = [1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30, 50];
const plus = (list: number[], current: number) => (list.includes(current) ? list : [...list, current].sort((a, b) => a - b));

/**
 * /appointments/clinic/settings: what a clinic takes appointments for, which need none, with
 * whom (doctors, departments or the clinic as a whole), whose hours, extra open days and days
 * off. Everything is saved together, and patients see it at once. Until the first save, patients
 * can't ask for anything: that save is what opens it.
 */
export function AppointmentSettingsPage() {
    const { t } = useTranslation();
    return (
        <AppointmentPage wide title={t('appointments.settings.title')} why={t('appointments.clinic.signIn')}>
            {(me) => <Settings key={me.userId} me={me} />}
        </AppointmentPage>
    );
}

function Settings({ me }: { me: Me }) {
    const { t } = useTranslation();
    const [params, setParams] = useSearchParams();
    const listings = clinicsOf(me);
    const listingId = listings.find((id) => id === params.get('at')) ?? listings[0] ?? null;
    const saved = useMessagingGet<BookingSettings>(listingId ? `/listings/${listingId}/booking/settings?u=${me.userId}` : null);
    const [draft, setDraft] = useState<{ of: string; d: BookingDraft; from: BookingDraft } | null>(null);
    const [checked, setChecked] = useState(false);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<{ good: boolean; text: string; stale?: boolean } | null>(null);
    const words = useAppointmentWords([...new Set([...listings, ...(saved.data?.doctors ?? []).map((d) => d.ref)])]);

    // The form starts from the first answer, and from a new one only when asked: a refresh never takes what someone typed.
    if (saved.data && draft?.of !== saved.data.listingId) {
        const d = draftOf(saved.data);
        setDraft({ of: saved.data.listingId, d, from: d });
    }
    const dirty = useMemo(() => Boolean(draft) && JSON.stringify(bodyOf(draft!.d)) !== JSON.stringify(bodyOf(draft!.from)), [draft]);
    useEffect(() => {
        if (!dirty) return;
        const ask = (e: BeforeUnloadEvent) => e.preventDefault();
        window.addEventListener('beforeunload', ask);
        return () => window.removeEventListener('beforeunload', ask);
    }, [dirty]);

    const tabs = listingId && (
        <ClinicAppointmentTabs listingId={listingId} listings={listings} canSet nameOf={words.clinicName}
            onListing={(id) => { void (async () => {
                if (dirty && !(await confirmDialog(t('appointments.settings.leave'), { confirm: t('appointments.settings.discard'), danger: true }))) return;
                setNote(null);
                setChecked(false);
                setParams({ at: id });
            })(); }} />
    );
    if (!listingId || saved.error?.code === 'not_yours') {
        return <>{tabs}<h1>{t('appointments.settings.title')}</h1><p className="ap-sub">{t('appointments.settings.teamOnly')}</p><Link className="ms-mytrips-primary msg-signin" to="/appointments/clinic">{t('appointments.clinic.title')}</Link></>;
    }
    if (!draft || draft.of !== listingId || !saved.data) {
        return <>{tabs}<h1>{t('appointments.settings.title')}</h1><p className="msg-empty">{saved.error ? t(errorKey(saved.error.code)) : t('messaging.loading')}</p></>;
    }

    const d = draft.d;
    /** Never set up: saving is what lets patients ask. */
    const starting = d.version === 0;
    const problems = checked ? problemsOf(d) : [];
    const change = (next: Partial<BookingDraft>) => { setDraft({ ...draft, d: { ...d, ...next } }); setNote(null); };

    /** `later`: a clinic still setting up keeps what it has so far, and stays closed. */
    async function save(later = false) {
        setChecked(true);
        if (problemsOf(d).length > 0) { setNote({ good: false, text: t('appointments.settings.fix') }); return; }
        setBusy(true);
        setNote(null);
        try {
            const next = draftOf(await messagingApi<BookingSettings>('POST', `/listings/${listingId}/booking/settings`, { ...bodyOf(d), accepting: d.accepting && !later }));
            setDraft({ of: listingId!, d: next, from: next });
            setChecked(false);
            setNote({ good: true, text: t(starting && next.accepting ? 'appointments.settings.started' : next.accepting ? 'appointments.settings.saved' : 'appointments.settings.savedClosed') });
        } catch (err) {
            const code = err instanceof MessagingError ? err.code : undefined;
            setNote({ good: false, text: t(errorKey(code)), stale: code === 'settings_changed' });
        } finally { setBusy(false); }
    }
    async function loadLatest() {
        try {
            const next = draftOf(await messagingApi<BookingSettings>('GET', `/listings/${listingId}/booking/settings`));
            setDraft({ of: listingId!, d: next, from: next });
            setNote(null);
        } catch (err) { setNote({ good: false, text: t(errorKey(err instanceof MessagingError ? err.code : undefined)), stale: true }); }
    }

    return (
        <>
            {tabs}
            <header className="ap-head">
                <h1>{t('appointments.settings.title')}</h1>
                <p className="ap-sub">{words.clinicName(listingId)}</p>
            </header>

            {starting && <p className="ap-note">{t('appointments.settings.notYet')}</p>}

            <section className="ap-set">
                {!starting && (
                    <label className="ap-check is-strong">
                        <input type="checkbox" checked={d.accepting} onChange={() => change({ accepting: !d.accepting })} />
                        {t('appointments.settings.accepting')}
                    </label>
                )}
                {!d.accepting && <p className="ap-sub">{t('appointments.settings.acceptingOff')}</p>}
                <div className="ap-pair">
                    <label className="ap-field">
                        <span>{t('appointments.settings.notice')}</span>
                        <Select value={d.noticeDays} onChange={(v) => change({ noticeDays: Number(v) })}>
                            {plus(NOTICE, d.noticeDays).map((n) => <option key={n} value={n}>{n === 0 ? t('appointments.settings.sameDay') : t('appointments.settings.days', { count: n })}</option>)}
                        </Select>
                    </label>
                    <label className="ap-field">
                        <span>{t('appointments.settings.ahead')}</span>
                        <Select value={d.monthsAhead} onChange={(v) => change({ monthsAhead: Number(v) })}>
                            {plus(AHEAD, d.monthsAhead).map((n) => <option key={n} value={n}>{t('appointments.settings.months', { count: n })}</option>)}
                        </Select>
                    </label>
                </div>
            </section>

            <Types d={d} words={words} problems={problems} change={change} />
            <Calendars d={d} settings={saved.data} words={words} problems={problems} change={change} />
            <GoogleCalendarBox key={listingId} listingId={listingId} userId={me.userId} dirty={dirty} words={words}
                people={draft.from.calendars.filter((c) => draft.from.types.some((x) => x.needsAppointment && x.calendars.includes(c.ref)))} />
            <ExtraDays d={d} zone={saved.data.timeZone} words={words} change={change} />
            <DaysOff d={d} zone={saved.data.timeZone} words={words} change={change} />

            <div className="ap-savebar">
                <span role="status" className={note && !note.good ? 'acct-msg--error' : ''}>{note?.text ?? (dirty ? t('appointments.settings.unsaved') : '')}</span>
                {note?.stale && <button type="button" className="ms-mytrips-ghost" onClick={() => void loadLatest()}>{t('appointments.settings.loadLatest')}</button>}
                {dirty && !note?.stale && <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={() => { setDraft({ ...draft, d: draft.from }); setChecked(false); setNote(null); }}>{t('appointments.settings.discard')}</button>}
                {starting && dirty && !note?.stale && <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={() => void save(true)}>{t('appointments.settings.saveLater')}</button>}
                <button type="button" className="ms-mytrips-primary" disabled={busy || (starting ? d.types.length === 0 : !dirty)} onClick={() => void save()}>{t(busy ? 'appointments.settings.saving' : starting ? 'appointments.settings.start' : 'appointments.settings.save')}</button>
            </div>
        </>
    );
}

interface PartProps { d: BookingDraft; words: Words; problems: DraftProblem[]; change: (next: Partial<BookingDraft>) => void }

/** What patients can come for: each one a line, opened to change it. */
function Types({ d, words, problems, change }: PartProps) {
    const { t } = useTranslation();
    const [open, setOpen] = useState<string | null>(null);
    const set = (id: string, next: Partial<SettingsType>) => change({ types: d.types.map((x) => (x.id === id ? { ...x, ...next } : x)) });
    const nameOf = (x: SettingsType) => (x.kind === 'other' && !x.name?.trim() ? t('appointments.settings.newType') : words.typeName({ kind: x.kind, name: x.name?.trim() || null }));

    function add() {
        const id = crypto.randomUUID();
        const kind: TypeKind = TYPE_KINDS.find((k) => k !== 'other' && !d.types.some((x) => x.kind === k)) ?? 'other';
        change({ types: [...d.types, { id, kind, name: null, minutes: 30, gapMinutes: 0, needsAppointment: true, note: null, calendars: [d.calendars[0]!.ref] }] });
        setOpen(id);
    }

    return (
        <section className="ap-set">
            <h2>{t('appointments.settings.types')}</h2>
            <p className="ap-sub">{t('appointments.settings.typesHint')}</p>
            <ul className="ap-lines">
                {d.types.map((x) => {
                    const bad = problems.filter((p) => p.at === x.id);
                    const isOpen = open === x.id || bad.length > 0;
                    const whom = d.calendars.filter((c) => x.calendars.includes(c.ref)).map(words.withName);
                    return (
                        <li key={x.id}>
                            <button type="button" className="ap-line" aria-expanded={isOpen} onClick={() => setOpen(open === x.id ? null : x.id)}>
                                <span>
                                    <strong>{nameOf(x)}</strong>
                                    <small>{x.needsAppointment ? words.length(x.minutes) : t('appointments.settings.walkIn')} · {whom.length > 3 ? t('appointments.settings.nPlaces', { count: whom.length }) : whom.join(', ')}</small>
                                </span>
                                <em>{t(isOpen ? 'appointments.settings.close' : 'appointments.settings.edit')}</em>
                            </button>
                            {isOpen && (
                                <div className="ap-edit">
                                    <div className="ap-pair">
                                        <label className="ap-field">
                                            <span>{t('appointments.settings.kind')}</span>
                                            <Select value={x.kind} onChange={(v) => { if (isTypeKind(v)) set(x.id, { kind: v }); }}>
                                                {TYPE_KINDS.map((k) => <option key={k} value={k}>{t(`appointments.kind.${k}`)}</option>)}
                                            </Select>
                                        </label>
                                        <label className="ap-field">
                                            <span>{t(x.kind === 'other' ? 'appointments.settings.name' : 'appointments.settings.nameOptional')}</span>
                                            <input type="text" maxLength={80} value={x.name ?? ''} aria-invalid={bad.some((p) => p.key === 'name')} onChange={(e) => set(x.id, { name: e.target.value || null })} />
                                        </label>
                                    </div>
                                    {bad.some((p) => p.key === 'name') && <p className="acct-msg acct-msg--error">{t('appointments.settings.err.name')}</p>}
                                    <div className="ap-choices" role="radiogroup" aria-label={t('appointments.settings.need')}>
                                        {[true, false].map((need) => (
                                            <label key={String(need)} className={`ap-choice${x.needsAppointment === need ? ' is-on' : ''}`}>
                                                <input type="radio" name={`need-${x.id}`} checked={x.needsAppointment === need} onChange={() => set(x.id, { needsAppointment: need })} />
                                                <span><strong>{t(need ? 'appointments.settings.needs' : 'appointments.settings.walkIn')}</strong><small>{t(need ? 'appointments.settings.needsHint' : 'appointments.settings.walkInHint')}</small></span>
                                            </label>
                                        ))}
                                    </div>
                                    {x.needsAppointment && (
                                        <div className="ap-pair">
                                            <label className="ap-field">
                                                <span>{t('appointments.settings.length')}</span>
                                                <Select value={x.minutes} onChange={(v) => set(x.id, { minutes: Number(v) })}>
                                                    {lengthChoices(x.minutes).map((m) => <option key={m} value={m}>{words.length(m)}</option>)}
                                                </Select>
                                            </label>
                                            <label className="ap-field">
                                                <span>{t('appointments.settings.gap')}</span>
                                                <Select value={x.gapMinutes} onChange={(v) => set(x.id, { gapMinutes: Number(v) })}>
                                                    {plus(GAPS, x.gapMinutes).map((m) => <option key={m} value={m}>{m === 0 ? t('appointments.settings.noGap') : words.length(m)}</option>)}
                                                </Select>
                                            </label>
                                        </div>
                                    )}
                                    <Whom all={d.calendars} chosen={x.calendars} words={words} onChange={(calendars) => set(x.id, { calendars })} />
                                    {bad.some((p) => p.key === 'who') && <p className="acct-msg acct-msg--error">{t('appointments.settings.err.who')}</p>}
                                    <label className="ap-field">
                                        <span>{t('appointments.settings.note')}</span>
                                        <input type="text" maxLength={300} value={x.note ?? ''} placeholder={t('appointments.settings.notePlaceholder')} onChange={(e) => set(x.id, { note: e.target.value || null })} />
                                    </label>
                                    <button type="button" className="inq-link ap-remove" onClick={() => change({ types: d.types.filter((y) => y.id !== x.id) })}>{t('appointments.settings.removeType', { name: nameOf(x) })}</button>
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
            {d.types.length === 0 && <p className="ap-note">{t('appointments.settings.noTypes')}</p>}
            {d.types.length < 40 && <button type="button" className="ms-mytrips-ghost" onClick={add}>{t('appointments.settings.addType')}</button>}
        </section>
    );
}

/** Who does it, among all the clinic has: searchable once there are many, with those chosen counted. */
function Whom({ all, chosen, words, onChange }: { all: CalendarDraft[]; chosen: string[]; words: Words; onChange: (refs: string[]) => void }) {
    const { t } = useTranslation();
    const [find, setFind] = useState('');
    const nameOf = (c: CalendarDraft) => words.withName(c) || t('appointments.settings.newDepartment');
    const shown = words.inOrder(all).filter((c) => nameMatches(nameOf(c), find.trim()));
    const more = shown.filter((c) => c.kind !== 'clinic' && !chosen.includes(c.ref));
    return (
        <fieldset className="ap-who">
            <legend>{t('appointments.settings.with')}</legend>
            {all.length >= LONG_LIST && (
                <>
                    <FindBox value={find} onChange={setFind} label={words.search.label} />
                    <p className="ap-who-count">
                        <span aria-live="polite">{t('appointments.settings.chosen', { count: chosen.length })}</span>
                        {more.length > 1 && <button type="button" className="inq-link" onClick={() => onChange([...chosen, ...more.map((c) => c.ref)])}>{t(find.trim() ? 'appointments.settings.addShown' : 'appointments.settings.addAll', { count: more.length })}</button>}
                    </p>
                </>
            )}
            <div className="ap-who-list">
                {shown.map((c) => (
                    <label key={c.ref} className="ap-check">
                        <input type="checkbox" checked={chosen.includes(c.ref)} onChange={() => onChange(chosen.includes(c.ref) ? chosen.filter((r) => r !== c.ref) : [...chosen, c.ref])} />
                        {nameOf(c)}
                    </label>
                ))}
                {shown.length === 0 && <p className="ap-sub">{words.search.none(find.trim())}</p>}
            </div>
        </fieldset>
    );
}

/** Who has the time: the clinic, each doctor, each department, with their hours and how many patients at once. */
function Calendars({ d, settings, words, problems, change }: PartProps & { settings: BookingSettings }) {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const [open, setOpen] = useState<string | null>(null);
    const set = (ref: string, next: Partial<CalendarDraft>) => change({ calendars: d.calendars.map((c) => (c.ref === ref ? { ...c, ...next } : c)) });
    const clinic = d.calendars[0]!;
    const [find, setFind] = useState('');
    // One that is open or needs fixing stays in view, whatever is typed. Departments keep their place, so a line doesn't jump while it is named.
    const rows = [...words.inOrder(d.calendars.filter((c) => c.kind !== 'department')), ...d.calendars.filter((c) => c.kind === 'department')].filter((c) => open === c.ref || problems.some((p) => p.at === c.ref) || nameMatches(words.withName(c) || t('appointments.settings.newDepartment'), find.trim()));
    /** The hours it has when it keeps none of its own. */
    const inherited = (c: CalendarDraft) => (c.kind === 'clinic' || clinic.week === 'same' ? settings.listingHours : clinic.week === 'own' ? hoursColumn(clinic.hours) : null);

    function summary(c: CalendarDraft): string {
        if (c.week === 'none' || (c.week === 'same' && c.kind !== 'clinic' && clinic.week === 'none')) return t('appointments.settings.onlyExtra');
        const hours = c.week === 'own' ? hoursColumn(c.hours) : inherited(c);
        const lines = hours ? hoursLines(hours).filter((l) => l.spans.length > 0) : [];
        const said = lines.map((l) => {
            const first = weekdayLabel(l.days[0]!, lang, 'short');
            return `${l.days.length > 1 ? `${first}–${weekdayLabel(l.days.at(-1)!, lang, 'short')}` : first} ${l.spans.map(([a, b]) => `${clockLabel(a, lang)} – ${clockLabel(b, lang)}`).join(', ')}`;
        }).join(' · ');
        const times = said || t('appointments.settings.noHours');
        return c.week === 'own' ? times : `${t(c.kind === 'clinic' ? 'appointments.settings.pageHours' : 'appointments.settings.clinicHours')}: ${times}`;
    }
    function setWeek(c: CalendarDraft, week: Week) {
        // Starting from the hours it had: usually only a day or two are different.
        set(c.ref, { week, hours: week === 'own' && !anyOpen(c.hours) ? hoursDraftOf(inherited(c)) : c.hours });
    }
    function add() {
        const ref = crypto.randomUUID();
        change({ calendars: [...d.calendars, { ref, kind: 'department', name: '', week: 'same', hours: hoursDraftOf(null), capacity: 1 }] });
        setOpen(ref);
    }

    return (
        <section className="ap-set">
            <h2>{t('appointments.settings.people')}</h2>
            <p className="ap-sub">{t('appointments.settings.peopleHint')}</p>
            {d.calendars.length >= LONG_LIST && <FindBox value={find} onChange={setFind} label={words.search.label} />}
            {rows.length === 0 && <p className="ap-sub">{words.search.none(find.trim())}</p>}
            <ul className="ap-lines">
                {rows.map((c) => {
                    const bad = problems.filter((p) => p.at === c.ref);
                    const isOpen = open === c.ref || bad.length > 0;
                    const name = words.withName(c) || t('appointments.settings.newDepartment');
                    return (
                        <li key={c.ref}>
                            <button type="button" className="ap-line" aria-expanded={isOpen} onClick={() => setOpen(open === c.ref ? null : c.ref)}>
                                <span>
                                    <strong>{name}</strong>
                                    <small>{summary(c)}{c.capacity > 1 && <> · {t('appointments.settings.atOnceShort', { count: c.capacity })}</>}</small>
                                </span>
                                <em>{t(isOpen ? 'appointments.settings.close' : 'appointments.settings.edit')}</em>
                            </button>
                            {isOpen && (
                                <div className="ap-edit">
                                    {c.kind === 'department' && (
                                        <label className="ap-field">
                                            <span>{t('appointments.settings.departmentName')}</span>
                                            <input type="text" maxLength={80} value={c.name ?? ''} placeholder={t('appointments.settings.departmentPlaceholder')} aria-invalid={bad.some((p) => p.key === 'department')} onChange={(e) => set(c.ref, { name: e.target.value })} />
                                        </label>
                                    )}
                                    {bad.some((p) => p.key === 'department') && <p className="acct-msg acct-msg--error">{t('appointments.settings.err.department')}</p>}
                                    <div className="ap-choices" role="radiogroup" aria-label={t('appointments.settings.hoursOf', { name })}>
                                        {(['same', 'own', 'none'] as const).map((week) => (
                                            <label key={week} className={`ap-choice${c.week === week ? ' is-on' : ''}`}>
                                                <input type="radio" name={`hours-${c.ref}`} checked={c.week === week} onChange={() => setWeek(c, week)} />
                                                <span>
                                                    <strong>{t(week === 'own' ? 'appointments.settings.ownHours' : week === 'none' ? 'appointments.settings.onlyExtra' : c.kind === 'clinic' ? 'appointments.settings.pageHours' : 'appointments.settings.clinicHours')}</strong>
                                                    {week === 'none' && <small>{t('appointments.settings.onlyExtraHint')}</small>}
                                                </span>
                                            </label>
                                        ))}
                                    </div>
                                    {c.week === 'own' && <HoursEditor value={c.hours} onChange={(hours) => set(c.ref, { hours })} showErrors />}
                                    {bad.some((p) => p.key === 'hours') && <p className="acct-msg acct-msg--error">{t('appointments.settings.err.hours')}</p>}
                                    <label className="ap-field is-short">
                                        <span>{t('appointments.settings.atOnce')}</span>
                                        <Select value={c.capacity} onChange={(v) => set(c.ref, { capacity: Number(v) })}>
                                            {plus(AT_ONCE, c.capacity).map((n) => <option key={n} value={n}>{n}</option>)}
                                        </Select>
                                    </label>
                                    {c.kind === 'department' && <button type="button" className="inq-link ap-remove" onClick={() => change(withoutCalendar(d, c.ref))}>{t('appointments.settings.removeDepartment', { name })}</button>}
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
            <button type="button" className="ms-mytrips-ghost" onClick={add}>{t('appointments.settings.addDepartment')}</button>
        </section>
    );
}

/** Who a day is for, in the lists of extra days and days off. */
function useWho(d: BookingDraft, words: Words) {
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
function ExtraDays({ d, zone, words, change }: Omit<PartProps, 'problems'> & { zone: string }) {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const [today] = useState(() => dayIn(Date.now(), zone));
    const [adding, setAdding] = useState(false);
    const [who, setWho] = useState('');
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
            <h2>{t('appointments.settings.extra')}</h2>
            <p className="ap-sub">{t('appointments.settings.extraHint')}</p>
            <ul className="ap-rows">
                {d.openings.map((o) => (
                    <li key={`${o.ref}:${o.day}`}>
                        <span className="ap-row-main">
                            <strong>{dayLabel(o.day, lang)}</strong>
                            <small>{o.spans.map(([a, b]) => `${clockLabel(a, lang)} – ${clockLabel(b, lang)}`).join(', ')} · {people.name(o.ref)}</small>
                            {isOff(d.closures, o.ref, o.day) && <small className="acct-msg--error">{t('appointments.settings.extraOff')}</small>}
                        </span>
                        <button type="button" className="inq-link" aria-label={t('appointments.settings.removeExtra', { when: dayLabel(o.day, lang), who: people.name(o.ref) })} onClick={() => change({ openings: d.openings.filter((x) => x !== o) })}>{t('appointments.remove')}</button>
                    </li>
                ))}
            </ul>
            {adding ? (
                <div className="ap-edit">
                    <label className="ap-field">
                        <span>{t('appointments.settings.extraWho')}</span>
                        <Select value={who} onChange={setWho} search={words.search}>{people.options}</Select>
                    </label>
                    <MonthPicker month={month} onMonth={setMonth} min={today} max={addMonths(today, 24)} isOpen={(day) => !isOff(d.closures, who || null, day)}
                        picked={(day) => on.includes(day)} onPick={(day) => setDays((s) => (s.includes(day) ? s.filter((x) => x !== day) : [...s, day].sort()))} />
                    <p className="ap-sub" aria-live="polite">{on.length > 0 ? on.map((day) => dayLabel(day, lang)).join(' · ') : t('appointments.settings.extraPick')}</p>
                    {off.length > 0 && <p className="ap-warn" role="status">{t('appointments.settings.extraSkipped', { who: people.name(who || null), days: off.map((day) => dayLabel(day, lang)).join(' · ') })}</p>}
                    <div className="ap-pair">
                        {(['from', 'to'] as const).map((end, k) => (
                            <label key={end} className="ap-field">
                                <span>{t(end === 'from' ? 'appointments.settings.extraFrom' : 'appointments.settings.extraTo')}</span>
                                <Select value={span[k]} onChange={(v) => setSpan((s) => (k === 0 ? [v, s[1]] : [s[0], v]))}>
                                    {timeChoices(end, span[k]).map((time) => <option key={time} value={time}>{time === '24:00' ? t('account.hours.midnight') : clockLabel(time, lang)}</option>)}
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
function DaysOff({ d, zone, words, change }: Omit<PartProps, 'problems'> & { zone: string }) {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const [today] = useState(() => dayIn(Date.now(), zone));
    const [adding, setAdding] = useState(false);
    const [who, setWho] = useState('');
    const [range, setRange] = useState<{ from: string; to: string } | null>(null);
    const [month, setMonth] = useState(() => monthStart(today));
    const people = useWho(d, words);
    const span = (c: { from: string; to: string }) => (c.from === c.to ? dayLabel(c.from, lang) : t('appointments.settings.fromTo', { from: dayLabel(c.from, lang), to: dayLabel(c.to, lang) }));
    // The first tap is one day off; a later day after it makes it a run of days.
    const pick = (day: string) => setRange((r) => (r && r.from === r.to && day > r.from ? { from: r.from, to: day } : { from: day, to: day }));

    return (
        <section className="ap-set">
            <h2>{t('appointments.settings.off')}</h2>
            <p className="ap-sub">{t('appointments.settings.offHint')}</p>
            <ul className="ap-rows">
                {d.closures.map((c, i) => (
                    <li key={`${c.ref}:${c.from}:${c.to}:${i}`}>
                        <span className="ap-row-main"><strong>{span(c)}</strong><small>{people.name(c.ref)}</small></span>
                        <button type="button" className="inq-link" aria-label={t('appointments.settings.removeOff', { when: span(c), who: people.name(c.ref) })} onClick={() => change({ closures: d.closures.filter((_, j) => j !== i) })}>{t('appointments.remove')}</button>
                    </li>
                ))}
            </ul>
            {adding ? (
                <div className="ap-edit">
                    <label className="ap-field">
                        <span>{t('appointments.settings.offWho')}</span>
                        <Select value={who} onChange={setWho} search={words.search}>{people.options}</Select>
                    </label>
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
