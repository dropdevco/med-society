import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchTeamAlerts, useListingNames, type TeamAlert, type TeamAlerts, type TeamAlertView } from '../../lib/messaging';
import { Card, Kpi } from './charts';
import { fmt } from './format';
import { Select } from '../form/Select';

/**
 * Every message alert and what became of it, from the messaging server (GET /v1/team/alerts).
 * It answers only MedSociety's admins, and says nothing about the conversation, the patient or
 * the address an alert went to: the team doesn't read clinic conversations (ADR 0017).
 */
const REASON: Record<TeamAlert['reason'], string> = {
    patient_wrote: 'A patient wrote', clinic_wrote: 'The clinic replied', mentioned: 'A colleague was asked for',
    connected: 'A doctor was added to a patient', urgent: 'A message was marked urgent',
    appointment_patient: 'A patient asked for, moved or cancelled an appointment', appointment_clinic: 'The clinic answered or cancelled an appointment',
    appointment_doctor: 'An appointment with a doctor was booked, moved or cancelled',
};
const SENT_TO: Record<TeamAlert['to'], string> = { patient: 'The patient', team: 'MedSociety team', clinic: 'The clinic' };
const RESULT: Record<TeamAlert['result'], { label: string; tone: string }> = {
    sent: { label: 'Sent', tone: 'ok' }, test: { label: 'Sent to the test inbox', tone: 'warn' }, skipped: { label: 'Not sent', tone: 'warn' },
    failed: { label: 'Failed', tone: 'bad' }, none: { label: 'No result yet', tone: '' },
};
/** Why it wasn't sent, in words; the server's own code when we have none for it. */
function why(error: string | null): string {
    if (!error) return '';
    if (error === 'no_whatsapp_template') return 'WhatsApp isn’t set up yet';
    if (error === 'no_test_recipient') return 'Test mode, with no test recipient for this kind';
    if (error === 'ghl_unreachable') return 'GoHighLevel didn’t answer';
    if (/^ghl_(contact|send)_\d+$/.test(error)) return `GoHighLevel refused it (${error.split('_').pop()})`;
    return error;
}
const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** What an error from the messaging server means for whoever opened this page. */
function problem(e: unknown): string {
    const { status, code } = e as { status?: number; code?: string };
    if (status === 404) return 'The messaging server doesn’t have this list yet. It needs the latest release (messaging/infra/release.sh).';
    if (code === 'not_admin') return 'Your account isn’t an admin on the messaging server.';
    return 'The messaging server isn’t answering. Try again in a moment.';
}

