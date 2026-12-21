import { useCallback, useEffect, useState } from 'react';
import { adminConfirm, adminRequests, deleteActivity, listAllActivities, saveActivity, type AdminRequest, type TripActivity } from '../../lib/myTrips';
import { Card } from './charts';
import { Select } from '../form/Select';
import { confirmDialog } from '../form/confirm';
import { APPOINTMENT_REMINDERS_ON, emailAppointment } from '../../lib/appointmentNotify';
import { ADMIN_REQUESTS_LIMIT, localDay, requestFilters, requestView, type RequestFilter } from '../../utils/adminRequestView';

/**
 * My trips, T4 (migration 0065). The team records the appointment date a
 * clinic gave for a patient's request; every trip the request sits in then
 * shows it as confirmed. The database refuses all of this to non-admins.
 */
export function TripRequestsPanel() {
    const [list, setList] = useState<AdminRequest[] | null>(null);
    const [error, setError] = useState('');
    const [filter, setFilter] = useState<RequestFilter>('open');
    const [notice, setNotice] = useState('');
    const load = useCallback(() => adminRequests().then(setList, (e: Error) => setError(e.message)), []);
    useEffect(() => { void load(); }, [load]);
    const { shown, maybeIncomplete } = requestView(list ?? [], filter);
    return (
        <div className="adm-stack">
            <div className="adm-tools">
                <label className="adm-sel">Show
                    <Select value={filter} onChange={(v) => setFilter(v as RequestFilter)}>
                        {requestFilters(APPOINTMENT_REMINDERS_ON).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </Select>
                </label>
                <span className="adm-empty">
                    Set the date only once the clinic has given it. The patient sees it in My trips as confirmed; after saving you are asked whether to e-mail it to them too.{APPOINTMENT_REMINDERS_ON && ' The day before a visit, open "Visits today or tomorrow" and send each patient a reminder.'} The clinic is not told by this.
                </span>
            </div>
            {error && <p className="adm-err" role="alert">{error}</p>}
            {notice && <p className="adm-empty" role="status">{notice}</p>}
            {maybeIncomplete && (
                <p className="adm-err" role="status">
                    Only the {ADMIN_REQUESTS_LIMIT} newest requests are loaded, so older requests are not checked here. A patient who wrote before them may have a visit soon and not be listed.
                </p>
            )}
            <Card title="Patient requests" wide>
                {list === null ? <p className="adm-empty">Loading…</p> : shown.length === 0 ? <p className="adm-empty">Nothing here.</p> : shown.map((r) => (
                    <RequestRow key={r.id} r={r} onSaved={(n) => { setNotice(n ?? ''); void load(); }} />
                ))}
            </Card>
        </div>
    );
}

function RequestRow({ r, onSaved }: { r: AdminRequest; onSaved: (notice?: string) => void }) {
    const [day, setDay] = useState(r.appointment_on ?? '');
    const [time, setTime] = useState(r.appointment_time?.slice(0, 5) ?? '');
    const [note, setNote] = useState(r.appointment_note ?? '');
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState('');
    // Asks first (an e-mail cannot be taken back), then sends what the database holds. Null when declined.
    const offerEmail = async (when: string, lead: string): Promise<string | null> => {
        const ok = await confirmDialog(
            `${lead}E-mail ${r.patient_name} their appointment at ${r.provider_name ?? 'the clinic'} on ${when}, in the language they wrote in? An e-mail cannot be taken back.`,
            { confirm: 'Send e-mail', cancel: 'Not now' },
        );
        if (!ok) return null;
        return `E-mail to ${r.patient_name} sent to ${await emailAppointment(r.id)}.`;
    };
    const save = async (clear = false) => {
        setBusy(true);
        setProblem('');
        let saved = false;
        try {
            await adminConfirm(r.id, clear ? null : day || null, clear ? null : time || null, clear ? '' : note);
            saved = true;
            const notice = clear ? null : await offerEmail(`${day}${time ? ` ${time}` : ''}`, 'Date saved. ');
            onSaved(notice ?? undefined);
        } catch (e) {
            const msg = (e as Error).message;
            // The row may leave the "waiting" list once saved, so the panel says what happened.
            if (saved) onSaved(`Date saved for ${r.patient_name}, but the e-mail was not sent: ${msg}`);
            else setProblem(msg);
        } finally { setBusy(false); }
    };
    // Sending again (e.g. from "All recent requests") carries what is saved, so only when the fields match it.
    const unsaved = day !== (r.appointment_on ?? '') || time !== (r.appointment_time?.slice(0, 5) ?? '') || note.trim() !== (r.appointment_note ?? '');
    const remind = async () => {
        const when = `${r.appointment_on}${r.appointment_time ? ` ${r.appointment_time.slice(0, 5)}` : ''}`;
        const ok = await confirmDialog(
            `E-mail ${r.patient_name} a reminder of their appointment at ${r.provider_name ?? 'the clinic'} on ${when}, in the language they wrote in? Best sent the day before. An e-mail cannot be taken back.`,
            { confirm: 'Send reminder', cancel: 'Not now' },
        );
        if (!ok) return;
        setBusy(true);
        setProblem('');
        try { onSaved(`Reminder to ${r.patient_name} sent to ${await emailAppointment(r.id, 'reminder')}.`); }
        catch (e) { setProblem((e as Error).message); } finally { setBusy(false); }
    };
    // Only while reminders are on, and for a visit still ahead; the server also refuses a day already past on the clinic's clock.
    const upcoming = APPOINTMENT_REMINDERS_ON && Boolean(r.appointment_on && r.appointment_on >= localDay(0) && r.status !== 'closed');
    const resend = async () => {
        setBusy(true);
        setProblem('');
        try {
            const notice = await offerEmail(`${r.appointment_on}${r.appointment_time ? ` ${r.appointment_time.slice(0, 5)}` : ''}`, '');
            if (notice) onSaved(notice);
        } catch (e) { setProblem((e as Error).message); } finally { setBusy(false); }
    };
    return (
        <div className="adm-line">
            <b>{r.patient_name} → {r.provider_name ?? 'unknown clinic'}</b>
            <span>
                Sent {r.created_at.slice(0, 10)} · {r.status}{r.in_trip ? ' · in a trip' : ''}
                {r.appointment_on ? ` · confirmed ${r.appointment_on}${r.appointment_time ? ` ${r.appointment_time.slice(0, 5)}` : ''}` : ''}
            </span>
            <span className="adm-tools" style={{ margin: '8px 0 0', flexWrap: 'wrap' }}>
                <label className="adm-sel">Date<input className="adm-input" type="date" value={day} onChange={(e) => setDay(e.target.value)} /></label>
                <label className="adm-sel">Time<input className="adm-input" type="time" step={900} value={time} onChange={(e) => setTime(e.target.value)} /></label>
                <label className="adm-sel" style={{ flex: '1 1 14rem' }}>Note for the patient (optional)<input className="adm-input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Bring your ID and X-rays" /></label>
                <button type="button" className="adm-btn" disabled={busy || !day} onClick={() => void save()}>{busy ? 'Saving…' : 'Save date'}</button>
                {r.appointment_on && <button type="button" className="adm-link" disabled={busy} onClick={() => void save(true)}>Clear</button>}
                {r.appointment_on && (
                    <button type="button" className="adm-link" disabled={busy || unsaved} title={unsaved ? 'Save the date first' : undefined} onClick={() => void resend()}>
                        E-mail the patient
                    </button>
                )}
                {upcoming && (
                    <button type="button" className="adm-link" disabled={busy || unsaved} title={unsaved ? 'Save the date first' : undefined} onClick={() => void remind()}>
                        Send a reminder
                    </button>
                )}
            </span>
            {problem && <p className="adm-err" role="alert">{problem}</p>}
        </div>
    );
}

type Draft = Omit<TripActivity, 'id' | 'lat' | 'lng'> & { coords: string };
const EMPTY: Draft = { region: 'sandiego-tijuana', kind: 'activity', name: '', blurb_en: '', blurb_es: '', place: '', link: null, family: false, status: 'draft', sort: 100, coords: '' };

function parseCoords(text: string): { lat: number; lng: number } | null {
    const m = text.trim().match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/) ?? text.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/) ?? text.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null;
}

