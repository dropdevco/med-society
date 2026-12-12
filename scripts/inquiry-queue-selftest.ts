/**
 * Admin inquiry queue (migration 0072): stages, the 24-hour reply measure and
 * the short ages the queue shows. No network, no database; made-up rows only.
 *   npx tsx scripts/inquiry-queue-selftest.ts
 * The database side runs with: bash supabase/tests/inquiry-queue/run.sh
 */
import { age, overdue, replyHours, stage, summarize, toLocalInput, type QueueRow } from '../src/utils/inquiryQueue';

let failed = 0;
function check(name: string, ok: boolean) {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
    if (!ok) failed++;
}

const NOW = Date.parse('2026-12-12T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const row = (over: Partial<QueueRow>): QueueRow => ({
    id: 'x', created_at: hoursAgo(2), provider_id: null, provider_name: 'Clinica', patient_name: 'Ana', message: 'Hi',
    preferred_time: null, language: 'en', status: 'new', notes: null, contacted_at: null, clinic_reply: null, replied_at: null, closed_at: null, ...over,
});

check('a fresh question is new', stage(row({})) === 'new');
check('a status of contacted from before 0072 counts as contacted', stage(row({ status: 'contacted' })) === 'contacted');
check('contacted_at makes it contacted', stage(row({ contacted_at: hoursAgo(1) })) === 'contacted');
check('a reply makes it replied', stage(row({ status: 'contacted', contacted_at: hoursAgo(1), replied_at: hoursAgo(0.5), clinic_reply: 'Yes' })) === 'replied');
check('closed wins over a reply', stage(row({ status: 'closed', closed_at: hoursAgo(0), replied_at: hoursAgo(1), clinic_reply: 'Yes' })) === 'closed');

check('reply hours are measured from the question', replyHours(row({ created_at: hoursAgo(30), replied_at: hoursAgo(10) })) === 20);
check('no reply, no hours', replyHours(row({})) === null);

check('waiting 25 hours with no reply is overdue', overdue(row({ created_at: hoursAgo(25) }), NOW));
check('waiting 23 hours is not overdue yet', !overdue(row({ created_at: hoursAgo(23) }), NOW));
check('a contacted question with no reply after 25 hours is still overdue', overdue(row({ created_at: hoursAgo(25), status: 'contacted', contacted_at: hoursAgo(24) }), NOW));
check('a replied question is never overdue', !overdue(row({ created_at: hoursAgo(50), replied_at: hoursAgo(1), clinic_reply: 'Yes' }), NOW));
check('a closed question is never overdue', !overdue(row({ created_at: hoursAgo(50), status: 'closed', closed_at: hoursAgo(1) }), NOW));

const sum = summarize([
    row({ created_at: hoursAgo(2) }),                                                       // waiting, fresh
    row({ created_at: hoursAgo(30) }),                                                      // waiting, overdue
    row({ created_at: hoursAgo(30), replied_at: hoursAgo(10), clinic_reply: 'a' }),       // replied in 20 h
    row({ created_at: hoursAgo(80), replied_at: hoursAgo(20), clinic_reply: 'b' }),       // replied in 60 h
    row({ created_at: hoursAgo(80), status: 'closed', closed_at: hoursAgo(70) }),         // closed unanswered
], NOW);
check('summary counts waiting questions (closed ones excluded)', sum.waiting === 2);
check('summary counts overdue questions', sum.overdue === 1);
check('summary counts replies and those within 24 h', sum.replied === 2 && sum.within24 === 1);
check('summary counts every row', sum.total === 5);
check('a reply at exactly 24 h counts as within', summarize([row({ created_at: hoursAgo(24), replied_at: hoursAgo(0), clinic_reply: 'c' })], NOW).within24 === 1);
check('an empty queue sums to zero', JSON.stringify(summarize([], NOW)) === JSON.stringify({ total: 0, waiting: 0, overdue: 0, replied: 0, within24: 0 }));

check('age under an hour', age(0.4) === 'under 1 h');
check('age in hours', age(5.9) === '5 h');
check('age in days and hours', age(52) === '2 d 4 h');
check('age in whole days', age(72) === '3 d');
check('a negative age (clock skew) reads as under 1 h', age(-1) === 'under 1 h');

const local = new Date(2026, 11, 12, 9, 5);
check('datetime-local value from a Date', toLocalInput(null, local) === '2026-12-12T09:05');
check('datetime-local value round-trips to the same instant', new Date(toLocalInput(local.toISOString())).getTime() === local.getTime());

if (failed) { console.log(`\n${failed} check(s) failed`); process.exit(1); }
console.log('\nall inquiry queue checks passed');
