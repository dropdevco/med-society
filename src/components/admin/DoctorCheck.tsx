import { useCallback, useEffect, useState } from 'react';
import {
    CITIES, MAX_SPECIALTIES, SPECIALTIES, decideDoctorRequest, errorText, fetchDoctorRequests, isEmail, mailErrorText,
    mailtoLink, markSentByHand, profileMessage, sendDoctorLink, updateDoctorRequest, whatsappShare,
    type DoctorFix, type DoctorRequest,
} from '../../lib/addDoctor';
import { SpecialtyLabels, type Specialty } from '../../types/provider';

// What goes to a doctor always points at the live site, also when an admin works from a local copy.
const SITE = 'https://medsociety.one';
const when = (s: string) => s.slice(0, 16).replace('T', ' ');
const LANGUAGE: Record<string, string> = { es: 'Spanish', en: 'English' };

/**
 * One doctor, in two steps: check that the listing is right (and fix it), then
 * send the doctor the link to it. Used on /add-doctor right after adding, and
 * in /admin → Added doctors.
 */
export function DoctorCheck({ id, onChanged }: { id: string; onChanged?: () => void }) {
    const [r, setR] = useState<DoctorRequest | null>(null);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback(() => fetchDoctorRequests(id)
        .then((d) => { setR(d.items[0] ?? null); setError(d.items[0] ? null : 'Not found.'); })
        .catch((e: Error) => setError(errorText(e.message))), [id]);
    useEffect(() => { void load(); }, [load]);

    const changed = async () => { await load(); onChanged?.(); };

    if (error) return <p className="adm-err" role="alert">{error}</p>;
    if (!r) return <p className="adm-empty">Loading…</p>;
    if (!r.listing || !r.provider_id) return <p className="adm-empty">The listing for {r.doctor_name} no longer exists.</p>;

    return <Loaded r={r} listing={r.listing} providerId={r.provider_id} changed={changed} />;
}

function Loaded({ r, listing, providerId, changed }: { r: DoctorRequest; listing: NonNullable<DoctorRequest['listing']>; providerId: string; changed: () => Promise<void> }) {
    const [checked, setChecked] = useState(false);
    const [editing, setEditing] = useState(false);
    const specialties = (listing.specialty ?? []).map((s) => SpecialtyLabels[s as Specialty] ?? s).join(', ');
    const row = (l: string, v: React.ReactNode) => <div><dt>{l}</dt><dd>{v || <span className="adm-missing">not given</span>}</dd></div>;

    return (
        <div className="adm-claim ad-check">
            <h3 className="ad-step">1. Check the information</h3>
            <div className="adm-fb-acts">
                <a className="adm-btn ghost" href={`/providers/${providerId}`} target="_blank" rel="noopener noreferrer">Open the profile</a>
                {r.doctoralia_url && <a className="adm-btn ghost" href={r.doctoralia_url} target="_blank" rel="noopener noreferrer">Open Doctoralia</a>}
            </div>
            <dl className="adm-dl">
                {row('Name', listing.name)}
                {row('Specialty', specialties)}
                {row('City', [listing.city, listing.country].filter(Boolean).join(', '))}
                {row('Address', listing.address)}
                {row('Phone', listing.phone)}
                {row('E-mail', listing.email)}
                {row('Website', listing.website)}
                {row('Languages', (listing.languages ?? []).map((l) => LANGUAGE[l] ?? l).join(', '))}
                {r.record && row('Our Doctoralia record', [r.record.name, (r.record.specializations ?? []).join(', ')].filter(Boolean).join(' · '))}
                {r.notes && row('Notes', <span style={{ whiteSpace: 'pre-wrap' }}>{r.notes}</span>)}
            </dl>
            {r.record && !r.record.same_listing && <p className="adm-err">This Doctoralia link belongs to a different listing in our records. Make sure this is the right doctor.</p>}
            {r.claimed
                ? <p className="adm-sub">This listing is claimed, so its owner edits it.</p>
                : editing
                    ? <EditForm r={r} listing={listing} done={async () => { setEditing(false); setChecked(false); await changed(); }} cancel={() => setEditing(false)} />
                    : <div className="adm-fb-acts"><button type="button" className="adm-btn ghost" onClick={() => setEditing(true)}>Fix details</button></div>}

            {r.status !== 'hidden' && !editing && (
                <SendStep r={r} listing={listing} providerId={providerId} checked={checked} setChecked={setChecked} changed={changed} />
            )}

            {r.kind === 'new' && !r.claimed && <HideStep r={r} changed={changed} />}
        </div>
    );
}

