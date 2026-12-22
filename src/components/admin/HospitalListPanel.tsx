import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { searchProviders, type ProviderHit } from '../../lib/adminApi';
import {
    MAX_ROWS, checkList, fetchHospitalLists, fetchKnownDoctors, firstChoices, listError, loadList, loadRows, parseList, runId, undoList,
    type Candidate, type Choice, type HospitalLists, type ListRow, type LoadResult, type RowCheck, type RowState,
} from '../../lib/hospitalList';
import { SPECIALTIES } from '../../lib/addDoctorRules';
import { SpecialtyLabels, type Specialty } from '../../types/provider';
import { Select } from '../form/Select';
import { confirmDialog } from '../form/confirm';
import { Card, Kpi } from './charts';
import { fmt } from './format';
import { regionName } from './labels';

const people = (n: number) => `${fmt(n)} ${n === 1 ? 'doctor' : 'doctors'}`;

const GROUPS: { state: RowState; title: string; hint: string }[] = [
    { state: 'sure', title: 'Found', hint: 'one profile, and we hold something that ties it to this doctor' },
    { state: 'same_name', title: 'Same name', hint: 'one profile with this name; open it and check it is the same person' },
    { state: 'look', title: 'Pick one', hint: 'several profiles, a similar name, or facts that disagree' },
    { state: 'new', title: 'Not on the site', hint: 'nobody with a name like this' },
    { state: 'held', title: 'Held back', hint: 'their profile is hidden or not reviewed yet; settle that first' },
    { state: 'listed', title: 'Already at this hospital', hint: 'nothing to do' },
    { state: 'unreadable', title: 'No name to read', hint: 'needs a first and a last name' },
];
const WHY: Record<string, string> = {
    cedula: 'cédula matches', badge: 'name matches; in the hospital’s own directory', address: 'name matches; Doctoralia lists them here',
    name: 'only the name matches', other_cedula: 'name matches, but we hold another cédula', several: 'more than one profile',
    similar: 'similar name', cedula_disagrees: 'cédula is on a profile with another name or city',
};
const REFUSED: Record<string, string> = {
    not_a_live_doctor: 'the profile is no longer live', your_own: 'you run this profile yourself, so the hospital has to add it',
    has_a_profile: 'somebody with this name already has a profile', need_specialty: 'needs a specialty', bad_name: 'needs a first and a last name',
    full: 'the hospital has reached 400 doctors', bad_action: 'could not be read',
};

/** /admin → Hospital lists: paste the list a hospital sent, see who each row is, then load the rows chosen. */
export function HospitalListPanel() {
    const [hospital, setHospital] = useState<ProviderHit | null>(null);
    return (
        <div className="adm-stack">
            {hospital
                ? <Hospital key={hospital.id} h={hospital} change={() => setHospital(null)} />
                : <PickHospital pick={setHospital} />}
        </div>
    );
}

