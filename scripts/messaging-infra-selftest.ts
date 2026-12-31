// Self-test for messaging's settings on AWS: every setting the API reads reaches it there, and
// messaging/infra/google-calendar.sh saves, keeps and removes the right ones. The real script
// runs against a stand-in for the AWS command line, in a temporary folder. No AWS, no network.
//   npx tsx scripts/messaging-infra-selftest.ts
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (file: string) => readFileSync(join(root, file), 'utf8');
let passed = 0;
function check(label: string, fn: () => void) {
    try { fn(); passed += 1; console.log(`ok   ${label}`); } catch (err) { console.error(`FAIL ${label}\n     ${err instanceof Error ? err.message : err}`); process.exitCode = 1; }
}

const template = read('messaging/infra/messaging.yaml');
const known = JSON.parse(/--argjson known '(\[[^\]]*\])'/.exec(template)![1]!) as string[];
const GOOGLE = ['MESSAGING_GOOGLE_CLIENT_ID', 'MESSAGING_GOOGLE_CLIENT_SECRET', 'MESSAGING_GOOGLE_KEY', 'MESSAGING_GOOGLE_RETURN_URL'];

check('every setting the API reads is passed on by the AWS server, set by it, or only for this computer', () => {
    const reads = new Set([...read('messaging/api/src/config.ts').matchAll(/'((?:MESSAGING|SUPABASE|GHL)_[A-Z_]+)'/g)].map((m) => m[1]!));
    assert.ok(reads.size > 10, 'the settings are still found in config.ts');
    const unit = new Set([...template.matchAll(/Environment=([A-Z_]+)=/g)].map((m) => m[1]!));
    const local = ['MESSAGING_DEMO', 'MESSAGING_DEV'];
    assert.deepEqual([...reads].filter((n) => !known.includes(n) && !unit.has(n) && !local.includes(n)), []);
    assert.ok(!known.some((n) => local.includes(n)), 'the demo can\'t be turned on there');
});

