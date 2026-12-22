import { useCallback, useEffect, useMemo, useState } from 'react';
import {
    auditAutoClaim, claimDocumentUrl, keepClaimDocuments, decideClaim, fetchClaimAuto, fetchClaimAutoSummary, fetchClaimContactCheck, fetchClaimDetail, fetchClaimEmails, fetchClaimQueue, undoAutoClaim, undoClaim,
    type ClaimAutoDecision, type ClaimAutoSummary, type ClaimChecks, type ClaimContactCheck, type ClaimEmail, type ClaimDetail, type ClaimQueue, type ClaimQueueItem, type ClaimStatus,
} from '../../lib/adminApi';
import { isHeic, prepareClaimFile } from '../../lib/claimImage';
import { confirmDialog } from '../form/confirm';
import { Card, Kpi } from './charts';
import { fmt } from './format';
import { SEP_LOOKUP, pretty, regionName } from './labels';

type Filter = 'review' | 'audit' | 'waiting' | 'incomplete' | 'decided' | 'all';
const FILTERS: [Filter, string, (s: ClaimStatus) => boolean][] = [
    ['review', 'To review', (s) => s === 'pending'],
    // Approved by the rules (ADR 0024) and not yet looked at by a person.
    ['audit', 'Auto-approved, to audit', (s) => s === 'approved'],
    ['waiting', 'Waiting on claimant', (s) => s === 'needs_info'],
    ['incomplete', 'Started, not submitted', (s) => s === 'incomplete'],
    ['decided', 'Decided', (s) => s === 'approved' || s === 'rejected'],
    ['all', 'Everything', () => true],
];

const CEDULA_LABEL: Record<string, [string, string]> = {
    matches_listing_doctor: ['Cédula matches this listing’s doctor in our registry', 'ok'],
    belongs_to_other_doctor: ['Cédula belongs to a DIFFERENT doctor in our registry', 'bad'],
    differs_from_file: ['Cédula differs from the one on file for this doctor', 'bad'],
    not_in_registry: ['Cédula not in our registry (check SEP)', 'warn'],
    not_given: ['No cédula given', ''],
};

// Public registries the reviewer checks by hand. A cédula number alone proves
// nothing about who is claiming (SEP is public): the ID photo and the call to
// the listing's own phone are what tie the person to it.
const STATE_BOARDS: Record<string, string> = {
    TX: 'https://profile.tmb.state.tx.us/',
    CA: 'https://search.dca.ca.gov/',
    NM: 'https://nmmb.state.nm.us/',
    AZ: 'https://azbomprod.azmd.gov/glsuiteweb/clients/azbom/public/webverificationsearch.aspx',
};

/**
 * Listing claims (migration 0047). Nothing is granted until someone here
 * approves it, and approval needs three things the database insists on: the
 * ID matches the legal name, the credential was checked at its registry, and
 * the clinic was reached through a channel already on the listing.
 */
