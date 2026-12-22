import { useCallback, useEffect, useState } from 'react';
import { fetchProvider, type ProviderDetail } from '../../lib/adminApi';
import {
    confirmText, decideListing, fetchListingQueue, mailLine, MAX_REASON, MIN_REASON, reviewError, sentBy, warnings,
    type Decided, type Decision, type Queue, type Waiting,
} from '../../lib/listingReview';
import { confirmDialog } from '../form/confirm';
import { Card } from './charts';
import { ListingCorrection } from './ListingCorrection';
import { pretty } from './labels';

/** New listings waiting for our team: look, fix what is wrong, then publish or decline. The sender is told. */
export function NewListings({ onChanged }: { onChanged?: () => void }) {
    const [data, setData] = useState<Queue | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [said, setSaid] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const load = useCallback(() => {
        fetchListingQueue().then(setData).catch((e: Error) => setError(reviewError(e.message)));
    }, []);
    useEffect(load, [load]);

    /** Asks, writes, and says what happened. Returns false if nothing was written. */
    const decide = async (id: string, name: string, decision: Decision, saw: string, tells: string | null, reason = '') => {
        const yes = decision === 'published' ? 'Publish' : 'Decline';
        if (!await confirmDialog(confirmText(name, decision, tells), { confirm: yes, cancel: 'Not yet', danger: decision === 'declined' })) return false;
        setBusy(true); setError(null); setSaid(null);
        try {
            const to = await decideListing(id, decision, saw, reason);
            setSaid(`${name} is ${decision === 'published' ? 'published' : 'declined'}. ${to ? `${to} is being e-mailed.` : 'Nobody was e-mailed.'}`);
            return true;
        } catch (e) {
            setError(reviewError((e as Error).message));
            return false;
        } finally {
            setBusy(false); load(); onChanged?.();
        }
    };

    if (!data) return error ? <p className="adm-err" role="alert">{error}</p> : <p className="adm-empty">Loading…</p>;
    return (
        <div className="adm-stack">
            {error && <p className="adm-err" role="alert">{error}</p>}
            {said && <p className="adm-fix-said" role="status">{said}</p>}
            <Card title="Waiting to be published" hint={data.waiting > data.pending.length ? `the oldest ${data.pending.length} of ${data.waiting}` : `${data.waiting}`}>
                {data.pending.length === 0 && <p className="adm-empty">Nothing is waiting.</p>}
                {data.pending.map((w) => <Row key={w.id} w={w} busy={busy} decide={decide} onFixed={load} />)}
            </Card>
            {data.decided.length > 0 && (
                <Card title="Decided here" hint="the latest 20">
                    {data.decided.map((d) => <Past key={d.id} d={d} busy={busy} decide={decide} />)}
                </Card>
            )}
        </div>
    );
}

type Decide = (id: string, name: string, decision: Decision, saw: string, tells: string | null, reason?: string) => Promise<boolean>;