const [ID, SECRET] = ['123-abc.apps.googleusercontent.com', 'invented-secret-0123456789'];
/** The scripts in a folder of their own, with stand-ins for Google and for an `aws` that keeps settings as files and runs what is sent to the server on a copy of run.sh. */
function setup(saved: Record<string, string> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'infra-'));
    const [infra, bin, store] = [join(dir, 'repo/messaging/infra'), join(dir, 'bin'), join(dir, 'store')];
    for (const d of [infra, bin, store]) mkdirSync(d, { recursive: true });
    for (const f of ['common.sh', 'google-calendar.sh', 'settings.sh']) cpSync(join(root, 'messaging/infra', f), join(infra, f));
    writeFileSync(join(infra, 'target.env'), 'AWS_PROFILE=test\nMESSAGING_ACCOUNT_ID=123456789012\nMESSAGING_REGION=us-west-2\nMESSAGING_API_DOMAIN=api.test\nMESSAGING_ALERT_EMAIL=a@b.test\n');
    for (const [k, v] of Object.entries(saved)) writeFileSync(join(store, k), v);
    // As a server made before this feature has it.
    writeFileSync(join(dir, 'run.sh'), `#!/bin/bash\nknown='${JSON.stringify(known.filter((n) => !GOOGLE.includes(n)))}'\n`);
    writeFileSync(join(bin, 'aws'), `#!${process.execPath}
const fs = require('fs'), { spawnSync } = require('child_process');
const a = process.argv.slice(2), dir = ${JSON.stringify(dir)}, at = (n) => dir + '/store/' + n.split('/').pop(), opt = (k) => a[a.indexOf(k) + 1];
const has = (w) => a.includes(w), stop = (m) => { console.error(m); process.exit(254); };
if (has('get-caller-identity')) console.log('123456789012');
else if (has('describe-stacks')) console.log('i-1');
else if (has('put-parameter')) {
    const p = JSON.parse(fs.readFileSync(opt('--cli-input-json').slice(7), 'utf8'));
    if (process.env.REFUSE && p.Name.endsWith(process.env.REFUSE)) stop('AccessDenied');
    fs.appendFileSync(dir + '/log', 'put ' + p.Name.split('/').pop() + ' ' + p.Type + '\\n'); fs.writeFileSync(at(p.Name), p.Value);
} else if (has('delete-parameter')) { if (!fs.existsSync(at(opt('--name')))) stop('ParameterNotFound'); fs.rmSync(at(opt('--name'))); }
else if (has('get-parameters')) console.log(a.filter((x) => x.startsWith('/medsociety/') && fs.existsSync(at(x))).length);
else if (has('get-parameter')) { if (!fs.existsSync(at(opt('--name')))) stop('ParameterNotFound'); console.log(fs.readFileSync(at(opt('--name')), 'utf8')); }
else if (has('send-command')) {
    if (process.env.DOWN) stop('InvalidInstanceId');
    const cmd = JSON.parse(opt('--parameters').replace('commands=', ''))[0];
    const code = Buffer.from(/^echo (\\S+) \\| base64 -d \\| bash$/.exec(cmd)[1], 'base64').toString().replace('/opt/messaging/run.sh', dir + '/run.sh');
    const r = spawnSync('bash', ['-c', process.platform === 'darwin' ? code.replace('sed -i ', "sed -i '' ") : code], { encoding: 'utf8' });
    fs.writeFileSync(dir + '/said', (r.status ? 'Failed' : 'Success') + ' ' + r.stdout + r.stderr); console.log('c-1');
} else if (has('get-command-invocation')) console.log(fs.readFileSync(dir + '/said', 'utf8'));
`);
    // Google, as it answered on 30 Dec 2026: the client and its secret, then the address people come back to.
    writeFileSync(join(bin, 'curl'), `#!${process.execPath}
const fs = require('fs'), a = process.argv.slice(2), url = a.at(-1), how = process.env.GOOGLE || '';
fs.appendFileSync(${JSON.stringify(join(dir, 'asked'))}, a.join(' ') + '\\n');
if (how === 'down') { console.error('no connection'); process.exit(28); }
if (url === 'https://oauth2.googleapis.com/token') {
    const q = new URLSearchParams(fs.readFileSync(0, 'utf8'));
    const known = q.get('client_id') === ${JSON.stringify(ID)} && q.get('client_secret').startsWith(${JSON.stringify(SECRET)});
    console.log(JSON.stringify(how === 'odd' ? { error: 'server_error' } : known ? { error: 'invalid_grant', error_description: 'Malformed auth code.' } : { error: 'invalid_client' }));
} else {
    const u = new URL(url), listed = u.host === 'accounts.google.com' && u.searchParams.get('client_id') === ${JSON.stringify(ID)} && u.searchParams.get('redirect_uri') === 'https://site.test/appointments/google';
    process.stdout.write('https://accounts.google.com/' + (listed ? 'v3/signin/identifier' : 'signin/oauth/error?authError=x'));
}
`);
    chmodSync(join(bin, 'curl'), 0o755);
    chmodSync(join(bin, 'aws'), 0o755);
    return {
        run: (arg: string, answers: string[] = [], env: Record<string, string> = {}, script = 'google-calendar.sh') => {
            const r = spawnSync('bash', [join(infra, script), arg], { input: answers.map((x) => `${x}\n`).join(''), encoding: 'utf8', env: { ...process.env, ...env, PATH: `${bin}:${process.env.PATH}` } });
            return { ok: r.status === 0, said: r.stdout + r.stderr };
        },
        saved: () => Object.fromEntries(readdirSync(store).sort().map((k) => [k, readFileSync(join(store, k), 'utf8')])),
        log: () => (existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8').trim().split('\n') : []),
        serverKnows: () => JSON.parse(/known='(.*)'/.exec(readFileSync(join(dir, 'run.sh'), 'utf8'))![1]!) as string[],
        asked: () => (existsSync(join(dir, 'asked')) ? readFileSync(join(dir, 'asked'), 'utf8') : ''),
        done: () => rmSync(dir, { recursive: true, force: true }),
    };
}
const SITE = { MESSAGING_SITE_URL: 'https://site.test' };