export function ClaimsPanel({ onChanged }: { onChanged?: () => void }) {
    const [data, setData] = useState<ClaimQueue | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [filter, setFilter] = useState<Filter>('review');
    const [open, setOpen] = useState<string | null>(null);
    // null until loaded, or when migration 0081 is not applied.
    const [auto, setAuto] = useState<ClaimAutoSummary | null>(null);

    const load = useCallback(() => {
        fetchClaimQueue().then((q) => { setData(q); setError(null); }).catch((e: Error) => setError(e.message));
        fetchClaimAutoSummary().then(setAuto).catch(() => setAuto(null));
    }, []);
    useEffect(load, [load]);

    const toAudit = useMemo(() => new Set((auto?.auto_applied ?? []).filter((a) => !a.audited && !a.undone).map((a) => a.claim_id)), [auto]);
    const autoIds = useMemo(() => new Set((auto?.auto_applied ?? []).filter((a) => !a.undone).map((a) => a.claim_id)), [auto]);

    const items = useMemo(() => {
        const test = FILTERS.find(([k]) => k === filter)![2];
        return data ? data.items.filter((i) => test(i.status) && (filter !== 'audit' || toAudit.has(i.id))) : [];
    }, [data, filter, toAudit]);

    if (error) {
        return <p className="adm-err" role="alert">Could not load claims: {error}. If this is the first time, apply supabase/migrations/0047_claim_verification.sql.</p>;
    }
    if (!data) return <p className="adm-empty">Loading claims…</p>;

    return (
        <div className="adm-stack">
            {auto && auto.email_failures > 0 && (
                <p className="adm-err" role="alert">
                    {fmt(auto.email_failures)} claim e-mail(s) failed to send{auto.email_parked ? ` (${fmt(auto.email_parked)} gave up after 5 tries)` : ''}.
                    {auto.email_last_error ? ` Latest error: ${auto.email_last_error}` : ''} Claimants and the team are not being told; check GHL_PIT_MEDSOCIETY and CLAIM_NOTIFY_TO in Vercel.
                </p>
            )}
            <div className="adm-kpis">
                <Kpi label="To review" value={fmt(data.counts.pending)} tone={data.counts.pending ? 'warn' : 'good'} sub="submitted with documents" />
                {auto && (auto.auto_applied.length > 0 || auto.shadow_would_approve + auto.shadow_held > 0) && (
                    <Kpi label="Auto-approved, to audit" value={fmt(toAudit.size)} tone={toAudit.size ? 'warn' : 'good'}
                        sub={auto.auto_applied.length ? `${fmt(auto.auto_applied.length)} auto-approved in all` : `shadow: ${fmt(auto.shadow_would_approve)} would pass, ${fmt(auto.shadow_held)} held`} />
                )}
                <Kpi label="Waiting on claimant" value={fmt(data.counts.needs_info)} sub="we asked for more" />
                <Kpi label="Started, not submitted" value={fmt(data.counts.incomplete)} sub="from the survey" />
                <Kpi label="Decided, 30 days" value={`${fmt(data.counts.approved_30d)} / ${fmt(data.counts.rejected_30d)}`} sub="approved / rejected" />
            </div>

            <Card title="Claims" hint={`${items.length} shown`}>
                <div className="adm-tools" role="group" aria-label="Filter claims">
                    {FILTERS.map(([k, l]) => (
                        <button key={k} type="button" className={`adm-btn${filter === k ? '' : ' ghost'}`} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>
                    ))}
                </div>
                {items.length === 0 && <p className="adm-empty">Nothing here.</p>}
                {items.map((c) => (
                    <ClaimRow
                        key={c.id} c={c} open={open === c.id} auto={autoIds.has(c.id)}
                        toggle={() => setOpen(open === c.id ? null : c.id)}
                        onDecided={() => { setOpen(null); load(); onChanged?.(); }}
                    />
                ))}
            </Card>
        </div>
    );
}

function ClaimRow({ c, open, auto, toggle, onDecided }: { c: ClaimQueueItem; open: boolean; auto: boolean; toggle: () => void; onDecided: () => void }) {
    const ced = c.cedula_check ? CEDULA_LABEL[c.cedula_check] : null;
    return (
        <article className="adm-fb">
            <div className="adm-fb-top">
                <span className={`adm-badge ${c.status === 'pending' ? 'warn' : c.status === 'approved' ? 'ok' : c.status === 'rejected' ? 'bad' : ''}`}>{pretty(c.status)}</span>
                {auto && <span className="adm-badge warn">Auto-approved</span>}
                <b style={{ color: 'var(--white)', fontSize: 14 }}>{c.provider_name}</b>
                <span>{[c.city, c.region ? regionName(c.region) : null, c.country].filter(Boolean).join(' · ')}</span>
            </div>
            <div className="adm-fb-top">
                <span>{c.legal_name ?? '(no name yet)'} · {c.account_email ?? 'unknown account'} · {c.claimant_role ? pretty(c.claimant_role) : 'role not given'}</span>
                <span>{c.documents} document(s)</span>
                <span>{c.submitted_at ? `submitted ${c.submitted_at.slice(0, 16).replace('T', ' ')}` : `started ${c.created_at.slice(0, 10)}`}</span>
            </div>
            {(c.flags.length > 0 || (ced && ced[1])) && (
                <div className="adm-fb-top">
                    {ced && ced[1] && <span className={`adm-badge ${ced[1]}`}>{ced[0]}</span>}
                    {c.flags.filter((f) => !f.startsWith('Cédula')).map((f) => <span key={f} className="adm-badge bad">{f}</span>)}
                </div>
            )}
            <div className="adm-fb-acts">
                <button type="button" className={`adm-btn${open ? ' ghost' : ''}`} onClick={toggle}>{open ? 'Close' : c.status === 'pending' ? 'Review' : 'Open'}</button>
            </div>
            {open && <ClaimReview id={c.id} onDecided={onDecided} />}
        </article>
    );
}

