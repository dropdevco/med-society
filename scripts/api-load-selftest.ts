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
 * It then renders /sitemap.xml, /sitemaps/*, /llms.txt and /llms-full.txt from
 * that same compiled api/agent.js, through the rewrites in vercel.json, with
 * fetch stubbed. Nothing touches the network.
 *
 *   npx tsx scripts/api-load-selftest.ts
 */
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Functions known not to load on main, each with the issue that tracks it.
 * They are reported but do not fail the run. Once one loads, the run fails
 * until its entry is removed, so this list cannot go stale.
 */
const KNOWN_BROKEN: Record<string, string> = {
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
// api/ imports ../shared/*.js, so the compiled copy sits next to it as ../shared.
const sharedOutDir = join(root, 'scripts', '.cache', 'shared');
const sharedDir = join(root, 'shared');

const files = readdirSync(apiDir).filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts')).sort();
check('found api functions', files.length > 0, apiDir);

rmSync(outDir, { recursive: true, force: true });
rmSync(sharedOutDir, { recursive: true, force: true });
const sharedFiles = readdirSync(sharedDir).filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts')).sort();
check('found shared modules', sharedFiles.length > 0, sharedDir);
for (const [entries, outdir] of [[files.map((f) => join(apiDir, f)), outDir], [sharedFiles.map((f) => join(sharedDir, f)), sharedOutDir]] as const) {
    await build({ entryPoints: [...entries], outdir, bundle: false, format: 'esm', platform: 'node', target: 'node20', logLevel: 'error' });
}
// The repo's "type": "module" applies to the compiled copies too.
writeFileSync(join(outDir, 'package.json'), '{"type":"module"}\n');
writeFileSync(join(sharedOutDir, 'package.json'), '{"type":"module"}\n');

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

// ── Crawler files: render them from the same compiled copy ───────────────────
// /sitemap.xml and /llms.txt are not static files: vercel.json rewrites them to
// api/agent. They once answered 500 in production while every tsx-based test
// passed, so they are rendered here from the plain-node build, through the
// rewrite destinations read from vercel.json, with fetch stubbed (no network).
const CRAWLER_FILES: { source: string; path: string; type: string; body: RegExp }[] = [
    { source: '/sitemap.xml', path: '/sitemap.xml', type: 'application/xml', body: /^<\?xml[^]*<sitemapindex[^]*\/sitemaps\/providers-1\.xml/ },
    { source: '/sitemaps/:name', path: '/sitemaps/pages.xml', type: 'application/xml', body: /^<\?xml[^]*<urlset[^]*<loc>https:\/\/www\.medsociety\.one\/<\/loc>/ },
    { source: '/sitemaps/:name', path: '/sitemaps/providers-1.xml', type: 'application/xml', body: /<loc>https:\/\/www\.medsociety\.one\/providers\/00000000-0000-4000-8000-000000000001<\/loc>/ },
    { source: '/llms.txt', path: '/llms.txt', type: 'text/markdown', body: /^# MedSociety\n[^]*\/sitemap\.xml/ },
    { source: '/llms-full.txt', path: '/llms-full.txt', type: 'text/markdown', body: /^# MedSociety\n[^]*# Reference/ },
];
const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8')) as { rewrites?: { source: string; destination: string }[] };
const requests: { path: string; url: string }[] = [];
for (const f of CRAWLER_FILES) {
    const rule = vercel.rewrites?.find((r) => r.source === f.source);
    check(`vercel.json rewrites ${f.path} to api/agent`, !!rule && rule.destination.startsWith('/api/agent?'), rule?.destination);
    if (!rule) continue;
    const name = f.path.split('/').pop() ?? '';
    requests.push({ path: f.path, url: rule.destination.replace(':name', name) });
}
const robots = readFileSync(join(root, 'public', 'robots.txt'), 'utf8');
check('robots.txt points crawlers at sitemap.xml and llms.txt', /^Sitemap: https:\/\/www\.medsociety\.one\/sitemap\.xml$/m.test(robots) && robots.includes('https://www.medsociety.one/llms.txt'));

// Stubbed PostgREST: one provider, a count for the sitemap index, nothing else.
const renderProbe = `
process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
process.env.VITE_SUPABASE_ANON_KEY = 'anon-key';
process.env.PUBLIC_SITE_URL = 'https://www.medsociety.one';
const ID = '00000000-0000-4000-8000-000000000001';
globalThis.fetch = async (input) => {
    const url = String(input);
    if (!url.startsWith('https://example.supabase.co/')) return new Response('not stubbed: ' + url, { status: 500 });
    const rows = url.includes('provider_list') ? [{ id: ID, region: 'sandiego-tijuana' }] : [];
    return new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json', 'content-range': '0-0/' + rows.length } });
};
const { default: handler } = await import(new URL('agent.js', 'file://' + process.cwd() + '/').href);
const out = {};
for (const { path, url } of JSON.parse(process.argv[1])) {
    const headers = {};
    const res = { statusCode: 200, body: '', setHeader(k, v) { headers[k.toLowerCase()] = String(v); }, end(b) { this.body = b ?? ''; } };
    const req = { method: 'GET', url, headers: { host: 'www.medsociety.one', 'x-forwarded-for': '203.0.113.7' }, socket: { remoteAddress: '127.0.0.1' } };
    try { await handler(req, res); out[path] = { status: res.statusCode, type: headers['content-type'] ?? '', body: String(res.body) }; }
    catch (e) { out[path] = { status: 0, type: '', body: 'threw: ' + String(e && e.message || e) }; }
}
console.log(JSON.stringify(out));
`;
if (!results['agent.js']?.ok) {
    check('api/agent loads, so the crawler files can be rendered', false, results['agent.js']?.error);
} else if (requests.length) {
    const render = spawnSync('node', ['--input-type=module', '-e', renderProbe, JSON.stringify(requests)], { cwd: outDir, env, encoding: 'utf8', timeout: 30_000 });
    let rendered: Record<string, { status: number; type: string; body: string }> = {};
    try {
        rendered = JSON.parse(render.stdout.trim().split('\n').pop() ?? '');
    } catch {
        check('crawler-file probe ran', false, render.error?.message || render.stderr || render.stdout);
    }
    for (const f of CRAWLER_FILES) {
        const r = rendered[f.path];
        if (!r) continue;
        check(`${f.path} answers 200`, r.status === 200, `${r.status} ${r.body.slice(0, 200)}`);
        check(`${f.path} is ${f.type}`, r.type.startsWith(f.type), r.type);
        check(`${f.path} has the expected content`, f.body.test(r.body), r.body.slice(0, 200));
    }
}

rmSync(outDir, { recursive: true, force: true });
rmSync(sharedOutDir, { recursive: true, force: true });
console.log(failures ?`\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
