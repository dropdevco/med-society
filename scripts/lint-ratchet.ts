/**
 * Lint may not get worse. `npm run lint` has known errors on main, so CI cannot
 * simply require it to pass; instead this compares the error count per file and
 * per rule with scripts/lint-baseline.json and fails when any of them goes up.
 *
 *   npx tsx scripts/lint-ratchet.ts           # check
 *   npx tsx scripts/lint-ratchet.ts --write   # rewrite the baseline from the current tree
 *
 * CI runs the check through scripts/lint-ratchet-selftest.ts, which the
 * Self-tests job picks up with every other *-selftest.ts.
 *
 * Fixing errors never fails the check; it prints the files that improved so the
 * baseline can be lowered with --write in the same PR. Raising the baseline by
 * hand is possible, and shows up in review as a diff to lint-baseline.json.
 * Only files tracked by git count, and only errors (the config has no warnings).
 * ESLint runs with a time limit (LINT_TIMEOUT_MS, default 300 s) and the check
 * fails, never hangs, when it is reached.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BASELINE = fileURLToPath(new URL('./lint-baseline.json', import.meta.url));

/** file → rule → error count. A parse error has no rule and counts as "parse-error". */
export type Counts = Record<string, Record<string, number>>;
export type EslintMessage = { ruleId: string | null; severity: number; line?: number; column?: number; message: string };
export type EslintFile = { filePath: string; messages: EslintMessage[] };
export type Regression = { file: string; rule: string; before: number; after: number; where: string[] };

const ruleOf = (m: EslintMessage) => m.ruleId ?? 'parse-error';

/** Error counts from ESLint's JSON output, keyed by repo-relative path, limited to `tracked` files. */
export function countErrors(results: EslintFile[], root: string, tracked: Set<string>): Counts {
    const counts: Counts = {};
    for (const r of results) {
        const file = relative(root, r.filePath).split(sep).join('/');
        if (!tracked.has(file)) continue;
        for (const m of r.messages) {
            if (m.severity !== 2) continue;
            const rule = ruleOf(m);
            (counts[file] ??= {})[rule] = (counts[file]?.[rule] ?? 0) + 1;
        }
    }
    return sorted(counts);
}

/** Every (file, rule) whose count went up, with the lines of that rule in that file. */
export function regressions(baseline: Counts, current: Counts, results: EslintFile[] = [], root = ROOT): Regression[] {
    const out: Regression[] = [];
    for (const [file, rules] of Object.entries(current)) {
        for (const [rule, after] of Object.entries(rules)) {
            const before = baseline[file]?.[rule] ?? 0;
            if (after <= before) continue;
            const r = results.find((x) => relative(root, x.filePath).split(sep).join('/') === file);
            const where = (r?.messages ?? [])
                .filter((m) => m.severity === 2 && ruleOf(m) === rule)
                .map((m) => `${file}:${m.line ?? 0}:${m.column ?? 0}  ${m.message.split('\n')[0]}`);
            out.push({ file, rule, before, after, where });
        }
    }
    return out;
}

/** Files whose total error count went down (or that left the list), so the baseline can be lowered. */
export function improvements(baseline: Counts, current: Counts): string[] {
    const total = (c: Counts, f: string) => Object.values(c[f] ?? {}).reduce((a, b) => a + b, 0);
    return Object.keys(baseline).filter((f) => total(current, f) < total(baseline, f)).sort();
}

export function sorted(c: Counts): Counts {
    const out: Counts = {};
    for (const f of Object.keys(c).sort()) {
        out[f] = {};
        for (const r of Object.keys(c[f]).sort()) out[f][r] = c[f][r];
    }
    return out;
}

/** Runs a linter that prints ESLint JSON on stdout. Throws on a timeout or a crash (exit code other than 0 or 1). */
export function runLinter(cmd: string, args: string[], timeoutMs: number, cwd = ROOT): EslintFile[] {
    const res = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    if (res.error && (res.error as NodeJS.ErrnoException).code === 'ETIMEDOUT') throw new Error(`eslint did not finish within ${timeoutMs} ms`);
    if (res.error) throw res.error;
    if (res.signal) throw new Error(`eslint was stopped by ${res.signal}`);
    if (res.status !== 0 && res.status !== 1) throw new Error(`eslint crashed (exit ${res.status}): ${res.stderr.trim().split('\n').slice(-5).join('\n')}`);
    return JSON.parse(res.stdout) as EslintFile[];
}

function main() {
    const write = process.argv.includes('--write');
    const timeoutMs = Number(process.env.LINT_TIMEOUT_MS) || 300_000;
    const eslintBin = fileURLToPath(new URL('../node_modules/eslint/bin/eslint.js', import.meta.url));
    const results = runLinter(process.execPath, [eslintBin, '.', '-f', 'json'], timeoutMs);
    const tracked = new Set(execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean));
    const current = countErrors(results, ROOT, tracked);
    const sum = (c: Counts) => Object.values(c).flatMap((rules) => Object.values(rules)).reduce((a, b) => a + b, 0);

    if (write) {
        writeFileSync(BASELINE, JSON.stringify(current, null, 2) + '\n');
        console.log(`wrote scripts/lint-baseline.json: ${sum(current)} errors in ${Object.keys(current).length} files`);
        return;
    }

    const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as Counts;
    const worse = regressions(baseline, current, results);
    const better = improvements(baseline, current);
    console.log(`lint errors: baseline ${sum(baseline)}, now ${sum(current)}`);
    if (better.length) {
        console.log(`\nfewer errors than the baseline in ${better.length} file(s); lower it with \`npx tsx scripts/lint-ratchet.ts --write\`:`);
        for (const f of better) console.log(`  ${f}`);
    }
    if (worse.length) {
        console.log('\nNEW lint errors (fix them; the baseline only goes down):');
        for (const w of worse) {
            console.log(`  ${w.file}  ${w.rule}: ${w.before} -> ${w.after}`);
            for (const line of w.where) console.log(`    ${line}`);
        }
        process.exit(1);
    }
    console.log('\nno new lint errors');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    try { main(); } catch (e) { console.error(`lint-ratchet: ${(e as Error).message}`); process.exit(1); }
}
