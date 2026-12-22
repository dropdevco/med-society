import { isCityCentreFallback } from '../utils/contactLocation';

/** The words and judgements of /admin → New listings (migration 0099). No browser or database code: self-tested. */

export type Decision = 'published' | 'declined';

export interface Lookalike { id: string; name: string; city: string | null; status: string; same_phone: boolean; claimed: boolean }

export interface Waiting {
    id: string; name: string; kind: string | null; specialty: string[] | null; country: string | null; city: string | null;
    address: string | null; lat: number; lng: number; phone: string | null; email: string | null; website: string | null;
    description: string | null; source: string | null; sender: string | null; confirmed: boolean | null; sent_at: string | null;
    lookalikes: Lookalike[];
}

export interface Decided {
    id: string; provider_id: string; name: string; city: string | null; status: string; decision: Decision; reason: string | null;
    by: string; decided_at: string; email_to: string | null; email_sent_at: string | null; email_attempts: number; latest: boolean;
}

export interface Queue { waiting: number; pending: Waiting[]; decided: Decided[] }

export const MIN_REASON = 5;
export const MAX_REASON = 500;

/** What the admin should look at before publishing. */
export function warnings(w: Waiting): string[] {
    const out: string[] = [];
    if (w.lookalikes.some((l) => l.same_phone)) out.push('Another listing has the same phone number.');
    else if (w.lookalikes.length) out.push('A listing with a similar name is already there.');
    if (isCityCentreFallback(w.lat, w.lng)) out.push('The map pin is the middle of the city, not the building. Fix it below before publishing.');
    if (!(w.phone || '').trim()) out.push('No phone number.');
    if (w.sender && !w.confirmed) out.push('The sender never confirmed their e-mail address, so we will not write to them.');
    return out;
}

export function sentBy(w: Waiting): string {
    const day = w.sent_at ? ` on ${w.sent_at.slice(0, 10)}` : '';
    if (w.sender) return `Sent by ${w.sender}${day}.`;
    return `Added by us${w.source && w.source !== 'self' ? ` from ${w.source === 'google' ? 'Google' : w.source}` : ''}${day}. Nobody to tell.`;
}

/** The question asked before anything is written. */
export function confirmText(name: string, decision: Decision, tells: string | null): string {
    const what = decision === 'published' ? `Publish ${name}? Visitors will see it.` : `Decline ${name}? It stays hidden.`;
    return `${what} ${tells ? `We will e-mail ${tells}.` : 'Nobody is e-mailed.'}`;
}

export function mailLine(d: Decided): string {
    if (!d.email_to) return 'Nobody to tell';
    if (d.email_sent_at) return `E-mailed ${d.email_to}`;
    if (!d.latest) return 'Not e-mailed: changed before it went';
    if (d.email_attempts >= 5) return `The e-mail to ${d.email_to} failed 5 times`;
    return `E-mail to ${d.email_to} waiting to go`;
}

export function reviewError(message: string): string {
    if (/changed_meanwhile|not_in_queue/.test(message)) return 'Someone changed this listing while you were looking. Here it is as it stands now.';
    if (/need_reason/.test(message)) return 'Say why, in at least a few words. The person is sent this.';
    if (/long_reason/.test(message)) return `Keep the reason under ${MAX_REASON} characters.`;
    if (/not authorized/.test(message)) return 'Your account is not an admin.';
    return message;
}
