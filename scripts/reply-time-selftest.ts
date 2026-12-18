/**
 * "Usually replies within a day" on a profile (src/utils/replyTime.ts,
 * src/components/provider/ReplyTime.tsx). No env, no network.
 *   npx tsx scripts/reply-time-selftest.ts
 * (plain tsx compiles JSX the old way and needs `React` in scope, so it is put there below)
 * The database rule itself is tested by supabase/tests/reply-time/run.sh.
 */
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { REPLY_TIME_TEXT, replyLang, showsReplyTime } from '../src/utils/replyTime';
import { ReplyTimeNote } from '../src/components/provider/ReplyTimeNote';

(globalThis as { React?: typeof React }).React = React;

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};

// Only a literal true from the RPC shows the line.
check('true shows it', showsReplyTime(true, null));
check('false shows nothing', !showsReplyTime(false, null));
check('null shows nothing', !showsReplyTime(null, null));
check('an error shows nothing, even with data', !showsReplyTime(true, { message: 'rate limited' }));
check('a truthy non-boolean shows nothing', !showsReplyTime('true', null) && !showsReplyTime(1, null) && !showsReplyTime({}, null));

// Both languages, same keys, no figure in either (the rule is "no number shown").
const en = REPLY_TIME_TEXT.en, es = REPLY_TIME_TEXT.es;
check('EN and ES have the same keys', Object.keys(en).join() === Object.keys(es).join());
for (const [lang, text] of Object.entries(REPLY_TIME_TEXT)) {
    check(`${lang}: the line names no figure`, !/\d/.test(text.line), text.line);
    check(`${lang}: no empty string`, Object.values(text).every((s) => s.trim().length > 0));
}
check('replyLang: es-MX → es', replyLang('es-MX') === 'es');
check('replyLang: en → en', replyLang('en') === 'en');
check('replyLang: undefined → en', replyLang(undefined) === 'en');

// The rendered line.
check('hidden: renders nothing', renderToStaticMarkup(createElement(ReplyTimeNote, { show: false, lang: 'en' })) === '');
const enHtml = renderToStaticMarkup(createElement(ReplyTimeNote, { show: true, lang: 'en' }));
const esHtml = renderToStaticMarkup(createElement(ReplyTimeNote, { show: true, lang: 'es' }));
check('EN: says the line', enHtml.includes(en.line), enHtml);
check('ES: says the line', esHtml.includes(es.line), esHtml);
check('ES: no English left in it', !esHtml.includes(en.line) && !esHtml.includes(en.why), esHtml);
check('screen readers hear why', enHtml.includes('sr-only') && enHtml.includes(en.why));

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
