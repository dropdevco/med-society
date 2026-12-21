/**
 * Checks for Admin → Feedback → "How visits went" (src/utils/visitFeedbackAdmin.ts,
 * src/components/admin/VisitFeedbackCard.tsx, admin_visit_feedback() in migration 0074).
 * No network: the table is rendered from made-up rows with react-dom/server.
 *
 *   npx tsx scripts/visit-feedback-admin-selftest.ts
 */
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { VisitFeedbackBody, VisitFeedbackCard, VisitFeedbackTable } from '../src/components/admin/VisitFeedbackCard';
import { answerLine, byClinic, createVisitLoader, loadProblem, type VisitAnswer, type VisitLoadState } from '../src/utils/visitFeedbackAdmin';

// Plain tsx compiles JSX the old way and needs `React` in scope (as in reply-time-selftest.ts).
(globalThis as { React?: typeof React }).React = React;

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

let n = 0;
const row = (over: Partial<VisitAnswer>): VisitAnswer => ({
    inquiry_id: `q${++n}`, provider_id: 'p-sol', provider_name: 'Clínica Sol', patient_name: 'Ana', appointment_on: '2026-12-15',
    went: 'yes', rating: 5, would_recommend: true, comment: null, language: 'es',
    created_at: '2026-12-16T10:00:00Z', updated_at: '2026-12-16T10:00:00Z', ...over,
});

const ROWS: VisitAnswer[] = [
    row({ rating: 5, updated_at: '2026-12-18T10:00:00Z', comment: 'Muy amables' }),
    row({ rating: 4, would_recommend: false }),
    row({ went: 'no', rating: null, would_recommend: null }),
    row({ went: 'rescheduled', rating: null, would_recommend: null, comment: '   ' }),
    // Another listing with the same name: kept apart by its id.
    row({ provider_id: 'p-sol-2', rating: 2, updated_at: '2026-12-17T10:00:00Z' }),
    // A question saved without a listing id: grouped by name, ignoring case and spaces.
    // (A removed listing is not this case: patient_inquiries.provider_id has no foreign key,
    // so its questions keep the old id and the clinic keeps its own row; see the check below.)
    row({ provider_id: null, provider_name: 'Dental Norte ', rating: null, would_recommend: true, updated_at: '2026-12-10T10:00:00Z' }),
    row({ provider_id: null, provider_name: 'dental norte', went: 'no', rating: null, would_recommend: null, updated_at: '2026-12-11T10:00:00Z' }),
    row({ provider_id: null, provider_name: null, rating: 3, updated_at: '2026-12-09T10:00:00Z' }),
];

const clinics = byClinic(ROWS);
const sol = clinics.find((c) => c.key === 'p-sol');
check('one row per listing id: same name, two listings stay apart', clinics.filter((c) => c.name === 'Clínica Sol').length === 2);
check('Clínica Sol: 4 answers, 2 went, 1 did not go, 1 moved', sol?.answers === 4 && sol.went === 2 && sol.notWent === 1 && sol.rescheduled === 1, sol);
check('Clínica Sol: rating is the mean of the two given (4.5), not of all answers', sol?.rating === 4.5 && sol.rated === 2, sol);
check('Clínica Sol: 1 would recommend, 1 would not', sol?.recommendYes === 1 && sol.recommendNo === 1);
check('a blank comment is not counted', sol?.comments === 1);
check('newest answer kept per clinic', sol?.latest === '2026-12-18T10:00:00Z');
const norte = clinics.find((c) => c.key === 'name:dental norte');
check('no listing id: grouped by name, case and spaces ignored', norte?.answers === 2 && norte.name === 'Dental Norte', norte);
check('nobody rated: rating is null, never 0', norte?.rating === null && norte.rated === 0);
check('no name and no id: "Unknown clinic"', clinics.some((c) => c.name === 'Unknown clinic' && c.answers === 1));
check('most answers first, then newest', clinics.map((c) => c.key).join() === 'p-sol,name:dental norte,p-sol-2,name:unknown clinic', clinics.map((c) => c.key));
check('a rating on a "did not go" answer (should not exist) is ignored', byClinic([row({ went: 'no', rating: 1 })])[0].rating === null);
check('no rows: no clinics', byClinic([]).length === 0);

check('answer line: went, rating, recommend', answerLine(row({ rating: 4, would_recommend: false })) === 'Went · 4/5 · would not recommend');
check('answer line: did not go, nothing else', answerLine(row({ went: 'no', rating: null, would_recommend: null })) === 'Did not go');
check('load problem: missing function names the migration', loadProblem('Could not find the function public.admin_visit_feedback(p_limit)').endsWith('(is migration 0074 applied?)'));
check('load problem: admins only is passed on as is', loadProblem('admins only') === 'admins only');