check('turned on: the four settings are saved, the secret and the key encrypted, and an older server learns to pass them on', () => {
    const s = setup(SITE);
    try {
        const r = s.run('on', [ID, SECRET]);
        assert.ok(r.ok, r.said);
        const now = s.saved();
        assert.deepEqual([now.MESSAGING_GOOGLE_CLIENT_ID, now.MESSAGING_GOOGLE_CLIENT_SECRET, now.MESSAGING_GOOGLE_RETURN_URL], [ID, SECRET, 'https://site.test/appointments/google']);
        assert.equal(Buffer.from(now.MESSAGING_GOOGLE_KEY!, 'base64').length, 32);
        assert.deepEqual(s.log(), ['put MESSAGING_GOOGLE_KEY SecureString', 'put MESSAGING_GOOGLE_RETURN_URL String', 'put MESSAGING_GOOGLE_CLIENT_SECRET SecureString', 'put MESSAGING_GOOGLE_CLIENT_ID String']);
        assert.deepEqual([...s.serverKnows()].sort(), [...known].sort());
        assert.ok(!r.said.includes(SECRET) && !r.said.includes(now.MESSAGING_GOOGLE_KEY!), 'neither is printed');
        assert.ok(s.asked().includes('oauth2.googleapis.com/token') && s.asked().includes('accounts.google.com') && !s.asked().includes(SECRET), 'Google is asked, and the secret is never an argument other programs can see');
        // Again, with a new secret: clinics stay connected, and the server isn't told twice.
        assert.ok(s.run('on', [ID, `${SECRET}-new`]).ok);
        assert.deepEqual([s.saved().MESSAGING_GOOGLE_KEY, s.saved().MESSAGING_GOOGLE_CLIENT_SECRET, s.serverKnows().length], [now.MESSAGING_GOOGLE_KEY, `${SECRET}-new`, known.length]);
        // Off: only the client goes.
        assert.ok(s.run('off').ok);
        assert.deepEqual(Object.keys(s.saved()), ['MESSAGING_GOOGLE_KEY', 'MESSAGING_GOOGLE_RETURN_URL', 'MESSAGING_SITE_URL']);
        assert.ok(s.run('off').ok, 'off when it is off is fine');
    } finally { s.done(); }
});
check('a wrong answer, no site address or a server that is stopped changes nothing', () => {
    for (const [saved, answers, env] of [[SITE, ['not-a-client', SECRET], {}], [SITE, [ID, 'short'], {}], [SITE, [ID, ''], {}], [{}, [ID, SECRET], {}], [SITE, [ID, SECRET], { DOWN: '1' }]] as const) {
        const s = setup(saved);
        try {
            const r = s.run('on', [...answers], env);
            assert.ok(!r.ok && /othing was changed|No setting was changed/.test(r.said), r.said);
            assert.deepEqual(s.saved(), saved);
        } finally { s.done(); }
    }
    const s = setup(SITE);
    try { assert.ok(!s.run('').ok); assert.deepEqual(s.saved(), SITE); } finally { s.done(); }
});
check('Google is asked first: a wrong secret, an address it doesn\'t list or no answer changes nothing, and says which', () => {
    const www = { MESSAGING_SITE_URL: 'https://www.site.test' };
    for (const [saved, answers, env, why] of [
        [SITE, [ID, 'another-secret-0123456789'], {}, /doesn't accept this client ID and secret/], [SITE, ['999-x.apps.googleusercontent.com', SECRET], {}, /doesn't accept this client ID and secret/],
        [www, [ID, SECRET], {}, /doesn't list that redirect address/], [SITE, [ID, SECRET], { GOOGLE: 'down' }, /Couldn't check the client/], [SITE, [ID, SECRET], { GOOGLE: 'odd' }, /Couldn't check the client/],
    ] as const) {
        const s = setup(saved);
        try {
            const r = s.run('on', [...answers], env);
            assert.ok(!r.ok && why.test(r.said) && r.said.includes('Nothing was changed'), r.said);
            assert.deepEqual([s.saved(), s.serverKnows().some((n) => GOOGLE.includes(n))], [saved, false]);
        } finally { s.done(); }
    }
});
check('stopped between the secret and the client\'s id, it says the API may not start', () => {
    const s = setup(SITE);
    try {
        const r = s.run('on', [ID, SECRET], { REFUSE: 'CLIENT_ID' });
        assert.ok(!r.ok && r.said.includes('Stopped before the end'), r.said);
    } finally { s.done(); }
});
check('settings.sh leaves Google Calendar as it is, and takes test recipients away when alerts go off', () => {
    const google = { MESSAGING_GOOGLE_CLIENT_ID: ID, MESSAGING_GOOGLE_CLIENT_SECRET: SECRET };
    const s = setup({ ...google, MESSAGING_ALERTS_SEND: 'on', MESSAGING_ALERTS_TEST_EMAIL: 'a@b.test' });
    try {
        const r = s.run('', ['https://x.supabase.test', 'anon', '', 'off'], {}, 'settings.sh');
        assert.ok(r.ok, r.said);
        assert.deepEqual(s.saved(), { ...google, MESSAGING_ALERTS_SEND: 'off', MESSAGING_SITE_URL: 'https://medsociety.one', SUPABASE_ANON_KEY: 'anon', SUPABASE_URL: 'https://x.supabase.test' });
    } finally { s.done(); }
});
if (!process.exitCode) console.log(`all ${passed} checks passed`);
