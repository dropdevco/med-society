/**
 * The invitation page (/invite/:token) tells "the read failed" apart from
 * "this link is not valid".
 *
 *   npx tsx scripts/invite-load-selftest.ts
 *
 * `loadInvite` is what InvitePage calls with the real `invitePreview`; the last
 * check reads the page source to make sure that is still so, and that the
 * failed state offers Try again. No network, no secrets.
 */
import { readFileSync } from 'node:fs';
import { loadInvite } from '../src/utils/inviteLoad';
import { createClient } from '@supabase/supabase-js';
import type { InvitePreview } from '../src/lib/team';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      ${detail}`}`);
    if (!ok) failures++;
}

const answer = (data: InvitePreview | null, error: string | null = null) => async () => ({ data, error });

const valid: InvitePreview = { state: 'valid', email: 'dr@example.com', role: 'staff', kind: 'team', clinic_name: 'Clínica Demo' };

{
    const r = await loadInvite('tok', answer(valid));
    check('a valid invitation is shown', r.kind === 'ready' && r.preview === valid, JSON.stringify(r));
}
for (const state of ['invalid', 'used', 'revoked', 'expired'] as const) {
    const r = await loadInvite('tok', answer({ state }));
    check(`an invitation in state "${state}" keeps its own message`, r.kind === 'ready' && r.preview.state === state, JSON.stringify(r));
}
{
    const r = await loadInvite('tok', answer(null, 'unknown'));
    check('a database error is "failed", not "invalid" (offers Try again)', r.kind === 'failed', JSON.stringify(r));
}
{
    // Offline, the way it really arrives: the installed postgrest-js catches the
    // rejected fetch and *returns* { error }, it does not throw. `call()` in
    // src/lib/team.ts then passes { data: null, error: errorCode(message) } on,
    // and errorCode() is never empty ('unknown' for a fetch failure), so any
    // error string stands in for it here. (team.ts itself cannot be imported
    // under plain tsx: it pulls in import.meta.env via src/lib/supabase.ts.)
    const offline = createClient('http://offline.invalid', 'anon-key-not-used', {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: async () => { throw new TypeError('Failed to fetch'); } },
    });
    const { data, error } = await offline.rpc('invite_preview', { p_token: 'tok' });
    check('offline: supabase rpc returns an error, it does not throw', data === null && !!error, JSON.stringify(error));
    check('offline: the error is the fetch failure, not a database answer', /Failed to fetch/.test(error?.message ?? ''), error?.message);
    const asCall = error ? { data: null, error: 'unknown' } : { data: data as InvitePreview | null, error: null };
    const r = await loadInvite('tok', async () => asCall);
    check('offline (real postgrest-js result) is "failed", not "invalid"', r.kind === 'failed', JSON.stringify(r));
}
{
    const r = await loadInvite('tok', async () => { throw new TypeError('Failed to fetch'); });
    check('a call that throws (defensive) is "failed", not stuck on Loading', r.kind === 'failed', JSON.stringify(r));
}
{
    const r = await loadInvite('tok', answer(null));
    check('no data and no error is "failed"', r.kind === 'failed', JSON.stringify(r));
}
{
    const r = await loadInvite('tok', answer({ state: 'paused' } as unknown as InvitePreview));
    check('a state the page has no words for reads as invalid, not a raw i18n key', r.kind === 'ready' && r.preview.state === 'invalid', JSON.stringify(r));
}
{
    let seen = '';
    await loadInvite('abc123', async (t) => { seen = t; return { data: valid, error: null }; });
    check('the token from the URL is the one looked up', seen === 'abc123', seen);
}

{
    const page = readFileSync(new URL('../src/pages/InvitePage.tsx', import.meta.url), 'utf8');
    check('InvitePage reads the invitation through loadInvite(token, invitePreview)', /loadInvite\(token,\s*invitePreview\)/.test(page));
    check('InvitePage re-reads on Try again (attempt is an effect dependency)', /\[token,\s*attempt\]/.test(page));
    check('the failed screen has a Try again button', /kind === 'failed'[\s\S]{0,600}inquiry\.retry/.test(page));
    check('InvitePage no longer turns a failed read into { state: invalid }', !/res\.data \?\? \{ state: 'invalid' \}/.test(page));
}

{
    const en = JSON.parse(readFileSync(new URL('../src/i18n/locales/en.json', import.meta.url), 'utf8'));
    const es = JSON.parse(readFileSync(new URL('../src/i18n/locales/es.json', import.meta.url), 'utf8'));
    for (const [ns, key] of [['team', 'err'], ['inquiry', 'retry']] as const) {
        const a = key === 'err' ? en[ns]?.err?.unknown : en[ns]?.[key];
        const b = key === 'err' ? es[ns]?.err?.unknown : es[ns]?.[key];
        check(`${ns}.${key === 'err' ? 'err.unknown' : key} exists in EN and ES`, typeof a === 'string' && typeof b === 'string' && a !== b, `${a} / ${b}`);
    }
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall invite-load checks passed');
process.exit(failures ? 1 : 0);
