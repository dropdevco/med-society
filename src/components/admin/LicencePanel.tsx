import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { fetchLicences, recordLicenceCheck, searchProviders, withdrawLicenceCheck, type LicenceCheck, type LicenceOverview, type LicenceResult, type LicenceToCheck, type ProviderHit } from '../../lib/adminApi';
import { Select } from '../form/Select';
import { Card, Kpi } from './charts';
import { fmt } from './format';
import { SEP_LOOKUP, regionName } from './labels';

/** What PostgREST says when a function is not there yet (migration 0086 unapplied). */
const MISSING_FN = /function .* does not exist|PGRST202|Could not find the function/i;

const REASON: Record<LicenceToCheck['reason'], string> = {
    plan: 'Shows Verified without a stored check',
    renamed: 'Listing renamed since its check',
    claim: 'Cédula ticked on an older claim',
};
const RESULT: Record<LicenceResult, [string, string]> = {
    match: ['Matches', 'ok'],
    mismatch: ['Someone else', 'bad'],
    not_found: ['Not found', 'warn'],
};
/** Who the form is open for. The number and name are only a starting point: SEP decides. */
interface Target { id: string; name: string; number: string; registryName: string }

/**
 * Licence checks: the only thing that sets the Verified badge (ADR 0005,
 * migration 0086). A person looks the doctor up at SEP and records what they saw.
 */
export function LicencePanel() {
    const [data, setData] = useState<LicenceOverview | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [target, setTarget] = useState<Target | null>(null);
    const [saved, setSaved] = useState<string | null>(null);

    const load = useCallback(() => {
        fetchLicences().then((d) => { setData(d); setError(null); }).catch((e: Error) => setError(e.message));
    }, []);
    useEffect(load, [load]);

    if (error && !data) {
        return <p className="adm-empty">{MISSING_FN.test(error) ? 'Licence checks aren’t available yet: apply migration 0086 in supabase/migrations, then refresh.' : `Could not load licence checks: ${error}`}</p>;
    }
    if (!data) return <p className="adm-empty">Loading data…</p>;

    const open = (t: Target) => { setSaved(null); setTarget(t); };
    const done = (message: string) => { setTarget(null); setSaved(message); load(); };

    return (
        <div className="adm-stack">
            <div className="adm-kpis">
                <Kpi label="Verified now" value={fmt(data.verified)} sub="live listings" />
                <Kpi label="To check" value={fmt(data.to_check.length)} tone={data.to_check.length ? 'warn' : undefined} sub="listed below" />
            </div>

            {error && <p className="adm-err" role="alert">{error}</p>}
            {saved && <p className="adm-fb-msg" role="status">{saved}</p>}

            {target && <CheckForm key={target.id} target={target} onCancel={() => setTarget(null)} onDone={done} />}

            <Card title="To check" hint={`${fmt(data.to_check.length)} waiting`}>
                {data.to_check.length === 0 && <p className="adm-empty">Nothing to check.</p>}
                {data.to_check.map((x) => <ToCheck key={x.provider_id} x={x} open={open} />)}
            </Card>

            <FindDoctor open={open} />

            <Card title="Checks made" hint="latest 50">
                {data.recent.length === 0 && <p className="adm-empty">None yet.</p>}
                {data.recent.map((c) => <CheckRow key={c.id} c={c} onDone={done} />)}
            </Card>
        </div>
    );
}

function ToCheck({ x, open }: { x: LicenceToCheck; open: (t: Target) => void }) {
    // The database refuses these too: a clinic has no cédula, and SEP lists Mexican licences only.
    const cannot = x.kind ? 'A clinic has no cédula, so it can’t be Verified. Tell them before the badge goes.' : x.country !== 'MX' ? 'SEP only lists Mexican licences.' : null;
    return (
        <article className="adm-fb">
            <div className="adm-fb-top">
                <span className="adm-badge warn">{REASON[x.reason]}</span>
                <b style={{ color: 'var(--white)', fontSize: 14 }}>{x.name}</b>
                <span>{[x.city, x.tier !== 'basic' ? `${x.tier} plan` : null].filter(Boolean).join(' · ')}</span>
            </div>
            {x.licence_number && <p className="adm-fb-why">Cédula on file: {x.licence_number}{x.legal_name ? `, ${x.legal_name}` : ''}{x.claim_reviewed_at ? ` · claim reviewed ${x.claim_reviewed_at.slice(0, 10)}` : ''}</p>}
            {cannot ? <p className="adm-fb-why">{cannot}</p> : (
                <div className="adm-fb-acts">
                    <button type="button" className="adm-btn" onClick={() => open({ id: x.provider_id, name: x.name, number: x.licence_number ?? '', registryName: '' })}>Record a check</button>
                </div>
            )}
        </article>
    );
}

