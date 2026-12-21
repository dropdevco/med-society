/**
 * Every package a tracked source file imports is declared in its package.json.
 *
 * A package that is only installed because something else pulls it in (a
 * dependency's dependency, or an optional peer) works until that something
 * changes, then the import fails on a clean `npm ci` with nothing in the diff
 * that explains why. AGENTS.md asks for every import to be declared; this checks it.
 *
 * Each git-tracked .ts/.tsx/.js/.mjs/.cjs file is matched to the nearest
 * package.json above it (messaging/api has its own). Its imports are read with
 * TypeScript's own scanner (static, dynamic `import()`, `require()`, type
 * imports), so words like "from 'x'" inside strings or comments do not count.
 * A bare import passes when it is a Node built-in or its package (or
 * `@types/<package>`) is in dependencies or devDependencies.
 *
 *   npx tsx scripts/deps-selftest.ts
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BUILTINS = new Set(builtinModules);

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
};

/** The package an import specifier names, or null when it is relative, built-in or a URL scheme. */
export function packageOf(spec: string): string | null {
    if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('node:')) return null;
    if (/^[a-z][a-z0-9+.-]*:/i.test(spec)) return null; // virtual:, https:, data:
    const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
    return BUILTINS.has(name) ? null : name;
}

/** Bare packages a source text imports. */
export function importsOf(source: string): string[] {
    const info = ts.preProcessFile(source, true, true);
    const names = info.importedFiles.map(f => packageOf(f.fileName)).filter((n): n is string => n !== null);
    return [...new Set(names)];
}

/** Imports in `source` that `pkg` does not declare. */
export function undeclared(source: string, pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }): string[] {
    const declared = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
    const typesName = (n: string) => `@types/${n.startsWith('@') ? n.slice(1).replace('/', '__') : n}`;
    return importsOf(source).filter(n => !declared.has(n) && !declared.has(typesName(n)));
}

// ── The checker itself, on synthetic input ───────────────────────────────────
const pkg = { dependencies: { react: '1' }, devDependencies: { '@types/pg': '1', '@scope/tool': '1' } };
check('relative, node: and built-in imports are not packages', undeclared(`import a from './a.js'; import fs from 'node:fs'; import path from 'path'; import x from 'virtual:pwa';`, pkg).length === 0);
check('a declared package and its subpath pass', undeclared(`import React from 'react'; import { jsx } from 'react/jsx-runtime'; import t from '@scope/tool/sub';`, pkg).length === 0);
check('a package typed only by @types/<name> passes', undeclared(`import type { Pool } from 'pg';`, pkg).length === 0);
check('an undeclared static, dynamic and require import are each found',
    JSON.stringify(undeclared(`import { build } from 'esbuild'; const m = await import('cheerio'); const r = require('@x/y/z');`, pkg).sort()) === JSON.stringify(['@x/y', 'cheerio', 'esbuild']));
check('"from \'x\'" inside a string or comment is not an import',
    undeclared(`const s = "pulled from 'nowhere'"; // import x from 'ghost'\n/* from 'phantom' */`, pkg).length === 0);

// ── The repository ───────────────────────────────────────────────────────────
const tracked = execFileSync('git', ['ls-files', '-z', '--', '*.ts', '*.tsx', '*.js', '*.mjs', '*.cjs'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter(f => f && existsSync(join(ROOT, f)));

const pkgCache = new Map<string, { path: string; json: typeof pkg }>();
function nearestPackage(file: string) {
    let dir = dirname(join(ROOT, file));
    for (;;) {
        const cached = pkgCache.get(dir);
        if (cached) return cached;
        const p = join(dir, 'package.json');
        if (existsSync(p)) {
            const found = { path: relative(ROOT, p).split(sep).join('/'), json: JSON.parse(readFileSync(p, 'utf8')) };
            pkgCache.set(dir, found);
            return found;
        }
        if (dir === ROOT || dirname(dir) === dir) throw new Error(`no package.json above ${file}`);
        dir = dirname(dir);
    }
}

const missing: string[] = [];
for (const file of tracked) {
    const owner = nearestPackage(file);
    for (const name of undeclared(readFileSync(join(ROOT, file), 'utf8'), owner.json)) missing.push(`${file} imports '${name}', not in ${owner.path}`);
}
check(`every package imported by ${tracked.length} tracked files is declared`, missing.length === 0, missing.join('\n     '));

if (failures) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
}
console.log('\nall passing');
