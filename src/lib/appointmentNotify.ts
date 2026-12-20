import { supabase } from './supabase';

/**
 * Appointment reminders: the admin's "Send a reminder" button and its
 * "Visits today or tomorrow" view. Off unless VITE_APPOINTMENT_REMINDERS=on;
 * the server refuses reminders on its own unless APPOINTMENT_REMINDERS=on.
 */
export const APPOINTMENT_REMINDERS_ON = import.meta.env?.VITE_APPOINTMENT_REMINDERS === 'on';

/**
 * Asks api/appointment-notify to e-mail the patient the appointment saved for
 * their question (`confirm`), or the same details again as a reminder before
 * the visit (`reminder`). Admins only (the function checks). Resolves to the
 * masked address it went to, or throws with a sentence the admin can act on.
 */
export async function emailAppointment(inquiryId: string, kind: 'confirm' | 'reminder' = 'confirm'): Promise<string> {
    if (!supabase) throw new Error('Supabase is not configured.');
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error('Sign in again, then retry.');
    let res: Response;
    try {
        res = await fetch('/api/appointment-notify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
            body: JSON.stringify({ inquiryId, kind }),
        });
    } catch {
        throw new Error('Could not reach the server. Nothing was sent; try again.');
    }
    const body = (await res.json().catch(() => ({}))) as { sentTo?: string; error?: string };
    if (res.ok && body.sentTo) return body.sentTo;
    throw new Error(APPOINTMENT_ERRORS[body.error ?? ''] ?? `Not sent (HTTP ${res.status}). Try again.`);
}

const APPOINTMENT_ERRORS: Record<string, string> = {
    no_date: 'Save a date first, then send.',
    past_date: "This appointment day has already passed on the clinic's clock. No reminder was sent.",
    closed: 'This request is closed, so no reminder was sent. Reopen it first if the visit is still on.',
    reminders_off: 'Reminders are switched off on the server (APPOINTMENT_REMINDERS). Nothing was sent.',
    no_email: 'This patient left only a phone number and their account has no confirmed e-mail. Call or message them instead.',
    admins_only: 'Only admins can send this.',
    not_signed_in: 'Sign in again, then retry.',
    not_found: 'This request no longer exists.',
    not_configured: 'E-mail is not set up on the server (the GoHighLevel token is missing). Nothing was sent.',
    send_failed: 'The e-mail service refused it. Nothing was sent; try again later.',
};