function ClaimReview({ id, onDecided }: { id: string; onDecided: () => void }) {
    const [d, setD] = useState<ClaimDetail | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [checks, setChecks] = useState<ClaimChecks>({ id_matches_name: false, credential_verified: false, contact_confirmed: false });
    const [message, setMessage] = useState('');
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [emails, setEmails] = useState<ClaimEmail[] | null>(null);
    const [auto, setAuto] = useState<ClaimAutoDecision[] | null>(null);
    const [contact, setContact] = useState<ClaimContactCheck | null>(null);

    useEffect(() => {
        fetchClaimEmails(id).then(setEmails).catch(() => setEmails(null));
        fetchClaimAuto(id).then(setAuto).catch(() => setAuto(null));
        fetchClaimContactCheck(id).then((x) => {
            setContact(x);
            // A contact check ticked before this arrived must not stay set, hidden, for a listing whose contacts can't confirm.
            if (x && !x.contact_trusted) setChecks((ch) => ({ ...ch, contact_confirmed: false }));
        }).catch((e: Error) => setError(`Could not load the contact check: ${e.message}. Reload before deciding.`));
        fetchClaimDetail(id).then((x) => { setD(x); setNote(x.claim.reviewer_note ?? ''); }).catch((e: Error) => setError(e.message));
    }, [id]);

    if (error && !d) return <p className="adm-err" role="alert">{error}</p>;
    if (!d) return <p className="adm-empty">Loading…</p>;

    const { claim: c, listing: l } = d;
    const s = c.signals;
    const open = c.status === 'pending' || c.status === 'needs_info';
    const credentialLabel = c.claimant_role === 'doctor'
        ? (l.country === 'US' ? 'NPI and state licence checked at NPPES and the state board' : 'Cédula checked at SEP: same name, a medical degree, matches the document')
        : c.claimant_role === 'owner' ? 'Business document is genuine and in the clinic’s name' : 'Authorisation letter confirmed with the doctor or owner';

    const decide = async (decision: 'approve' | 'reject' | 'needs_info') => {
        setBusy(true);
        setError(null);
        try {
            await decideClaim(id, decision, message, note, checks);
            onDecided();
        } catch (e) {
            const msg = (e as Error).message;
            // The database knows the listing's contacts can't confirm: show the video-call check even if the screen didn't.
            if (msg.includes('contact_untrusted')) {
                setChecks((ch) => ({ ...ch, contact_confirmed: false }));
                void fetchClaimContactCheck(id).then((x) => { if (x) setContact(x); }).catch(() => undefined);
            }
            setError(friendly(msg));
        } finally {
            setBusy(false);
        }
    };

    const openDoc = async (path: string) => {
        try {
            const url = await claimDocumentUrl(path);
            if (!isHeic({ name: path, type: '' })) { window.open(url, '_blank', 'noopener'); return; }
            // An iPhone photo (HEIC): Chrome on Windows would only download it. Show a JPEG of it
            // instead, made in this browser; the file in storage is not changed.
            const blob = await (await fetch(url)).blob();
            try {
                const jpeg = await prepareClaimFile(new File([blob], path.split('/').pop() ?? 'photo.heic', { type: 'image/heic' }));
                window.open(URL.createObjectURL(jpeg), '_blank', 'noopener');
            } catch {
                setError('This is an iPhone photo (HEIC) and this browser cannot show it. Open the claim on a Mac or iPhone, or use Ask for more to request a JPEG or PDF.');
            }
        } catch (e) { setError((e as Error).message); }
    };

    return (
        <div className="adm-claim">
            <div className="adm-grid2">
                <section>
                    <h3>Listing on file</h3>
                    <dl className="adm-dl">
                        <div><dt>Name</dt><dd>{l.name}</dd></div>
                        <div><dt>Address</dt><dd>{l.address ?? '–'}</dd></div>
                        <div><dt>Phone</dt><dd>{l.phone ? <a href={`tel:${l.phone}`}>{l.phone}</a> : <span className="adm-missing">none: confirm another way</span>}</dd></div>
                        <div><dt>Email</dt><dd>{l.email ? <a href={`mailto:${l.email}`}>{l.email}</a> : '–'}</dd></div>
                        <div><dt>Website</dt><dd>{l.website ? (webLink(l.website) ? <a href={webLink(l.website)!} target="_blank" rel="noreferrer">{l.website}</a> : l.website) : '–'}</dd></div>
                        <div><dt>Source</dt><dd>{l.source ?? '–'}</dd></div>
                        <div><dt>Registry doctor</dt><dd>{s.registry_doctor ?? '–'}{s.cedulas_on_file?.length ? ` (cédula ${s.cedulas_on_file.join(', ')})` : ''}</dd></div>
                        <div><dt>Owners now</dt><dd>{d.owners.length ? d.owners.map((o) => `${o.email ?? '?'} (${o.role})`).join('; ') : 'none'}</dd></div>
                    </dl>
                </section>
                <section>
                    <h3>Claimant</h3>
                    <dl className="adm-dl">
                        <div><dt>Legal name</dt><dd>{c.legal_name ?? '–'}</dd></div>
                        <div><dt>Role</dt><dd>{c.claimant_role ? pretty(c.claimant_role) : '–'}</dd></div>
                        <div><dt>Phone</dt><dd>{c.phone ? <a href={`tel:${c.phone}`}>{c.phone}</a> : '–'}</dd></div>
                        <div><dt>Account</dt><dd>{s.account_email ?? '–'} · {s.account_age_days} day(s) old{s.email_confirmed ? '' : ' · NOT confirmed'}</dd></div>
                        {c.cedula && <div><dt>Cédula</dt><dd>{c.cedula} · <a href={SEP_LOOKUP} target="_blank" rel="noreferrer">check at SEP</a></dd></div>}
                        {c.npi && <div><dt>NPI</dt><dd>{c.npi} · <a href={`https://npiregistry.cms.hhs.gov/provider-view/${c.npi}`} target="_blank" rel="noreferrer">check at NPPES</a>{s.npi_valid === false ? ' · checksum FAILS' : ''}</dd></div>}
                        {c.license_number && <div><dt>Licence</dt><dd>{c.license_number} ({c.license_state}){c.license_state && STATE_BOARDS[c.license_state] ? <> · <a href={STATE_BOARDS[c.license_state]} target="_blank" rel="noreferrer">state board</a></> : ''}</dd></div>}
                        {c.rfc && <div><dt>RFC</dt><dd>{c.rfc}</dd></div>}
                    </dl>
                </section>
            </div>

            <section>
                <h3>Signals</h3>
                <div className="adm-chips">
                    <Chip ok={s.email_matches_listing} label="Account email = listing email" />
                    <Chip ok={s.email_domain_matches_website} label="Email domain = clinic website" />
                    <Chip ok={s.phone_matches_listing} label="Phone given = listing phone" />
                    {s.cedula_check !== 'not_given' && <Chip ok={s.cedula_check === 'matches_listing_doctor'} label={CEDULA_LABEL[s.cedula_check]?.[0] ?? s.cedula_check} />}
                    {s.name_similarity != null && <Chip ok={s.name_similarity >= 0.5} label={`Name similarity ${Math.round(s.name_similarity * 100)}%`} />}
                </div>
                {s.flags.length > 0 && <ul className="adm-attn" style={{ marginTop: 10, color: 'var(--red)' }}>{s.flags.map((f) => <li key={f}>{f}</li>)}</ul>}
                <p className="adm-fb-why" style={{ marginTop: 8 }}>Signals are hints, not proof: an account email that matches the listing is strong; a matching cédula only shows the claimant can read a public registry.</p>
            </section>

            <section>
                <h3>Documents</h3>
                {d.documents.length === 0 && (
                    <p className="adm-missing">{c.documents_deleted_at ? `Deleted ${c.documents_deleted_at.slice(0, 10)}: retention period ended.` : 'No documents.'}</p>
                )}
                <div className="adm-fb-acts">
                    {d.documents.map((doc) => (
                        <button key={doc.id} type="button" className="adm-btn ghost" onClick={() => void openDoc(doc.path)}>
                            Open {pretty(doc.kind)} ({doc.created_at.slice(0, 10)})
                        </button>
                    ))}
                </div>
                {d.documents.length > 0 && (
                    <KeepDocuments id={id} until={c.documents_keep_until ?? null}
                        onChanged={(until) => setD({ ...d, claim: { ...c, documents_keep_until: until } })} />
                )}
            </section>

            {c.evidence && <section><h3>Claimant’s note and survey answers</h3><p className="adm-fb-msg">{c.evidence}</p></section>}

            {(d.rival_claims.length > 0 || d.other_claims.length > 0) && (
                <section>
                    <h3>Other claims</h3>
                    {d.rival_claims.map((r) => <p key={r.id} className="adm-fb-why">On this listing: {r.legal_name ?? '?'} ({r.email ?? '?'}) · {pretty(r.status)}</p>)}
                    {d.other_claims.map((o) => <p key={o.id} className="adm-fb-why">By this account: {o.provider_name} · {pretty(o.status)} · {o.created_at.slice(0, 10)}</p>)}
                </section>
            )}

            {auto && auto.length > 0 && <AutoSection id={id} decisions={auto} status={c.status} onChanged={onDecided} />}
            {c.status === 'approved' && c.reviewer_checks?.auto !== true && c.reviewed_at && <PersonUndoSection id={id} reviewedAt={c.reviewed_at} onChanged={onDecided} />}

            <section>
                <h3>History</h3>
                {c.history.map((h, i) => (
                    <p key={i} className="adm-fb-why">{h.at.slice(0, 16).replace('T', ' ')} · {h.by} · {pretty(h.event)} → {pretty(h.status)}{h.note ? ` · “${h.note}”` : ''}</p>
                ))}
            </section>

            <section>
                <h3>E-mails</h3>
                {emails === null && <p className="adm-missing">Not available (migration 0048 not applied?).</p>}
                {emails?.length === 0 && <p className="adm-missing">None queued yet.</p>}
                {emails?.map((m, i) => (
                    <p key={i} className="adm-fb-why">
                        {pretty(m.kind)} · queued {m.created_at.slice(0, 16).replace('T', ' ')} · {m.sent_at ? `sent ${m.sent_at.slice(0, 16).replace('T', ' ')}` : <span style={{ color: 'var(--red)' }}>not sent{m.attempts ? ` after ${m.attempts} attempt(s)` : ''}{m.last_error ? `: ${m.last_error}` : ''}</span>}
                    </p>
                ))}
            </section>

            {open ? (
                <section className="adm-decide">
                    <h3>Decision</h3>
                    <label><input type="checkbox" checked={checks.id_matches_name} onChange={(e) => setChecks({ ...checks, id_matches_name: e.target.checked })} /> The photo ID is genuine and shows the legal name above</label>
                    {c.cedula && l.country === 'MX' && c.claimant_role === 'doctor' && <p className="adm-fb-why">Approving saves the cédula check under your name and shows <b>Verified</b> on this doctor’s listing. Tick it only if you looked it up at SEP yourself.</p>}
                    <label><input type="checkbox" checked={checks.credential_verified} onChange={(e) => setChecks({ ...checks, credential_verified: e.target.checked })} /> {credentialLabel}</label>
                    {contact && !contact.contact_trusted ? (
                        <>
                            <p className="adm-attn" style={{ color: 'var(--red)' }}>
                                Don’t confirm through this listing’s phone or email: {contact.doubts.map((x) => DOUBT_LABEL[x] ?? x).join('; ')}.
                                Someone involved in this claim could answer them. Confirm on a video call instead.
                            </p>
                            <label><input type="checkbox" checked={checks.video_call_verified ?? false} onChange={(e) => setChecks({ ...checks, video_call_verified: e.target.checked, contact_confirmed: false })} /> I confirmed this person on a <b>video call</b>, holding the ID and credential above to the camera (say when and how in the internal note)</label>
                        </>
                    ) : (
                        <label><input type="checkbox" checked={checks.contact_confirmed} onChange={(e) => setChecks({ ...checks, contact_confirmed: e.target.checked })} /> I reached the clinic through the phone or email <b>already on the listing</b> (not the claimant’s), and they confirmed this person</label>
                    )}
                    {/* 0093 needs this agreement whenever someone is on the team; 0085's contact check also says so. */}
                    {(contact?.has_team || d.owners.length > 0) && (
                        <label><input type="checkbox" checked={checks.existing_owner_consent ?? false} onChange={(e) => setChecks({ ...checks, existing_owner_consent: e.target.checked })} /> This listing already has people on it (owners above), and <b>one of them agreed</b> to this person joining (say who and how in the internal note)</label>
                    )}
                    <textarea className="adm-input adm-input-lg" rows={2} placeholder="Message to the claimant (required to reject or ask for more; shown to them)" value={message} onChange={(e) => setMessage(e.target.value)} />
                    <textarea className="adm-input adm-input-lg" rows={2} placeholder="Internal note (never shown). 20+ characters, required to approve without the contact check, after a video call, or with an existing owner’s agreement: say what you did." value={note} onChange={(e) => setNote(e.target.value)} />
                    {error && <p className="adm-err" role="alert">{error}</p>}
                    <div className="adm-fb-acts">
                        <button type="button" className="adm-btn" disabled={busy || c.status !== 'pending'} onClick={() => void decide('approve')}>Approve</button>
                        <button type="button" className="adm-btn ghost" disabled={busy} onClick={() => void decide('needs_info')}>Ask for more</button>
                        <button type="button" className="adm-btn ghost" disabled={busy} onClick={() => void decide('reject')}>Reject</button>
                    </div>
                </section>
            ) : (
                <p className="adm-fb-why">Decided {c.reviewed_at?.slice(0, 16).replace('T', ' ')}{c.review_note ? ` · told claimant: “${c.review_note}”` : ''}{c.reviewer_note ? ` · note: ${c.reviewer_note}` : ''}</p>
            )}
        </div>
    );
}

