/**
 * Checks for the patient's "How did your visit go?" form (src/utils/visitFeedback.ts,
 * src/components/provider/VisitFeedback.tsx, migration 0074). No network, no database:
 * the form is rendered from made-up states with react-dom/server. The database side
 * (another account's question refused, 1,001 characters refused, re-send overwrites)
 * is the migration's own rule, called through submit_visit_feedback().
 *
 *   npx tsx scripts/visit-feedback-selftest.ts
 */
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { VisitFeedbackView, type ViewState, type ViewActions } from '../src/components/provider/VisitFeedbackView';
import {
    COMMENT_MAX, COPY, EMPTY, VISIT_FEEDBACK_ON, errorKind, feedbackLink, fromSaved, isFeedbackPath, isQuestionId, pickWent, settle, tijuanaToday, toPayload, visitAhead,
    type Draft, type Lang,
} from '../src/utils/visitFeedback';

// Plain tsx compiles JSX the old way and needs `React` in scope (as in reply-time-selftest.ts).
(globalThis as { React?: typeof React }).React = React;

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

const Q = '3f2b6c1e-8a4d-4c2b-9e1f-0a1b2c3d4e5f';
const P = '11111111-2222-4333-8444-555555555555';
const TODAY = '2026-12-19';

// ── Link and id ─────────────────────────────────────────────────────────
const link = feedbackLink('https://medsociety.one/', P, Q);
check('link: the clinic page with ?visit=', link === `https://medsociety.one/providers/${P}?visit=${Q}`, link);
check('link path is recognised by the sign-in page', isFeedbackPath(`/providers/${P}?visit=${Q}`));
check('sign-in page: ?visit= after another parameter', isFeedbackPath(`/providers/${P}?lang=es&visit=${Q}`));
check('sign-in page: a plain clinic page is not a feedback link', !isFeedbackPath(`/providers/${P}`));
check('sign-in page: a forum path is not a feedback link', !isFeedbackPath(`/community/x?visit=${Q}`));
check('question id: a uuid', isQuestionId(Q));
check('question id: junk, empty and null refused', !isQuestionId('1; drop') && !isQuestionId('') && !isQuestionId(null));

// ── Rules ───────────────────────────────────────────────────────────────
check('nothing picked: asks whether they went', JSON.stringify(toPayload(Q, EMPTY, 'en', null, TODAY)) === '{"problem":"pickWent"}');
const good: Draft = { went: 'yes', rating: 4, recommend: true, comment: '  Kind staff.\n ' };
const p = toPayload(Q, good, 'es', '2026-12-18', TODAY);
check('went yes: rating, recommend, trimmed comment, language', 'p_went' in p && p.p_rating === 4 && p.p_recommend === true && p.p_comment === 'Kind staff.' && p.p_language === 'es' && p.p_inquiry === Q, p);
check('went yes on the appointment day is allowed', 'p_went' in toPayload(Q, good, 'en', TODAY, TODAY));
check('went yes before the appointment: refused', JSON.stringify(toPayload(Q, good, 'en', '2026-12-20', TODAY)) === '{"problem":"notYet"}');
check('went no before the appointment: allowed', 'p_went' in toPayload(Q, { ...good, went: 'no', rating: null }, 'en', '2026-12-20', TODAY));
const no = pickWent(good, 'no');
check('switching to "didn\'t go" drops the rating', no.rating === null && no.went === 'no');
check('switching back to "went" leaves the rating empty, never a guess', pickWent(no, 'yes').rating === null);
const sneaky = toPayload(Q, { went: 'rescheduled', rating: 5, recommend: null, comment: '' }, 'en', null, TODAY);
check('a rating is never sent with "rescheduled"', 'p_went' in sneaky && sneaky.p_rating === null, sneaky);
const blank = toPayload(Q, { ...good, comment: ' \n\t ' }, 'en', null, TODAY);
check('a blank comment is sent as null', 'p_went' in blank && blank.p_comment === null);
check(`a ${COMMENT_MAX}-character comment is accepted`, 'p_went' in toPayload(Q, { ...good, comment: 'x'.repeat(COMMENT_MAX) }, 'en', null, TODAY));
check(`a ${COMMENT_MAX + 1}-character comment is refused`, JSON.stringify(toPayload(Q, { ...good, comment: 'x'.repeat(COMMENT_MAX + 1) }, 'en', null, TODAY)) === '{"problem":"tooLong"}');
check('visitAhead: no date is never ahead', !visitAhead(null, TODAY) && !visitAhead(TODAY, TODAY) && visitAhead('2026-12-20', TODAY));
check('Tijuana today: 05:00 UTC on the 20th is still the 19th', tijuanaToday(Date.parse('2026-12-20T05:00:00Z')) === '2026-12-19');
const reload = fromSaved({ went: 'yes', rating: 3, would_recommend: false, comment: null, updated_at: '2026-12-19T10:00:00Z' });
check('a saved answer reloads into the form', reload.went === 'yes' && reload.rating === 3 && reload.recommend === false && reload.comment === '');
check('errors: function missing → not ready', errorKind('Could not find the function public.my_visit_feedback(p_inquiry) in the schema cache') === 'notReady');
check('errors: another account → not mine', errorKind('no such question on this account') === 'notMine');
check('errors: anything else → try again', errorKind('Failed to fetch') === 'failed');

