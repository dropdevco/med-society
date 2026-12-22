/**
 * The text a clinic writes about itself, on its public profile: how it is
 * tidied, when it folds, that it is only ever plain text, and that every part
 * of a profile we count has a name in the doctor's analytics. No network.
 *   npx tsx scripts/about-selftest.ts
 */
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../src/i18n/locales/en.json';
import es from '../src/i18n/locales/es.json';
import { aboutTextOf, isLongAbout } from '../src/utils/aboutText';

// Plain tsx compiles JSX the old way: it needs `React` in scope.
(globalThis as { React?: typeof React }).React = React;
const { AboutText } = await import('../src/components/provider/AboutText');

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};
await i18n.use(initReactI18next).init({
    resources: { en: { translation: en }, es: { translation: es } },
    lng: 'en', fallbackLng: 'en', interpolation: { escapeValue: false },
});

check('text: nothing, blanks or something that is not text shows nothing', [null, undefined, '', ' \n\t ', 5, {}].every((v) => aboutTextOf(v) === null));
check('text: paragraphs are kept, extra blank lines and spaces are not', aboutTextOf('  Uno.\r\n\r\n\r\n\r\nDos   tres. \n Cuatro. ') === 'Uno.\n\nDos tres.\nCuatro.');
check('fold: a short text is shown whole, a long one or one of many lines folds', !isLongAbout('a'.repeat(560)) && isLongAbout('a'.repeat(561)) && !isLongAbout('a\nb\nc\nd\ne\nf') && isLongAbout('a\nb\nc\nd\ne\nf\ng'));

const css = readFileSync('src/index.css', 'utf8');
check('fold: the style sheet cuts at the same six lines', /\.ms-about\.is-folded p \{[^}]*-webkit-line-clamp: 6;/.test(css) && readFileSync('src/utils/aboutText.ts', 'utf8').includes('FOLDED_LINES = 6;'));

const html = (text: unknown) => renderToStaticMarkup(createElement(AboutText, { text }));
for (const lng of ['en', 'es'] as const) {
    await i18n.changeLanguage(lng);
    const tr = i18n.getFixedT(lng);
    const short = html('Soy médico.');
    check(`${lng}: a short text has its heading and no button`, short.includes(`>${tr('providerPage.about')}</h2>`) && short.includes('Soy médico.') && !short.includes('<button') && !short.includes('is-folded'));
    const long = html('palabra '.repeat(100));
    check(`${lng}: a long text starts folded, whole in the page, with a button`, long.includes('is-folded') && long.includes('aria-expanded="false"') && long.includes(tr('drawer.readMore')) && (long.match(/palabra/g) ?? []).length === 100);
    check(`${lng}: no text, no section`, html('  ') === '');
}
check('safety: markup and links a clinic types stay text', !/<(script|a|img)\b/.test(html('<script>x</script><img src=x> https://example.com <a href="x">y</a>')));

// Every data-section on a profile is counted and shown to the doctor by name.
const dir = 'src/components/provider/';
const used = new Set(['AboutText', 'ClinicView', 'ContactCard', 'OpeningHours', 'PractisesAt', 'ProviderView', 'ReplyTimeNote']
    .flatMap((f) => [...readFileSync(`${dir}${f}.tsx`, 'utf8').matchAll(/data-section="([a-z-]+)"/g)].map((m) => m[1])));
const type = readFileSync('src/utils/analytics.ts', 'utf8').split('export type ProfileSection')[1].split(';')[0];
const unnamed = [...used].filter((k) => !(k in en.analytics.section) || !(k in es.analytics.section) || !type.includes(`'${k}'`));
check('analytics: every counted section has a name in both languages', used.size >= 13 && unnamed.length === 0, { unnamed, used: [...used] });

// The site builder's "Edit" buttons jump to fields that exist.
const form = readFileSync('src/components/account/ClinicProfileForm.tsx', 'utf8') + readFileSync('src/components/account/LanguagePicker.tsx', 'utf8');
const targets = [...readFileSync('src/components/account/SiteKnown.tsx', 'utf8').matchAll(/field: '([a-z-]+)'/g)].map((m) => m[1]);
check('dashboard: each "Edit" goes to a field that exists', targets.length === 8 && targets.every((f) => form.includes(`id="${f}"`)), targets);

if (failures) { console.log(`\n${failures} check(s) FAILED`); process.exit(1); }
console.log('\nall checks passed');
