import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { errorText, fetchDoctorRequests, type DoctorRequest, type DoctorRequests, type DoctorStatus } from '../../lib/addDoctor';
import { Card, Kpi } from './charts';
import { fmt } from './format';
import { regionName } from './labels';
import { DoctorCheck } from './DoctorCheck';
import { ClaudeConnection } from './ClaudeConnection';
import '../../pages/addDoctor.css';

type Filter = DoctorStatus | 'all';
const FILTERS: [Filter, string][] = [
    ['to_check', 'To check'],
    ['queued', 'Waiting to send'],
    ['sent', 'Sent'],
    ['hidden', 'Hidden'],
    ['all', 'Everything'],
];
const BADGE: Record<DoctorStatus, [string, string]> = {
    to_check: ['check, then send', 'warn'],
    queued: ['not sent yet', 'bad'],
    sent: ['link sent', 'ok'],
    hidden: ['hidden', 'bad'],
};

/** /admin → Added doctors: everyone added or looked up at /add-doctor, and where each one stands. */
export function DoctorRequestsPanel({ onChanged }: { onChanged?: () => void }) {
    const [data, setData] = useState<DoctorRequests | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [filter, setFilter] = useState<Filter>('all');
    const [open, setOpen] = useState<string | null>(null);

    const load = useCallback(() => {
        fetchDoctorRequests().then((d) => { setData(d); setError(null); }).catch((e: Error) => setError(e.message));
    }, []);
    useEffect(load, [load]);

    const items = useMemo(() => (data ? data.items.filter((r) => filter === 'all' || r.status === filter) : []), [data, filter]);

    if (error) return <p className="adm-err" role="alert">Could not load added doctors: {errorText(error)} If this is the first time, apply supabase/migrations/0068_admin_add_doctor.sql.</p>;
    if (!data) return <p className="adm-empty">Loading added doctors…</p>;

    const changed = () => { load(); onChanged?.(); };

    return (
        <div className="adm-stack">
            <div className="adm-kpis">
                <Kpi label="To check" value={fmt(data.counts.to_check)} tone={data.counts.to_check ? 'warn' : 'good'} sub="link not sent" />
                <Kpi label="Waiting to send" value={fmt(data.counts.queued)} tone={data.counts.queued ? 'warn' : undefined} sub="e-mail not gone yet" />
                <Kpi label="Sent" value={fmt(data.counts.sent)} />
                <Kpi label="Hidden" value={fmt(data.counts.hidden)} />
            </div>

            <Card title="Added doctors" hint={`${items.length} shown`}>
                <div className="adm-tools" role="group" aria-label="Filter added doctors">
                    {FILTERS.map(([k, l]) => (
                        <button key={k} type="button" className={`adm-btn${filter === k ? '' : ' ghost'}`} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>
                    ))}
                    <Link className="adm-btn" to="/add-doctor">Add a doctor</Link>
                </div>
                {items.length === 0 && <p className="adm-empty">Nothing here.</p>}
                {items.map((r) => (
                    <Row key={r.id} r={r} open={open === r.id} toggle={() => setOpen(open === r.id ? null : r.id)} onChanged={changed} />
                ))}
            </Card>

            <ClaudeConnection />
        </div>
    );
}

function Row({ r, open, toggle, onChanged }: { r: DoctorRequest; open: boolean; toggle: () => void; onChanged: () => void }) {
    const [label, tone] = BADGE[r.status];
    const l = r.listing;
    return (
        <article className="adm-fb">
            <div className="adm-fb-top">
                <span className={`adm-badge ${tone}`}>{label}</span>
                <b style={{ color: 'var(--white)', fontSize: 14 }}>{l?.name ?? r.doctor_name}</b>
                <span>{l ? [l.city, l.region ? regionName(l.region) : null, l.country].filter(Boolean).join(' · ') : ''}</span>
                {r.claimed && <span className="adm-badge ok">claimed</span>}
            </div>
            <div className="adm-fb-top">
                <span>{r.kind === 'new' ? 'new profile' : 'was already listed'} · by {r.requester_email ?? 'unknown'} · {r.created_at.slice(0, 16).replace('T', ' ')}</span>
                {r.send_to && <span>{r.send_to}</span>}
            </div>
            <div className="adm-fb-acts">
                <button type="button" className={`adm-btn${open ? ' ghost' : ''}`} aria-expanded={open} onClick={toggle}>{open ? 'Close' : r.status === 'to_check' ? 'Check and send' : 'Open'}</button>
            </div>
            {open && <DoctorCheck id={r.id} onChanged={onChanged} />}
        </article>
    );
}
