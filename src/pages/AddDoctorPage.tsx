import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useSession } from '../hooks/useSession';
import { useNoIndex } from '../hooks/useNoIndex';
import { isAdmin } from '../lib/adminApi';
import { SpecialtyLabels, type Specialty } from '../types/provider';
import {
    CITIES, MAX_SPECIALTIES, REGIONS, SPECIALTIES, emptyDraft, errorText, isDoctoraliaUrl, isEmail, lookupDoctor,
    isShortDoctoraliaUrl, missingFor, openExisting, submitDoctor,
    type DoctorDraft, type LookupHit, type Missing, type RegionKey, type SubmitResult,
} from '../lib/addDoctor';
import { DoctorCheck } from '../components/admin/DoctorCheck';
import '../components/admin/admin.css';
import './addDoctor.css';

const OTHER = '__other__';

type Step =
    | { at: 'find' }
    | { at: 'form' }
    | { at: 'review' }
    | { at: 'duplicate'; providerId: string; name: string }
    | { at: 'check'; requestId: string };

const STEPS: [Step['at'][], string][] = [
    [['find'], '1. Is the doctor listed?'],
    [['form', 'review', 'duplicate'], '2. Create the profile'],
    [['check'], '3. Check and send'],
];

/**
 * medsociety.one/add-doctor, admins only (migration 0068).
 *
 * For a doctor we are reaching out to: find out whether they have a profile,
 * create it if not, check that it is right, and send them the link to it.
 * A non-admin sees the same page as a mistyped address, and every call is
 * refused by the database whatever this component renders.
 */
export function AddDoctorPage() {
    useNoIndex();
    const { user, loading: sessionLoading } = useSession();
    const [allowed, setAllowed] = useState<boolean | null>(null);
    const [step, setStep] = useState<Step>({ at: 'find' });
    const [draft, setDraft] = useState<DoctorDraft>(() => emptyDraft());

    const userId = user?.id ?? null;
    useEffect(() => {
        if (!userId) return;
        let cancelled = false;
        void isAdmin().then((ok) => { if (!cancelled) setAllowed(ok); });
        return () => { cancelled = true; };
    }, [userId]);

    useEffect(() => { window.scrollTo({ top: 0 }); }, [step.at]);

    if (sessionLoading) return <main className="adm-gate" id="main-content"><p>Loading…</p></main>;
    if (!user) return <Navigate to="/login?next=/add-doctor" replace />;
    if (allowed === null) return <main className="adm-gate" id="main-content"><p>Loading…</p></main>;
    if (!allowed) {
        return (
            <main className="adm-gate" id="main-content">
                <h1>Page not found</h1>
                <p>That page doesn’t exist.</p>
                <Link to="/">Back to MedSociety</Link>
            </main>
        );
    }

    const startOver = () => { setDraft(emptyDraft(draft.region)); setStep({ at: 'find' }); };
    const done = (r: SubmitResult) => {
        if (r.status === 'duplicate') setStep({ at: 'duplicate', providerId: r.provider_id, name: r.name });
        else setStep({ at: 'check', requestId: r.request_id });
    };

    return (
        <main className="adm ad" id="main-content">
            <header className="adm-top">
                <div>
                    <h1>Add a doctor</h1>
                    <p>Create or find their profile, check it, send them the link.</p>
                </div>
                <Link className="adm-btn ghost" to="/admin?tab=doctors">All added doctors</Link>
            </header>

            <ol className="ad-steps" aria-label="Steps">
                {STEPS.map(([at, l]) => <li key={l} className={at.includes(step.at) ? 'on' : ''} aria-current={at.includes(step.at) ? 'step' : undefined}>{l}</li>)}
            </ol>

            {step.at === 'find' && <FindStep draft={draft} setDraft={setDraft} onNew={() => setStep({ at: 'form' })} onExisting={done} />}
            {step.at === 'form' && <FormStep draft={draft} setDraft={setDraft} back={() => setStep({ at: 'find' })} next={() => setStep({ at: 'review' })} />}
            {step.at === 'review' && <ReviewStep draft={draft} back={() => setStep({ at: 'form' })} onResult={done} />}
            {step.at === 'duplicate' && <DuplicateStep draft={draft} providerId={step.providerId} name={step.name} back={() => setStep({ at: 'form' })} onResult={done} />}
            {step.at === 'check' && (
                <section>
                    <DoctorCheck key={step.requestId} id={step.requestId} />
                    <div className="ad-acts"><button type="button" className="adm-btn ghost" onClick={startOver}>Add another doctor</button></div>
                </section>
            )}
        </main>
    );
}

type SetDraft = (f: (d: DoctorDraft) => DoctorDraft) => void;