const html = renderToStaticMarkup(createElement(VisitFeedbackTable, { rows: ROWS, limit: 500 }));
check('table: one line per clinic', (html.match(/<tr>/g) ?? []).length === 1 + clinics.length);
check('table: rating column reads 4.5 (2 rated)', html.includes('4.5 (2 rated)'));
check('table: unrated clinic shows —', html.includes('<td>—</td>'));
check('table: clinic links to its page', html.includes('href="/providers/p-sol"'));
check('table: comment is shown in the newest answers', html.includes('Muy amables'));
check('table: says answers are private', html.includes('never shown on a profile'));
check('table: under the cap, no "only the newest" note', !html.includes('Only the newest'));
check('table: at the cap, says only the newest are counted', renderToStaticMarkup(createElement(VisitFeedbackTable, { rows: ROWS, limit: ROWS.length })).includes(`Only the newest ${ROWS.length} answers`));
check('no answers yet: says so', renderToStaticMarkup(createElement(VisitFeedbackTable, { rows: [], limit: 500 })).includes('No answers yet'));
const first = renderToStaticMarkup(createElement(VisitFeedbackCard, { fetchAnswers: () => new Promise<VisitAnswer[]>(() => {}) }));
check('card: first render says Loading, under its title', first.includes('How visits went') && first.includes('Loading…'));

// A removed listing keeps its id (no foreign key in migration 0009), so it keeps its own row and link.
const removed = byClinic([row({ provider_id: 'p-gone', provider_name: 'Clínica Cerrada' }), row({ provider_id: 'p-gone', provider_name: 'Clínica Cerrada' })]);
check('removed listing: still one row under its old id', removed.length === 1 && removed[0].key === 'p-gone' && removed[0].answers === 2, removed);
check('table: says a removed clinic\'s link no longer opens a page', html.includes('its link no longer opens a page'));

// Loading, Try again and Admin's Refresh (createVisitLoader, which VisitFeedbackCard runs).
const body = (s: VisitLoadState) => renderToStaticMarkup(createElement(VisitFeedbackBody, { state: s, onRetry: () => {} }));
const tick = () => new Promise((r) => setTimeout(r, 0));

async function loaderChecks() {
    // A fetch whose replies the test hands out one by one.
    const pending: { resolve: (r: VisitAnswer[]) => void; reject: (e: Error) => void }[] = [];
    const limits: number[] = [];
    const fetchAnswers = (limit: number) => { limits.push(limit); return new Promise<VisitAnswer[]>((resolve, reject) => pending.push({ resolve, reject })); };
    const states: VisitLoadState[] = [];
    const loader = createVisitLoader(fetchAnswers, 500, (s) => states.push(s));
    const last = () => states[states.length - 1];

    const feedbackA = { counts: {} }, feedbackB = { counts: {} };
    void loader.sync(feedbackA);
    check('first open: loads once', pending.length === 1);
    check('first open: renders Loading…', body(last()).includes('Loading…'));
    check('same feedback again (re-render, StrictMode): no second load', loader.sync(feedbackA) === null && pending.length === 1);

    pending[0].reject(new Error('Could not find the function public.admin_visit_feedback(p_limit)'));
    await tick();
    check('failed load: error with Try again', body(last()).includes('role="alert"') && body(last()).includes('Try again') && last().error.endsWith('(is migration 0074 applied?)'));

    // Try again: the error goes and Loading… shows at once, before any reply.
    void loader.load();
    check('Try again: a new load starts', pending.length === 2);
    check('Try again: error cleared at once', last().error === '' && last().loading);
    check('Try again: shows Loading… while it waits', body(last()).includes('Loading…') && !body(last()).includes('Could not load'));
    pending[1].resolve([row({ provider_id: 'p-a', provider_name: 'Clínica A' })]);
    await tick();
    check('Try again: answers shown when they arrive', body(last()).includes('Clínica A') && !body(last()).includes('Reloading'));

    // Admin's Refresh: loadFeedback gives FeedbackPanel a new `data` object, the card's reloadKey.
    void loader.sync(feedbackB);
    check('Refresh (new feedback object): loads the answers again', pending.length === 3);
    check('Refresh: old answers stay, marked Reloading…', body(last()).includes('Clínica A') && body(last()).includes('Reloading…'));
    pending[2].resolve([row({ provider_id: 'p-a', provider_name: 'Clínica A' }), row({ provider_id: 'p-b', provider_name: 'Clínica B' })]);
    await tick();
    check('Refresh: the new answer shows', body(last()).includes('Clínica B'));

    // Two loads in flight: the older reply must not overwrite the newer one.
    void loader.load(); void loader.load();
    pending[4].resolve([row({ provider_id: 'p-new', provider_name: 'Newer' })]);
    await tick();
    pending[3].resolve([row({ provider_id: 'p-old', provider_name: 'Older' })]);
    await tick();
    check('overtaken reply is dropped', body(last()).includes('Newer') && !body(last()).includes('Older'));
    check('loader: every load asks for the 500 cap', limits.length === 5 && limits.every((l) => l === 500), limits);
}

void loaderChecks().then(() => {
    console.log(failures ? `\n${failures} check(s) FAILED` : '\nall visit feedback admin checks passed');
    process.exit(failures ? 1 : 0);
}, (e) => { console.error(e); process.exit(1); });
