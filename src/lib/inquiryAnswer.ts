import { supabase } from './supabase';

/** Asks api/inquiry-answer to e-mail the patient the clinic's saved answer. Admins only. Resolves to the masked address. */
export async function emailClinicAnswer(inquiryId: string): Promise<string> {
    if (!supabase) throw new Error('Supabase is not configured.');
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error('Sign in again, then retry.');
    let res: Response;
    try {
        res = await fetch('/api/inquiry-answer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
            body: JSON.stringify({ inquiryId }),
        });
    } catch { throw new Error('Could not reach the server. Nothing was sent; try again.'); }
    const body = (await res.json().catch(() => ({}))) as { sentTo?: string; error?: string };
    if (res.ok && body.sentTo) return body.sentTo;
    throw new Error(({
        no_reply: 'Save the clinic’s answer first, then send.',
        no_email: 'This patient left only a phone number and their account has no confirmed e-mail. Call or message them instead.',
        admins_only: 'Only admins can send this.', not_signed_in: 'Sign in again, then retry.', not_found: 'This request no longer exists.',
        not_configured: 'E-mail is not set up on the server. Nothing was sent.', send_failed: 'The e-mail service refused it. Nothing was sent; try again later.',
    } as Record<string, string>)[body.error ?? ''] ?? `Not sent (HTTP ${res.status}). Try again.`);
}