/**
 * Documents are deleted 90 days after a claim stops needing them (0081
 * section 6). An admin can keep them a year as evidence, say on suspected fraud.
 */
function KeepDocuments({ id, until, onChanged }: { id: string; until: string | null; onChanged: (until: string | null) => void }) {
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const kept = !!until && until > new Date().toISOString();
    const set = async (keep: boolean) => {
        if (keep && reason.trim().length < 10) { setError('Write why (10+ characters). It goes in the history.'); return; }
        setBusy(true); setError(null);
        try { onChanged((await keepClaimDocuments(id, keep, keep ? reason.trim() : undefined)).documents_keep_until); setReason(''); }
        catch (e) { setError(friendly((e as Error).message)); }
        finally { setBusy(false); }
    };
    return (
        <div style={{ marginTop: 8 }}>
            <p className="adm-fb-why">
                {kept
                    ? `Kept as evidence until ${until!.slice(0, 10)}.`
                    : 'Deleted automatically 90 days after the decision (or after the claimant goes quiet). Keep them a year if this claim may be fraud.'}
            </p>
            <div className="adm-fb-acts">
                {kept ? (
                    <button type="button" className="adm-btn ghost" disabled={busy} onClick={() => void set(false)}>Stop keeping</button>
                ) : (
                    <>
                        <input className="adm-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why keep them (10+ characters)" aria-label="Why keep the documents" maxLength={1000} />
                        <button type="button" className="adm-btn ghost" disabled={busy} onClick={() => void set(true)}>Keep a year</button>
                    </>
                )}
            </div>
            {error && <p className="adm-err" role="alert">{error}</p>}
        </div>
    );
}

