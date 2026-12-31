import { useTranslation } from 'react-i18next';

/** What anyone looking at a Google Calendar connection should know about it: invented (the demo), broken, or not answering now. */
export function GoogleConnectionNotes({ status, invented }: { status: string; invented?: boolean }) {
    const { t } = useTranslation();
    return (
        <>
            {invented && <p className="ap-sub">{t('appointments.settings.google.invented')}</p>}
            {(status === 'broken' || status === 'away') && <p className="ap-note" role="status">{t(`appointments.settings.google.${status}`)}</p>}
        </>
    );
}
