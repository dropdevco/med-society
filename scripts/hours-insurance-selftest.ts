/**
 * A clinic's own opening hours and insurers: how stored hours are read, the
 * rules the dashboard's rows follow, the names insurers are saved under, and the
 * editors and the public hours rendered in English and Spanish. No network.
 *   npx tsx scripts/hours-insurance-selftest.ts
 * Plain tsx compiles JSX the old way (it needs `React` in scope), so React is
 * put in global scope before the components load.
 */
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../src/i18n/locales/en.json';
import es from '../src/i18n/locales/es.json';
import {
    addShift, dayError, dayLabel, hoursColumn, hoursDraftOf, hoursLines, hoursOf, sameHours, timeChoices, todayAt, toggleDay, DAYS, type HoursDraft,
} from '../src/utils/openingHours';
import { INSURERS, MAX_INSURERS, addInsurers, canonicalInsurer, insurerLimit, sameInsurers } from '../src/utils/insurerNames';

register('data:text/javascript,' + encodeURIComponent(
    'export async function load(url, ctx, next) {'
    + ' if (/\\.(webp|png|jpe?g|svg|gif|css)$/.test(url)) return { format: "module", source: "export default \\"\\"", shortCircuit: true };'
    + ' return next(url, ctx); }',
));
(globalThis as { React?: typeof React }).React = React;
const { HoursEditor } = await import('../src/components/account/HoursEditor');
const { InsurancePicker } = await import('../src/components/account/InsurancePicker');
const { OpeningHours } = await import('../src/components/provider/OpeningHours');

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
await i18n.use(initReactI18next).init({
    resources: { en: { translation: en }, es: { translation: es } },
    lng: 'en', fallbackLng: 'en', interpolation: { escapeValue: false },
});

// Reading what is stored.
const split = { mon: [['09:00', '14:00'], ['16:00', '19:00']], sun: [] };
check('read: the format migration 0003 describes comes back as it is', same(hoursOf(split), split));
check('read: the older "9:00-17:00" text is understood', same(hoursOf({ mon: '9:00-17:00', tue: '9:00-14:00, 16:00-19:00' }),
    { mon: [['09:00', '17:00']], tue: [['09:00', '14:00'], ['16:00', '19:00']] }));
check('read: nothing, junk, or a week with no open day shows nothing',
    [null, undefined, 'x', [], {}, { mon: [] }, { mon: 'by appointment' }, { mon: [['25:00', '26:00']] }, { mon: [['18:00', '09:00']] }, { mon: [[null, {}]] }].every((h) => hoursOf(h) === null));

// The editor's rows.
const empty = hoursDraftOf(null);
const mon = toggleDay(empty, 'mon');
check('edit: the first day opens 9 to 6', same(mon.mon, { open: true, spans: [['09:00', '18:00']] }));
const custom: HoursDraft = { ...mon, mon: { open: true, spans: [['08:00', '13:00'], ['15:00', '18:00']] } };
const week = (['tue', 'wed', 'thu', 'fri'] as const).reduce(toggleDay, custom);
check('edit: each new day copies the open day before it', same(week.fri.spans, custom.mon.spans) && !week.sat.open);
check('edit: changing one day leaves the day it was copied from alone', (() => { week.tue.spans[0][0] = '10:00'; return custom.mon.spans[0][0] === '08:00'; })());
check('edit: closing and reopening a day keeps its times', same(toggleDay(toggleDay(custom, 'mon'), 'mon'), custom));
check('save: closed days are stated once any day is open', same(hoursColumn(mon), { mon: [['09:00', '18:00']], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] }));
check('save: no open day clears the column', hoursColumn(toggleDay(mon, 'mon')) === null);
check('save: opening and closing a day again is no change', sameHours(empty, toggleDay(mon, 'mon')) && !sameHours(empty, mon));
check('save: what was saved reads back the same', sameHours(custom, hoursDraftOf(JSON.parse(JSON.stringify(hoursColumn(custom))))));
check('shift: a long day is split for lunch, a short one gets an evening, a late or 24-hour one gets none',
    same(addShift([['09:00', '19:00']]), [['09:00', '14:00'], ['16:00', '19:00']]) && same(addShift([['09:00', '14:00']]), [['09:00', '14:00'], ['15:00', '18:00']])
    && addShift([['16:00', '23:00']]) === null && addShift([['00:00', '24:00']]) === null && addShift(custom.mon.spans) === null);
check('shift: whatever is offered passes the rules', timeChoices('from', '09:00').every((from) => timeChoices('to', '18:00').every((to) => {
    const next = to > from ? addShift([[from, to]]) : null;
    return !next || dayError({ open: true, spans: next }) === null;
})));
check('rules: closing before opening, and shifts that overlap or touch, are errors', dayError({ open: true, spans: [['18:00', '09:00']] }) === 'order'
    && dayError({ open: true, spans: [['09:00', '14:00'], ['13:00', '18:00']] }) === 'overlap' && dayError({ open: true, spans: [['09:00', '14:00'], ['14:00', '18:00']] }) === 'overlap'
    && dayError({ open: false, spans: [['18:00', '09:00']] }) === null && dayError(custom.mon) === null);
check('times: every half hour, midnight as a closing time, and an odd stored time kept', timeChoices('from', '09:00')[0] === '00:00' && timeChoices('to', '18:00').at(-1) === '24:00'
    && timeChoices('from', '08:15').includes('08:15') && timeChoices('from', '09:00').length === 48);

