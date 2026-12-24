import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    MESSAGING_DEMO, MessagingError, ago, alertListingsOf, messagingApi, openDemoPicker, useListingNames, useMessagingGet, useMessagingMe,
    type AlertChannel, type AlertSettings, type Me,
} from '../lib/messaging';
import { useSession } from '../hooks/useSession';
import { Select } from '../components/form/Select';
import { confirmDialog } from '../components/form/confirm';
import { ClinicTabs } from '../components/messages/ClinicTabs';
import '../components/messages/messages.css';

/**
 * /messages/alerts: where the "something is waiting" notices go. A clinic's team keeps
 * the front desk's list (several numbers and addresses); a doctor keeps their own. A
 * listing with nothing here is told on its own phone and e-mail. An alert never carries
 * a message, a name or who wrote.
 */
export function AlertSettingsPage() {
    const { t } = useTranslation();
    const { me, loading } = useMessagingMe();
    const { loading: sessionLoading } = useSession();
    const listings = me ? alertListingsOf(me) : [];
    const names = useListingNames(listings.map((l) => l.id));

    const title = t('messaging.alerts.title');
    useEffect(() => {
        const prev = document.title;
        document.title = `${title} | MedSociety`;
        return () => { document.title = prev; };
    }, [title]);

    if (loading || (!MESSAGING_DEMO && sessionLoading)) {
        return <main id="main-content" className="msg-pp"><p className="msg-empty">{t('messaging.loading')}</p></main>;
    }
    if (!me || listings.length === 0) {
        return (
            <main id="main-content" className="ms-book">
                <h1>{title}</h1>
                <p className="ms-book-sub">{me ? t('messaging.alerts.teamOnly') : t('messaging.signInFirst')}</p>
                {me
                    ? <Link className="ms-mytrips-primary msg-signin" to="/messages">{t('messaging.patients.toMessages')}</Link>
                    : MESSAGING_DEMO && <button type="button" className="ms-mytrips-primary" onClick={openDemoPicker}>{t('messaging.demo.signInAs')}</button>}
            </main>
        );
    }

    return (
        <main id="main-content" className="msg-pp msg-al">
            <div className="msg-pp-bar"><ClinicTabs /></div>
            <header className="msg-pp-head">
                <h1>{title}</h1>
                <p>{t('messaging.alerts.intro')}</p>
            </header>
            {listings.map((l) => (
                <AlertList key={`${me.userId}:${l.id}`} me={me} listingId={l.id} own={l.own} name={names[l.id] ?? t(l.own ? 'messaging.aDoctor' : 'messaging.aClinic')} names={names} />
            ))}
        </main>
    );
}