// ── Both languages ──────────────────────────────────────────────────────
const keys = (l: Lang) => Object.keys(COPY[l]).sort().join(',');
check('EN and ES have the same keys', keys('en') === keys('es'));
const empties = (['en', 'es'] as const).flatMap((l) => Object.entries(COPY[l]).filter(([, v]) => (typeof v === 'function' ? v('X' as never) : v).trim() === '').map(([k]) => `${l}.${k}`));
check('no empty string in either language', empties.length === 0, empties);
const same = Object.keys(COPY.en).filter((k) => {
    const e = COPY.en[k as keyof typeof COPY.en], s = COPY.es[k as keyof typeof COPY.es];
    const str = (v: unknown) => (typeof v === 'function' ? (v as (x: never) => string)('X' as never) : String(v));
    return str(e) === str(s) && !['no', 'count'].includes(k);
});
check('no EN string left untranslated in ES', same.length === 0, same);

// ── The form, rendered ──────────────────────────────────────────────────
const noop: ViewActions = { onDraft: () => {}, onSend: () => {}, onEdit: () => {}, onWithdraw: () => {}, onRetry: () => {} };
const render = (state: ViewState, lang: Lang = 'en') =>
    renderToStaticMarkup(createElement(MemoryRouter, null, createElement(VisitFeedbackView, { state, lang, today: TODAY, a: noop })));
const ready = (over: Partial<Extract<ViewState, { kind: 'ready' }>> = {}): ViewState =>
    ({ kind: 'ready', clinic: 'Clínica Sol', appointmentOn: '2026-12-18', saved: null, editing: false, draft: EMPTY, busy: false, problem: null, withdrawn: false, ...over });

/** The one <input> of a radio group with this value (React orders the attributes its own way). */
const tag = (html: string, name: string, value: string) =>
    (html.match(/<input[^>]*>/g) ?? []).find((t) => t.includes(`name="${name}"`) && t.includes(`value="${value}"`)) ?? '';

const fresh = render(ready());
check('fresh form: names the clinic and says answers are not published', fresh.includes('How did your visit to Clínica Sol go?') && fresh.includes('not published'));
check('fresh form: no rating until "Yes, I went"', !fresh.includes('name="vf-rating"'));
check('fresh form: Send button', fresh.includes('>Send<'));
const went = render(ready({ draft: { ...EMPTY, went: 'yes' } }));
check('"Yes, I went": five rating choices', (went.match(/name="vf-rating"/g) ?? []).length === 5);
const ahead = render(ready({ appointmentOn: '2026-12-28' }));
check('appointment ahead: "Yes, I went" is disabled and the date is named', /disabled/.test(tag(ahead, 'vf-went', 'yes')) && ahead.includes('December 28, 2026'), ahead.slice(0, 600));
const es = render(ready({ appointmentOn: '2026-12-28' }), 'es');
check('Spanish form: Spanish title and date', es.includes('¿Cómo le fue en su visita a Clínica Sol?') && es.includes('28 de diciembre de 2026'));
const saved = { went: 'yes' as const, rating: 5, would_recommend: true, comment: 'Bien', updated_at: '2026-12-19T10:00:00Z' };
const thanks = render(ready({ saved, draft: fromSaved(saved) }));
check('saved: thanks, change and take back, no form', thanks.includes('Your answer is saved') && thanks.includes('Change my answer') && thanks.includes('Take my answer back') && !thanks.includes('<form'));
// 01:30 UTC on the 20th is 17:30 on the 19th in Tijuana: the patient saved it on the 19th.
const evening = { ...saved, updated_at: '2026-12-20T01:30:00.000Z' };
const eveningEn = render(ready({ saved: evening, draft: fromSaved(evening) }));
const eveningEs = render(ready({ saved: evening, draft: fromSaved(evening) }), 'es');
check('saved in the Tijuana evening: shows that day, not tomorrow (EN)', eveningEn.includes('December 19, 2026') && !eveningEn.includes('December 20'), eveningEn.match(/Saved[^<]*/)?.[0]);
check('saved in the Tijuana evening: shows that day, not tomorrow (ES)', eveningEs.includes('19 de diciembre de 2026') && !eveningEs.includes('20 de diciembre'), eveningEs.match(/Guardad[^<]*/)?.[0]);
const editing = render(ready({ saved, editing: true, draft: fromSaved(saved) }));
check('editing a saved answer: the old answer is picked, button says Save changes', /checked/.test(tag(editing, 'vf-rating', '5')) && editing.includes('Save changes') && editing.includes('>Bien</textarea>'));
const back = render(ready({ withdrawn: true, draft: fromSaved(saved) }));
check('taken back: says so, keeps the answer so Send puts it back', back.includes('Press Send to put it back') && /checked/.test(tag(back, 'vf-rating', '5')) && back.includes('>Send<'));
const out = render({ kind: 'signedOut', next: `/providers/${P}?visit=${Q}` });
check('signed out: a sign-in link that comes back here', out.includes(`/login?next=${encodeURIComponent(`/providers/${P}?visit=${Q}`)}`));
check('another account: says so, no retry', render({ kind: 'error', error: 'notMine' }).includes('account that sent it') && !render({ kind: 'error', error: 'notMine' }).includes('Try again'));
check('load failed: Try again button', render({ kind: 'error', error: 'failed' }).includes('Try again'));
check('form not open yet (0074 not applied): no retry promise', render({ kind: 'error', error: 'notReady' }, 'es').includes('aún no está abierto'));
check('a problem is shown in the form', render(ready({ problem: 'pickWent' })).includes('Tell us whether you went first.'));
check('busy: Sending… and the choices locked', render(ready({ busy: true })).includes('Sending…'));

