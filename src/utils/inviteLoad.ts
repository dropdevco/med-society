import type { InvitePreview } from '../lib/team';

/**
 * What the invitation page (/invite/:token) shows while and after it reads the
 * invitation.
 *
 * `failed` is not the same as an invalid link. `invite_preview` answers an
 * unknown token with `{state: 'invalid'}`, not an error (migration 0020b), so
 * an error or a thrown call means the read itself did not work: offline,
 * throttled, a server error. Telling a doctor "this invitation link isn't
 * valid" then sends them to ask for a new one they do not need.
 */
export type InviteLoad =
    | { kind: 'loading' }
    | { kind: 'failed' }
    | { kind: 'ready'; preview: InvitePreview };

const STATES: readonly string[] = ['valid', 'invalid', 'used', 'revoked', 'expired'] satisfies InvitePreview['state'][];

type PreviewResult ={ data: InvitePreview | null; error: string | null };

/** Reads the invitation through `fetchPreview` and never throws. */
export async function loadInvite(
    token: string,
    fetchPreview: (token: string) => Promise<PreviewResult>,
): Promise<InviteLoad> {
    try {
        const res = await fetchPreview(token);
        if (res.error || !res.data || typeof res.data.state !== 'string') return { kind: 'failed' };
        // A state this page has no words for reads as an invalid link, never as a raw key.
        if (!STATES.includes(res.data.state)) return { kind: 'ready', preview: { state: 'invalid' } };
        return { kind: 'ready', preview: res.data };
    } catch {
        return { kind: 'failed' };
    }
}
