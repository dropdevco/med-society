/**
 * Admin → Inquiries → "E-mail the feedback link" (api/visit-feedback-ask.ts):
 * when the button is offered, and the admin's words for each refusal. Pure, so
 * scripts/visit-feedback-ask-selftest.ts checks it without a browser.
 */

/** Why the server refused, in the words the admin sees. */
export const ASK_ERRORS: Record<string, string> = {
    off: 'The feedback form is switched off on the server (VITE_VISIT_FEEDBACK). Nothing was sent.',
    no_date: 'No appointment date is saved for this question (Admin → Trip requests). Nothing was sent.',
    not_yet: 'The appointment day has not come yet on the clinic’s clock. Send this after the visit.',
    no_show: 'This visit is marked as a no-show. Clear that mark first if the patient did go.',
    no_clinic: 'This question names no clinic, so there is no page for the form. Nothing was sent.',
    no_email: 'This patient left only a phone number and their account has no confirmed e-mail. Copy the link and message them instead.',
    admins_only: 'Only admins can send this.', not_signed_in: 'Sign in again, then retry.', not_found: 'This question no longer exists.',
    not_configured: 'E-mail is not set up on the server. Nothing was sent.', send_failed: 'The e-mail service refused it. Nothing was sent; try again later.',
};

/**
 * The button shows only when the server would send: a clinic, a saved date that
 * has come (`today` on the clinic's clock, YYYY-MM-DD), and no no-show mark.
 * The server checks the same things again with what is saved.
 */
export function canAskFeedback(r: { provider_id: string | null; appointment_on: string | null; visit_outcome?: string | null }, today: string): boolean {
    return !!r.provider_id && !!r.appointment_on && r.appointment_on <= today && r.visit_outcome !== 'no_show';
}
