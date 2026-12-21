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
    no_show: 'This visit is marked as a no-show for the date saved now. Clear that mark first if the patient did go.',
    rescheduled: 'This visit is marked as rescheduled for the date saved now. Save the new date in Trip requests first.',
    no_clinic: 'This question names no clinic, so there is no page for the form. Nothing was sent.',
    no_account: 'This question has no patient account, so the form cannot open for them. Nothing was sent.',
    no_email: 'This patient left only a phone number and their account has no confirmed e-mail. Copy the link and message them instead.',
    admins_only: 'Only admins can send this.', not_signed_in: 'Sign in again, then retry.', not_found: 'This question no longer exists.',
    not_configured: 'E-mail is not set up on the server. Nothing was sent.', send_failed: 'The e-mail service refused it. Nothing was sent; try again later.',
};

/**
 * The day the button counts from (YYYY-MM-DD). The server reads the clinic's
 * region and asks that region's clock (api/appointment-notify.ts `clinicToday`):
 * Tijuana for `sandiego-tijuana` and for an unknown region, Denver for
 * `elpaso-juarez`. Queue rows carry no region, so the button uses Tijuana, the
 * westernmost of the two: its date is never ahead of the server's, so the button
 * never shows while the server would answer `not_yet`. For an El Paso / Juárez
 * clinic it appears up to an hour after the server would already allow it.
 * Not `clinicToday` from inquiryQueue.ts, which is always Denver.
 */
export function askToday(now: number = Date.now()): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Tijuana', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
}

/**
 * The team marked the visit on the date saved now as a no-show or as moved, so
 * there is nothing to ask about. A mark left from an earlier date (migration 0080
 * keeps it when the date changes) does not count. Same rule as
 * `_review_visit_missed` (migration 0090) and `currentVisit` (inquiryQueue.ts);
 * api/visit-feedback-ask.ts `visitMissed` repeats it because api/ cannot import src/.
 */
export function visitMissed(outcome: string | null | undefined, outcomeOn: string | null | undefined, appointmentOn: string | null | undefined): 'no_show' | 'rescheduled' | null {
    if (!appointmentOn || outcomeOn !== appointmentOn) return null;
    return outcome === 'no_show' || outcome === 'rescheduled' ? outcome : null;
}

/**
 * The button shows only when the server would send: a clinic, a saved date that
 * has come on the button's clock (`askToday`), and no no-show or "rescheduled"
 * mark for that date. The server checks the same things again with what is saved.
 */
export function canAskFeedback(
    r: { provider_id: string | null; appointment_on: string | null; visit_outcome?: string | null; visit_outcome_on?: string | null },
    now: number = Date.now(),
): boolean {
    return !!r.provider_id && !!r.appointment_on && r.appointment_on <= askToday(now) && !visitMissed(r.visit_outcome, r.visit_outcome_on, r.appointment_on);
}