function CheckForm({ target, onCancel, onDone }: { target: Target; onCancel: () => void; onDone: (message: string) => void }) {
    const [number, setNumber] = useState(target.number);
    const [registryName, setRegistryName] = useState(target.registryName);
    const [result, setResult] = useState<LicenceResult | ''>('');
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // The form opens above the lists, so bring it to whoever clicked further down.
    const form = useRef<HTMLFormElement>(null);
    useEffect(() => { form.current?.parentElement?.scrollIntoView({ block: 'center' }); }, []);

    const save = async (e: FormEvent) => {
        e.preventDefault();
        if (!result) { setError('Choose what SEP shows.'); return; }
        setBusy(true);
        setError(null);
        try {
            const out = await recordLicenceCheck(target.id, number, registryName, result, note);
            onDone(out.verified ? `${target.name} is now Verified. The profile shows it right away; search takes up to 5 minutes.` : `Saved. ${target.name} is not Verified.`);
        } catch (err) {
            setError(friendly((err as Error).message));
            setBusy(false);
        }
    };

    return (
        <Card title={`Licence check: ${target.name}`}>
            <form ref={form} className="adm-claim" onSubmit={(e) => void save(e)} noValidate>
                <p className="adm-fb-why">Look the doctor up at <a href={SEP_LOOKUP} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)', textDecoration: 'underline' }}>SEP’s cédula registry</a>. The number, the name and a medical or dental degree must all belong to this doctor. Your name and today’s date are saved with the check.</p>
                <label className="adm-sel">Cédula number<input className="adm-input" inputMode="numeric" autoComplete="off" value={number} onChange={(e) => setNumber(e.target.value)} /></label>
                <label className="adm-sel">Name exactly as SEP shows it<input className="adm-input" autoComplete="off" value={registryName} onChange={(e) => setRegistryName(e.target.value)} /></label>
                <div className="adm-sel">What SEP shows
                    <Select value={result} onChange={(v) => setResult(v as LicenceResult | '')} aria-label="What SEP shows">
                        <option value="">Choose…</option>
                        <option value="match">This doctor, with a medical or dental degree</option>
                        <option value="mismatch">Someone else, or another profession</option>
                        <option value="not_found">Number not found</option>
                    </Select>
                </div>
                <textarea className="adm-input adm-input-lg" rows={2} aria-label="Note (optional, never shown)" placeholder="Note (optional, never shown)" value={note} onChange={(e) => setNote(e.target.value)} />
                {error && <p className="adm-err" role="alert">{error}</p>}
                <div className="adm-fb-acts">
                    <button type="submit" className="adm-btn" disabled={busy}>{busy ? 'Saving…' : 'Save check'}</button>
                    <button type="button" className="adm-btn ghost" disabled={busy} onClick={onCancel}>Cancel</button>
                </div>
            </form>
        </Card>
    );
}

