import { messagingApi, type CloseReason, type Thread } from '../../lib/messaging';
import { confirmDialog } from '../form/confirm';
import type { MenuItem } from './Menu';

type T = (k: string, o?: Record<string, unknown>) => string;

/**
 * Close a conversation with a reason, or reopen it (ADR 0021). Closing asks first; the patient
 * isn't told, and a message from them reopens it. Resolves to the conversation as it now
 * stands, or null when the person thought better of it.
 */
export async function changeStatus(threadId: string, patient: string, to: 'open' | CloseReason, t: T): Promise<Thread | null> {
    if (to !== 'open') {
        const ok = await confirmDialog(t(`messaging.close.confirm.${to}`, { patient }), { confirm: t(`messaging.close.do.${to}`) });
        if (!ok) return null;
    }
    const out = await messagingApi<{ thread: Thread }>('POST', `/threads/${threadId}/status`, to === 'open' ? { status: 'open' } : { status: 'closed', reason: to });
    return out.thread;
}

/** The menu's status items for someone who answers the conversation: close for either reason, or reopen. */
export function statusItems(thread: Pick<Thread, 'status'>, t: T, act: (to: 'open' | CloseReason) => void): MenuItem[] {
    if (thread.status === 'closed') return [{ label: t('messaging.close.reopen'), onSelect: () => act('open') }];
    return [
        { label: t('messaging.close.do.finished'), onSelect: () => act('finished') },
        { label: t('messaging.close.do.not_a_fit'), onSelect: () => act('not_a_fit') },
    ];
}