// ── Account switching while a load or save is in flight ─────────────────
// settle() is what VisitFeedback's setState runs. A result for an account or question
// that is no longer the live one is dropped; it never replaces the live one's state.
type S = { kind: string; who?: string };
const loading: S = { kind: 'loading' };
type Box = { key: string; s: S } | null;
let box: Box = null;
let live = 'A:q';
live = 'B:q';                                                                  // A's load started, then B signed in
box = settle<S>(box, 'B:q', live, () => ({ kind: 'ready', who: 'B' }), loading); // B's load lands first
box = settle<S>(box, 'A:q', live, () => ({ kind: 'ready', who: 'A' }), loading); // A's slow load lands last
check('stale load: B keeps its loaded form after A\'s late result', box?.key === 'B:q' && box.s.kind === 'ready' && box.s.who === 'B', box);
box = { key: 'A:q', s: { kind: 'ready', who: 'A' } };                           // A pressed Send, then B signed in
box = settle<S>(box, 'B:q', live, () => ({ kind: 'ready', who: 'B' }), loading); // B's load lands
box = settle<S>(box, 'A:q', live, (s) => ({ ...s, kind: 'saved' }), loading);    // A's save returns
check('stale save: A\'s finished save does not replace B\'s form', box?.key === 'B:q' && box.s.kind === 'ready' && box.s.who === 'B', box);
box = settle<S>(box, 'B:q', live, (s) => ({ ...s, kind: 'saved' }), loading);
check('live update: builds on the live state', box?.key === 'B:q' && box.s.kind === 'saved' && box.s.who === 'B', box);
const fromOther: Box = settle<S>({ key: 'A:q', s: { kind: 'ready', who: 'A' } }, 'B:q', 'B:q', (s) => s, loading);
check('live update over another key\'s state: starts from loading, never from A\'s', fromOther?.key === 'B:q' && fromOther.s.kind === 'loading' && fromOther.s.who === undefined, fromOther);

// ── Switched off unless VITE_VISIT_FEEDBACK=on (migration 0074 is not applied) ──
const src = (f: string) => readFileSync(f, 'utf8');
check('flag: off when VITE_VISIT_FEEDBACK is not set', VISIT_FEEDBACK_ON === false);
const page = src('src/pages/ProviderPage.tsx');
check('flag: the clinic page reads ?visit= only when on, and loads the form lazily',
    page.includes('const visitId = VISIT_FEEDBACK_ON ? params.get(VISIT_PARAM) : null;')
    && page.includes("lazy(() => import('../components/provider/VisitFeedback')")
    && !/^import .*components\/provider\/VisitFeedback/m.test(page) && !page.includes('visitFeedback.css'));
check('flag: "Copy feedback link" in Admin → Inquiries only when on',
    src('src/components/admin/InquiryQueuePanel.tsx').includes('{VISIT_FEEDBACK_ON && r.provider_id && <FeedbackLink'));
check('flag: the sign-in page keeps its usual words unless on',
    src('src/pages/LoginPage.tsx').includes(': VISIT_FEEDBACK_ON && isFeedbackPath(next)'));
const callers = ['src/pages/ProviderPage.tsx', 'src/components/admin/InquiryQueuePanel.tsx', 'src/pages/LoginPage.tsx']
    .filter((f) => src(f).includes('myVisitFeedback'));
check('flag: the 0074 calls (lib/myVisitFeedback) are reached only through the lazy form', callers.length === 0, callers);

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall visit feedback checks passed');
process.exit(failures ? 1 : 0);