/** Any Mexican doctor can be checked: the badge is free and needs no claim or plan. */
function FindDoctor({ open }: { open: (t: Target) => void }) {
    const [q, setQ] = useState('');
    const [result, setResult] = useState<{ q: string; hits: ProviderHit[]; error?: string } | null>(null);
    const term = q.trim();

    useEffect(() => {
        if (term.length < 2) return;
        let cancelled = false;
        const timer = window.setTimeout(() => {
            searchProviders(term)
                .then((hits) => { if (!cancelled) setResult({ q: term, hits }); })
                .catch((e: Error) => { if (!cancelled) setResult({ q: term, hits: [], error: e.message }); });
        }, 250);
        return () => { cancelled = true; window.clearTimeout(timer); };
    }, [term]);

    const current = term.length >= 2 && result?.q === term ? result : null;
    const hits = current?.hits.filter((h) => h.country === 'MX') ?? [];
    return (
        <Card title="Check another doctor" hint="free, with or without a claim">
            <input className="adm-input adm-input-lg" aria-label="Doctor’s name" placeholder="Start typing a doctor’s name…" value={q} onChange={(e) => setQ(e.target.value)} />
            {current?.error && <p className="adm-err" role="alert">{current.error}</p>}
            {current && !current.error && hits.length === 0 && <p className="adm-empty">No Mexican listing matches “{term}”.</p>}
            {hits.length > 0 && (
                <ul className="adm-hits">
                    {hits.map((h) => (
                        <li key={h.id}>
                            <button type="button" onClick={() => open({ id: h.id, name: h.name, number: '', registryName: '' })}>
                                <b>{h.name}</b>
                                <span>{[h.city, h.region ? regionName(h.region) : null].filter(Boolean).join(' · ')}</span>
                                <em>{h.verified ? 'verified' : 'not verified'}</em>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </Card>
    );
}

function CheckRow({ c, onDone }: { c: LicenceCheck; onDone: (message: string) => void }) {
    const [asking, setAsking] = useState(false);
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [label, tone] = RESULT[c.result];

    const withdraw = async () => {
        setBusy(true);
        setError(null);
        try {
            const out = await withdrawLicenceCheck(c.id, reason);
            onDone(`Check withdrawn. ${c.name} is ${out.verified ? 'still' : 'not'} Verified.`);
        } catch (e) {
            setError(friendly((e as Error).message));
            setBusy(false);
        }
    };

    return (
        <article className="adm-fb">
            <div className="adm-fb-top">
                <span className={`adm-badge ${c.withdrawn_at ? '' : tone}`}>{c.withdrawn_at ? 'Withdrawn' : label}</span>
                <b style={{ color: 'var(--white)', fontSize: 14 }}>{c.name}</b>
                <span>{c.checked_on} · {c.checked_by_email}</span>
            </div>
            <p className="adm-fb-why">SEP, cédula {c.licence_number}, {c.registry_name}{c.from_claim ? ' · saved from the claim' : ''}{c.note && !c.from_claim ? ` · ${c.note}` : ''}</p>
            {c.withdrawn_at && <p className="adm-fb-why">Withdrawn {c.withdrawn_at.slice(0, 10)}: {c.withdrawn_reason}</p>}
            {!c.withdrawn_at && !asking && (
                <div className="adm-fb-acts"><button type="button" className="adm-btn ghost" onClick={() => setAsking(true)}>Withdraw</button></div>
            )}
            {asking && (
                <>
                    <textarea className="adm-input adm-input-lg" rows={2} aria-label="Why this check is withdrawn" placeholder="Why this check is wrong (10+ characters). The record is kept." value={reason} onChange={(e) => setReason(e.target.value)} />
                    {error && <p className="adm-err" role="alert">{error}</p>}
                    <div className="adm-fb-acts">
                        <button type="button" className="adm-btn" disabled={busy} onClick={() => void withdraw()}>{busy ? 'Saving…' : 'Withdraw check'}</button>
                        <button type="button" className="adm-btn ghost" disabled={busy} onClick={() => setAsking(false)}>Cancel</button>
                    </div>
                </>
            )}
        </article>
    );
}

function friendly(message: string): string {
    if (message.includes('not_a_doctor')) return 'This is a clinic’s listing. Only a doctor’s own listing can be Verified.';
    if (message.includes('not_a_sep_listing')) return 'This listing is not in Mexico, and SEP only lists Mexican licences.';
    if (message.includes('bad_licence_number')) return 'The cédula number must be 6 to 9 digits.';
    if (message.includes('registry_name_required')) return 'Write the name as SEP shows it. If SEP shows nothing, write the doctor’s name you searched for.';
    if (message.includes('reason_required')) return 'Say why, in 10 characters or more.';
    if (message.includes('check_not_found')) return 'This check was already withdrawn. Refresh the list.';
    return message;
}