const RULE_LABEL: Record<string, string> = {
    pending: 'Pending, listing live', doctor: 'Claimant is the doctor', mexico: 'Mexican listing',
    registry: 'Listing linked to one registry doctor', cedula: 'Cédula on file for that doctor, no one else',
    name: 'Legal name contains the registry name', channel: 'Sign-in e-mail is the listing’s channel',
    documents: 'Photo ID and cédula uploaded', clean: 'No owner, rival or earlier rejection',
    confirmed: 'Sign-in e-mail confirmed', idcheck: 'AI read the ID and cédula: name and number match',
};

const PROOF_LABEL: Record<string, string> = {
    channel: 'the listing’s own e-mail or website',
    documents: 'the photo ID and cédula document (read by AI, not yet by a person)',
    'channel+documents': 'the listing’s own e-mail, and the photo ID and cédula document (read by AI)',
};

/**
 * What the auto-approval rules decided (ADR 0024), on what evidence, and the
 * two things an admin does with an approval: mark it audited after looking at
 * the ID, or undo it (the claim goes back to To review, ownership removed).
 */
function AutoSection({ id, decisions, status, onChanged }: { id: string; decisions: ClaimAutoDecision[]; status: ClaimStatus; onChanged: () => void }) {
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const live = decisions.find((d) => d.applied && !d.undone_at);
    const run = async (f: () => Promise<unknown>) => {
        setBusy(true); setError(null);
        try { await f(); onChanged(); } catch (e) { setError(friendly((e as Error).message)); } finally { setBusy(false); }
    };
    const undo = async () => {
        if (reason.trim().length < 10) { setError('Write why (10+ characters). It goes in the internal note.'); return; }
        if (!(await confirmDialog('Undo this auto-approval? The claimant loses access to the listing now and the claim goes back to To review. Edits they already made stay.', { confirm: 'Undo approval', danger: true }))) return;
        await run(() => undoAutoClaim(id, reason.trim()));
    };
    return (
        <section>
            <h3>Auto-approval rules</h3>
            {decisions.map((d) => (
                <div key={d.id} className="adm-fb-why">
                    <p className="adm-fb-why">
                        {d.decided_at.slice(0, 16).replace('T', ' ')} · {d.rule_version} · {d.mode === 'shadow' ? 'shadow (nothing applied)' : 'live'} ·{' '}
                        <b>{d.decision === 'approve' ? (d.applied ? 'approved' : `would approve, not applied: ${d.not_applied_reason ?? '-'}`) : 'held for a person'}</b>
                        {d.audited_at ? ` · audited ${d.audited_at.slice(0, 10)}` : ''}
                        {d.undone_at ? ` · undone ${d.undone_at.slice(0, 10)}: “${d.undo_reason ?? ''}”` : ''}
                    </p>
                    <div className="adm-fb-top">
                        {d.passed.map((r) => <Chip key={r} ok label={RULE_LABEL[r] ?? r} />)}
                        {d.reasons.map((r) => <span key={r} className="adm-badge bad">{r}</span>)}
                    </div>
                    {d.evidence.proof && <p className="adm-fb-why">Approved on: {PROOF_LABEL[d.evidence.proof] ?? d.evidence.proof}</p>}
                    {d.evidence.channel && (
                        <p className="adm-fb-why">
                            Channel: {d.evidence.channel === 'listing_email' ? 'sign-in e-mail is the listing’s e-mail' : `sign-in e-mail on @${d.evidence.emailDomain ?? '?'}, the website ${d.evidence.websiteHost ?? '?'}`}
                            {' '}· name words {d.evidence.nameTokensMatched ?? 0}/{d.evidence.nameTokensNeeded ?? 0}
                        </p>
                    )}
                </div>
            ))}
            {live && status === 'approved' && (
                <div className="adm-decide">
                    <p className="adm-fb-why">No person has checked the photo ID on this claim. Open the documents above, then mark it audited, or undo it. Undoing also removes everyone this owner added, their open invitations and any clinic links made since.</p>
                    <textarea className="adm-input adm-input-lg" rows={2} placeholder="Why you are undoing it (internal, required to undo)" value={reason} onChange={(e) => setReason(e.target.value)} />
                    {error && <p className="adm-err" role="alert">{error}</p>}
                    <div className="adm-fb-acts">
                        <button type="button" className="adm-btn" disabled={busy || !!live.audited_at} onClick={() => void run(() => auditAutoClaim(id))}>{live.audited_at ? 'Audited' : 'Mark audited'}</button>
                        <button type="button" className="adm-btn ghost" disabled={busy} onClick={() => void undo()}>Undo approval</button>
                    </div>
                </div>
            )}
        </section>
    );
}

