/**
 * Runs every self-test in scripts/ and prints one line per test.
 *
 *   npx tsx scripts/run-selftests.ts                  # all of them
 *   npx tsx scripts/run-selftests.ts inquiry agent    # only tests whose path contains a word
 *   npx tsx scripts/run-selftests.ts --list           # what would run, without running it
 *   npx tsx scripts/run-selftests.ts --selftest       # checks this runner (no repo tests run)
 *
 * A self-test is any scripts/**\/*-selftest.ts or scripts/**\/selftest.ts, plus
 * `scripts/search-parity.ts --selftest`. New ones are picked up without editing this file.
 * Each runs in its own plain `node --import tsx` process, one after another (several
 * write to scripts/.cache), with stdin closed and a time limit of 120 s
 * (SELFTEST_TIMEOUT_MS overrides it; a test listed in SLOW gets at least its own). A test that hangs is killed and reported as
 * TIMEOUT, never waited on. On a failure the last lines of its output are printed.
 * Exit code 0 when every test passed, 1 otherwise.
 *
 * The runner adds no network access of its own; each test keeps its own rules
 * (the repo's self-tests are written to run without network or secrets).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const TAIL_LINES = 15;

export type Entry = { name: string; file: string; args: string[] };
export type Outcome = { entry: Entry; status: 'PASS' | 'FAIL' | 'TIMEOUT'; ms: number; tail: string };

/** Tests that need longer than the default: the lint check runs ESLint over the whole repo. */
export const SLOW: Record<string, number> = { 'scripts/lint-ratchet-selftest.ts': 360_000 };

/** Extra tests that live in a script with a --selftest flag instead of a *-selftest.ts file. */
const FLAGGED: { file: string; args: string[] }[] = [{ file: 'search-parity.ts', args: ['--selftest'] }];

function isSelftestFile(base: string): boolean {
    return base === 'selftest.ts' || base.endsWith('-selftest.ts');
}

/** Every self-test under `dir`, sorted, skipping caches, node_modules and this runner. */
export function discover(dir: string): Entry[] {
    const found: Entry[] = [];
    const walk = (d: string) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
            if (e.name.startsWith('.') || e.name === 'node_modules') continue;
            const full = join(d, e.name);
            if (e.isDirectory()) walk(full);
            else if (e.isFile() && isSelftestFile(e.name) && full !== SELF) found.push({ name: relative(ROOT, full).split(sep).join('/'), file: full, args: [] });
        }
    };
    walk(dir);
    for (const f of FLAGGED) {
        const full = join(dir, f.file);
        if (readdirSync(dir).includes(f.file)) found.push({ name: `${relative(ROOT, full).split(sep).join('/')} ${f.args.join(' ')}`, file: full, args: f.args });
    }
    return found.sort((a, b) => a.name.localeCompare(b.name));
}

/** Keeps the entries whose name contains any of the words; no words keeps all. */
export function pick(entries: Entry[], words: string[]): Entry[] {
    return words.length ? entries.filter((e) => words.some((w) => e.name.includes(w))) : entries;
}

/**
 * What to show for a test that did not pass: its FAIL / error lines (they are often
 * far from the end of a long output), then its last lines, each line once.
 */
export function digest(out: string): string {
    const lines = out.split('\n');
    const failing = lines.filter((l) => /\bFAIL\b|Error\b/.test(l)).slice(0, TAIL_LINES);
    const last = lines.slice(-5).filter((l) => !failing.includes(l));
    return [...failing, ...(failing.length && last.length ? ['…'] : []), ...last].join('\n');
}

export function runOne(entry: Entry, timeoutMs: number): Outcome {
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    const started = Date.now();
    const r = spawnSync(process.execPath, ['--import', 'tsx', entry.file, ...entry.args], {
        cwd: ROOT,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024 * 1024,
    });
    const ms = Date.now() - started;
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trimEnd();
    const tail = digest(out);
    const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
    const status = timedOut ? 'TIMEOUT' : r.status === 0 ? 'PASS' : 'FAIL';
    return { entry, status, ms, tail: r.error && !timedOut ? `${tail}\n${String(r.error)}`.trim() : tail };
}

function timeoutFromEnv(): number {
    const n = Number(process.env.SELFTEST_TIMEOUT_MS);
    return Number.isFinite(n) && n > 0 ? n : 120_000;
}

/** The command line. Returns the exit code. */
function main(argv: string[]): number {
    if (argv.includes('--selftest')) return selftest();
    const dirAt = argv.indexOf('--dir');
    const dir = dirAt >= 0 && argv[dirAt + 1] ? argv[dirAt + 1] : join(ROOT, 'scripts');
    const words = argv.filter((a, i) => !a.startsWith('--') && !(dirAt >= 0 && i === dirAt + 1));
    const entries = pick(discover(dir), words);
    if (!entries.length) {
        console.log(`no self-tests match ${words.join(' ') || '(any)'}`);
        return 1;
    }
    if (argv.includes('--list')) {
        for (const e of entries) console.log(e.name);
        return 0;
    }
    const timeoutMs = timeoutFromEnv();
    const bad: Outcome[] = [];
    for (const e of entries) {
        const o = runOne(e, Math.max(timeoutMs, SLOW[e.name] ?? 0));
        console.log(`${o.status.padEnd(7)} ${e.name} (${(o.ms / 1000).toFixed(1)} s)`);
        if (o.status !== 'PASS') {
            bad.push(o);
            console.log(o.tail.split('\n').map((l) => `        | ${l}`).join('\n'));
        }
    }
    console.log(`\n${entries.length - bad.length}/${entries.length} self-tests passed`);
    if (bad.length) console.log(`not passing: ${bad.map((o) => `${o.entry.name} (${o.status})`).join(', ')}`);
    return bad.length ? 1 : 0;
}

