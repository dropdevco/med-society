import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MessagingError, messagingApi, useMessagingGet, type Me, type Thread } from '../../lib/messaging';
import { confirmDialog } from '../form/confirm';
import { IconClose, IconSearch } from '../icons/Icons';

/**
 * Who looks after a patient here: the front desk and the doctors on the patient's care
 * team, all in the one conversation (ADR 0020). Every doctor at the clinic reads every
 * patient (ADR 0022); the care team says who is on this one. A doctor not on it can take
 * the patient. Adding a doctor sits at the top so it is never lost below a long team; the
 * clinic team can take a doctor off, and a doctor can step off. Used by the patient panel
 * beside a conversation and by the patient's own page.
 */
export function CareTeam({ me, thread, patientName, names, onChanged }: {
    me: Me;
    /** The patient's conversation here; null while loading. */
    thread: Thread | null;
    patientName: string;
    names: Record<string, string>;
    onChanged: () => void;
}) {
    const { t, i18n } = useTranslation();
    const listing = thread?.listingId ?? '';
    const isTeam = me.listings.includes(listing);
    const meDoctor = thread?.me.doctorId ?? null;
    const asDoctor = thread?.me.role === 'doctor';
    // A doctor at the clinic who isn't on this patient's care team (a doctor's own listing is always theirs).
    const canTake = Boolean(asDoctor && meDoctor && meDoctor !== listing && !thread?.me.onCareTeam);
    const canAdd = Boolean(thread) && (isTeam || asDoctor);
    const doctors = useMessagingGet<{ doctors: { doctorId: string; name: string | null }[] }>(canAdd ? `/listings/${listing}/doctors` : null);
    const [pick, setPick] = useState('');
    // Bumped after each add, so the search starts empty again.
    const [round, setRound] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [done, setDone] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const current = (thread?.careTeam ?? []).filter((m) => !m.removedAt);
    const onTeam = new Set(current.map((m) => m.doctorId));
    const choices = (doctors.data?.doctors ?? []).filter((d) => !onTeam.has(d.doctorId) && d.doctorId !== listing && d.doctorId !== meDoctor);
    const chosen = choices.some((d) => d.doctorId === pick) ? pick : '';
    const doctorName = (id: string) => names[id] ?? t('messaging.aDoctor');
    // Waited on by the patient, or asked by a colleague and not heard from since.
    const waitingOn = (id: string) => Boolean((thread?.needsReply && thread.waitingOn.includes(id)) || thread?.askedOf.some((a) => a.listingId === id));
    const day = (iso: string) => new Date(iso).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short' });

    /** The clinic team takes a doctor off this patient, or a doctor steps off: they keep reading what was said until now. */
    async function remove(doctorId: string) {
        if (!thread) return;
        const self = doctorId === meDoctor;
        const doctor = doctorName(doctorId);
        const ok = await confirmDialog(
            self ? t('messaging.confirmStepOff', { patient: patientName }) : t('messaging.confirmDisconnect', { doctor, patient: patientName }),
            { confirm: self ? t('messaging.stepOff') : t('messaging.takeOff'), danger: true },
        );
        if (!ok) return;
        setBusy(true);
        setError(null);
        try {
            await messagingApi('POST', `/threads/${thread.id}/care-team/remove`, { doctorId });
            onChanged();
        } catch {
            setError(t('messaging.actionFailed'));
        } finally { setBusy(false); }
    }

    /** A doctor at the clinic takes this patient: they join the care team. */
    async function take() {
        if (!thread || !meDoctor) return;
        setBusy(true);
        setError(null);
        setDone(null);
        try {
            await messagingApi('POST', `/threads/${thread.id}/care-team`, { doctorId: meDoctor });
            setDone(t('messaging.takeDone', { patient: patientName }));
            onChanged();
        } catch {
            setError(t('messaging.actionFailed'));
        } finally { setBusy(false); }
    }

    async function add() {
        if (!chosen || !thread) return;
        setBusy(true);
        setError(null);
        setDone(null);
        try {
            await messagingApi('POST', `/threads/${thread.id}/care-team`, { doctorId: chosen });
            setDone(t('messaging.patients.connectedDone', { doctor: choices.find((d) => d.doctorId === chosen)?.name ?? t('messaging.aDoctor') }));
            setPick('');
            setRound((n) => n + 1);
            onChanged();
        } catch (e) {
            setError(e instanceof MessagingError && e.code === 'doctor_not_at_clinic' ? t('messaging.notAtClinic') : t('messaging.actionFailed'));
        } finally { setBusy(false); }
    }

    return (
        <>
            {canTake && (
                <div className="msg-connect">
                    <p className="msg-note">{t('messaging.takeHint', { patient: patientName })}</p>
                    <button type="button" className="ms-mytrips-primary" disabled={busy} onClick={() => void take()}>{t('messaging.take')}</button>
                </div>
            )}
            {canAdd && (
                <div className="msg-connect">
                    <label htmlFor="msg-connect">{isTeam ? t('messaging.connectDoctor') : t('messaging.bringColleague')}</label>
                    {choices.length > 0 ? (
                        <div className="msg-connect-row">
                            <DoctorSearch key={round} id="msg-connect" doctors={choices} value={chosen} onChange={setPick} />
                            <button type="button" className="ms-mytrips-primary" disabled={busy || !chosen} onClick={() => void add()}>{t('messaging.connect')}</button>
                        </div>
                    ) : (
                        <p className="msg-note">{doctors.loading ? t('messaging.loading') : t('messaging.noDoctorsToConnect')}</p>
                    )}
                    <p className="msg-note">{t('messaging.connectNote')}</p>
                </div>
            )}
            {done && <p className="msg-note msg-done" role="status">{done}</p>}
            {error && <p className="ms-book-error" role="alert">{error}</p>}
            <ul className="msg-card msg-overview">
                {!thread && <li className="msg-overview-static"><span className="msg-note">{t('messaging.loading')}</span></li>}
                {thread && (
                    <li>
                        <div className="msg-overview-static">
                            <span className="msg-overview-top">
                                <strong>{t('messaging.frontDesk')}{isTeam && ` ${t('messaging.patients.youSuffix')}`}</strong>
                                {waitingOn(listing) && <span className="msg-pill is-warn">{t('messaging.stage.waiting_on_clinic')}</span>}
                            </span>
                            <small>{t('messaging.careTeam.frontDeskNote')}</small>
                        </div>
                    </li>
                )}
                {current.map((m) => (
                    <li key={m.doctorId}>
                        <div className="msg-overview-static">
                            <span className="msg-overview-top">
                                <strong>{doctorName(m.doctorId)}{m.doctorId === meDoctor && ` ${t('messaging.patients.youSuffix')}`}</strong>
                                {waitingOn(m.doctorId) && (
                                    <span className="msg-pill is-warn">{m.doctorId === meDoctor ? t('messaging.stage.waitingOnYou') : t('messaging.stage.waiting_on_doctor', { who: doctorName(m.doctorId) })}</span>
                                )}
                            </span>
                            <small>{t('messaging.connectedOn', { date: day(m.addedAt) })}</small>
                        </div>
                        {(isTeam || m.doctorId === meDoctor) && (
                            <button type="button" className="inq-link inq-link-inline msg-takeoff" disabled={busy} onClick={() => void remove(m.doctorId)}>
                                {m.doctorId === meDoctor ? t('messaging.stepOff') : t('messaging.takeOff')}
                            </button>
                        )}
                    </li>
                ))}
            </ul>
        </>
    );
}

