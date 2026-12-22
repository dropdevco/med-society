import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProviderDetail } from '../../lib/adminApi';
import { SPECIALTIES } from '../../lib/addDoctorRules';
import {
    changeLines, changesOf, correctListing, correctionError, far, fetchCorrections, fieldsOf, pinText, problemOf, specialtyName, undoCorrection,
    type Correction, type Fields,
} from '../../lib/listingCorrection';
import { distanceKm } from '../../../shared/geo';
import { regionOf } from '../../utils/region';
import { Select } from '../form/Select';
import { confirmDialog } from '../form/confirm';
import { Card } from './charts';
import { PinEditor } from './PinEditor';

const when = (iso: string) => new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });

function Lines({ c }: { c: Correction }) {
    return (
        <ul className="adm-fix-lines">
            {changeLines(c.before, c.after, distanceKm).map((l) => <li key={l.label}><b>{l.label}</b>: <s>{l.from}</s> → {l.to}</li>)}
        </ul>
    );
}

/** Correct a listing's specialties, address or pin, with who changed what and when. */
export function ListingCorrection({ d, onSaved }: { d: ProviderDetail; onSaved: () => void }) {
    const id = String(d.provider.id);
    const name = String(d.provider.name);
    const [open, setOpen] = useState(false);
    const [past, setPast] = useState<Correction[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<string | null>(null);

    const load = useCallback(() => { fetchCorrections(id).then(setPast).catch((e: Error) => setError(correctionError(e.message))); }, [id]);
    useEffect(load, [load]);

    const run = async (work: () => Promise<unknown>, said: string) => {
        setBusy(true); setError(null); setNote(null);
        try { await work(); setNote(said); setOpen(false); load(); onSaved(); } catch (e) {
            const m = (e as Error).message;
            setError(correctionError(m));
            if (/changed_meanwhile/.test(m)) { load(); onSaved(); }
        } finally { setBusy(false); }
    };
    const undo = async (c: Correction) => {
        const back = changeLines(c.after, c.before, distanceKm).map((l) => `${l.label}: ${l.to}`).join('. ');
        if (await confirmDialog(`Undo this correction? ${name} goes back to: ${back}.`, { confirm: 'Undo it', cancel: 'Keep it', danger: true })) {
            await run(() => undoCorrection(c.id), 'Undone. The old values are back.');
        }
    };

    return (
        <Card title="Correct this listing" hint="specialties, address and map pin">
            {error && <p className="adm-err" role="alert">{error}</p>}
            {note && <p className="adm-fix-said" role="status">{note}</p>}
            {open
                ? <Form was={fieldsOf(d.provider)} name={name} owned={d.owners.length > 0} live={d.provider.status === 'live'} busy={busy}
                    cancel={() => { setOpen(false); setError(null); }}
                    save={(was, set, why) => run(() => correctListing(id, was, set, why), 'Saved. Their page shows it now; search results can take about half an hour.')} />
                : <button type="button" className="adm-btn" onClick={() => { setOpen(true); setNote(null); setError(null); }}>Correct specialties, address or pin</button>}
            <h3 className="adm-fix-h">Corrections by our team</h3>
            {past?.length === 0 && <p className="adm-empty">None yet.</p>}
            {!past && !error && <p className="adm-empty">Loading…</p>}
            {past && past.length > 0 && (
                <ol className="adm-fixes">
                    {past.map((c) => (
                        <li key={c.id}>
                            <p><b>{c.by}</b> {c.is_undo ? 'undid a correction' : 'corrected this'} on {when(c.changed_at)}{c.note ? `: “${c.note}”` : ''}</p>
                            <Lines c={c} />
                            {c.undone_at ? <p className="adm-empty">Undone on {when(c.undone_at)}.</p>
                                : !c.is_undo && (c.stands
                                    ? <button type="button" className="adm-link" disabled={busy} onClick={() => void undo(c)}>Undo</button>
                                    : <p className="adm-empty">Changed again since.</p>)}
                        </li>
                    ))}
                </ol>
            )}
        </Card>
    );
}

function Form({ was, name, owned, live, busy, cancel, save }: {
    was: Fields; name: string; owned: boolean; live: boolean; busy: boolean; cancel: () => void;
    save: (was: Fields, set: Partial<Fields>, why: string) => Promise<void>;
}) {
    // What the admin is looking at. Kept as it was when the form opened: the database compares it.
    const [first] = useState(was);
    const [now, setNow] = useState(first);
    const [why, setWhy] = useState('');
    const top = useRef<HTMLDivElement>(null);
    useEffect(() => { top.current?.focus(); }, []);

    const set = changesOf(first, now);
    const lines = changeLines(first, set, distanceKm);
    const problem = problemOf(set);
    const moved = set.lat !== undefined;
    const otherArea = moved && regionOf(now.lng) !== regionOf(first.lng);
    const left = SPECIALTIES.filter((k) => !now.specialty.includes(k));

    const submit = async () => {
        const say = lines.map((l) => `${l.label}: ${l.to}`).join('. ');
        const notes = [
            otherArea && 'The pin moves to the other border area, so the listing leaves this city’s results.',
            owned && 'Its owner runs this listing, so tell them.',
        ].filter(Boolean).join(' ');
        if (await confirmDialog(`Correct ${name}${live ? ' on the public site' : ''}? ${say}.${notes ? ` ${notes}` : ''}`, { confirm: 'Save the correction', cancel: 'Not yet' })) await save(first, set, why);
    };

    return (
        <div className="adm-fix" ref={top} tabIndex={-1} aria-label={`Correct ${name}`} role="group">
            <div className="adm-field">
                <span>Specialties (the first is the main one)</span>
                <ul className="adm-fix-specs">
                    {now.specialty.map((k, i) => (
                        <li key={k} className="adm-chip yes">
                            {specialtyName(k)}
                            {i > 0 && <button type="button" onClick={() => setNow({ ...now, specialty: [k, ...now.specialty.filter((x) => x !== k)] })} aria-label={`Make ${specialtyName(k)} the main specialty`}>Make main</button>}
                            <button type="button" onClick={() => setNow({ ...now, specialty: now.specialty.filter((x) => x !== k) })} aria-label={`Remove ${specialtyName(k)}`}>✕</button>
                        </li>
                    ))}
                </ul>
                <Select aria-label="Add a specialty" value="" onChange={(k) => { if (k) setNow({ ...now, specialty: [...now.specialty, k] }); }}>
                    <option value="">Add a specialty…</option>
                    {left.map((k) => <option key={k} value={k}>{specialtyName(k)}</option>)}
                </Select>
            </div>
            <label className="adm-field"><span>Address</span>
                <input className="adm-input" value={now.address} maxLength={300} onChange={(e) => setNow({ ...now, address: e.target.value })} />
            </label>
            <label className="adm-field"><span>Postal code</span>
                <input className="adm-input" value={now.postalCode ?? ''} inputMode="numeric" maxLength={5} onChange={(e) => setNow({ ...now, postalCode: e.target.value })} />
            </label>
            <div className="adm-field" role="group" aria-label="Map pin">
                <span>Map pin</span>
                <PinEditor pin={now} name={name} onChange={(p) => setNow((cur) => ({ ...cur, ...p }))} />
                {moved && <p className="adm-pin-at">Moved {far(distanceKm(first.lat, first.lng, now.lat, now.lng))} from {pinText(first)}. <button type="button" className="adm-link" onClick={() => setNow({ ...now, lat: first.lat, lng: first.lng })}>Put it back</button></p>}
                {otherArea && <p className="adm-warn" role="alert">That is in the other border area. The listing would leave this city’s results.</p>}
            </div>
            <label className="adm-field"><span>Why (optional, kept in the history)</span>
                <input className="adm-input" value={why} maxLength={300} placeholder="The doctor called" onChange={(e) => setWhy(e.target.value)} />
            </label>
            {problem && <p className="adm-err" role="alert">{problem}</p>}
            <div className="adm-fix-acts">
                <button type="button" className="adm-btn" disabled={busy || problem !== null || lines.length === 0} onClick={() => void submit()}>{busy ? 'Saving…' : 'Save the correction'}</button>
                <button type="button" className="adm-link" disabled={busy} onClick={cancel}>Cancel</button>
            </div>
        </div>
    );
}

/** The latest corrections on any listing, shown until one is picked. */
export function RecentCorrections({ pick }: { pick: (id: string) => void }) {
    const [list, setList] = useState<Correction[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => { fetchCorrections(null).then(setList).catch((e: Error) => setError(correctionError(e.message))); }, []);
    return (
        <Card title="Latest corrections" hint="who changed what on any listing">
            {error && <p className="adm-empty">{error}</p>}
            {!list && !error && <p className="adm-empty">Loading…</p>}
            {list?.length === 0 && <p className="adm-empty">None yet. Find a clinic or doctor above to correct one.</p>}
            {list && list.length > 0 && (
                <ol className="adm-fixes">
                    {list.map((c) => (
                        <li key={c.id}>
                            <p><button type="button" className="adm-link" onClick={() => pick(c.provider_id)}>{c.name}</button> · {c.by} {c.is_undo ? 'undid a correction' : 'corrected it'} on {when(c.changed_at)}{c.undone_at ? ' (undone since)' : ''}</p>
                            <Lines c={c} />
                        </li>
                    ))}
                </ol>
            )}
        </Card>
    );
}