// ── 1. Is the doctor already listed? ───────────────────────────────────────
function FindStep({ draft, setDraft, onNew, onExisting }: { draft: DoctorDraft; setDraft: SetDraft; onNew: () => void; onExisting: (r: SubmitResult) => void }) {
    const [hits, setHits] = useState<LookupHit[] | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const set = (k: 'name' | 'doctoraliaUrl' | 'email', v: string) => { setHits(null); setDraft((d) => ({ ...d, [k]: v })); };

    const search = async (e: React.FormEvent) => {
        e.preventDefault();
        if (draft.name.trim().length < 3 && !isDoctoraliaUrl(draft.doctoraliaUrl)) { setError('Type the doctor’s name, or paste their Doctoralia link.'); return; }
        if (draft.doctoraliaUrl.trim() && !isDoctoraliaUrl(draft.doctoraliaUrl)) { setError(errorText('bad_doctoralia')); return; }
        setBusy(true); setError(null);
        try { setHits(await lookupDoctor(draft)); } catch (err) { setError(errorText((err as Error).message)); } finally { setBusy(false); }
    };
    const pick = async (h: LookupHit) => {
        setBusy(true); setError(null);
        try { onExisting(await openExisting(h.id, draft.email, draft.doctoraliaUrl)); } catch (err) { setError(errorText((err as Error).message)); setBusy(false); }
    };

    return (
        <section className="adm-card ad-card" aria-labelledby="ad-find-h">
            <h2 id="ad-find-h">Does the doctor already have a profile?</h2>
            <p className="ad-hint">Paste what you have. We look for them before creating anything.</p>
            <form onSubmit={search} className="ad-form" noValidate>
                <label>Doctor’s name<input className="adm-input adm-input-lg" value={draft.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Dr. Ana García" autoComplete="off" /></label>
                <label>Doctoralia link<input className="adm-input adm-input-lg" value={draft.doctoraliaUrl} onChange={(e) => set('doctoraliaUrl', e.target.value)} inputMode="url" placeholder="https://www.doctoralia.com.mx/…" autoComplete="off" /></label>
                {isShortDoctoraliaUrl(draft.doctoraliaUrl) && (
                    <p className="ad-hint">This is a short link, which we can’t match with our records, so we search by name. For a link match, open it and paste the full address your browser shows.</p>
                )}
                <label>Doctor’s e-mail<input className="adm-input adm-input-lg" type="email" value={draft.email} onChange={(e) => set('email', e.target.value)} placeholder="doctor@clinic.com" autoComplete="off" /></label>
                <div className="ad-acts"><button className="adm-btn" type="submit" disabled={busy}>{busy ? 'Looking…' : 'Look them up'}</button></div>
            </form>
            {error && <p className="adm-err" role="alert">{error}</p>}

            {hits && (
                <div className="ad-hits" aria-live="polite">
                    {hits.length === 0
                        ? <p className="ad-none">No profile yet.</p>
                        : <p className="ad-hint">{hits.some((h) => h.by_link) ? 'The Doctoralia link matches a profile we already have.' : 'These look close.'} Is one of them the doctor?</p>}
                    {draft.email.trim() && !isEmail(draft.email) && <p className="adm-err">That e-mail looks mistyped.</p>}
                    {hits.map((h) => (
                        <article key={h.id} className="ad-hit">
                            <div>
                                <b>{h.name}</b>
                                <span>{[h.city, h.country, (h.specialty ?? []).map((s) => SpecialtyLabels[s as Specialty] ?? s).join(', ')].filter(Boolean).join(' · ')}</span>
                                {h.by_link && <span className="adm-badge ok">same Doctoralia link</span>}
                                {h.status !== 'live' && <span className="adm-badge warn">{h.status}</span>}
                                {h.claimed && <span className="adm-badge ok">claimed by its owner</span>}
                            </div>
                            <div className="ad-hit-acts">
                                {h.status === 'live' && <a className="adm-btn ghost" href={`/providers/${h.id}`} target="_blank" rel="noopener noreferrer">View</a>}
                                {h.status !== 'hidden' && <button type="button" className="adm-btn" disabled={busy || (!!draft.email.trim() && !isEmail(draft.email))} onClick={() => pick(h)}>This is the doctor</button>}
                            </div>
                        </article>
                    ))}
                    <div className="ad-acts">
                        <button type="button" className={`adm-btn${hits.length ? ' ghost' : ''}`} onClick={onNew}>
                            {hits.length ? 'None of these, create a profile' : 'Create their profile'}
                        </button>
                    </div>
                </div>
            )}
        </section>
    );
}

// ── 2. Create ───────────────────────────────────────────────────────────────
function FormStep({ draft, setDraft, back, next }: { draft: DoctorDraft; setDraft: SetDraft; back: () => void; next: () => void }) {
    const set = <K extends keyof DoctorDraft>(k: K, v: DoctorDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));
    const cities = CITIES[draft.region];
    const [other, setOther] = useState(() => !cities.some((c) => c.city === draft.city));
    const missing = useMemo(() => missingFor(draft), [draft]);
    const [tried, setTried] = useState(false);

    const pickRegion = (r: RegionKey) => { setOther(false); setDraft((d) => ({ ...d, region: r, city: CITIES[r][0].city, country: CITIES[r][0].country })); };
    const pickCity = (v: string) => {
        if (v === OTHER) { setOther(true); set('city', ''); return; }
        const c = cities.find((x) => x.city === v)!;
        setOther(false);
        setDraft((d) => ({ ...d, city: c.city, country: c.country }));
    };
    const toggleSpec = (s: Specialty) => setDraft((d) => ({
        ...d,
        specialty: d.specialty.includes(s) ? d.specialty.filter((x) => x !== s) : d.specialty.length >= MAX_SPECIALTIES ? d.specialty : [...d.specialty, s],
    }));
    const toggleLang = (l: 'es' | 'en') => setDraft((d) => ({ ...d, languages: d.languages.includes(l) ? d.languages.filter((x) => x !== l) : [...d.languages, l] }));

    const go = (e: React.FormEvent) => {
        e.preventDefault();
        setTried(true);
        if (missing.blocking.length === 0) next();
    };

    return (
        <section className="adm-card ad-card" aria-labelledby="ad-form-h">
            <h2 id="ad-form-h">Their profile</h2>
            <p className="ad-hint">Name, specialty, city and e-mail are needed. Add the rest if you have it.</p>
            <form onSubmit={go} className="ad-form" noValidate>
                <label>Full name, as patients should see it *<input className="adm-input adm-input-lg" value={draft.name} onChange={(e) => set('name', e.target.value)} placeholder="Dr. Ana García" /></label>

                <fieldset>
                    <legend>Specialty * <span className="ad-opt">up to {MAX_SPECIALTIES}</span></legend>
                    <div className="ad-chips">
                        {SPECIALTIES.map((s) => (
                            <button key={s} type="button" className={`ad-chip${draft.specialty.includes(s) ? ' on' : ''}`} aria-pressed={draft.specialty.includes(s)} onClick={() => toggleSpec(s)}>{SpecialtyLabels[s]}</button>
                        ))}
                    </div>
                </fieldset>

                <div className="ad-row">
                    <label>Region *
                        <select className="adm-input adm-input-lg" value={draft.region} onChange={(e) => pickRegion(e.target.value as RegionKey)}>
                            {REGIONS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
                        </select>
                    </label>
                    <label>City *
                        <select className="adm-input adm-input-lg" value={other ? OTHER : draft.city} onChange={(e) => pickCity(e.target.value)}>
                            {cities.map((c) => <option key={c.city} value={c.city}>{c.city} ({c.country})</option>)}
                            <option value={OTHER}>Other…</option>
                        </select>
                    </label>
                </div>
                {other && (
                    <div className="ad-row">
                        <label>City name *<input className="adm-input adm-input-lg" value={draft.city} onChange={(e) => set('city', e.target.value)} /></label>
                        <label>Country *
                            <select className="adm-input adm-input-lg" value={draft.country} onChange={(e) => set('country', e.target.value as 'MX' | 'US')}>
                                <option value="MX">Mexico</option><option value="US">United States</option>
                            </select>
                        </label>
                    </div>
                )}

                <div className="ad-row">
                    <label>Doctor’s e-mail *<input className="adm-input adm-input-lg" type="email" value={draft.email} onChange={(e) => set('email', e.target.value)} placeholder="doctor@clinic.com" /></label>
                    <label>Doctoralia link<input className="adm-input adm-input-lg" value={draft.doctoraliaUrl} onChange={(e) => set('doctoraliaUrl', e.target.value)} inputMode="url" placeholder="https://www.doctoralia.com.mx/…" /></label>
                </div>
                <label>Street address <span className="ad-opt">puts the pin on the map</span><input className="adm-input adm-input-lg" value={draft.address} onChange={(e) => set('address', e.target.value)} placeholder="Av. Paseo de los Héroes 10999, Zona Río" /></label>
                <div className="ad-row">
                    <label>Phone or WhatsApp<input className="adm-input adm-input-lg" value={draft.phone} onChange={(e) => set('phone', e.target.value)} inputMode="tel" placeholder="+52 664 123 4567" /></label>
                    <label>Website<input className="adm-input adm-input-lg" value={draft.website} onChange={(e) => set('website', e.target.value)} inputMode="url" placeholder="clinic.com" /></label>
                </div>

                <fieldset>
                    <legend>Languages the doctor speaks with patients</legend>
                    <div className="ad-chips">
                        <button type="button" className={`ad-chip${draft.languages.includes('es') ? ' on' : ''}`} aria-pressed={draft.languages.includes('es')} onClick={() => toggleLang('es')}>Spanish</button>
                        <button type="button" className={`ad-chip${draft.languages.includes('en') ? ' on' : ''}`} aria-pressed={draft.languages.includes('en')} onClick={() => toggleLang('en')}>English</button>
                    </div>
                </fieldset>

                <label>Notes for our team <span className="ad-opt">not shown on the site</span><textarea className="adm-input adm-input-lg" rows={2} value={draft.notes} onChange={(e) => set('notes', e.target.value)} /></label>

                <MissingBox missing={missing} showBlocking={tried} />

                <div className="ad-acts">
                    <button type="button" className="adm-btn ghost" onClick={back}>Back</button>
                    <button type="submit" className="adm-btn">Next</button>
                </div>
            </form>
        </section>
    );
}

function MissingBox({ missing, showBlocking }: { missing: Missing; showBlocking: boolean }) {
    const blocking = showBlocking && missing.blocking.length > 0;
    if (!missing.ask.length && !blocking) return null;
    return (
        <div className="ad-missing" role={blocking ? 'alert' : undefined}>
            {blocking && <p><b>Needed:</b> {missing.blocking.join(', ')}.</p>}
            {missing.ask.length > 0 && <p><b>Worth finding:</b> {missing.ask.join(', ')}.</p>}
        </div>
    );
}

function ReviewStep({ draft, back, onResult }: { draft: DoctorDraft; back: () => void; onResult: (r: SubmitResult) => void }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const missing = missingFor(draft);
    const create = async () => {
        setBusy(true); setError(null);
        try { onResult(await submitDoctor(draft)); } catch (err) { setError(errorText((err as Error).message)); setBusy(false); }
    };
    const row = (label: string, value: string) => (
        <div><dt>{label}</dt><dd>{value.trim() ? value : <span className="adm-missing">not given</span>}</dd></div>
    );
    return (
        <section className="adm-card ad-card" aria-labelledby="ad-review-h">
            <h2 id="ad-review-h">Create this profile?</h2>
            <p className="ad-hint">It goes on the site right away. Nothing is sent to the doctor until you check it and press send.</p>
            <dl className="adm-dl">
                {row('Name', draft.name)}
                {row('Specialty', draft.specialty.map((s) => SpecialtyLabels[s]).join(', '))}
                {row('City', `${draft.city}, ${draft.country === 'US' ? 'United States' : 'Mexico'}`)}
                {row('E-mail', draft.email)}
                {row('Doctoralia', draft.doctoraliaUrl)}
                {row('Address', draft.address)}
                {row('Phone', draft.phone)}
                {row('Website', draft.website)}
                {row('Languages', draft.languages.map((l) => (l === 'es' ? 'Spanish' : 'English')).join(', '))}
            </dl>
            <MissingBox missing={missing} showBlocking />
            {error && <p className="adm-err" role="alert">{error}</p>}
            <div className="ad-acts">
                <button type="button" className="adm-btn ghost" onClick={back} disabled={busy}>Edit</button>
                <button type="button" className="adm-btn" onClick={create} disabled={busy || missing.blocking.length > 0}>{busy ? 'Creating…' : 'Create profile'}</button>
            </div>
        </section>
    );
}

function DuplicateStep({ draft, providerId, name, back, onResult }: {
    draft: DoctorDraft; providerId: string; name: string; back: () => void; onResult: (r: SubmitResult) => void;
}) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const run = async (fn: () => Promise<SubmitResult>) => {
        setBusy(true); setError(null);
        try { onResult(await fn()); } catch (err) { setError(errorText((err as Error).message)); } finally { setBusy(false); }
    };
    return (
        <section className="adm-card ad-card" aria-labelledby="ad-dup-h">
            <h2 id="ad-dup-h">This doctor may already have a profile</h2>
            <p>We have <b>{name}</b> with the same Doctoralia link, or the same name in {draft.city}. <a href={`/providers/${providerId}`} target="_blank" rel="noopener noreferrer">Open it</a> to compare.</p>
            {error && <p className="adm-err" role="alert">{error}</p>}
            <div className="ad-acts">
                <button type="button" className="adm-btn" disabled={busy} onClick={() => run(() => openExisting(providerId, draft.email, draft.doctoraliaUrl))}>Same doctor: use that profile</button>
                <button type="button" className="adm-btn ghost" disabled={busy} onClick={() => run(() => submitDoctor(draft, true))}>Different doctor: create anyway</button>
                <button type="button" className="adm-btn ghost" disabled={busy} onClick={back}>Edit</button>
            </div>
        </section>
    );
}
