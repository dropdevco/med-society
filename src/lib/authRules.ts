/**
 * What went wrong signing in or up, and what a failed e-mail link looks like.
 * No browser or database code: checked by scripts/signin-selftest.ts.
 */

export type AuthProblem =
    | 'not_configured' | 'invalid_credentials' | 'user_exists' | 'email_not_confirmed'
    | 'rate_limited' | 'weak_password' | 'bad_email' | 'network' | 'unknown';

/** Supabase's English message, sorted into the cases a screen has its own words for. */
export function authProblem(message: string): AuthProblem {
    const m = message.toLowerCase();
    if (m.includes('not configured')) return 'not_configured';
    if (m.includes('invalid login credentials')) return 'invalid_credentials';
    if (m.includes('already registered') || m.includes('already been registered') || m.includes('already exists')) return 'user_exists';
    if (m.includes('email not confirmed')) return 'email_not_confirmed';
    if (m.includes('rate limit') || m.includes('security purposes') || m.includes('too many')) return 'rate_limited';
    if (m.includes('password')) return 'weak_password';
    if (m.includes('email') && (m.includes('invalid') || m.includes('validate'))) return 'bad_email';
    if (m.includes('fetch') || m.includes('network')) return 'network';
    return 'unknown';
}

/** The i18n key of the words for each of those, on our own sign-in and reset pages. */
export const PROBLEM_KEY: Record<AuthProblem, string> = {
    invalid_credentials: 'account.errCredentials',
    email_not_confirmed: 'account.errNotConfirmed',
    rate_limited: 'account.errRateLimited',
    user_exists: 'account.errUserExists',
    weak_password: 'account.errWeakPassword',
    bad_email: 'account.emailInvalid',
    network: 'account.errNetwork',
    not_configured: 'account.errUnknown',
    unknown: 'account.errUnknown',
};

/** Supabase sends someone whose e-mail link is used up or too old back with error_code=otp_expired. */
export function isExpiredLink(hash: string, search: string): boolean {
    return [hash.replace(/^#/, ''), search].some((part) => new URLSearchParams(part).get('error_code') === 'otp_expired');
}

/** The address without that error, keeping everything else it carried. */
export function withoutLinkError(search: string): string {
    const q = new URLSearchParams(search);
    for (const k of ['error', 'error_code', 'error_description']) q.delete(k);
    const rest = q.toString();
    return rest ? `?${rest}` : '';
}

/**
 * Where to move someone arriving from an e-mail link before the app starts: a
 * dead link goes to the sign-in page, remembering where it was taking them; a
 * reset link goes to the new-password page. Null for every other address.
 */
export function linkLanding(pathname: string, search: string, hash: string): string | null {
    // A reset link that fell back to another page (the address was not on Supabase's
    // list): carry its one-time session to the page that asks for the new password.
    if (pathname !== '/reset-password' && new URLSearchParams(hash.replace(/^#/, '')).get('type') === 'recovery') return `/reset-password${search}${hash}`;
    if (!isExpiredLink(hash, search)) return null;
    const rest = withoutLinkError(search);
    // The reset page has its own words for this.
    if (pathname === '/reset-password') return pathname + rest;
    const next = pathname === '/login' ? new URLSearchParams(search).get('next') : pathname === '/' && !rest ? null : pathname + rest;
    return `/login?link=expired${next ? `&next=${encodeURIComponent(next)}` : ''}`;
}

/** Supabase refuses a second e-mail to one address sooner than this. */
export const RESEND_WAIT_SECONDS = 60;
