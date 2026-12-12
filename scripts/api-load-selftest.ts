/**
 * Loads every Vercel function in api/ the way production runs it, so a function
 * that cannot even start is caught here instead of by a 500 on the live site.
 *
 * package.json has "type": "module", so Vercel compiles each api/*.ts file on
 * its own (no bundling) and Node loads the result as native ESM. Two things then
 * break a function at load time, before any request is handled:
 *   - a relative import without its extension (`from './_x'` must be
 *     `from './_x.js'`), which Node cannot resolve;
 *   - a module that throws at the top level.
 * Either one answers every request with 500 FUNCTION_INVOCATION_FAILED.
 *
 * This compiles api/*.ts file by file with esbuild into scripts/.cache (ignored
 * by git), imports each result in a plain `node` process and checks that every
 * routable function (files not starting with "_") exports a default handler.
 * The import must not run in this process: tsx's own loader would quietly add
 * the missing extensions and hide exactly the failure this is here to catch.
 * No handler is called and nothing touches the network.
 *
 *   npx tsx scripts/api-load-selftest.ts
 */
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Functions known not to load on main, each with the issue that tracks it.
 * They are reported but do not fail the run. Once one loads, the run fails
 * until its entry is removed, so this list cannot go stale.
 */
const KNOWN_BROKEN: Record<string, string> = {
    'agent.ts': 'extension-less import of ./_tripRules, dropdevco/med-society#74',
};

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${String(detail)}`}`);
};

const root = fileURLToPath(new URL('..', import.meta.url));
const apiDir = join(root, 'api');
// Inside the repo so that npm packages resolve from node_modules, as on Vercel.
const outDir = join(root, 'scripts', '.cache', 'api-load');

const files = readdirSync(apiDir).filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts')).sort();
check('found api functions', files.length > 0, apiDir);

rmSync(outDir, { recursive: true, force: true });
await build({
    entryPoints: files.map((f) => join(apiDir, f)),
    outdir: outDir,
    bundle: false,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'error',
});
// The repo's "type": "module" applies to the compiled copies too.
writeFileSync(join(outDir, 'package.json'), '{"type":"module"}\n');

// One plain node process (no tsx loader, no NODE_OPTIONS) imports every file
// and reports, per file, whether it loaded and what its default export is.
const probe = `
const out = {};
for (const f of process.argv.slice(1)) {
    try { const m = await import(new URL(f, 'file://' + process.cwd() + '/').href); out[f] = { ok: true, def: typeof m.default }; }
    catch (e) { out[f] = { ok: false, error: String(e && e.message || e).split('\\n')[0] }; }
}
console.log(JSON.stringify(out));
`;
const env = { ...process.env };
delete env.NODE_OPTIONS;
const jsNames = files.map((f) => f.replace(/\.ts$/, '.js'));
const run = spawnSync('node', ['--input-type=module', '-e', probe, ...jsNames], { cwd: outDir, env, encoding: 'utf8' });
let results: Record<string, { ok: boolean; def?: string; error?: string }> = {};
try {
    results = JSON.parse(run.stdout.trim().split('\n').pop() ?? '');
} catch {
    check('node probe ran', false, run.stderr || run.stdout);
}

for (const file of files) {
    const r = results[file.replace(/\.ts$/, '.js')];
    if (!r) { check(`${file} was probed`, false, 'no result from the node probe'); continue; }
    const known = KNOWN_BROKEN[file];
    if (known) {
        if (r.ok) check(`${file} loads now: remove it from KNOWN_BROKEN`, false, known);
        else console.log(` known ${file} does not load (${known}): ${r.error}`);
        continue;
    }
    check(`${file} loads`, r.ok, r.error);
    if (r.ok && !file.startsWith('_')) {
        check(`${file} exports a default handler`, r.def === 'function', r.def);
    }
}

rmSync(outDir, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
