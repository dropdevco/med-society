/**
 * Checks for the lane 1 pilot scoreboard on the Admin overview: the counts per
 * Tijuana day (src/utils/pilotScoreboard.ts) and the table the panel renders
 * (ScoreboardTable in src/components/admin/PilotScoreboard.tsx, the same
 * component the Overview shows once the queue has loaded). Made-up rows, no network.
 *
 *   npx tsx scripts/pilot-scoreboard-selftest.ts
 */
import * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
// tsx compiles JSX the classic way (React.createElement); Vite uses the automatic runtime.
(globalThis as { React?: unknown }).React = React;
import { pilotDay, scoreboard, share } from '../src/utils/pilotScoreboard';
import { ScoreboardTable } from '../src/components/admin/PilotScoreboard';
import { queueCounts, type QueueRow } from '../src/utils/inquiryQueue';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

// Noon in Tijuana (UTC-8 in December).
const NOW = Date.parse('2026-12-15T20:00:00Z');
const H = 36e5;
const at = (iso: string, plusH = 0) => new Date(Date.parse(iso) + plusH * H).toISOString();
const q = (id: string, created: string, extra: Partial<QueueRow> = {}): QueueRow => ({
    id, created_at: created, provider_id: null, provider_name: `Clinic ${id}`, patient_name: 'Made-up', language: 'en', preferred_time: null,
    message: 'x', status: 'new', contacted_at: null, replied_at: null, clinic_reply: null, closed_at: null,
    appointment_on: null, appointment_set_at: null, ...extra,
});
const ROWS: QueueRow[] = [
    q('today', '2026-12-15T17:00:00Z'),                                                                          // 3 h old, waiting
    q('late-evening', '2026-12-15T07:30:00Z', { status: 'replied', contacted_at: at('2026-12-15T07:30:00Z', 1),  // 23:30 on the 14th in Tijuana
        replied_at: at('2026-12-15T07:30:00Z', 10), clinic_reply: 'Yes' }),
    q('slow', '2026-12-13T18:00:00Z', { status: 'replied', contacted_at: at('2026-12-13T18:00:00Z', 2),          // answered after 30 h
        replied_at: at('2026-12-13T18:00:00Z', 30), clinic_reply: 'Yes' }),
    q('date', '2026-12-13T19:00:00Z', { status: 'contacted', contacted_at: at('2026-12-13T19:00:00Z', 1),        // a date 5 h later
        appointment_on: '2026-12-20', appointment_set_at: at('2026-12-13T19:00:00Z', 5) }),
    q('untracked', '2026-12-12T18:00:00Z', { status: 'contacted' }),                                               // marked before 0072
    q('closed', '2026-12-12T19:00:00Z', { status: 'closed', closed_at: at('2026-12-12T19:00:00Z', 1) }),
    q('old', '2026-11-25T18:00:00Z'),                                                                            // outside 14 days
    q('waiting5d', '2026-12-10T18:00:00Z'),
];

// ── Days ─────────────────────────────────────────────────────────────────────
check('Tijuana day: 07:30 UTC on the 15th is the 14th', pilotDay('2026-12-15T07:30:00Z') === '2026-12-14');
const s = scoreboard(ROWS, NOW);
check('14 days, newest first', s.days.length === 14 && s.days[0].day === '2026-12-15' && s.days[13].day === '2026-12-02', s.days.map((d) => d.day));
const day = (d: string) => s.days.find((x) => x.day === d);
check('today: one sent, waiting, not yet due for the 24 h measure',
    JSON.stringify(day('2026-12-15')) === JSON.stringify({ day: '2026-12-15', sent: 1, contacted: 0, answered: 0, within24h: 0, due24h: 0, waiting: 1, appointment: 0 }), day('2026-12-15'));
check('a late-evening question counts on its Tijuana day', day('2026-12-14')?.sent === 1 && day('2026-12-14')?.within24h === 1, day('2026-12-14'));
check('slow reply and appointment date on the 13th: 2 answered, 1 within 24 h, 1 appointment',
    day('2026-12-13')?.answered === 2 && day('2026-12-13')?.within24h === 1 && day('2026-12-13')?.appointment === 1, day('2026-12-13'));
check('older contacted row counts as contacted, not waiting; closed counts as neither',
    day('2026-12-12')?.contacted === 1 && day('2026-12-12')?.waiting === 0, day('2026-12-12'));
check('older contacted row and closed-without-answer row are not judged for 24 h (as in the queue)',
    day('2026-12-12')?.due24h === 0 && day('2026-12-12')?.within24h === 0, day('2026-12-12'));
check('a question waiting 5 days counts as a 24 h miss (the queue lists it as late)',
    day('2026-12-10')?.due24h === 1 && day('2026-12-10')?.within24h === 0 && day('2026-12-10')?.waiting === 1, day('2026-12-10'));
check('last 7 days totals', JSON.stringify(s.last7) === JSON.stringify(
    { day: 'Last 7 days', sent: 7, contacted: 4, answered: 3, within24h: 2, due24h: 4, waiting: 2, appointment: 1 }), s.last7);