// Words.
check('show: neighbouring days with the same hours share a line; a day nobody stated breaks it', same(hoursLines(hoursOf({ mon: '9:00-17:00', tue: '9:00-17:00', thu: '9:00-17:00', sat: [] })!).map((l) => l.days), [['mon', 'tue'], ['thu'], ['sat']]));
check('show: "today" is the clinic\'s day, not the visitor\'s', todayAt('sandiego-tijuana', new Date('2026-12-22T05:00:00Z')) === 'mon' && todayAt('elpaso-juarez', new Date('2026-12-22T08:00:00Z')) === 'tue');
check('show: day names', same(DAYS.map((d) => dayLabel(d, 'en', 'short')), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) && dayLabel('wed', 'es') === 'Miércoles');

// Insurers.
check('insurer: short forms are saved in the directory\'s spelling', ['axa', 'GNP', 'metlife', 'Monterrey', 'mapfre', 'cigna', ' seguros  banorte ', 'QUALITAS'].map(canonicalInsurer).join('|')
    === 'AXA Seguros|GNP Seguros|MetLife México|Seguros Monterrey|MAPFRE|Cigna Healthcare|Seguros Banorte|Quálitas');
check('insurer: one we do not know is kept as typed; blanks are nothing', canonicalInsurer('  Seguros  La Frontera ') === 'Seguros La Frontera' && canonicalInsurer('  ') === '' && canonicalInsurer('seguros') === 'seguros');
check('insurer: every name in the list maps to itself, once', INSURERS.every((i) => canonicalInsurer(i) === i) && new Set(INSURERS).size === INSURERS.length);
check('insurer: a pasted list adds each one once, new ones last', same(addInsurers(['Aetna'], 'gnp, AETNA; axa,', 60), ['Aetna', 'GNP Seguros', 'AXA Seguros']));
check('insurer: the limit holds, and an imported list of 145 keeps its length', addInsurers(['a', 'b'], 'c, d', 3).length === 3 && insurerLimit(Array(145).fill('x')) === 145 && insurerLimit([]) === MAX_INSURERS);
check('insurer: the same names in another order is no change', sameInsurers(['a', 'b'], ['b', 'a']) && !sameInsurers(['a'], ['a', 'b']));

// The form sends these columns only when they changed, and the import skips owned listings.
const form = readFileSync('src/components/account/ClinicProfileForm.tsx', 'utf8');
check('form: insurers and hours are sent only when changed', form.includes('if (insurancesChanged) patch.insurances =') && form.includes('if (hoursChanged) patch.hours ='));
const extras = readFileSync('scripts/doctoralia/backfill-extras.ts', 'utf8');
check('import: the insurer backfill leaves owned listings alone', extras.includes("from('provider_owners')") && extras.indexOf('importable(providers, owned)') < extras.indexOf('.update({ insurances })'));

// Rendered, in both languages.
const html = (el: React.ReactElement) => renderToStaticMarkup(el).replace(/&#x27;/g, "'");
for (const lng of ['en', 'es'] as const) {
    await i18n.changeLanguage(lng);
    const tr = i18n.getFixedT(lng);
    const blank = html(createElement(HoursEditor, { value: empty, onChange: () => {}, showErrors: true }));
    check(`${lng}: a listing with no hours says so, and no day is called closed`, blank.includes(tr('account.hours.none')) && !blank.includes(`>${tr('account.hours.closed')}<`));
    const bad: HoursDraft = { ...mon, mon: { open: true, spans: [['18:00', '09:00']] } };
    check(`${lng}: a wrong day shows its error only after a try to save`, html(createElement(HoursEditor, { value: bad, onChange: () => {}, showErrors: true })).includes(tr('account.hours.err.order'))
        && !html(createElement(HoursEditor, { value: bad, onChange: () => {}, showErrors: false })).includes('acct-msg--error'));
    const picker = html(createElement(InsurancePicker, { value: ['GNP Seguros'], onChange: () => {}, limit: 60 }));
    check(`${lng}: the picker shows the clinic's insurers and offers the others, US plans included`, picker.includes(tr('account.insurance.remove', { name: 'GNP Seguros' })) && picker.includes('+ AXA Seguros') && picker.includes('+ Aetna') && !picker.includes('+ GNP Seguros'));
    const shown = html(createElement(OpeningHours, { hours: { ...split, tue: [['00:00', '24:00']] }, region: 'sandiego-tijuana' }));
    check(`${lng}: the profile shows both shifts, the 24-hour day and the closed day`, shown.includes(tr('providerPage.hours')) && shown.includes(tr('providerPage.open24')) && shown.includes(tr('providerPage.closed')) && (shown.match(/<span>/g) ?? []).length === 2, shown);
    check(`${lng}: a profile without hours shows nothing`, html(createElement(OpeningHours, { hours: null })) === '');
}
const keys = (o: object): string => JSON.stringify(Object.entries(o).map(([k, v]) => (typeof v === 'object' ? [k, keys(v)] : k)).sort());
check('every new string exists in both languages', keys(en.account.hours) === keys(es.account.hours) && keys(en.account.insurance) === keys(es.account.insurance));

if (failures) { console.log(`\n${failures} check(s) FAILED`); process.exit(1); }
console.log('\nall checks passed');
