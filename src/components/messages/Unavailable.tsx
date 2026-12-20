import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useMessagingAvailability } from '../../lib/messaging';

/**
 * Messaging's pages while the API is paused, stopped or not answering: one notice in place
 * of the page, which comes back by itself when messaging does (lib/messaging.ts, availability).
 * Nothing the person had open is lost: it lives in the messaging database, not on this screen.
 */
export function MessagingGate({ children }: { children: ReactNode }) {
    const { t } = useTranslation();
    if (useMessagingAvailability() !== 'unavailable') return children;
    return (
        <main id="main-content" className="ms-book">
            <h1>{t('messaging.title')}</h1>
            <div role="status">
                <h2 className="msg-unavailable-title">{t('messaging.unavailable.title')}</h2>
                <p className="ms-book-sub">{t('messaging.unavailable.body')}</p>
            </div>
            <p className="msg-emergency">{t('messaging.emergency')}</p>
        </main>
    );
}