// ── The 24 h rate uses the queue's rules ─────────────────────────────────────
// The review's case: (a) replied after 5 h, (b) closed with no answer, 50 h
// old, (c) marked contacted with no time, 48 h old. The Inquiries tab says
// "1 of 1"; so must the scoreboard.
const ago = (h: number) => at('2026-12-15T20:00:00Z', -h);
const REVIEW: QueueRow[] = [
    q('a', ago(60), { status: 'replied', replied_at: ago(55), clinic_reply: 'Yes' }),
    q('b', ago(50), { status: 'closed', closed_at: ago(49) }),
    q('c', ago(48), { status: 'contacted' }),
];
const rv = scoreboard(REVIEW, NOW).last7;
const qc = queueCounts(REVIEW, NOW);
check('closed and untracked rows: scoreboard says 1 of 1, as the Inquiries tab does',
    share(rv.within24h, rv.due24h) === '1 of 1 (100%)' && rv.within24h === qc.within24h && rv.due24h === qc.replied + qc.late,
    { scoreboard: share(rv.within24h, rv.due24h), queue: qc });
// An appointment date with no time it was set: answered, but nobody knows when.
const noTime = scoreboard([q('d', ago(40), { status: 'contacted', contacted_at: ago(39), appointment_on: '2026-12-20' })], NOW).last7;
check('answered with no answer time: answered, not judged for 24 h', noTime.answered === 1 && noTime.due24h === 0, noTime);
// A closed question that had been answered keeps its answer time.
const closedAns = scoreboard([q('e', ago(40), { status: 'closed', closed_at: ago(10), replied_at: ago(30), clinic_reply: 'Yes' })], NOW).last7;
check('closed after an answer: still judged by its answer time', closedAns.due24h === 1 && closedAns.within24h === 1, closedAns);
// Same rows: numerator = the tab's within-24h replies; denominator = its recorded replies plus its late questions.
const inWindow = ROWS.filter((r) => r.id !== 'old');
const all = scoreboard(inWindow, NOW);
const tab = queueCounts(inWindow, NOW);
check('14-day totals line up with the tab: within = its within-24h, out of its replies + its late',
    all.last7.within24h + all.prev7.within24h === tab.within24h && all.last7.due24h + all.prev7.due24h === tab.replied + tab.late,
    { last7: all.last7, prev7: all.prev7, tab });
check('a question outside the 14 days is left out', s.prev7.sent === 0, s.prev7);

// ── Coverage ─────────────────────────────────────────────────────────────────
check('all loaded: not partial', scoreboard(ROWS, NOW, 14, true).partial === false);
check('limit hit, but the oldest loaded is before the window: not partial', scoreboard(ROWS, NOW, 14, false).partial === false);
check('limit hit and the oldest loaded is inside the window: partial', scoreboard(ROWS.filter((r) => r.id !== 'old'), NOW, 14, false).partial === true);
check('limit hit with nothing usable: partial', scoreboard([], NOW, 14, false).partial === true);

// ── Daylight saving: every day once ─────────────────────────────────────────
for (const iso of ['2026-03-08T20:00:00Z', '2026-03-09T07:30:00Z', '2026-11-01T20:00:00Z', '2026-11-02T07:30:00Z']) {
    const d = scoreboard([], Date.parse(iso)).days.map((x) => x.day);
    check(`DST around ${iso}: 14 distinct consecutive days`, new Set(d).size === 14
        && d.every((k, i) => i === 0 || Date.parse(`${d[i - 1]}T12:00:00Z`) - Date.parse(`${k}T12:00:00Z`) === 24 * H), d);
}

// ── Wording ──────────────────────────────────────────────────────────────────
check('share with nothing due says so', share(0, 0) === 'none due yet');
check('share rounds', share(2, 6) === '2 of 6 (33%)');

// ── The panel's table ────────────────────────────────────────────────────────
const html = renderToStaticMarkup(createElement(ScoreboardTable, { rows: ROWS, now: NOW, loadedAll: true }));
check('table shows the totals rows', html.includes('Last 7 days') && html.includes('The 7 days before'));
check('table shows the 24 h share', html.includes('2 of 4 (50%)'), html.slice(0, 400));
check('table lists 14 days', (html.match(/<td>2026-12-\d\d<\/td>/g) ?? []).length === 14);
check('numbers that are not recorded are named, not shown as zero',
    html.includes('Questions started') && html.includes('Visits') && html.includes('Feedback returned'));
check('no NaN or undefined', !/NaN|undefined/.test(html));
check('partial note only when partial', !html.includes('may be missing some')
    && renderToStaticMarkup(createElement(ScoreboardTable, { rows: ROWS.slice(0, 3), now: NOW, loadedAll: false })).includes('Only the newest 3 questions were loaded'));
const none = renderToStaticMarkup(createElement(ScoreboardTable, { rows: [], now: NOW, loadedAll: true }));
check('no questions: zeros, no share text on empty days', !none.includes('none due yet') && none.includes('<td class="n">0</td>'));

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
