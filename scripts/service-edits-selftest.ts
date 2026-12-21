/**
 * A clinic's own services and prices (issue #163, steps 1 and 2): the rules a
 * typed list goes through, the update ClinicProfileForm sends, the "From $X"
 * price shared with the Doctoralia import, the import never overwriting an
 * owned listing, and the editor and the public ServiceList rendered from the
 * saved list in English and Spanish. No network.
 *   npx tsx scripts/service-edits-selftest.ts
 * Plain tsx compiles JSX the old way (it needs `React` in scope), so React is
 * put in global scope before the components load.
 */
import { register } from 'node:module';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../src/i18n/locales/en.json';
import es from '../src/i18n/locales/es.json';
import {
    MAX_SERVICES, draftsOf, parsePrice, priceFromOf, sameServices, serviceLimit, servicesPatch, tidyServices, type ServiceDraft,
} from '../src/utils/serviceEdits';
import { importable, priceFromOf as importPriceFromOf } from './doctoralia/backfill-services';

register('data:text/javascript,' + encodeURIComponent(
    'export async function load(url, ctx, next) {'
    + ' if (/\\.(webp|png|jpe?g|svg|gif|css)$/.test(url)) return { format: "module", source: "export default \\"\\"", shortCircuit: true };'
    + ' return next(url, ctx); }',
));
(globalThis as { React?: typeof React }).React = React;
const { ServicesEditor } = await import('../src/components/account/ServicesEditor');
const { ServiceList } = await import('../src/components/provider/ServiceList');

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const row = (name: string, price = '', isFrom = false): ServiceDraft => ({ name, price, isFrom });

await i18n.use(initReactI18next).init({
    resources: { en: { translation: en }, es: { translation: es } },
    lng: 'en', fallbackLng: 'en', interpolation: { escapeValue: false },
});

// Prices as people type them.
check('price: "1,500", "$800", " 2 000 " and "950 MXN" read as pesos', parsePrice('1,500') === 1500 && parsePrice('$800') === 800 && parsePrice(' 2 000 ') === 2000 && parsePrice('950 MXN') === 950);
check('price: empty is no price; decimals and words are not a price', parsePrice('  ') === null && Number.isNaN(parsePrice('12.50')) && Number.isNaN(parsePrice('call us')));

// The rules.
{
    const t = tidyServices([row('  Limpieza   dental ', '800'), row('', ''), row('Ortodoncia', '15,000', true), row('Consulta', '', true)]);
    check('tidy: names trimmed, blank rows dropped, order kept', same(t.services.map((s) => s.name), ['Limpieza dental', 'Ortodoncia', 'Consulta']), t.services);
    check('tidy: priced rows carry priceMxn and the text the profile prints', same(t.services[0], { name: 'Limpieza dental', priceMxn: 800, priceText: '$800', isFrom: false })
        && same(t.services[1], { name: 'Ortodoncia', priceMxn: 15000, priceText: 'Desde $15,000', isFrom: true }), t.services);
    check('tidy: "from" without a price is dropped, the service stays unpriced', same(t.services[2], { name: 'Consulta' }), t.services[2]);
    check('tidy: From $X is the cheapest credible price', t.priceFromMxn === 800 && t.errors.every((e) => e === null), t);
}
{
    const t = tidyServices([row('', '500'), row('Rayos X', 'abc'), row('Blanqueamiento', '3'), row('Valoración', '0')]);
    check('tidy: a price without a name, a non-number and a $3 placeholder are errors', same(t.errors, ['name', 'price', 'tooLow', null]), t.errors);
    check('tidy: a free service (0) is kept but never becomes the From price', t.services.length === 1 && t.services[0].priceMxn === 0 && t.priceFromMxn === null, t);
}
check(`tidy: more than ${MAX_SERVICES} services is flagged`, tidyServices(Array.from({ length: MAX_SERVICES + 1 }, (_, i) => row(`S${i}`))).tooMany && !tidyServices(Array.from({ length: MAX_SERVICES }, (_, i) => row(`S${i}`))).tooMany);
{
    const long = draftsOf(Array.from({ length: 60 }, (_, i) => ({ name: `S${i}`, priceMxn: 500, priceText: '$500', isFrom: false })));
    const edited = long.map((r, i) => (i === 0 ? { ...r, price: '900' } : r));
    check('limit: a clinic with 60 imported services can correct one price', !tidyServices(edited, serviceLimit(long)).tooMany && servicesPatch(edited, long)?.services.length === 60);
    check('limit: it cannot grow past the 60 it has', tidyServices([...edited, row('Nuevo')], serviceLimit(long)).tooMany);
    check('limit: a short or empty list keeps the usual maximum', serviceLimit(long.slice(0, 3)) === MAX_SERVICES && serviceLimit([]) === MAX_SERVICES);
}
check('the import and the clinic use the same From rule', importPriceFromOf === priceFromOf && importPriceFromOf([{ priceMxn: 1 }, { priceMxn: 300 }]) === 300);

