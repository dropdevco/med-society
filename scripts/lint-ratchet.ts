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
 * The baseline is keyed by path, so renaming or moving a file that has errors
 * fails until --write is run in the same PR. The failure message says so only
 * when a file left the baseline and a new path has exactly its errors, so the
 * advice never covers an error that is really new.
 * Files git tracks count, and so do new files git does not ignore (so a local
 * run sees a file before `git add`); only errors count (the config has no warnings).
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
export type Regression = { file: string; rule: string; before: number; after: number; where: string[]; lines: number[] };
/** file → line numbers added or changed since the base commit; null when the base is not available (e.g. a shallow CI clone). */
export type Changed = Map<string, Set<number>> | null;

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

/** Repo files the check counts: tracked by git, plus untracked files that .gitignore does not exclude. */
export function lintableFiles(root = ROOT): Set<string> {
    const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    return new Set(out.split('\n').filter(Boolean));
}

/**
 * Likely renames: a regressed file that is not in the baseline, paired with a baseline file that has no
 * errors any more and had exactly the same errors per rule. Anything else is a new error, not a move.
 */
export function likelyRenames(baseline: Counts, current: Counts, worse: Regression[]): { from: string; to: string }[] {
    const same = (a: Record<string, number>, b: Record<string, number>) =>
        Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([r, n]) => b[r] === n);
    const gone = Object.keys(baseline).filter((f) => !(f in current));
    const unknown = [...new Set(worse.filter((w) => !(w.file in baseline)).map((w) => w.file))];
    const used = new Set<string>();
    const out: { from: string; to: string }[] = [];
    for (const to of unknown) {
        const from = gone.find((g) => !used.has(g) && same(baseline[g], current[to] ?? {}));
        if (from) { used.add(from); out.push({ from, to }); }
    }
    return out;
}

/** Every (file, rule) whose count went up, with the lines of that rule in that file. */
export function regressions(baseline: Counts, current: Counts, results: EslintFile[] = [], root = ROOT): Regression[] {
    const out: Regression[] = [];
    for (const [file, rules] of Object.entries(current)) {
        for (const [rule, after] of Object.entries(rules)) {
            const before = baseline[file]?.[rule] ?? 0;
            if (after <= before) continue;
            const r = results.find((x) => relative(root, x.filePath).split(sep).join('/') === file);
            const hits = (r?.messages ?? []).filter((m) => m.severity === 2 && ruleOf(m) === rule);
            const where = hits.map((m) => `${file}:${m.line ?? 0}:${m.column ?? 0}  ${m.message.split('\n')[0]}`);
            out.push({ file, rule, before, after, where, lines: hits.map((m) => m.line ?? 0) });
        }
    }
    return out;
}

/** Files whose total error count went down (or that left the list), so the baseline can be lowered. */
export function improvements(baseline: Counts, current: Counts): string[] {
    const total = (c: Counts, f: string) => Object.values(c[f] ?? {}).reduce((a, b) => a + b, 0);
    return Object.keys(baseline).filter((f) => total(current, f) < total(baseline, f)).sort();
}

/** Lines added or changed per file, from `git diff -U0` output. */
export function changedLines(diff: string): Map<string, Set<number>> {
    const out = new Map<string, Set<number>>();
    let file: string | null = null;
    for (const l of diff.split('\n')) {
        if (l.startsWith('+++ ')) { file = l === '+++ /dev/null' ? null : l.slice(4).replace(/^b\//, ''); continue; }
        const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(l);
        if (!h || !file) continue;
        const start = Number(h[1]);
        const n = h[2] === undefined ? 1 : Number(h[2]);
        const set = out.get(file) ?? new Set<number>();
        for (let i = 0; i < n; i++) set.add(start + i);
        out.set(file, set);
    }
    return out;
}

/**
 * What the check prints. The runner (scripts/run-selftests.ts) keeps only lines with FAIL or
 * Error, plus the last 5, so every regression gets its own FAIL line (file, rule, counts, changed
 * lines when known), all before any detail, and the advice for renamed files is a FAIL line too.
 */
export function report(baseline: Counts, current: Counts, worse: Regression[], better: string[], changed: Changed): string[] {
    const sum = (c: Counts) => Object.values(c).flatMap((rules) => Object.values(rules)).reduce((a, b) => a + b, 0);
    const out = [`lint errors: baseline ${sum(baseline)}, now ${sum(current)}`];
    if (better.length) {
        out.push('', `fewer errors than the baseline in ${better.length} file(s); lower it with \`npx tsx scripts/lint-ratchet.ts --write\`:`);
        for (const f of better) out.push(`  ${f}`);
    }
    if (!worse.length) return [...out, '', 'no new lint errors'];

    const isNew = (w: Regression, line: number) => changed?.get(w.file)?.has(line) ?? false;
    out.push('', `FAIL  new lint errors under ${worse.length} file/rule pair(s):`);
    for (const w of worse) {
        const fresh = w.lines.filter((l) => isNew(w, l));
        const at = w.before === 0 ? '' : fresh.length ? `, changed line(s) ${fresh.join(', ')}` : `, ${w.before} of the ${w.after} were already there (run \`npx tsx scripts/lint-ratchet.ts\` with origin/main fetched to see which line is new)`;
        out.push(`FAIL  ${w.file}  ${w.rule}: ${w.before} -> ${w.after}${at}`);
    }
    for (const { from, to } of likelyRenames(baseline, current, worse)) {
        out.push(`FAIL  renamed or moved? ${to} is not in the baseline and has exactly the errors ${from} had, which has none any more. If it was only moved, run \`npx tsx scripts/lint-ratchet.ts --write\` in the same PR.`);
    }
    out.push('', 'Fix the new errors; the baseline only goes down. Run `--write` only for a file that was renamed or moved with the same errors, never to accept a new one.');
    out.push(changed ? 'Every error under that rule in that file; "new" marks lines changed since origin/main:' : 'Every error under that rule in that file, old ones too (origin/main is not available to tell them apart):');
    for (const w of worse) {
        out.push(`  ${w.file}  ${w.rule}: ${w.before} -> ${w.after}`);
        w.where.forEach((line, i) => out.push(`    ${isNew(w, w.lines[i]) ? 'new ' : '    '}${line}`));
    }
    return out;
}

/** Lines changed since the merge base with origin/main (or LINT_BASE_REF), uncommitted edits included. Null when there is no base. */
function changedSinceMain(): Changed {
    try {
        const git = (...a: string[]) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 });
        const base = git('merge-base', 'HEAD', process.env.LINT_BASE_REF || 'origin/main').trim();
        return changedLines(git('diff', '-U0', '--no-color', '--no-ext-diff', base));
    } catch {
        return null;
    }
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
    const current = countErrors(results, ROOT, lintableFiles());
    const sum = (c: Counts) => Object.values(c).flatMap((rules) => Object.values(rules)).reduce((a, b) => a + b, 0);

    if (write) {
        writeFileSync(BASELINE, JSON.stringify(current, null, 2) + '\n');
        console.log(`wrote scripts/lint-baseline.json: ${sum(current)} errors in ${Object.keys(current).length} files`);
        return;
    }

    const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as Counts;
    const worse = regressions(baseline, current, results);
    console.log(report(baseline, current, worse, improvements(baseline, current), worse.length ? changedSinceMain() : null).join('\n'));
    if (worse.length) process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    try { main(); } catch (e) { console.error(`lint-ratchet: ${(e as Error).message}`); process.exit(1); }
}
