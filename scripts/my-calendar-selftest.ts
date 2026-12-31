// Self-test for the way to a doctor's own pages, My hours (ADR 0025) and My calendar (ADR 0026): the
// real tabs, rendered as a doctor, a front desk and a server without Google see them, and the wording
// those pages use, in both languages. What the API allows is checked in messaging/api (npm run selftest). No network.
//   npx tsx scripts/my-calendar-selftest.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement, type ComponentType } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { createServer } from 'vite';
import en from '../src/i18n/locales/en.json';
import es from '../src/i18n/locales/es.json';

let passed = 0;
const check = (label: string, fn: () => void) => { try { fn(); passed += 1; console.log(`ok   ${label}`); } catch (err) { console.error(`FAIL ${label}\n     ${err instanceof Error ? err.message : err}`); process.exitCode = 1; } };
const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const [CLINIC, DOCTOR] = ['c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002'];

const server = await createServer({ configFile: 'vite.config.ts', server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'error' });
try {
    const { ClinicAppointmentTabs } = await server.ssrLoadModule('/src/components/appointments/ClinicAppointmentTabs.tsx') as { ClinicAppointmentTabs: ComponentType<Record<string, unknown>> };
    const doctor = { userId: 'u', source: 'demo', listings: [], doctorAt: [{ clinicId: CLINIC, doctorId: DOCTOR }], googleCalendar: true };
    const tabs = (me: object, at = '/appointments/clinic') => renderToString(createElement(MemoryRouter, { initialEntries: [at] },
        createElement(ClinicAppointmentTabs, { me, listingId: CLINIC, listings: [CLINIC], nameOf: () => 'Clinic' })));
    const link = 'href="/appointments/calendar"';
    check('a doctor has My calendar beside the clinic\'s appointments, and it is marked when open', () => {
        assert.ok(tabs(doctor).includes(link));
        assert.match(tabs(doctor, '/appointments/calendar'), /<a[^>]*aria-current="page"[^>]*href="\/appointments\/calendar"|<a[^>]*href="\/appointments\/calendar"[^>]*aria-current="page"/);
        assert.equal(tabs(doctor, '/appointments/calendar').split('aria-current').length, 2, 'only that one');
    });
    check('the front desk doesn\'t, nor anyone where Google isn\'t set up or an older server doesn\'t say', () => {
        assert.ok(!tabs({ ...doctor, listings: [CLINIC], doctorAt: [] }).includes(link));
        assert.ok(!tabs({ ...doctor, googleCalendar: false }).includes(link));
        assert.ok(!tabs({ ...doctor, googleCalendar: undefined }).includes(link));
    });
    const [hours, settings] = ['href="/appointments/hours"', 'href="/appointments/clinic/settings"'];
    check('My hours: for a doctor at a clinic, with or without Google; not for the front desk, nor for a doctor with only their own page', () => {
        for (const googleCalendar of [true, false]) assert.ok(tabs({ ...doctor, googleCalendar }).includes(hours));
        assert.match(tabs(doctor, '/appointments/hours'), /<a[^>]*aria-current="page"[^>]*href="\/appointments\/hours"|<a[^>]*href="\/appointments\/hours"[^>]*aria-current="page"/);
        assert.equal(tabs(doctor, '/appointments/hours').split('aria-current').length, 2, 'only that one');
        assert.ok(!tabs({ ...doctor, listings: [CLINIC], doctorAt: [] }).includes(hours));
        assert.ok(!tabs({ ...doctor, doctorAt: [{ clinicId: CLINIC, doctorId: CLINIC }] }).includes(hours));
    });
    check('Settings: only for who can change that listing\'s, on every one of these pages', () => {
        for (const at of ['/appointments/clinic', '/appointments/hours', '/appointments/calendar', '/appointments/clinic/settings']) {
            assert.ok(!tabs(doctor, at).includes(settings), at);
            assert.ok(tabs({ ...doctor, listings: [CLINIC] }, at).includes(settings), at);
            assert.ok(tabs({ ...doctor, doctorAt: [{ clinicId: CLINIC, doctorId: CLINIC }] }, at).includes(settings), `${at}: their own listing`);
        }
    });
} finally { await server.close(); }

check('both pages are there, and everything they and the clinic\'s list say exists in both languages', () => {
    assert.match(read('src/App.tsx'), /path="\/appointments\/calendar"/);
    assert.match(read('src/App.tsx'), /path="\/appointments\/hours"/);
    const used = ['src/pages/MyHoursPage.tsx', 'src/components/appointments/settings/WeekChoice.tsx', 'src/components/appointments/settings/KindHours.tsx', 'src/components/appointments/settings/DaysSections.tsx', 'src/pages/MyCalendarPage.tsx', 'src/components/appointments/GoogleCalendarBox.tsx', 'src/components/appointments/useGoogleConnection.ts', 'src/components/appointments/GoogleConnectionNotes.tsx', 'src/pages/GoogleCalendarReturnPage.tsx']
        .flatMap((f) => [...read(f).matchAll(/'((?:appointments|messaging)\.[A-Za-z0-9.]+)'/g)].map((m) => m[1]!));
    assert.ok(used.length > 40);
    for (const [name, words] of [['en', en], ['es', es]] as const) for (const key of used) {
        const at = (k: string) => k.split('.').reduce<unknown>((o, part) => (o as Record<string, unknown> | undefined)?.[part], words);
        assert.ok(typeof at(key) === 'string' || typeof at(`${key}_other`) === 'string', `${name}: ${key}`);
    }
    // The ones put together from what the API says.
    for (const words of [en, es]) assert.deepEqual([Object.keys(words.appointments.hours.changed).sort(), Object.keys(words.appointments.hours.what).sort()], [['clinic', 'doctor', 'short', 'title', 'you'], ['does', 'extra', 'hours', 'off', 'types']]);
    assert.deepEqual(Object.keys(en.appointments.hours).sort(), Object.keys(es.appointments.hours).sort());
    assert.deepEqual(Object.keys(en.appointments.myCalendar).sort(), Object.keys(es.appointments.myCalendar).sort());
});
if (!process.exitCode) console.log(`all ${passed} checks passed`);
