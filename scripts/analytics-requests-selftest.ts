/**
 * What PostHog is really sent: the site's own analytics (src/lib/posthog.ts) runs with the real
 * posthog-js in a small stand-in for a browser, and every request it makes is read. The first
 * page opened is a booking page, then the person signs in and goes to a clinic's page.
 * analytics-privacy-selftest.ts checks the event guard on its own; this one also sees what
 * never passes through it (PostHog's feature-flag request, its cookie and the page's address in a header).
 *
 *   npx tsx scripts/analytics-requests-selftest.ts
 *
 * No network, no secrets: the key and the host are invented and every request is answered here.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createElement, type ComponentType } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { createServer } from 'vite';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      ${detail}`}`);
    if (!ok) failures++;
}

const CLINIC = 'c1000000-0000-4000-8000-000000000001';
const DOCTOR = 'd1000000-0000-4000-8000-000000000002';
const HOST = 'https://posthog.invalid';
const SITE = 'https://medsociety.one';

// ---- a browser, as far as posthog-js needs one
const sent: { url: string; body: string }[] = [];
async function textOf(body: unknown): Promise<string> {
    if (body === undefined || body === null) return '';
    const raw = typeof body === 'string' ? Buffer.from(body) : Buffer.from(await new Response(body as BodyInit).arrayBuffer());
    const plain = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw).toString() : raw.toString();
    // Older transports send "data=<base64>".
    const data = /^data=([^&]+)/.exec(plain)?.[1];
    return data ? Buffer.from(decodeURIComponent(data), 'base64').toString() : plain;
}
const reading: Promise<void>[] = [];
function answer(url: unknown, body: unknown): Response {
    reading.push(textOf(body).then((text) => { sent.push({ url: decodeURIComponent(String(url)), body: text }); }));
    return new Response(JSON.stringify({ status: 1, featureFlags: {}, supportedCompression: ['gzip-js'], autocapture_opt_out: false }), { status: 200, headers: { 'content-type': 'application/json' } });
}
const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, String(v)); }, removeItem: (k: string) => { m.delete(k); }, clear: () => m.clear(), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
const none = () => undefined;
const element = () => ({ style: {}, setAttribute: none, appendChild: none, addEventListener: none, remove: none, parentNode: { insertBefore: none } });
const page = new URL(`${SITE}/appointments/book/${CLINIC}?with=${DOCTOR}`);
const go = (path: string) => { page.href = `${SITE}${path}`; };
/** Every cookie written. The browser would send them with each request to /ingest, on our own address. */
const cookies: string[] = [];
const document = {
    readyState: 'complete', get cookie() { return ''; }, set cookie(v: string) { cookies.push(decodeURIComponent(v)); }, referrer: '', title: 'MedSociety', visibilityState: 'visible', hidden: false, location: page, documentElement: element(), body: element(), head: element(),
    addEventListener: none, removeEventListener: none, createElement: element, getElementsByTagName: () => [element()], querySelector: () => null, querySelectorAll: () => [], hasFocus: () => true,
};
const navigator = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36', language: 'en-US', languages: ['en-US'], onLine: true, vendor: 'Google Inc.', sendBeacon: (u: unknown, b: unknown) => { answer(u, b); return true; } };
const fetchHere = async (url: unknown, init?: { body?: unknown }) => answer(url, init?.body);
const browser: Record<string, unknown> = {
    document, navigator, location: page, localStorage: store(), sessionStorage: store(), fetch: fetchHere, history: { pushState: none, replaceState: none },
    addEventListener: none, removeEventListener: none, dispatchEvent: () => true, screen: { width: 1280, height: 800 }, innerWidth: 1280, innerHeight: 800, matchMedia: () => ({ matches: false, addEventListener: none }),
};
for (const [name, value] of Object.entries(browser)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
Object.defineProperty(globalThis, 'window', { value: globalThis, configurable: true });

const server = await createServer({
    configFile: false, envDir: false, logLevel: 'error', appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
    define: { 'import.meta.env.VITE_POSTHOG_KEY': '"phc_invented"', 'import.meta.env.VITE_POSTHOG_HOST': JSON.stringify(HOST), 'import.meta.env.DEV': 'false' },
    // Every listing asked about takes appointments, so the button shows.
    plugins: [{ name: 'invented-clinic', enforce: 'pre', load: (id) => (id.split('?')[0]!.endsWith('/src/hooks/useBookableListings.ts') ? 'export const useBookableListings = (ids) => ids;' : null) }],
});
try {
    const ph = await server.ssrLoadModule('/src/lib/posthog.ts') as typeof import('../src/lib/posthog');
    ph.initAnalytics('en');
    ph.identifyUser('invented-user');
    await new Promise((r) => { setTimeout(r, 300); });
    go('/providers/p1');
    ph.capturePageview({ path: '/providers/p1' });
    // PostHog sends events in batches, a few seconds apart.
    const said = () => sent.map((r) => r.body).join('\n');
    for (let i = 0; i < 80 && !(said().includes('$pageview') && said().includes('$identify')); i++) { await new Promise((r) => { setTimeout(r, 100); }); await Promise.all(reading); }
    const urls = sent.map((r) => r.url.replace(/\?.*/, ''));

    check('analytics still works: the sign-in and the page view are sent', said().includes('$identify') && said().includes('$pageview'), urls.join(' '));
    const leaks = sent.filter((r) => `${r.url}${r.body}`.includes(CLINIC) || `${r.url}${r.body}`.includes(DOCTOR));
    check('no request says which clinic or doctor someone was booking', leaks.length === 0, leaks.map((r) => `${r.url}: ${r.body.slice(0, 600)}`).join('\n      '));
    check('PostHog\'s feature-flag request, which skips our guard, is never made', !urls.some((u) => /\/(flags|decide)\/?$/.test(u)), urls.join(' '));

    const kept = cookies.filter((c) => /^ph_/.test(c) && !/^[^=]+=;/.test(c));
    check('PostHog keeps nothing in a cookie, and the one it had is taken away', kept.length === 0 && cookies.some((c) => /^ph_phc_invented_posthog=;.*max-age=0; domain=\.medsociety\.one$/.test(c)), cookies.join('\n      '));
    const headers = (JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as { headers: { source: string; headers: { key: string; value: string }[] }[] }).headers;
    const policies = headers.flatMap((h) => h.headers.filter((x) => x.key === 'Referrer-Policy').map((x) => `${h.source} ${x.value}`));
    check('no request carries the page it came from: every page sends the site\'s name only', policies.length === 1 && /^\/\(\.\*\) (strict-origin|no-referrer)$/.test(policies[0]!), policies.join(', '));

    const { NO_CAPTURE } = await server.ssrLoadModule('/src/lib/analyticsPrivacy.ts') as typeof import('../src/lib/analyticsPrivacy');
    const { BookingCta } = await server.ssrLoadModule('/src/components/appointments/BookingCta.tsx') as { BookingCta: ComponentType<{ listingId: string; clinics: { id: string; name: string }[] }> };
    for (const [what, clinics] of [['a clinic\'s page', []], ['a doctor\'s page', [{ id: CLINIC, name: 'Clínica Inventada' }]]] as const) {
        const html = renderToString(createElement(MemoryRouter, null, createElement(BookingCta, { listingId: DOCTOR, clinics: [...clinics] })));
        const wrapper = /^<div class="([^"]*)"/.exec(html)?.[1]?.split(' ') ?? [];
        check(`"Book an appointment" on ${what} is never in click capture`, html.includes('href="/appointments/book/') && wrapper.includes(NO_CAPTURE), html.slice(0, 200));
    }
} finally {
    await server.close();
}
if (failures) { console.error(`\n${failures} failed`); process.exit(1); }
console.log('\nall analytics request checks passed');
process.exit(0);