// What ClinicProfileForm sends (servicesPatch is the call its submit makes).
{
    const imported = [
        { name: 'Limpieza dental', nameEn: 'Dental cleaning', slug: 'limpieza', priceMxn: 800, priceText: '$800', isFrom: false },
        { name: 'Servicio X', priceText: 'Precio a consultar' },
        { name: 'Carillas', priceMxn: 1, priceText: '$1', isFrom: false },
    ];
    const saved = draftsOf(imported);
    check('form: an untouched imported list sends nothing (saving the phone never rewrites it)', servicesPatch(saved, saved) === null && sameServices(saved, draftsOf(imported)));
    check('form: extra spaces or an empty new row do not count as a change', servicesPatch([...saved.map((r) => ({ ...r, name: ` ${r.name} ` })), row('', '')], saved) === null);
    const edited = saved.map((r, i) => (i === 2 ? { ...r, price: '4500' } : r));
    const p = servicesPatch(edited, saved);
    check('form: an edit sends services and priceFromMxn together', !!p && p.priceFromMxn === 800 && p.services.length === 3 && p.services[2].priceMxn === 4500, p);
    check('form: an unchanged name keeps its English translation; a renamed one loses it', p?.services[0].nameEn === 'Dental cleaning'
        && servicesPatch(saved.map((r, i) => (i === 0 ? { ...r, name: 'Limpieza profunda' } : r)), saved)?.services[0].nameEn === undefined);
    const cleared = servicesPatch([], saved);
    check('form: removing every service clears the list and the From price', same(cleared, { services: [], priceFromMxn: null }), cleared);
    check('form: undoing an edit back to the saved text is no change again', servicesPatch(edited.map((r, i) => (i === 2 ? { ...r, price: '1' } : r)), saved) === null);
}

// The import leaves owned listings alone.
check('import: listings in provider_owners are skipped, the rest kept', same(importable([{ id: 'a' }, { id: 'b' }, { id: 'c' }], new Set(['b'])).map((r) => r.id), ['a', 'c']));

// Rendered, in both languages.
for (const lng of ['en', 'es'] as const) {
    await i18n.changeLanguage(lng);
    const tr = i18n.getFixedT(lng);
    const drafts = [row('Limpieza', '800'), row('', '20')];
    const errs = tidyServices(drafts).errors;
    const editor = renderToStaticMarkup(createElement(ServicesEditor, { value: drafts, onChange: () => {}, errors: errs, showErrors: true, limit: 40 }));
    check(`${lng}: editor shows the rows, the add button and the row's error in this language`, editor.includes('value="Limpieza"') && editor.includes(tr('account.services.add'))
        && editor.includes(tr('account.services.err.name').replace(/'/g, '&#x27;')) && editor.includes(tr('account.services.price')), editor.slice(0, 300));
    const hidden = renderToStaticMarkup(createElement(ServicesEditor, { value: drafts, onChange: () => {}, errors: errs, showErrors: false, limit: 40 }));
    check(`${lng}: no error before the clinic tries to save`, !hidden.includes('acct-msg--error'));
    const { services } = tidyServices([row('Ortodoncia', '15000', true), row('Consulta', '')]);
    const profile = renderToStaticMarkup(createElement(ServiceList, { services, collapsible: false }));
    check(`${lng}: the public profile lists what the clinic saved, with "${tr('drawer.servicePriceFrom', { price: '' }).trim()}" on a from price`, profile.includes('Ortodoncia') && profile.includes('Consulta')
        && profile.includes(tr('drawer.servicePriceFrom', { price: '' }).trim()), profile.slice(0, 400));
}
check('every new string exists in both languages', same(Object.keys(en.account.services).sort(), Object.keys(es.account.services).sort())
    && same(Object.keys(en.account.services.err).sort(), Object.keys(es.account.services.err).sort()));

if (failures) { console.log(`\n${failures} check(s) FAILED`); process.exit(1); }
console.log('\nall checks passed');