// ── Self-test of the runner: fixtures in scripts/.cache, run through the real CLI ──
function selftest(): number {
    let failed = 0;
    const check = (label: string, ok: boolean, detail?: unknown) => {
        if (!ok) failed++;
        console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
    };

    const real = discover(join(ROOT, 'scripts')).map((e) => e.name);
    check('finds a *-selftest.ts', real.includes('scripts/agent-selftest.ts'), real);
    check('finds a nested selftest.ts', real.includes('scripts/sources/selftest.ts'), real);
    check('finds search-parity --selftest', real.includes('scripts/search-parity.ts --selftest'), real);
    check('does not run itself', !real.some((n) => n.includes('run-selftests')), real);
    check('skips caches', !real.some((n) => n.includes('/.cache/')), real);
    check('a word narrows the list', pick(discover(join(ROOT, 'scripts')), ['inquiry-selftest']).map((e) => e.name).join() === 'scripts/inquiry-selftest.ts');

    const fx = join(ROOT, 'scripts', '.cache', 'run-selftests');
    rmSync(fx, { recursive: true, force: true });
    mkdirSync(join(fx, 'nested'), { recursive: true });
    writeFileSync(join(fx, 'a-pass-selftest.ts'), "const n: number = 1;\nconsole.log('all checks passed', n);\n");
    writeFileSync(join(fx, 'b-fail-selftest.ts'), "console.log('  ok   first');\nconsole.log(' FAIL  second — got 2');\nprocess.exit(1);\n");
    writeFileSync(join(fx, 'b2-buried-selftest.ts'), "console.log(' FAIL  early check — got 0');\nfor (let i = 0; i < 40; i++) console.log(`  ok   check ${i}`);\nconsole.log('1 check(s) failed');\nprocess.exit(1);\n");
    writeFileSync(join(fx, 'c-hang-selftest.ts'), "console.log('waiting forever');\nsetInterval(() => {}, 1000);\n");
    writeFileSync(join(fx, 'd-throw-selftest.ts'), "throw new Error('boom at load');\n");
    writeFileSync(join(fx, 'e-stdin-selftest.ts'), "process.stdin.on('data', () => {}); process.stdin.on('end', () => console.log('stdin closed'));\n");
    writeFileSync(join(fx, 'nested', 'selftest.ts'), "console.log('nested ok');\n");
    writeFileSync(join(fx, 'helper.ts'), "throw new Error('not a self-test, must not run');\n");

    const cli = (args: string[], timeoutMs: number) => {
        const started = Date.now();
        const r = spawnSync(process.execPath, ['--import', 'tsx', SELF, '--dir', fx, ...args], {
            cwd: ROOT,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, SELFTEST_TIMEOUT_MS: String(timeoutMs) },
            timeout: 60_000,
            killSignal: 'SIGKILL',
        });
        return { code: r.status, out: `${r.stdout}${r.stderr}`, ms: Date.now() - started };
    };

    const listed = cli(['--list'], 2_000);
    const names = listed.out.trim().split('\n');
    check('--list names the fixtures and nothing else', listed.code === 0 && names.length === 7 && !listed.out.includes('helper.ts'), listed.out);

    const all = cli([], 2_000);
    const line = (name: string) => all.out.split('\n').find((l) => l.includes(`${name} (`)) ?? '';
    check('exit code 1 when any test fails', all.code === 1, all.code);
    check('a passing test is PASS', line('a-pass-selftest.ts').startsWith('PASS'), line('a-pass-selftest.ts'));
    check('a failing test is FAIL, with its FAIL line shown', line('b-fail-selftest.ts').startsWith('FAIL') && all.out.includes('| ' + ' FAIL  second — got 2'), all.out);
    check('a FAIL line far from the end is still shown, with the last line', all.out.includes('| ' + ' FAIL  early check — got 0') && all.out.includes('| 1 check(s) failed') && !all.out.includes('ok   check 20'), all.out);
    check('a hanging test is killed and reported TIMEOUT', line('c-hang-selftest.ts').startsWith('TIMEOUT'), line('c-hang-selftest.ts'));
    check('the whole run is not held up by the hang', all.ms < 30_000, `${all.ms} ms`);
    check('a test that throws on load is FAIL with the error', line('d-throw-selftest.ts').startsWith('FAIL') && all.out.includes('boom at load'), all.out);
    check('a test reading stdin gets it closed and passes', line('e-stdin-selftest.ts').startsWith('PASS'), line('e-stdin-selftest.ts'));
    check('a nested selftest.ts runs', line('nested/selftest.ts').startsWith('PASS'), line('nested/selftest.ts'));
    check('the summary counts them', all.out.includes('3/7 self-tests passed'), all.out);

    const one = cli(['a-pass'], 2_000);
    check('exit code 0 when everything picked passes', one.code === 0 && one.out.includes('1/1 self-tests passed'), one.out);
    const none = cli(['no-such-test'], 2_000);
    check('a word matching nothing is an error, not a silent pass', none.code === 1 && none.out.includes('no self-tests match no-such-test'), none.out);

    rmSync(fx, { recursive: true, force: true });
    console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
    return failed ? 1 : 0;
}

process.exit(main(process.argv.slice(2)));