/**
 * Undo an approval a reviewer made by hand (migration 0092). Auto-approvals have
 * their own undo in AutoSection, which also marks the rules' decision undone.
 */
function PersonUndoSection({ id, reviewedAt, onChanged }: { id: string; reviewedAt: string; onChanged: () => void }) {
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const undo = async () => {
        if (reason.trim().length < 10) { setError('Write why (10+ characters). It goes in the internal note.'); return; }
        if (!(await confirmDialog('Undo this approval? The claimant loses access to the listing now, and so does everyone they added since. The claim goes back to To review. Edits they already made stay.', { confirm: 'Undo approval', danger: true }))) return;
        setBusy(true); setError(null);
        try { await undoClaim(id, reason.trim()); onChanged(); } catch (e) { setError(friendly((e as Error).message)); } finally { setBusy(false); }
    };
    return (
        <section className="adm-decide">
            <h3>Undo this approval</h3>
            <p className="adm-fb-why">Approved by a reviewer on {reviewedAt.slice(0, 16).replace('T', ' ')}. Undoing also removes everyone this owner added, their open invitations and any clinic links made since. The team is e-mailed; the claimant is not.</p>
            <textarea className="adm-input adm-input-lg" rows={2} placeholder="Why you are undoing it (internal, required)" value={reason} onChange={(e) => setReason(e.target.value)} />
            {error && <p className="adm-err" role="alert">{error}</p>}
            <div className="adm-fb-acts">
                <button type="button" className="adm-btn ghost" disabled={busy} onClick={() => void undo()}>{busy ? 'Undoing…' : 'Undo approval'}</button>
            </div>
        </section>
    );
}