function PickHospital({ pick }: { pick: (h: ProviderHit) => void }) {
    const [q, setQ] = useState('');
    const [found, setFound] = useState<{ q: string; hits: ProviderHit[]; error?: string } | null>(null);
    const term = q.trim();
    useEffect(() => {
        if (term.length < 3) return;
        let live = true;
        const timer = window.setTimeout(() => {
            searchProviders(term)
                .then((hits) => { if (live) setFound({ q: term, hits: hits.filter((h) => h.status === 'live' && h.country === 'MX') }); })
                .catch((e: Error) => { if (live) setFound({ q: term, hits: [], error: e.message }); });
        }, 250);
        return () => { live = false; window.clearTimeout(timer); };
    }, [term]);
    const now = found?.q === term ? found : null;
    return (
        <Card title="Which hospital?" hint="load its doctors from the list it sends you">
            <input className="adm-input adm-input-lg" aria-label="Hospital name" placeholder="Start typing the hospital’s name…" value={q} onChange={(e) => setQ(e.target.value)} />
            {term.length >= 3 && !now && <p className="adm-empty">Searching…</p>}
            {now?.error && <p className="adm-err" role="alert">{listError(now.error)}</p>}
            {now && !now.error && now.hits.length === 0 && <p className="adm-empty">No live listing in Mexico matches “{term}”.</p>}
            {term.length >= 3 && now && now.hits.length > 0 && (
                <ul className="adm-hits">
                    {now.hits.map((h) => (
                        <li key={h.id}>
                            <button type="button" onClick={() => pick(h)}>
                                <b>{h.name}</b>
                                <span>{[h.city, h.region ? regionName(h.region) : null].filter(Boolean).join(' · ')}</span>
                                <em>{h.claimed ? 'claimed' : 'unclaimed'}</em>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </Card>
    );
}

interface Checked { rows: ListRow[]; checks: RowCheck[]; repeats: number[]; run: string }

function Hospital({ h, change }: { h: ProviderHit; change: () => void }) {
    const [past, setPast] = useState<HospitalLists | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [text, setText] = useState('');
    const [checked, setChecked] = useState<Checked | null>(null);
    const [choices, setChoices] = useState<Record<number, Choice>>({});
    const [sentBy, setSentBy] = useState('');
    const [busy, setBusy] = useState<'' | 'check' | 'load' | 'known' | 'undo'>('');
    const [done, setDone] = useState<{ result: LoadResult; rows: ListRow[] } | null>(null);
    const [note, setNote] = useState<string | null>(null);
    const doneRef = useRef<HTMLDivElement>(null);

    const load = useCallback(() => {
        fetchHospitalLists(h.id).then(setPast).catch((e: Error) => setError(listError(e.message)));
    }, [h.id]);
    useEffect(load, [load]);
    useEffect(() => { if (done) doneRef.current?.focus(); }, [done]);

    const parsed = useMemo(() => parseList(text), [text]);
    const edit = (value: string) => { setText(value); setChecked(null); setDone(null); setNote(null); setError(null); };

    const run = async (kind: typeof busy, work: () => Promise<void>) => {
        setBusy(kind); setError(null);
        try { await work(); } catch (e) { setError(listError((e as Error).message)); } finally { setBusy(''); }
    };
    const fillFromDirectory = () => run('known', async () => {
        const list = await fetchKnownDoctors(h.id);
        if (!list.length) { setNote('We hold no directory from this hospital.'); return; }
        edit(['Nombre\tEspecialidad\tCédula', ...list.map((d) => [d.name, d.specialty ?? '', d.cedula ?? ''].join('\t'))].join('\n'));
        setSentBy('Hospital directory we read with its permission');
    });
    const check = () => run('check', async () => {
        setDone(null);
        const checks = await checkList(h.id, parsed.rows);
        setChecked({ rows: parsed.rows, checks, repeats: parsed.repeats, run: runId() });
        setChoices(firstChoices(checks, parsed.repeats));
    });

    const sending = checked ? loadRows(checked.rows, checked.checks, choices) : [];
    const links = sending.filter((r) => r.action === 'link');
    const asked = checked ? links.filter((r) => checked.checks.find((c) => c.row === r.row)?.candidates.find((c) => c.id === r.provider_id)?.claimed).length : 0;
    const made = sending.filter((r) => r.action === 'new');
    const noSpecialty = made.filter((r) => r.specialty.length === 0).length;
    const senderOk = sentBy.trim().length >= 5;

    const send = async () => {
        if (!checked) return;
        const parts = [
            links.length - asked > 0 && `list ${people(links.length - asked)} on ${h.name}’s page now`,
            asked > 0 && `ask ${people(asked)} first (they run their own profile)`,
            made.length > 0 && `make ${fmt(made.length)} new public ${made.length === 1 ? 'profile' : 'profiles'}`,
        ].filter(Boolean).join(', ');
        if (!await confirmDialog(`This will ${parts}. You can undo it below.`, { confirm: 'Load the list', cancel: 'Not yet' })) return;
        await run('load', async () => {
            const result = await loadList(checked.run, h.id, sentBy.trim(), checked.rows.length, sending);
            setDone({ result, rows: checked.rows });
            setText(''); setChecked(null); setChoices({}); setSentBy('');
            load();
        });
    };
    const undo = async (id: string) => {
        if (!await confirmDialog('Undo this list? The doctors it added leave the hospital’s page, and the profiles it made are hidden. Doctors who said yes or claimed their profile stay.', { confirm: 'Undo the list', cancel: 'Keep it', danger: true })) return;
        await run('undo', async () => {
            const r = await undoList(id);
            setDone(null);
            setNote(`Undone: ${people(r.removed)} taken off the page, ${fmt(r.hidden)} new ${r.hidden === 1 ? 'profile' : 'profiles'} hidden.`);
            load();
        });
    };

    return (
        <>
            <Card title={h.name} hint={[h.city, h.region ? regionName(h.region) : null].filter(Boolean).join(' · ')}>
                <div className="adm-kpis">
                    <Kpi label="Doctors on its page" value={past ? fmt(past.active) : '…'} sub={past ? `room for ${fmt(past.limit)}` : undefined} />
                    <Kpi label="Asked, no answer yet" value={past ? fmt(past.waiting) : '…'} />
                </div>
                <div className="adm-tools" style={{ marginTop: 12 }}>
                    <a className="adm-btn" href={`/providers/${h.id}`} target="_blank" rel="noreferrer">Open its page</a>
                    <button type="button" className="adm-btn ghost" onClick={change}>Another hospital</button>
                </div>
            </Card>

            {error && <p className="adm-err" role="alert">{error}</p>}
            {note && <p className="adm-fb-msg" role="status">{note}</p>}
            {done && <div ref={doneRef} tabIndex={-1}><Result done={done} /></div>}

            <Card title="1. The hospital’s list" hint="nothing is saved until you load it">
                <label className="adm-field">
                    Paste it from the spreadsheet with its headings, or one name per line. We read the name, specialty and cédula, nothing else.
                    <textarea className="adm-input adm-paste" value={text} onChange={(e) => edit(e.target.value)} spellCheck={false}
                        placeholder={'Nombre\tEspecialidad\tCédula\nDra. Nombre Apellido\tCardiología\t1234567'} />
                </label>
                {text.trim() !== '' && (
                    <p className="adm-empty">
                        {parsed.rows.length === 0 ? 'No names found in this.' : <>
                            {people(parsed.rows.length)}. Read as: {parsed.used.join(', ')}.
                            {parsed.ignored.length > 0 && ` Left out: ${parsed.ignored.join(', ')}.`}
                            {parsed.repeats.length > 0 && ` ${fmt(parsed.repeats.length)} repeat an earlier row.`}
                        </>}
                    </p>
                )}
                {parsed.rows.length > MAX_ROWS && <p className="adm-err">Up to {MAX_ROWS} doctors at a time.</p>}
                <div className="adm-tools">
                    <button type="button" className="adm-btn" disabled={busy !== '' || parsed.rows.length === 0 || parsed.rows.length > MAX_ROWS} onClick={() => void check()}>
                        {busy === 'check' ? 'Checking…' : 'Check the list'}
                    </button>
                    <button type="button" className="adm-btn ghost" disabled={busy !== ''} onClick={() => void fillFromDirectory()}>
                        {busy === 'known' ? 'Reading…' : 'Use the directory we already hold'}
                    </button>
                </div>
            </Card>

            {checked && (
                <>
                    {GROUPS.map((g) => (
                        <Group key={g.state} g={g} checked={checked} choices={choices}
                            choose={(more) => setChoices((c) => ({ ...c, ...more }))}
                            retag={(row, s) => setChecked((c) => c && { ...c, rows: c.rows.map((r) => (r.row === row ? { ...r, specialty: [s] } : r)) })} />
                    ))}
                    <Card title="2. Load it" hint={`${fmt(sending.length)} of ${fmt(checked.rows.length)} rows chosen`}>
                        <label className="adm-field">
                            Who at the hospital sent the list, and when
                            <input className="adm-input" value={sentBy} maxLength={300} onChange={(e) => setSentBy(e.target.value)} placeholder="Name, role, by e-mail on 5 Jan" />
                        </label>
                        {noSpecialty > 0 && <p className="adm-err">{fmt(noSpecialty)} new {noSpecialty === 1 ? 'profile needs' : 'profiles need'} a specialty.</p>}
                        <button type="button" className="adm-btn" disabled={busy !== '' || sending.length === 0 || noSpecialty > 0 || !senderOk} onClick={() => void send()}>
                            {busy === 'load' ? 'Loading…' : `Load ${people(sending.length)}`}
                        </button>
                    </Card>
                </>
            )}

            {past && past.lists.length > 0 && (
                <Card title="Lists loaded" wide>
                    <div className="adm-tablewrap">
                        <table className="adm-table">
                            <thead><tr><th>When</th><th>Sent by</th><th className="n">In list</th><th className="n">Listed</th><th className="n">Asked</th><th className="n">New profiles</th><th></th></tr></thead>
                            <tbody>
                                {past.lists.map((l) => (
                                    <tr key={l.id}>
                                        <td>{l.loaded_at.slice(0, 16).replace('T', ' ')} UTC<br />{l.loaded_by}</td>
                                        <td>{l.sent_by}</td>
                                        <td className="n">{fmt(l.rows_in_list)}</td><td className="n">{fmt(l.linked)}</td><td className="n">{fmt(l.waiting)}</td><td className="n">{fmt(l.created)}</td>
                                        <td>{l.undone_at ? `Undone ${l.undone_at.slice(0, 10)}`
                                            : <button type="button" className="adm-btn ghost" disabled={busy !== ''} onClick={() => void undo(l.id)}>Undo</button>}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </Card>
            )}
        </>
    );
}

function Result({ done: { result: r, rows } }: { done: { result: LoadResult; rows: ListRow[] } }) {
    return (
        <Card title={r.repeat ? 'This list was already loaded' : 'List loaded'}>
            <p>{people(r.linked)} listed, {fmt(r.waiting)} asked, {fmt(r.created)} new {r.created === 1 ? 'profile' : 'profiles'}{r.already > 0 ? `, ${fmt(r.already)} already there` : ''}.</p>
            {r.refused.length > 0 && (
                <>
                    <p className="adm-err">{fmt(r.refused.length)} not loaded:</p>
                    <ul className="adm-refused">{r.refused.map((x) => <li key={x.row}>{rows.find((y) => y.row === x.row)?.name}: {REFUSED[x.why] ?? x.why}</li>)}</ul>
                </>
            )}
        </Card>
    );
}

const about = (c: Candidate) => [c.city, (c.specialty ?? []).map((s) => SpecialtyLabels[s as Specialty] ?? s).join(', ')].filter(Boolean).join(' · ');
const valueOf = (c: Choice | undefined) => (!c || c.action === 'skip' ? '' : c.action === 'new' ? 'new' : c.provider_id);
const choiceOf = (v: string): Choice => (v === '' ? { action: 'skip' } : v === 'new' ? { action: 'new' } : { action: 'link', provider_id: v });

function Group({ g, checked, choices, choose, retag }: {
    g: (typeof GROUPS)[number]; checked: Checked; choices: Record<number, Choice>;
    choose: (more: Record<number, Choice>) => void; retag: (row: number, s: Specialty) => void;
}) {
    const list = checked.checks.filter((c) => c.state === g.state);
    if (!list.length) return null;
    const open = g.state !== 'held' && g.state !== 'listed' && g.state !== 'unreadable';
    const site = g.state !== 'new' && g.state !== 'unreadable' && g.state !== 'held';
    const rowOf = (n: number) => checked.rows.find((r) => r.row === n)!;
    // A whole group at once; never for "Pick one", where each row is its own question.
    const all: Record<string, [string, () => Record<number, Choice>]> = {
        sure: ['List them all', () => firstChoices(list, checked.repeats)],
        same_name: ['I checked them: list them all', () => firstChoices(list.map((c) => ({ ...c, state: 'sure' as const })), checked.repeats)],
        new: ['Make a profile for each', () => Object.fromEntries(list.map((c) => [c.row, checked.repeats.includes(c.row) ? { action: 'skip' } : { action: 'new' }]))],
    };
    return (
        <Card title={`${g.title}: ${fmt(list.length)}`} hint={g.hint} wide>
            {all[g.state] && (
                <div className="adm-tools">
                    <button type="button" className="adm-btn" onClick={() => choose(all[g.state][1]())}>{all[g.state][0]}</button>
                    <button type="button" className="adm-btn ghost" onClick={() => choose(Object.fromEntries(list.map((c) => [c.row, { action: 'skip' }])))}>Leave them all out</button>
                </div>
            )}
            <div className="adm-tablewrap">
                <table className="adm-table adm-list">
                    <thead><tr><th className="n">Row</th><th>In the list</th>{site && <th>On the site</th>}{open && <th>What to do</th>}</tr></thead>
                    <tbody>
                        {list.map((c) => {
                            const r = rowOf(c.row);
                            const value = valueOf(choices[c.row]);
                            const shown = c.pick && c.state !== 'look' ? c.candidates.filter((x) => x.id === c.pick) : c.candidates;
                            return (
                                <tr key={c.row} className="adm-list-row">
                                    <td className="n">{c.row}</td>
                                    <td>{r.name || '(no name)'}<small>{[r.specialtyText, r.cedula && `céd. ${r.cedula}`].filter(Boolean).join(' · ')}</small>
                                        {checked.repeats.includes(c.row) && <small>repeats an earlier row</small>}</td>
                                    {site && (
                                        <td>
                                            {shown.map((x) => (
                                                <div key={x.id}>
                                                    <a href={`/providers/${x.id}`} target="_blank" rel="noreferrer">{x.name}</a>
                                                    <small>{about(x)}{x.claimed ? ' · runs their own profile, so we ask first' : ''}{x.listed === 'pending' ? ' · asked, no answer yet' : ''}</small>
                                                </div>
                                            ))}
                                            {c.evidence && g.state !== 'listed' && <small>{WHY[c.evidence]}</small>}
                                        </td>
                                    )}
                                    {open && (
                                        <td className="adm-choice">
                                            <Select aria-label={`What to do with ${r.name}`} value={value} onChange={(v) => choose({ [c.row]: choiceOf(v) })}>
                                                <option value="">Leave out</option>
                                                {c.candidates.map((x) => <option key={x.id} value={x.id}>{`List ${x.name}${c.candidates.length > 1 ? ` (${about(x)})` : ''}`}</option>)}
                                                <option value="new">{c.candidates.length ? 'Somebody else: make a new profile' : 'Make a new profile'}</option>
                                            </Select>
                                            {value === 'new' && (
                                                <Select aria-label={`Specialty of ${r.name}`} value={r.specialty[0] ?? ''} onChange={(v) => { if (v) retag(c.row, v as Specialty); }}>
                                                    <option value="">Choose a specialty</option>
                                                    {SPECIALTIES.map((s) => <option key={s} value={s}>{SpecialtyLabels[s]}</option>)}
                                                </Select>
                                            )}
                                        </td>
                                    )}
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        </Card>
    );
}