function SendStep({ r, listing, providerId, checked, setChecked, changed }: {
    r: DoctorRequest; listing: NonNullable<DoctorRequest['listing']>; providerId: string;
    checked: boolean; setChecked: (v: boolean) => void; changed: () => Promise<void>;
}) {
    const [to, setTo] = useState(r.send_to ?? listing.email ?? '');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);
    const live = listing.status === 'live';
    const message = profileMessage(listing.name, `${SITE}/providers/${providerId}`, r.claimed ? null : `${SITE}/claim/${providerId}`, listing.country);
    const text = `${message.subject}\n\n${message.body}`;

    const run = async (fn: () => Promise<unknown>) => {
        setBusy(true); setError(null);
        try { await fn(); await changed(); } catch (e) { setError(errorText((e as Error).message)); } finally { setBusy(false); }
    };

    return (
        <>
            <h3 className="ad-step">2. Send the doctor their link</h3>
            {r.status === 'sent' && r.sent_at && (
                <p className="ad-ok">Sent {r.sent_via === 'manual' ? 'by hand' : 'by e-mail'}{r.sent_to ? ` to ${r.sent_to}` : ''} on {when(r.sent_at)} UTC.</p>
            )}
            {r.status === 'queued' && (
                <p className="adm-err" role="status">
                    {r.mail?.last_error ? mailErrorText(r.mail.last_error) : `Waiting to be sent to ${r.send_to}.`}
                </p>
            )}
            {!live && <p className="adm-err">The profile is “{listing.status}”, so the doctor could not open it yet.</p>}
            <label className="ad-agree">
                <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
                <span>I checked the profile against {r.doctoralia_url ? 'their Doctoralia page' : 'what the doctor gave us'} and the information is right.</span>
            </label>
            <label className="adm-sel">Send to
                <input className="adm-input adm-input-lg" type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="doctor@clinic.com" />
            </label>
            <div className="adm-fb-acts">
                <button type="button" className="adm-btn" disabled={busy || !live || !checked || !isEmail(to)} onClick={() => run(() => sendDoctorLink(r.id, to))}>
                    {busy ? 'Sending…' : r.status === 'to_check' ? 'E-mail the doctor their link' : 'Send again'}
                </button>
            </div>
            <p className="adm-sub">Or send it yourself:</p>
            <div className="adm-fb-acts">
                <a className="adm-btn ghost" href={isEmail(to) ? mailtoLink(to, message) : undefined} aria-disabled={!isEmail(to)}>Open in my e-mail</a>
                <a className="adm-btn ghost" href={whatsappShare(message.body)} target="_blank" rel="noopener noreferrer">WhatsApp</a>
                <button type="button" className="adm-btn ghost" onClick={() => {
                    void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); });
                }}>{copied ? 'Copied' : 'Copy message'}</button>
                <button type="button" className="adm-btn ghost" disabled={busy || !live || !checked} onClick={() => run(() => markSentByHand(r.id, to))}>I sent it myself</button>
            </div>
            {error && <p className="adm-err" role="alert">{error}</p>}
        </>
    );
}

