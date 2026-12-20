/**
 * Checks the lint ratchet's rules on made-up ESLint output, then runs the real
 * check on this checkout (about 35 s), so a new lint error fails the self-tests.
 *   npx tsx scripts/lint-ratchet-selftest.ts
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedLines, countErrors, improvements, lintableFiles, regressions, report, runLinter, type Counts, type EslintFile } from './lint-ratchet';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};

const ROOT = '/repo';
const err = (ruleId: string | null, line = 1) => ({ ruleId, severity: 2, line, column: 1, message: `${ruleId ?? 'Parsing error'}\nmore` });
const results: EslintFile[] = [
    { filePath: '/repo/src/a.ts', messages: [err('no-any', 3), err('no-any', 9), { ...err('no-any'), severity: 1 }] },
    { filePath: '/repo/src/b.tsx', messages: [err(null, 4)] },
    { filePath: '/repo/factory-repo/x.ts', messages: [err('no-any')] },
    { filePath: '/repo/src/clean.ts', messages: [] },
];
const tracked = new Set(['src/a.ts', 'src/b.tsx', 'src/clean.ts']);

// countErrors
const counts = countErrors(results, ROOT, tracked);
check('counts errors per file and rule', counts['src/a.ts']?.['no-any'] === 2, counts);
check('warnings do not count', counts['src/a.ts']?.['no-any'] === 2);
check('a parse error counts as "parse-error"', counts['src/b.tsx']?.['parse-error'] === 1, counts);
check('files git does not track are left out', !('factory-repo/x.ts' in counts), Object.keys(counts));
check('clean files are left out', !('src/clean.ts' in counts));

// regressions
const base: Counts = { 'src/a.ts': { 'no-any': 2 }, 'src/b.tsx': { 'parse-error': 1 } };
check('same counts: no regression', regressions(base, counts).length === 0);
const worse = regressions({ 'src/a.ts': { 'no-any': 1 }, 'src/b.tsx': { 'parse-error': 1 } }, counts, results, ROOT);
check('one more error in a file: regression', worse.length === 1 && worse[0].before === 1 && worse[0].after === 2, worse);
check('the regression lists every line of that rule, first message line only', worse[0]?.where.join('|') === 'src/a.ts:3:1  no-any|src/a.ts:9:1  no-any', worse[0]?.where);
const fresh = regressions({ 'src/a.ts': { 'no-any': 2 } }, counts);
check('an error in a file not in the baseline: regression', fresh.length === 1 && fresh[0].file === 'src/b.tsx' && fresh[0].before === 0, fresh);
const otherRule = regressions({ 'src/a.ts': { 'other-rule': 5 }, 'src/b.tsx': { 'parse-error': 1 } }, counts);
check('fixing one rule does not pay for a new error under another', otherRule.length === 1 && otherRule[0].rule === 'no-any', otherRule);
const moved = regressions({ 'src/a.ts': { 'no-any': 3 } }, { 'src/a.ts': { 'no-any': 2 }, 'src/c.ts': { 'no-any': 1 } });
check('same total, error moved to another file: regression', moved.length === 1 && moved[0].file === 'src/c.ts', moved);

// improvements
check('fewer errors: listed as improved', improvements({ 'src/a.ts': { 'no-any': 3 } }, counts).join() === 'src/a.ts');
check('a file that is now clean or deleted: listed as improved', improvements({ 'src/gone.ts': { 'no-any': 1 } }, counts).join() === 'src/gone.ts');
check('same counts: nothing improved', improvements(base, counts).length === 0);

// runLinter: fails rather than hangs, and tells a crash from "found errors"
const node = process.execPath;
let timedOut = '';
const t0 = Date.now();
try { runLinter(node, ['-e', 'setTimeout(() => {}, 20000)'], 500); } catch (e) { timedOut = (e as Error).message; }
check('a linter that hangs is stopped and reported', /did not finish within 500 ms/.test(timedOut) && Date.now() - t0 < 10_000, timedOut);
let crashed = '';
try { runLinter(node, ['-e', 'console.error("boom"); process.exit(2)'], 10_000); } catch (e) { crashed = (e as Error).message; }
check('a linter crash (exit 2) is an error, not an empty result', /crashed \(exit 2\): boom/.test(crashed), crashed);
const found = runLinter(node, ['-e', 'console.log(JSON.stringify([{filePath:"/x",messages:[]}])); process.exit(1)'], 10_000);
check('exit 1 (lint errors found) still returns the results', found.length === 1 && found[0].filePath === '/x', found);

// changedLines: which lines a diff added or changed
const diff = ['diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -8,0 +9 @@ x', '+bad', '@@ -20,2 +22,3 @@', '+a', '+b', '+c',
    'diff --git a/src/gone.ts b/src/gone.ts', '--- a/src/gone.ts', '+++ /dev/null', '@@ -1,2 +0,0 @@', '-x', '-y'].join('\n');
const ch = changedLines(diff);
check('a diff gives the added and changed lines per file', [...(ch.get('src/a.ts') ?? [])].join() === '9,22,23,24' && !ch.has('src/gone.ts'), [...ch]);

// report: what a failing run says, and what is left of it in the CI log.
// Two regressions: one more error in a file that has 21 under that rule, and a file with no errors before.
const many = Array.from({ length: 22 }, (_, i) => err('no-any', i + 1));
const twoResults: EslintFile[] = [{ filePath: '/repo/src/parse.ts', messages: many }, { filePath: '/repo/src/money.ts', messages: [err('no-any', 7)] }];
const twoBase: Counts = { 'src/parse.ts': { 'no-any': 21 } };
const twoNow = countErrors(twoResults, ROOT, new Set(['src/parse.ts', 'src/money.ts']));
const two = regressions(twoBase, twoNow, twoResults, ROOT);
const withDiff = report(twoBase, twoNow, two, [], new Map([['src/parse.ts', new Set([9])], ['src/money.ts', new Set([7])]]));
check('report marks the changed line of a file that already had errors', withDiff.includes('FAIL  src/parse.ts  no-any: 21 -> 22, changed line(s) 9') && withDiff.includes('    new src/parse.ts:9:1  no-any'), withDiff);
const noDiff = report(twoBase, twoNow, two, [], null);
check('without origin/main, report says old errors are listed too', noDiff.some((l) => l.startsWith('FAIL  src/parse.ts  no-any: 21 -> 22, 21 of the 22 were already there (run')), noDiff);
const renameBase: Counts = { 'src/Old.tsx': { 'no-any': 5 } };
const renameNow: Counts = { 'src/New.tsx': { 'no-any': 5 } };
const renamed = report(renameBase, renameNow, regressions(renameBase, renameNow), improvements(renameBase, renameNow), null);
check('a renamed file with errors is told to run --write', renamed.some((l) => l.startsWith('FAIL  renamed or moved? src/New.tsx is not in the baseline and has exactly the errors src/Old.tsx had') && l.includes('--write')), renamed);
// A file cleaned up (or deleted) plus a new error in an unrelated new file is not a rename: no --write advice.
const cleanBase: Counts = { 'src/old-cleaned.ts': { 'no-explicit-any': 2 }, 'src/keep.ts': { x: 1 } };
const cleanNow: Counts = { 'src/keep.ts': { x: 1 }, 'src/brand-new.ts': { 'react-hooks/rules-of-hooks': 1 } };
const notRenamed = report(cleanBase, cleanNow, regressions(cleanBase, cleanNow), improvements(cleanBase, cleanNow), null);
check('a cleaned file plus a new error elsewhere gets no rename advice', !notRenamed.some((l) => /renamed or moved\?/.test(l)) && notRenamed.includes('FAIL  src/brand-new.ts  react-hooks/rules-of-hooks: 0 -> 1'), notRenamed);
const sameRuleBase: Counts = { 'src/Old.tsx': { 'no-any': 2 } };
const movedPlusOne: Counts = { 'src/New.tsx': { 'no-any': 3 } };
const plusOne = report(sameRuleBase, movedPlusOne, regressions(sameRuleBase, movedPlusOne), improvements(sameRuleBase, movedPlusOne), null);
check('a moved file that also gained an error gets no rename advice', !plusOne.some((l) => /renamed or moved\?/.test(l)), plusOne);
const twoMoves: Counts = { 'src/A.ts': { r: 1 }, 'src/B.ts': { r: 2 } };
const twoMovesNow: Counts = { 'src/A2.ts': { r: 2 }, 'src/B2.ts': { r: 1 }, 'src/C.ts': { r: 1 } };
const pairs = report(twoMoves, twoMovesNow, regressions(twoMoves, twoMovesNow), improvements(twoMoves, twoMovesNow), null).filter((l) => /renamed or moved\?/.test(l));
check('each rename advice names the file with the same errors, once', pairs.length === 2 && pairs.some((l) => l.includes('src/A2.ts') && l.includes('src/B.ts')) && pairs.some((l) => l.includes('src/B2.ts') && l.includes('src/A.ts')) && !pairs.some((l) => l.includes('src/C.ts')), pairs);
check('a passing run has no FAIL line', !report(twoBase, twoBase, [], [], null).some((l) => /FAIL/.test(l)));

// Through the real runner: a fixture self-test prints the report the way the real check below does,
// and the runner's digest (all the CI log shows) must still name both regressions and the rename advice.
const fx = mkdtempSync(join(tmpdir(), 'lint-ratchet-fx-'));
const printed = [...noDiff, ...renamed.filter((l) => l.startsWith('FAIL  renamed'))].map((l) => `        ${l}`);
writeFileSync(join(fx, 'fx-selftest.ts'), `console.log(${JSON.stringify([...printed, ' FAIL  this checkout has no new lint errors (40 s) — "exit 1"', '', '1 failed'].join('\n'))}); process.exit(1);\n`);
const runner = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./run-selftests.ts', import.meta.url)), '--dir', fx], { encoding: 'utf8', timeout: 60_000 });
const ciLog = `${runner.stdout ?? ''}${runner.stderr ?? ''}`;
rmSync(fx, { recursive: true, force: true });
check('the CI log names every regression with its counts',
    ciLog.includes('src/parse.ts  no-any: 21 -> 22, 21 of the 22 were already there') && ciLog.includes('src/money.ts  no-any: 0 -> 1'), ciLog);
check('the CI log keeps the rename advice', ciLog.includes('renamed or moved? src/New.tsx') && ciLog.includes('--write'), ciLog);

// lintableFiles: a new file counts before `git add`; ignored files do not.
const repo = mkdtempSync(join(tmpdir(), 'lint-ratchet-git-'));
const git = (...a: string[]) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
git('init', '-q');
mkdirSync(join(repo, 'src'));
mkdirSync(join(repo, 'graphify-out'));
writeFileSync(join(repo, '.gitignore'), 'graphify-out/\n');
writeFileSync(join(repo, 'src/old.ts'), 'x\n');
git('add', '.gitignore', 'src/old.ts');
writeFileSync(join(repo, 'src/foo.ts'), 'let a: any;\n');
writeFileSync(join(repo, 'graphify-out/g.ts'), 'x\n');
const lintable = lintableFiles(repo);
rmSync(repo, { recursive: true, force: true });
check('a new file not yet added to git counts', lintable.has('src/foo.ts') && lintable.has('src/old.ts'), [...lintable]);
check('a git-ignored file does not count', !lintable.has('graphify-out/g.ts'), [...lintable]);

// The baseline that ships is well-formed: sorted, positive counts, no untracked paths.
const shipped = JSON.parse(readFileSync(new URL('./lint-baseline.json', import.meta.url), 'utf8')) as Counts;
const files = Object.keys(shipped);
check('baseline files are sorted', files.join('\n') === [...files].sort().join('\n'));
check('baseline counts are positive whole numbers', Object.values(shipped).flatMap((rules) => Object.values(rules)).every((n) => Number.isInteger(n) && n > 0));
check('baseline has no factory-repo or node_modules paths', files.every((f) => !f.startsWith('factory-repo/') && !f.includes('node_modules/')), files);

// The real check on this checkout. CI runs every self-test, so this is what
// makes a new lint error turn the PR red (the workflow file is not changed).
const t1 = Date.now();
// ESLint takes about 35 s in CI and over 100 s on some laptops, so it gets
// up to 300 s; run-selftests.ts gives this test 360 s (SLOW there).
const real = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./lint-ratchet.ts', import.meta.url))], {
    encoding: 'utf8', timeout: 330_000, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LINT_TIMEOUT_MS: '300000' },
});
const realOut = `${real.stdout ?? ''}${real.stderr ?? ''}`.trim();
console.log(realOut.split('\n').map((l) => `        ${l}`).join('\n'));
check(`this checkout has no new lint errors (${Math.round((Date.now() - t1) / 1000)} s)`, real.status === 0, real.error?.message ?? `exit ${real.status}`);

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