/** A listing's website as a link only when it is http(s): the listing's team types it, so never a javascript: or data: address. */
function webLink(value: string): string | null {
    try {
        const url = new URL(value);
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
    } catch {
        return null;
    }
}

function Chip({ ok, label }: { ok: boolean; label: string }) {
    return <span className={`adm-chip ${ok ? 'yes' : 'no'}`}>{ok ? '✓' : '✗'} {label}</span>;
}

/** Why check 3 can't use the listing's own contacts (admin_claim_contact_check, 0085). */
const DOUBT_LABEL: Record<string, string> = {
    set_by_a_person: 'its phone or email was set or changed by a user, not by our import',
    self_listed: 'it was listed by a user, not imported',
    linked_to_a_clinic: 'it is linked to a clinic, whose staff could answer',
    edited_before_tracking: 'it was edited, or had a team who could edit it, before we recorded who changes contacts',
};

function friendly(message: string): string {
    if (message.includes('contact_untrusted')) return 'This listing’s phone and email can’t confirm the claim (see the warning). Untick the contact check and confirm on a video call.';
    if (message.includes('video_call_required')) return 'Confirm this person on a video call, tick that box, and write an internal note (20+ characters) saying when and how.';
    if (message.includes('owner_consent_required')) return 'This listing already has people on it. Get the agreement of one of them, tick that box, and write an internal note (20+ characters) saying who agreed and how.';
    if (message.includes('check_id_required')) return 'Tick the ID check before approving.';
    if (message.includes('check_credential_required')) return 'Tick the credential check before approving.';
    if (message.includes('contact_or_reason_required')) return 'Confirm with the clinic through the listing’s own phone or email, or write an internal note (20+ characters) explaining why that was not possible.';
    if (message.includes('message_required')) return 'Write a message to the claimant (10+ characters) saying why, or what you need.';
    if (message.includes('approve_only_pending')) return 'This claim is waiting on the claimant; it can be approved once they respond.';
    if (message.includes('claim_not_open')) return 'This claim was already decided. Refresh the list.';
    if (message.includes('reason_required')) return 'Write why you are undoing it (10+ characters).';
    if (message.includes('not_person_approved')) return 'Only an approval a reviewer made can be undone here. Refresh the list.';
    if (message.includes('function public.admin_claim_undo(') || message.includes('admin_claim_undo(p_claim')) return 'Undo needs migration 0092, which is not applied yet.';
    if (message.includes('not_auto_approved')) return 'This claim is not an active auto-approval any more. Refresh the list.';
    if (message.includes('nothing_to_audit')) return 'Already audited. Refresh the list.';
    return message;
}
