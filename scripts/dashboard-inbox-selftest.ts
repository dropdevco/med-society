/**
 * Managing a listing leads to its patients' messages: the real dashboard page (DashboardPage,
 * the /dashboard route) is rendered for an owner, a front desk member and a clinic managing a
 * doctor's profile, with messaging on (VITE_MESSAGING=on) and off, in English and Spanish.
 *
 *   npx tsx scripts/dashboard-inbox-selftest.ts
 *
 * Only who is signed in and which listing they run are invented (useSession, useMyClinic).
 * No network, no secrets.
 */
import { createElement, type ComponentType } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { createServer } from 'vite';

let failures = 0;
function check(name: string, ok: boolean) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
    if (!ok) failures++;
}

const LISTING = { id: '00000000-0000-4000-8000-000000000001', name: 'Clínica Inventada', city: 'Juárez', country: 'MX', specialty: [], languages: [], insurance: [], services: [], kind: null };
const stubs = (access: string): Record<string, string> => ({
    '/src/hooks/useSession.ts': `const user = { id: 'u1', email: 'test@example.com', user_metadata: {} };
        export const useSession = () => ({ user, session: { user }, loading: false });`,
    '/src/hooks/useMyClinic.ts': `const p = ${JSON.stringify(LISTING)};
        export const useMyClinic = () => ({ owned: [p], access: { [p.id]: '${access}' }, unpublished: new Set(), pendingLinks: [], claims: [],
            loading: false, failed: false, reload: async () => {}, canEditContact: () => true, managedByOwner: new Set() });`,
});

async function render(messaging: 'on' | '', access: string, lang: string): Promise<string> {
    process.env.VITE_MESSAGING = messaging;
    process.env.VITE_MESSAGING_DEMO = '';
    process.env.VITE_MESSAGING_DEV = '';
    const files = stubs(access);
    const server = await createServer({
        configFile: false, envDir: false, logLevel: 'error', appType: 'custom',
        server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
        define: { 'import.meta.env.VITE_MESSAGING': JSON.stringify(messaging) },
        plugins: [{ name: 'invented-account', enforce: 'pre', load(id) {
            const hit = Object.keys(files).find((f) => id.split('?')[0]!.endsWith(f));
            return hit ? files[hit] : null;
        } }],
    });
    try {
        const load = (id: string) => server.ssrLoadModule(id);
        const i18n = ((await load('/src/i18n/index.ts')) as { default: { changeLanguage(l: string): Promise<unknown> } }).default;
        await i18n.changeLanguage(lang);
        const page = await load('/src/pages/DashboardPage.tsx') as { DashboardPage: ComponentType };
        return renderToString(createElement(MemoryRouter, { initialEntries: ['/dashboard'] }, createElement(page.DashboardPage)));
    } finally {
        await server.close();
    }
}

const links = (html: string) => ['/messages', '/messages/patients', '/messages/alerts'].filter((to) => html.includes(`href="${to}"`)).length;

for (const access of ['owner', 'staff', 'managed']) {
    const html = await render('on', access, 'en');
    check(`messaging on, ${access}: the dashboard opens and links to the inbox, the patients and the alerts`, html.includes(LISTING.name) && links(html) === 3 && html.includes('Open inbox'));
}
const es = await render('on', 'owner', 'es');
check('messaging on, in Spanish: the same links, in Spanish', links(es) === 3 && es.includes('Abrir la bandeja'));
const off = await render('', 'owner', 'en');
check('messaging off: the dashboard opens and says nothing about messages', off.includes(LISTING.name) && links(off) === 0 && !off.includes('Open inbox'));

if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nall dashboard inbox checks passed');
process.exit(0);
