/**
 * Admin > Message alerts: the real page view, rendered with invented alerts as the messaging
 * server sends them (GET /v1/team/alerts), and the request the site makes for them. Who may read
 * the list is checked in messaging/api (selftest-alerts.ts) and messaging/db/test.
 *
 *   npx tsx scripts/message-alerts-selftest.ts
 *
 * No network, no secrets.
 */
import { createElement, type ComponentType } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { createServer } from 'vite';
import { readFileSync } from 'node:fs';

let failures = 0;
function check(name: string, ok: boolean) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
    if (!ok) failures++;
}
const CLINIC = '00000000-0000-4000-8000-000000000001';
const row = (id: number, over: object) => ({ id: `00000000-0000-4000-8000-00000000010${id}`, at: '2026-12-30T19:53:22.000Z', clinicId: CLINIC, to: 'team', reason: 'patient_wrote', channel: 'email', result: 'sent', error: null, openedAt: null, ...over });
const list = (over: object = {}) => ({
    sending: true, testing: false, toTeam: true, more: true,
    counts: { sent: 12, test: 0, skipped: 3, failed: 1, unrecorded: 1, unopened: 4 },
    alerts: [row(1, {}), row(2, { to: 'patient', reason: 'clinic_wrote', result: 'failed', error: 'ghl_send_422' }), row(3, { channel: 'phone', result: 'skipped', error: 'no_whatsapp_template' })],
    ...over,
});

const server = await createServer({
    configFile: false, envDir: false, logLevel: 'error', appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
    define: { 'import.meta.env.VITE_MESSAGING': '"on"' },
});
try {
    const { MessageAlertsView } = await server.ssrLoadModule('/src/components/admin/MessageAlertsPanel.tsx') as { MessageAlertsView: ComponentType<Record<string, unknown>> };
    const none = () => undefined;
    const render = (props: object) => renderToString(createElement(MemoryRouter, null,
        createElement(MessageAlertsView, { view: 'all', list: null, error: '', busy: false, onView: none, onOlder: none, onRefresh: none, ...props }))).replace(/<!-- -->/g, '');
    const html = render({ list: list() });
    check('each alert shows why, whom it was for, and its result', ['A patient wrote', 'MedSociety team, by e-mail', 'The clinic replied', 'The patient, by e-mail', '>Sent<', '>Failed<', 'GoHighLevel refused it (422)', 'WhatsApp isn’t set up yet'].every((t) => html.includes(t)));
    const booked = render({ list: list({ alerts: [row(4, { reason: 'appointment_patient' }), row(5, { to: 'patient', reason: 'appointment_clinic' }), row(6, { reason: 'appointment_doctor' })] }) });
    check('an appointment’s alerts say what happened', booked.includes('>A patient asked for, moved or cancelled an appointment<') && booked.includes('>The clinic answered or cancelled an appointment<') && booked.includes('>An appointment with a doctor was booked, moved or cancelled<'));
    check('each links to the clinic’s page; a listing the site can’t read says so', html.split(`href="/providers/${CLINIC}"`).length === 4 && html.includes('Listing not public'));
    check('failed counts the ones with no result too', />Failed<\/div><div class="adm-kpi-v">2</.test(html));
    check('it says alerts are live and where the clinics’ go', html.includes('Alerts are live. Alerts for clinics go to the MedSociety team'));
    check('older alerts can be loaded only when there are more', html.includes('Show older alerts') && !render({ list: list({ more: false }) }).includes('Show older alerts'));
    check('test mode and sending off are said plainly', render({ list: list({ testing: true }) }).includes('Test mode') && render({ list: list({ sending: false }) }).includes('switched off'));
    check('loading, empty and a failure each say so', render({}).includes('Loading…') && render({ list: list({ alerts: [], more: false }) }).includes('Nothing here.')
        && render({ error: 'The messaging server isn’t answering.' }).includes('role="alert"'));
} finally {
    await server.close();
}
const admin = readFileSync(new URL('../src/pages/AdminPage.tsx', import.meta.url), 'utf8');
check('Admin has the tab, only while messaging is on', admin.includes("['alerts', 'Message alerts']") && admin.includes("k !== 'alerts' || MESSAGING_ON"));

if (failures) { console.error(`\n${failures} failed`); process.exit(1); }
console.log('\nall message alerts checks passed');
process.exit(0);