export function MessageAlertsPanel({ onChanged }: { onChanged?: (counts: TeamAlerts['counts']) => void }) {
    const [view, setView] = useState<TeamAlertView>('all');
    // The rows belong to the view they were loaded for: another view's never show under it.
    const [data, setData] = useState<{ view: TeamAlertView; list: TeamAlerts } | null>(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const load = useCallback((v: TeamAlertView, live: () => boolean = () => true) => fetchTeamAlerts(v).then(
        (list) => { if (live()) { setData({ view: v, list }); setError(''); onChanged?.(list.counts); } },
        (e: unknown) => { if (live()) setError(problem(e)); },
    ), [onChanged]);
    useEffect(() => {
        let on = true;
        void load(view, () => on);
        return () => { on = false; };
    }, [view, load]);
    const older = async () => {
        const last = data?.list.alerts.at(-1);
        if (!data || !last) return;
        setBusy(true);
        try {
            const next = await fetchTeamAlerts(data.view, last.id);
            setData((d) => (d && d.view === data.view ? { view: d.view, list: { ...next, alerts: [...d.list.alerts, ...next.alerts] } } : d));
            setError('');
        } catch (e) { setError(problem(e)); } finally { setBusy(false); }
    };
    const refresh = async () => { setBusy(true); await load(view); setBusy(false); };
    return <MessageAlertsView view={view} list={data?.view === view ? data.list : null} error={error} busy={busy} onView={setView} onOlder={() => void older()} onRefresh={() => void refresh()} />;
}

export function MessageAlertsView({ view, list, error, busy, onView, onOlder, onRefresh }: {
    view: TeamAlertView; list: TeamAlerts | null; error: string; busy: boolean;
    onView: (v: TeamAlertView) => void; onOlder: () => void; onRefresh: () => void;
}) {
    const names = useListingNames((list?.alerts ?? []).map((a) => a.clinicId));
    const c = list?.counts;
    return (
        <div className="adm-stack">
            {c && (
                <div className="adm-kpis">
                    <Kpi label="Sent" value={fmt(c.sent)} sub={c.test ? `last 7 days, plus ${fmt(c.test)} to the test inbox` : 'last 7 days'} tone={c.sent ? 'good' : undefined} />
                    <Kpi label="Failed" value={fmt(c.failed + c.unrecorded)} sub={c.unrecorded ? `last 7 days, ${fmt(c.unrecorded)} with no result recorded` : 'last 7 days'} tone={c.failed + c.unrecorded ? 'warn' : undefined} />
                    <Kpi label="Not sent" value={fmt(c.skipped)} sub="last 7 days, mostly phone alerts until WhatsApp is set up" />
                    <Kpi label="Not opened yet" value={fmt(c.unopened)} sub="last 30 days" />
                </div>
            )}
            <div className="adm-tools">
                <label className="adm-sel">Show
                    <Select value={view} onChange={(v) => onView(v as TeamAlertView)}>
                        <option value="all">All alerts</option>
                        <option value="problems">Failed or no result</option>
                        <option value="unopened">Not opened yet</option>
                    </Select>
                </label>
                <button type="button" className="adm-btn" onClick={onRefresh} disabled={busy}>{busy ? 'Loading…' : 'Refresh alerts'}</button>
                {list && (
                    <span className="adm-empty">
                        {!list.sending ? 'Alerts are switched off: they are recorded here, not sent.'
                            : list.testing ? 'Test mode: every alert goes to the test inbox.'
                            : `Alerts are live. Alerts for clinics go to ${list.toTeam ? 'the MedSociety team' : 'each clinic'}; patients get theirs at their account’s e-mail.`}
                    </span>
                )}
            </div>
            {error && <p className="adm-err" role="alert">{error}</p>}
            <Card title="Message alerts" hint="Kept for 30 days. Patients, messages and addresses are never shown here." wide>
                {!list ? (error ? null : <p className="adm-empty">Loading…</p>) : list.alerts.length === 0 ? <p className="adm-empty">Nothing here.</p> : (
                    <div className="adm-tablewrap">
                        <table className="adm-table adm-alerts">
                            <thead><tr><th scope="col">When</th><th scope="col">Clinic or doctor</th><th scope="col">Why</th><th scope="col">Sent to</th><th scope="col">Result</th><th scope="col">Opened</th></tr></thead>
                            <tbody>
                                {list.alerts.map((a) => (
                                    <tr key={a.id}>
                                        <td><time dateTime={a.at}>{when(a.at)}</time></td>
                                        <td><Link to={`/providers/${a.clinicId}`}>{names[a.clinicId] ?? 'Listing not public'}</Link></td>
                                        <td>{REASON[a.reason]}</td>
                                        <td>{SENT_TO[a.to]}, by {a.channel === 'email' ? 'e-mail' : 'phone'}</td>
                                        <td><span className={`adm-badge ${RESULT[a.result].tone}`.trim()}>{RESULT[a.result].label}</span>{a.error && <div className="adm-empty">{why(a.error)}</div>}</td>
                                        <td>{a.openedAt ? <time dateTime={a.openedAt}>{when(a.openedAt)}</time> : 'Not yet'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                {list?.more && <button type="button" className="adm-btn" onClick={onOlder} disabled={busy}>{busy ? 'Loading…' : 'Show older alerts'}</button>}
            </Card>
        </div>
    );
}