/** Things to do: the short list per city that trips offer. Drafts stay private until published. */
export function TripActivitiesPanel() {
    const [list, setList] = useState<TripActivity[]>([]);
    const [editing, setEditing] = useState<string | null>(null);
    const [error, setError] = useState('');
    const load = useCallback(() => listAllActivities().then(setList, (e: Error) => setError(e.message)), []);
    useEffect(() => { void load(); }, [load]);
    const toDraft = (a: TripActivity): Draft => ({ ...a, coords: a.lat != null && a.lng != null ? `${a.lat}, ${a.lng}` : '' });
    const publish = async (a: TripActivity, status: 'live' | 'draft') => {
        try { const { id, ...rest } = a; await saveActivity(id, { ...rest, status }); void load(); } catch (e) { setError((e as Error).message); }
    };
    return (
        <div className="adm-stack">
            <div className="adm-tools">
                <button type="button" className="adm-btn" onClick={() => setEditing('new')} disabled={editing === 'new'}>Add a place</button>
                <span className="adm-empty">{list.filter((a) => a.status === 'live').length} live · {list.filter((a) => a.status === 'draft').length} drafts. Check every draft before publishing.</span>
            </div>
            {error && <p className="adm-err" role="alert">{error}</p>}
            {editing === 'new' && <ActivityForm initial={EMPTY} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
            <Card title="Things to do" wide>
                {list.length === 0 ? <p className="adm-empty">None yet.</p> : list.map((a) => (
                    <div className="adm-line" key={a.id}>
                        <b>{a.name} · {a.region === 'sandiego-tijuana' ? 'Tijuana' : 'Ciudad Juárez'} · {a.kind} · {a.status}</b>
                        <span>{a.blurb_en || 'no English text'} {a.lat == null ? '· no map position' : ''}</span>
                        <span className="adm-tools" style={{ margin: '6px 0 0' }}>
                            <button type="button" className="adm-link" onClick={() => setEditing(editing === a.id ? null : a.id)}>{editing === a.id ? 'Close' : 'Edit'}</button>
                            <button type="button" className="adm-link" onClick={() => void publish(a, a.status === 'live' ? 'draft' : 'live')}>{a.status === 'live' ? 'Unpublish' : 'Publish'}</button>
                            <button type="button" className="adm-link" onClick={() => { if (window.confirm(`Delete ${a.name}?`)) void deleteActivity(a.id).then(load, (e: Error) => setError(e.message)); }}>Delete</button>
                        </span>
                        {editing === a.id && <ActivityForm id={a.id} initial={toDraft(a)} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
                    </div>
                ))}
            </Card>
        </div>
    );
}

function ActivityForm({ initial, id, onCancel, onSaved }: { initial: Draft; id?: string; onCancel: () => void; onSaved: () => void }) {
    const [d, setD] = useState<Draft>(initial);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState('');
    const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((p) => ({ ...p, [k]: v }));
    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (d.name.trim().length < 2) { setProblem('Name is required.'); return; }
        const at = d.coords.trim() ? parseCoords(d.coords) : null;
        if (d.coords.trim() && !at) { setProblem('Coordinates not recognised.'); return; }
        if (d.link && !/^https:\/\//.test(d.link)) { setProblem('The link must start with https://'); return; }
        setBusy(true); setProblem('');
        const { coords: _coords, ...rest } = d;
        void _coords;
        try { await saveActivity(id ?? null, { ...rest, name: d.name.trim(), link: d.link?.trim() || null, lat: at?.lat ?? null, lng: at?.lng ?? null }); onSaved(); }
        catch (err) { setProblem((err as Error).message); } finally { setBusy(false); }
    };
    return (
        <form className="adm-card" onSubmit={submit} style={{ marginTop: 10 }}>
            <div className="adm-qgrid">
                <label className="adm-sel">Name<input className="adm-input" value={d.name} onChange={(e) => set('name', e.target.value)} required /></label>
                <label className="adm-sel">City
                    <Select value={d.region} onChange={(v) => set('region', v as Draft['region'])}><option value="sandiego-tijuana">Tijuana</option><option value="elpaso-juarez">Ciudad Juárez</option></Select>
                </label>
                <label className="adm-sel">Kind
                    <Select value={d.kind} onChange={(v) => set('kind', v as Draft['kind'])}><option value="activity">Activity</option><option value="meal">Food</option></Select>
                </label>
                <label className="adm-sel">Address or area<input className="adm-input" value={d.place} onChange={(e) => set('place', e.target.value)} /></label>
                <label className="adm-sel">Coordinates or Google Maps link<input className="adm-input" value={d.coords} onChange={(e) => set('coords', e.target.value)} placeholder="32.5272, -117.0222" /></label>
                <label className="adm-sel">Website (https)<input className="adm-input" type="url" value={d.link ?? ''} onChange={(e) => set('link', e.target.value)} /></label>
                <label className="adm-sel">Order (lower shows first)<input className="adm-input" inputMode="numeric" value={d.sort} onChange={(e) => set('sort', Number(e.target.value) || 100)} /></label>
                <label className="adm-sel">Status
                    <Select value={d.status} onChange={(v) => set('status', v as Draft['status'])}><option value="draft">Draft</option><option value="live">Live</option></Select>
                </label>
                <label className="adm-check" style={{ alignSelf: 'end' }}><input type="checkbox" checked={d.family} onChange={(e) => set('family', e.target.checked)} /> Good for families</label>
            </div>
            <div className="adm-qgrid" style={{ marginTop: 14 }}>
                <label className="adm-sel">Short text (English, 300 max)<textarea rows={2} maxLength={300} value={d.blurb_en} onChange={(e) => set('blurb_en', e.target.value)} /></label>
                <label className="adm-sel">Texto corto (español, 300 máx.)<textarea rows={2} maxLength={300} value={d.blurb_es} onChange={(e) => set('blurb_es', e.target.value)} /></label>
            </div>
            {problem && <p className="adm-err" role="alert">{problem}</p>}
            <div className="adm-tools" style={{ marginTop: 14 }}>
                <button type="submit" className="adm-btn" disabled={busy}>{busy ? 'Saving…' : id ? 'Save changes' : 'Add place'}</button>
                <button type="button" className="adm-link" onClick={onCancel} style={{ marginTop: 0 }}>Cancel</button>
            </div>
        </form>
    );
}
