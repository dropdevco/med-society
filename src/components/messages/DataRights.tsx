import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { messagingApi } from '../../lib/messaging';
import { confirmDialog } from '../form/confirm';

interface Erasure { erasure: { requestedAt: string; dueAt: string } | null; delayDays: number }

/**
 * Under a patient's conversations, beside where they stand with the privacy notice: their
 * rights over what messaging holds about them (Mexico's ARCO rights). A copy of it all, as a
 * file; and deletion, which happens 7 days after they ask, and which they can cancel until then.
 * Asking calls off their upcoming appointments at once (the clinics are told), so the question says so.
 */
export function DataRights({ onChanged }: { onChanged: () => void }) {
    const { t, i18n } = useTranslation();
    const [state, setState] = useState<Erasure | null>(null);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);

    const load = useCallback(() => {
        messagingApi<Erasure>('GET', '/me/erasure').then(setState).catch(() => setState(null));
    }, []);
    useEffect(load, [load]);

    async function download() {
        setBusy(true);
        setFailed(false);
        try {
            const data = await messagingApi<{ exportedAt: string }>('GET', '/me/export');
            const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
            const a = document.createElement('a');
            a.href = url;
            a.download = `medsociety-messages-${data.exportedAt.slice(0, 10)}.json`;
            document.body.append(a);
            a.click();
            a.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
        } catch {
            setFailed(true);
        } finally { setBusy(false); }
    }

    async function erase() {
        const days = state?.delayDays ?? 7;
        const ok = await confirmDialog(t('messaging.rights.confirmDelete', { days }), { confirm: t('messaging.rights.deleteIn', { days }), danger: true });
        if (!ok) return;
        setBusy(true);
        setFailed(false);
        try {
            setState(await messagingApi<Erasure>('POST', '/me/erasure'));
            onChanged();
        } catch {
            setFailed(true);
        } finally { setBusy(false); }
    }

    async function cancel() {
        setBusy(true);
        setFailed(false);
        try {
            setState(await messagingApi<Erasure>('POST', '/me/erasure/cancel'));
        } catch {
            setFailed(true);
        } finally { setBusy(false); }
    }

    const due = state?.erasure ? new Date(state.erasure.dueAt).toLocaleDateString(i18n.language, { dateStyle: 'long' }) : null;
    return (
        <p className="msg-consent-line msg-rights">
            {due && <span className="msg-rights-due" role="status">{t('messaging.rights.scheduled', { date: due })}</span>}
            <span className="msg-consent-links">
                <button type="button" className="inq-link inq-link-inline" disabled={busy} onClick={() => void download()}>{t('messaging.rights.download')}</button>
                {state && !due && (
                    <button type="button" className="inq-link inq-link-inline" disabled={busy} onClick={() => void erase()}>{t('messaging.rights.delete')}</button>
                )}
                {due && (
                    <button type="button" className="inq-link inq-link-inline" disabled={busy} onClick={() => void cancel()}>{t('messaging.rights.cancel')}</button>
                )}
            </span>
            {failed && <span className="ms-book-error" role="alert">{t('messaging.rights.failed')}</span>}
        </p>
    );
}