/** One listing's alert contacts (add, remove), what happens while it has none, and its latest alerts. */
function AlertList({ me, listingId, own, name, names }: { me: Me; listingId: string; own: boolean; name: string; names: Record<string, string> }) {
    const { t, i18n } = useTranslation();
    const settings = useMessagingGet<AlertSettings>(`/listings/${listingId}/alerts?u=${me.userId}`, { keepWhileLoading: true });
    const [channel, setChannel] = useState<AlertChannel>('phone');
    const [value, setValue] = useState('');
    const [label, setLabel] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const data = settings.data;

    async function add(e: FormEvent) {
        e.preventDefault();
        if (!value.trim()) return;
        setBusy(true);
        setError(null);
        try {
            await messagingApi('POST', `/listings/${listingId}/alert-contacts`, { channel, value, ...(label.trim() ? { label: label.trim() } : {}) });
            setValue('');
            setLabel('');
            settings.reload();
        } catch (err) {
            const code = err instanceof MessagingError ? err.code : 'network';
            setError(code === 'invalid_request' ? t(channel === 'phone' ? 'messaging.alerts.badPhone' : 'messaging.alerts.badEmail')
                : code === 'already_added' ? t('messaging.alerts.already')
                    : code === 'too_many_contacts' ? t('messaging.alerts.tooMany') : t('messaging.actionFailed'));
        } finally { setBusy(false); }
    }

    async function remove(id: string, shown: string) {
        const ok = await confirmDialog(t('messaging.alerts.confirmRemove', { value: shown }), { confirm: t('messaging.alerts.remove'), danger: true });
        if (!ok) return;
        setError(null);
        try {
            await messagingApi('POST', `/alert-contacts/${id}/remove`);
            settings.reload();
        } catch { setError(t('messaging.actionFailed')); }
    }

    /** Told about urgent messages, or not. With none marked, every contact on the list is. */
    async function setUrgent(id: string, urgent: boolean) {
        setError(null);
        try {
            await messagingApi('POST', `/alert-contacts/${id}/urgent`, { urgent });
            settings.reload();
        } catch { setError(t('messaging.actionFailed')); }
    }

    // With nothing on the list: the listing's own phone and e-mail; a doctor with neither, the clinic.
    const fallback = !data || data.toTeam || data.contacts.length > 0 ? null
        : data.onListing.length > 0 ? t('messaging.alerts.fallbackListing', { list: data.onListing.map((c) => c.value).join(', ') })
            : own && !me.listings.includes(listingId) ? t('messaging.alerts.fallbackClinic') : t('messaging.alerts.fallbackNone');
    const where = (source: AlertSettings['recent'][number]['source']) => t(`messaging.alerts.source.${source}`);
    /** What became of an alert: sent, sent to the test recipient, why not, or only recorded. */
    const outcome = (a: AlertSettings['recent'][number]) => {
        if (a.sentAt) return t(a.sentTest ? 'messaging.alerts.sentTest' : 'messaging.alerts.sent');
        if (a.sendError === 'no_whatsapp_template' || a.sendError === 'no_test_recipient') return t(`messaging.alerts.notSent.${a.sendError}`);
        // GHL answers 401 when the token it was given is wrong or was replaced.
        if (a.sendError?.endsWith('_401')) return t('messaging.alerts.notSent.token');
        if (a.sendError) return t('messaging.alerts.notSent.other', { code: a.sendError });
        return t('messaging.alerts.recorded');
    };

    return (
        <section className="msg-al-block" aria-label={name}>
            <header className="msg-al-head">
                <h2>{name}</h2>
                <span className="msg-pill">{t(own ? 'messaging.alerts.yours' : 'messaging.alerts.frontDesk')}</span>
            </header>
            <p className="msg-note">{t(own ? 'messaging.alerts.yoursHelp' : 'messaging.alerts.frontDeskHelp')}</p>
            {settings.error && !data && <p className="ms-book-error" role="alert">{t('messaging.loadFailed')}</p>}
            {!data && !settings.error && <p className="msg-note">{t('messaging.loading')}</p>}

            {data && (
                <>
                    {!data.sending && <p className="msg-al-off">{t('messaging.alerts.notSending')}</p>}
                    {data.sending && data.testing && <p className="msg-al-off">{t('messaging.alerts.testing')}</p>}
                    {data.sending && data.toTeam && !data.testing && <p className="msg-al-off">{t('messaging.alerts.toTeam')}</p>}
                    <ul className="msg-card msg-al-list">
                        {data.contacts.length === 0 && <li className="msg-al-empty">{t('messaging.alerts.none')} {fallback}</li>}
                        {data.contacts.map((c) => (
                            <li key={c.id}>
                                <span className="msg-al-kind">{t(`messaging.alerts.channel.${c.channel}`)}</span>
                                <span className="msg-al-value">{c.value}{c.label && <small> · {c.label}</small>}</span>
                                {/* The clinic's list chooses who hears about urgent messages; a doctor's own list has none. */}
                                {!own && (
                                    <label className="msg-al-urgent">
                                        <input type="checkbox" checked={c.urgent} onChange={(e) => void setUrgent(c.id, e.target.checked)} />
                                        {t('messaging.alerts.urgentToggle')}
                                    </label>
                                )}
                                <button type="button" className="inq-link inq-link-inline" onClick={() => void remove(c.id, c.value)}>{t('messaging.alerts.remove')}</button>
                            </li>
                        ))}
                    </ul>
                    {!own && !data.toTeam && data.contacts.length > 0 && (
                        <p className="msg-note">{data.contacts.some((c) => c.urgent) ? t('messaging.alerts.urgentSome') : t('messaging.alerts.urgentNone')}</p>
                    )}

                    <form className="msg-al-add" noValidate onSubmit={(e) => void add(e)}>
                        <Select aria-label={t('messaging.alerts.kind')} value={channel} onChange={(v) => { setChannel(v as AlertChannel); setError(null); }}>
                            <option value="phone">{t('messaging.alerts.channel.phone')}</option>
                            <option value="email">{t('messaging.alerts.channel.email')}</option>
                        </Select>
                        <input
                            aria-label={t(channel === 'phone' ? 'messaging.alerts.valuePhone' : 'messaging.alerts.valueEmail')}
                            placeholder={t(channel === 'phone' ? 'messaging.alerts.valuePhone' : 'messaging.alerts.valueEmail')}
                            type={channel === 'phone' ? 'tel' : 'email'} inputMode={channel === 'phone' ? 'tel' : 'email'} autoComplete="off" maxLength={254}
                            value={value} onChange={(e) => setValue(e.target.value)}
                        />
                        <input aria-label={t('messaging.alerts.label')} placeholder={t('messaging.alerts.label')} autoComplete="off" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
                        <button type="submit" className="ms-mytrips-primary" disabled={busy || !value.trim()}>{t('messaging.alerts.add')}</button>
                    </form>
                    {error && <p className="ms-book-error" role="alert">{error}</p>}

                    <h3 className="msg-panel-head">{t('messaging.alerts.recent')}</h3>
                    {data.recent.length === 0
                        ? <p className="msg-note">{t('messaging.alerts.noRecent')}</p>
                        : (
                            <ol className="msg-card msg-al-recent">
                                {data.recent.slice(0, 10).map((a) => (
                                    <li key={a.id}>
                                        <time dateTime={a.at}>{ago(a.at, i18n.language)}</time>
                                        <span>
                                            {t(`messaging.alerts.reason.${a.reason}`)}
                                            {a.forDoctorId && ` · ${t('messaging.alerts.forDoctor', { doctor: names[a.forDoctorId] ?? t('messaging.aDoctor') })}`}
                                            {/* A doctor told through the clinic's list sees that it went there, not the clinic's numbers. */}
                                            <small>{a.to ? `${t('messaging.alerts.to', { to: a.to })} · ` : ''}{where(a.source)}</small>
                                            <small className={a.sentAt ? 'msg-al-sent' : ''}>{outcome(a)}</small>
                                        </span>
                                        <span className={`msg-pill${a.clearedAt ? '' : ' is-warn'}`}>{t(a.clearedAt ? 'messaging.alerts.opened' : 'messaging.alerts.waiting')}</span>
                                    </li>
                                ))}
                            </ol>
                        )}
                </>
            )}
        </section>
    );
}
