/**
 * When someone whose claim was turned down may send a new one, and how the
 * claim page writes that date.
 *
 * The 30 days match the database: submit_claim (migration 0047) refuses a new
 * claim while the rejected one's reviewed_at is less than 30 days old.
 */
export const REJECT_COOLDOWN_DAYS = 30;

/**
 * The date is written in the page's language, not the device's: a Spanish page
 * on a phone set to US English used to say "después del 3/4/2027", which a
 * reader in Mexico takes for 3 April rather than 4 March. The moment is shown in the device's own
 * time zone, which is when the server will take the new claim.
 */
export function claimRetry(reviewedAt: string, language: string, now: number = Date.now()): { canRetry: boolean; date: string } {
    const at = new Date(new Date(reviewedAt).getTime() + REJECT_COOLDOWN_DAYS * 86_400_000);
    const locale = language.toLowerCase().startsWith('es') ? 'es-MX' : 'en-US';
    return { canRetry: at.getTime() <= now, date: at.toLocaleDateString(locale, { dateStyle: 'long' }) };
}