/** Accents and case don't matter: "lopez" finds "Dr. Demo López". */
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();
const SHOWN = 8;

/**
 * Pick a doctor by typing part of their name: a search box with the matching
 * doctors under it (the first few when nothing is typed). Arrows move, Enter
 * picks, Escape closes. Typing again clears the pick until another is chosen.
 */
function DoctorSearch({ id, doctors, value, onChange }: {
    id: string;
    doctors: { doctorId: string; name: string | null }[];
    value: string;
    onChange: (doctorId: string) => void;
}) {
    const { t } = useTranslation();
    const listId = `${useId()}-list`;
    const [text, setText] = useState('');
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(0);
    const label = (d: { name: string | null }) => d.name ?? t('messaging.aDoctor');
    const all = doctors.filter((d) => fold(label(d)).includes(fold(text.trim())));
    const shown = all.slice(0, SHOWN);
    const at = Math.min(active, Math.max(0, shown.length - 1));

    const choose = (d: { doctorId: string; name: string | null }) => {
        onChange(d.doctorId);
        setText(label(d));
        setOpen(false);
    };
    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) setOpen(true); else setActive(Math.min(shown.length - 1, at + 1)); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(0, at - 1)); }
        else if (e.key === 'Enter' && open && shown[at]) { e.preventDefault(); choose(shown[at]); }
        else if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false); }
    };

    return (
        <div className="msg-docsearch">
            <div className="msg-search">
                <IconSearch size={16} />
                <input
                    id={id}
                    type="text"
                    role="combobox"
                    aria-autocomplete="list"
                    aria-expanded={open}
                    aria-controls={listId}
                    aria-activedescendant={open && shown[at] ? `${listId}-${shown[at].doctorId}` : undefined}
                    placeholder={t('messaging.patients.searchDoctors')}
                    autoComplete="off"
                    maxLength={100}
                    value={text}
                    onChange={(e) => { setText(e.target.value); setActive(0); setOpen(true); if (value) onChange(''); }}
                    onFocus={(e) => { if (value) e.target.select(); setOpen(true); }}
                    onBlur={() => setOpen(false)}
                    onKeyDown={onKeyDown}
                />
                {text && (
                    <button type="button" className="msg-search-clear" aria-label={t('messaging.clearSearch')} onMouseDown={(e) => e.preventDefault()}
                        onClick={() => { setText(''); onChange(''); setOpen(true); }}>
                        <IconClose size={14} />
                    </button>
                )}
            </div>
            {open && (
                <ul id={listId} role="listbox" aria-label={t('messaging.connectDoctor')} className="msg-docsearch-list">
                    {shown.map((d, i) => (
                        <li
                            key={d.doctorId}
                            id={`${listId}-${d.doctorId}`}
                            role="option"
                            aria-selected={d.doctorId === value}
                            className={`ms-select-opt${i === at ? ' is-active' : ''}${d.doctorId === value ? ' is-selected' : ''}`}
                            onMouseEnter={() => setActive(i)}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => choose(d)}
                        >
                            {label(d)}
                        </li>
                    ))}
                    {shown.length === 0 && <li className="msg-docsearch-none" role="presentation">{t('messaging.patients.noDoctorMatch', { q: text.trim() })}</li>}
                    {all.length > SHOWN && <li className="msg-docsearch-none" role="presentation">{t('messaging.patients.moreDoctors', { count: all.length - SHOWN })}</li>}
                </ul>
            )}
        </div>
    );
}
