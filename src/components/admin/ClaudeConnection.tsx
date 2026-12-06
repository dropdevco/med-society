import { useCallback, useEffect, useState } from 'react';
import { CONNECTOR_URL, createConnectorKey, errorText, listConnectorKeys, revokeConnectorKey, type ConnectorKey } from '../../lib/addDoctor';
import { Card } from './charts';

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : 'never');

/**
 * /admin → Added doctors → Claude connection: keys that let an admin add doctors by telling Claude
 * (docs/add-doctor-claude.md). A key acts as the admin who made it, works only for looking a doctor up
 * and adding one, expires after 90 days, and stops at once when revoked.
 */
export function ClaudeConnection() {
    const [keys, setKeys] = useState<ConnectorKey[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [label, setLabel] = useState('');
    const [busy, setBusy] = useState(false);
    const [fresh, setFresh] = useState<{ label: string; value: string } | null>(null);
    const [copied, setCopied] = useState<string | null>(null);

    const load = useCallback(() => {
        listConnectorKeys().then((k) => { setKeys(k); setError(null); }).catch((e: Error) => setError(e.message));
    }, []);
    useEffect(load, [load]);

    const copy = (what: string, text: string) => {
        void navigator.clipboard?.writeText(text).then(() => { setCopied(what); setTimeout(() => setCopied(null), 2000); });
    };
    const make = async () => {
        setBusy(true);
        setError(null);
        try {
            const r = await createConnectorKey(label);
            setFresh({ label: label.trim(), value: r.key });
            setLabel('');
            load();
        } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
    };
    const revoke = async (k: ConnectorKey) => {
        if (!window.confirm(`Revoke “${k.label}” (${k.admin_email})? It stops working at once.`)) return;
        try { await revokeConnectorKey(k.id); load(); } catch (e) { setError((e as Error).message); }
    };

    return (
        <Card title="Claude connection" hint="add doctors by telling Claude">
            <p className="adm-sub">
                Tell Claude a doctor’s name, contact details and Doctoralia link; it asks for what is missing, reads it back, and adds the doctor when you say yes.
                It never e-mails the doctor: the new entry waits under <b>To check</b> above. A key acts as <b>you</b>, works for nothing else, ends after 90 days and stops the moment it is revoked.
            </p>
            <ol className="adm-sub">
                <li>Name the key and make it. It is shown <b>once</b>.</li>
                <li>In Claude: Settings → Connectors → Add custom connector. URL <code>{CONNECTOR_URL}</code>. Under request headers add <code>authorization</code> with the value copied below.</li>
                <li>Keep Claude’s approval on for <code>add_doctor</code>, so each listing it creates asks you first.</li>
            </ol>
            <p className="adm-sub"><b>Use your own Claude account.</b> On a Team or Enterprise plan an owner enters the header once and everyone in the organization uses it, as you.</p>

            <div className="adm-tools">
                <input className="adm-input" aria-label="Name for the key" placeholder="Name, e.g. My laptop" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
                <button type="button" className="adm-btn" disabled={busy || label.trim().length === 0} onClick={() => void make()}>{busy ? 'Making…' : 'Make a key'}</button>
            </div>

            {fresh && (
                <div className="adm-claim" role="status">
                    <p className="ad-step">Key “{fresh.label}”, shown once. Copy it now.</p>
                    <p><code style={{ wordBreak: 'break-all' }}>Bearer {fresh.value}</code></p>
                    <div className="adm-fb-acts">
                        <button type="button" className="adm-btn" onClick={() => copy('header', `Bearer ${fresh.value}`)}>{copied === 'header' ? 'Copied' : 'Copy header value'}</button>
                        <button type="button" className="adm-btn ghost" onClick={() => copy('url', CONNECTOR_URL)}>{copied === 'url' ? 'Copied' : 'Copy connector URL'}</button>
                        <button type="button" className="adm-btn ghost" onClick={() => setFresh(null)}>I have it, hide it</button>
                    </div>
                    <p className="adm-sub">Do not paste it into a chat or a message. If it is lost, revoke it and make another.</p>
                </div>
            )}

            {error && <p className="adm-err" role="alert">{keys === null ? `Could not load the keys: ${errorText(error)} If this is the first time, apply supabase/migrations/0071_admin_connector_keys.sql.` : errorText(error)}</p>}
            {keys && keys.length === 0 && <p className="adm-empty">No keys yet.</p>}
            {keys && keys.length > 0 && (
                <div className="adm-tablewrap">
                    <table className="adm-table">
                        <thead>
                            <tr><th>Name</th><th>Acts as</th><th>Ends</th><th>Last used</th><th>Added in 24 h</th><th /></tr>
                        </thead>
                        <tbody>
                            {keys.map((k) => (
                                <tr key={k.id}>
                                    <td>{k.label} <span className="adm-sub">…{k.key_hint}</span></td>
                                    <td>{k.admin_email}</td>
                                    <td>{k.state === 'active' ? day(k.expires_at) : <span className="adm-badge bad">{k.state}</span>}</td>
                                    <td>{day(k.last_used_at)}</td>
                                    <td>{k.added_24h}</td>
                                    <td>{k.state === 'active' && <button type="button" className="adm-btn ghost" onClick={() => void revoke(k)}>Revoke</button>}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </Card>
    );
}