function Row({ w, busy, decide, onFixed }: { w: Waiting; busy: boolean; decide: Decide; onFixed: () => void }) {
    const [fix, setFix] = useState<ProviderDetail | null>(null);
    const [reason, setReason] = useState<string | null>(null);
    const [fixError, setFixError] = useState<string | null>(null);
    const tells = w.sender && w.confirmed ? w.sender : null;
    const openFix = () => fetchProvider(w.id).then((d) => { setFix(d); setFixError(null); }).catch((e: Error) => setFixError(e.message));
    const notes = warnings(w);

    return (
        <article className="adm-fb">
            <div className="adm-fb-top">
                <b className="adm-new-name">{w.name}</b>
                <span>{[w.city, w.country].filter(Boolean).join(', ')}</span>
                {w.kind === 'stay' && <span className="adm-badge">Recovery stay</span>}
                {(w.specialty ?? []).map((s) => <span key={s} className="adm-badge">{pretty(s)}</span>)}
            </div>
            <p className="adm-new-by">{sentBy(w)}</p>
            <dl className="adm-dl">
                <div><dt>Address</dt><dd>{w.address || <span className="adm-missing">missing</span>} · <a href={`https://www.google.com/maps?q=${w.lat},${w.lng}`} target="_blank" rel="noreferrer">see the pin</a></dd></div>
                <div><dt>Phone</dt><dd>{w.phone ? <a href={`tel:${w.phone}`}>{w.phone}</a> : <span className="adm-missing">missing</span>}</dd></div>
                <div><dt>E-mail on the listing</dt><dd>{w.email || '–'}</dd></div>
                <div><dt>Website</dt><dd>{w.website ? (/^https?:\/\//i.test(w.website) ? <a href={w.website} target="_blank" rel="noreferrer">{w.website}</a> : w.website) : '–'}</dd></div>
                <div><dt>Description</dt><dd>{w.description || '–'}</dd></div>
            </dl>
            {notes.length > 0 && <ul className="adm-new-warn">{notes.map((n) => <li key={n}>{n}</li>)}</ul>}
            {w.lookalikes.length > 0 && (
                <ul className="adm-new-like">
                    {w.lookalikes.map((l) => (
                        <li key={l.id}>
                            {l.status === 'live' ? <a href={`/providers/${l.id}`} target="_blank" rel="noreferrer">{l.name}</a> : l.name}
                            {` · ${l.city ?? '–'} · ${pretty(l.status)}`}{l.claimed ? ' · claimed' : ''}{l.same_phone ? ' · same phone' : ''}
                        </li>
                    ))}
                </ul>
            )}
            <div className="adm-fb-acts">
                <button type="button" className="adm-btn" disabled={busy} onClick={() => void decide(w.id, w.name, 'published', 'pending', tells)}>Publish</button>
                <button type="button" className="adm-btn ghost" disabled={busy} aria-expanded={reason !== null} onClick={() => setReason(reason === null ? '' : null)}>Decline…</button>
                <button type="button" className="adm-btn ghost" aria-expanded={fix !== null} onClick={() => (fix ? setFix(null) : void openFix())}>{fix ? 'Close' : 'Fix pin or details'}</button>
            </div>
            {reason !== null && (
                <form className="adm-new-decline" onSubmit={(e) => { e.preventDefault(); void decide(w.id, w.name, 'declined', 'pending', tells, reason); }}>
                    <label>
                        Why not? {tells ? 'The sender reads exactly this.' : 'Kept in the record.'}
                        <textarea rows={2} maxLength={MAX_REASON} value={reason} onChange={(e) => setReason(e.target.value)} />
                    </label>
                    <button type="submit" className="adm-btn" disabled={busy || reason.trim().length < MIN_REASON}>Decline</button>
                </form>
            )}
            {fixError && <p className="adm-err" role="alert">{fixError}</p>}
            {fix && <ListingCorrection d={fix} onSaved={() => { void openFix(); onFixed(); }} />}
        </article>
    );
}

/** One past decision. The latest on a listing can be turned round. */
function Past({ d, busy, decide }: { d: Decided; busy: boolean; decide: Decide }) {
    const [reason, setReason] = useState<string | null>(null);
    const published = d.decision === 'published';
    const canTurn = d.latest && d.status === (published ? 'live' : 'hidden');
    // The database picks the address again; this is what it chose last time.
    const tells = d.email_to;
    return (
        <article className="adm-fb">
            <div className="adm-fb-top">
                <span className={`adm-badge ${published ? 'ok' : 'bad'}`}>{published ? 'Published' : 'Declined'}</span>
                <b className="adm-new-name">{d.name}</b>
                <span>{d.decided_at.slice(0, 16).replace('T', ' ')} · {d.by}</span>
                <span className={d.latest && !d.email_sent_at && d.email_attempts >= 5 ? 'adm-badge bad' : undefined}>{mailLine(d)}</span>
            </div>
            {d.reason && <p className="adm-new-by">“{d.reason}”</p>}
            {canTurn && (
                <div className="adm-fb-acts">
                    {published
                        ? <button type="button" className="adm-btn ghost" disabled={busy} aria-expanded={reason !== null} onClick={() => setReason(reason === null ? '' : null)}>Take down…</button>
                        : <button type="button" className="adm-btn ghost" disabled={busy} onClick={() => void decide(d.provider_id, d.name, 'published', 'hidden', tells)}>Publish after all</button>}
                </div>
            )}
            {reason !== null && canTurn && (
                <form className="adm-new-decline" onSubmit={(e) => { e.preventDefault(); void decide(d.provider_id, d.name, 'declined', 'live', tells, reason).then((ok) => { if (ok) setReason(null); }); }}>
                    <label>
                        Why is it coming down? {tells ? 'The sender reads exactly this.' : 'Kept in the record.'}
                        <textarea rows={2} maxLength={MAX_REASON} value={reason} onChange={(e) => setReason(e.target.value)} />
                    </label>
                    <button type="submit" className="adm-btn" disabled={busy || reason.trim().length < MIN_REASON}>Take down</button>
                </form>
            )}
        </article>
    );
}