function HideStep({ r, changed }: { r: DoctorRequest; changed: () => Promise<void> }) {
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const act = async (action: 'hide' | 'relive') => {
        setBusy(true); setError(null);
        try { await decideDoctorRequest(r.id, action, note); await changed(); } catch (e) { setError(errorText((e as Error).message)); } finally { setBusy(false); }
    };
    if (r.status === 'hidden') {
        return (
            <div className="adm-decide">
                <p className="adm-sub">Hidden from the site{r.review_note ? `: ${r.review_note}` : ''}.</p>
                <div className="adm-fb-acts"><button type="button" className="adm-btn" disabled={busy} onClick={() => act('relive')}>Put it back live</button></div>
                {error && <p className="adm-err" role="alert">{error}</p>}
            </div>
        );
    }
    return (
        <details className="ad-hide">
            <summary>This profile shouldn’t be up</summary>
            <label className="adm-sel">Why
                <input className="adm-input adm-input-lg" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Wrong person; already listed as …" />
            </label>
            <div className="adm-fb-acts"><button type="button" className="adm-btn ghost" disabled={busy || note.trim().length < 5} onClick={() => act('hide')}>Hide from the site</button></div>
            {error && <p className="adm-err" role="alert">{error}</p>}
        </details>
    );
}

const FIELDS = ['name', 'city', 'address', 'phone', 'email', 'website'] as const;
const FIELD_LABEL: Record<(typeof FIELDS)[number], string> = { name: 'Name', city: 'City', address: 'Address', phone: 'Phone', email: 'E-mail', website: 'Website' };

function EditForm({ r, listing, done, cancel }: { r: DoctorRequest; listing: NonNullable<DoctorRequest['listing']>; done: () => Promise<void>; cancel: () => void }) {
    const before: Record<(typeof FIELDS)[number], string> = {
        name: listing.name, city: listing.city ?? '', address: listing.address ?? '',
        phone: listing.phone ?? '', email: listing.email ?? '', website: listing.website ?? '',
    };
    const [f, setF] = useState(before);
    const [spec, setSpec] = useState<string[]>(listing.specialty ?? []);
    const [langs, setLangs] = useState<string[]>(listing.languages ?? []);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const known = Object.values(CITIES).flat().map((c) => c.city);

    const save = async () => {
        const fix: DoctorFix = {};
        for (const k of FIELDS) if (f[k].trim() !== before[k].trim()) fix[k] = f[k];
        if (spec.join(',') !== (listing.specialty ?? []).join(',')) fix.specialty = spec;
        if (langs.join(',') !== (listing.languages ?? []).join(',')) fix.languages = langs;
        if (Object.keys(fix).length === 0) { cancel(); return; }
        setBusy(true); setError(null);
        try { await updateDoctorRequest(r.id, fix); await done(); } catch (e) { setError(errorText((e as Error).message)); setBusy(false); }
    };
    const flip = (list: string[], v: string, max: number) => list.includes(v) ? list.filter((x) => x !== v) : list.length >= max ? list : [...list, v];
    const chip = (on: boolean, label: string, click: () => void) => (
        <button key={label} type="button" className={`ad-chip${on ? ' on' : ''}`} aria-pressed={on} onClick={click}>{label}</button>
    );

    return (
        <div className="ad-edit">
            {FIELDS.map((k) => (
                <label key={k} className="adm-sel">{FIELD_LABEL[k]}
                    <input className="adm-input adm-input-lg" list={k === 'city' ? 'ad-cities' : undefined} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
                </label>
            ))}
            <datalist id="ad-cities">{known.map((c) => <option key={c} value={c} />)}</datalist>
            <div className="ad-chips" role="group" aria-label="Specialty">
                {SPECIALTIES.map((s) => chip(spec.includes(s), SpecialtyLabels[s], () => setSpec((x) => flip(x, s, MAX_SPECIALTIES))))}
            </div>
            <div className="ad-chips" role="group" aria-label="Languages">
                {([['es', 'Spanish'], ['en', 'English']] as const).map(([k, l]) => chip(langs.includes(k), l, () => setLangs((x) => flip(x, k, 2))))}
            </div>
            <p className="adm-sub" style={{ margin: 0 }}>Changing the city or address does not move the map pin.</p>
            {error && <p className="adm-err" role="alert">{error}</p>}
            <div className="adm-fb-acts">
                <button type="button" className="adm-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save to the profile'}</button>
                <button type="button" className="adm-btn ghost" disabled={busy} onClick={cancel}>Cancel</button>
            </div>
        </div>
    );
}
