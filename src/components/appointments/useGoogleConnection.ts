import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MessagingError, messagingApi, useMessagingGet } from '../../lib/messaging';
import { errorKey, isGoogleAddress } from '../../lib/appointments';
import { confirmDialog } from '../form/confirm';

/**
 * A Google Calendar connection on screen, a clinic's or a doctor's own (ADR 0026): reading it, leaving for
 * Google to connect, saving a choice, and disconnecting. `path`: whose it is, e.g. /doctors/<id>/google-calendar.
 */
export function useGoogleConnection<T>(path: string, userId: string, disconnectAsk: string) {
    const { t } = useTranslation();
    const read = useMessagingGet<T>(`${path}?u=${userId}`);
    const [changed, setChanged] = useState<T | null>(null);
    const [busy, setBusy] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const [note, setNote] = useState<{ good: boolean; text: string } | null>(null);
    const failed = (err: unknown) => setNote({ good: false, text: t(errorKey(err instanceof MessagingError ? err.code : undefined)) });

    /** Saves one change; `said` is shown once it is. */
    async function send(action: string, body: object, said: string) {
        setBusy(true);
        setNote(null);
        try {
            setChanged(await messagingApi<T>('POST', `${path}/${action}`, body));
            setNote({ good: true, text: said });
        } catch (err) { failed(err); } finally { setBusy(false); }
    }
    /** Leaves for Google, and only for Google. */
    async function connect() {
        setLeaving(true);
        setNote(null);
        try {
            const { url } = await messagingApi<{ url: string }>('POST', `${path}/connect`, {});
            if (!isGoogleAddress(url, window.location.origin)) throw new MessagingError(0, 'network');
            window.location.assign(url);
        } catch (err) { setLeaving(false); failed(err); }
    }
    async function disconnect() {
        if (await confirmDialog(disconnectAsk, { confirm: t('appointments.settings.google.disconnect'), danger: true })) await send('disconnect', {}, t('appointments.settings.google.disconnected'));
    }
    const retry = () => { setChanged(null); setNote(null); read.reload(); };

    return { google: changed ?? read.data, error: read.error, loading: read.loading, busy, leaving, note, setNote, send, connect, disconnect, retry };
}

/** Two calendars can have the same name: then Google's own id tells them apart. */
export const googleCalendarName = (all: readonly { id: string; name: string }[], c: { id: string; name: string }): string =>
    (all.some((o) => o.id !== c.id && o.name === c.name) ? `${c.name} (${c.id})` : c.name);
