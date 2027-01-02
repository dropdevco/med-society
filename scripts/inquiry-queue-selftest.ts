/**
 * Checks for the admin inquiry queue rules (src/utils/inquiryQueue.ts,
 * migration 0072). No network. The database side is checked by
 * `bash supabase/tests/inquiry-queue/run.sh`.
 *
 *   npx tsx scripts/inquiry-queue-selftest.ts
 */
import { answerEmailConfirm, answerEmailError, answerEmailLine, awaitingReply, clinicToday, currentVisit, hoursLabel, inView, localToIso, offerAnswerEmail, overdue, queueCounts, replyHours, sendAnswerEmail, stageLine, stepArgs, undoSteps, visitChoices, visitCounts, visitHint, visitLine, visitUnmarked, wasRescheduled, type AnswerEmailError, type QueueRow } from '../src/utils/inquiryQueue';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

const NOW = Date.parse('2026-12-12T12:00:00Z');
const ago = (h: number) => new Date(NOW - h * 36e5).toISOString();
const row = (over: Partial<QueueRow>): QueueRow => ({
    id: 'x', created_at: ago(2), provider_id: null, provider_name: 'Clinica', patient_name: 'Ana', language: 'en', preferred_time: null,
    message: 'Hi', status: 'new', contacted_at: null, replied_at: null, clinic_reply: null, closed_at: null, appointment_on: null, appointment_set_at: null, ...over,
});

const fresh = row({});
const late = row({ created_at: ago(30) });
const contactedLate = row({ created_at: ago(30), status: 'contacted', contacted_at: ago(29) });
const repliedFast = row({ created_at: ago(30), status: 'replied', contacted_at: ago(29), replied_at: ago(20), clinic_reply: 'Yes' });
const repliedSlow = row({ created_at: ago(80), status: 'replied', replied_at: ago(10), clinic_reply: 'Late' });
const closedNoReply = row({ created_at: ago(90), status: 'closed', closed_at: ago(1) });
const legacyContacted = row({ created_at: ago(72), status: 'contacted' });

check('a new question waits for the clinic', awaitingReply(fresh) && !overdue(fresh, NOW));
check('over 24 hours without a reply is late', overdue(late, NOW));
check('contacting the clinic does not stop the 24-hour clock', overdue(contactedLate, NOW));
check('a recorded reply ends the wait', !awaitingReply(repliedFast) && !overdue(repliedFast, NOW));
check('a closed question is not waiting', !awaitingReply(closedNoReply) && !overdue(closedNoReply, NOW));
check('exactly 24 hours is not yet late', !overdue(row({ created_at: ago(24) }), NOW));

check('reply time is measured from the question', replyHours(repliedFast) === 10, replyHours(repliedFast));
check('no reply recorded gives no reply time', replyHours(late) === null);
check('a reply time before the question counts as zero, never negative', replyHours(row({ created_at: ago(1), replied_at: ago(2) })) === 0);

const all = [fresh, late, contactedLate, repliedFast, repliedSlow, closedNoReply, legacyContacted];
const c = queueCounts(all, NOW);
check('counts: waiting, late, replied, within 24 h, older', c.waiting === 3 && c.late === 2 && c.replied === 2 && c.within24h === 1 && c.older === 1, c);
check('view "waiting" lists only questions without a reply', all.filter((r) => inView(r, 'waiting', NOW)).length === 3);
check('view "late" lists only questions over 24 h', all.filter((r) => inView(r, 'late', NOW)).length === 2);
check('view "older" lists only contacted rows with no time and no answer', all.filter((r) => inView(r, 'older', NOW)).length === 1 && inView(legacyContacted, 'older', NOW));
check('view "open" hides closed ones', all.filter((r) => inView(r, 'open', NOW)).length === 6);
check('view "all" lists everything', all.filter((r) => inView(r, 'all', NOW)).length === 7);
check('counts of an empty queue are zero', JSON.stringify(queueCounts([], NOW)) === JSON.stringify({ waiting: 0, late: 0, replied: 0, within24h: 0, older: 0 }));

check('hours: under one', hoursLabel(0.4) === 'under 1 h');
check('hours: plain', hoursLabel(5.9) === '5 h');
check('hours: days and hours', hoursLabel(51) === '2 d 3 h', hoursLabel(51));
check('hours: whole days', hoursLabel(72) === '3 d');

const s1 = stageLine(repliedFast, NOW);
check('stage line shows contact time and a reply inside 24 h', s1.includes('clinic contacted 2026-12-11 07:00 UTC') && s1.includes('replied after 10 h (within 24 h)'), s1);
check('stage line flags a reply over 24 h', stageLine(repliedSlow, NOW).includes('(over 24 h)'), stageLine(repliedSlow, NOW));
check('stage line never invents a contact time for old rows', stageLine(legacyContacted, NOW).includes('time not recorded'), stageLine(legacyContacted, NOW));
check('stage line says how long a question has waited', stageLine(late, NOW).includes('waiting 30 h for the clinic'), stageLine(late, NOW));
check('stage line of a new question claims no contact', !stageLine(fresh, NOW).includes('contacted'), stageLine(fresh, NOW));
check('stage line of a closed one says closed and not waiting', stageLine(closedNoReply, NOW).endsWith('closed') && !stageLine(closedNoReply, NOW).includes('waiting'), stageLine(closedNoReply, NOW));
check('stage line shows the appointment date', stageLine(row({ status: 'contacted', appointment_on: '2026-12-20' }), NOW).includes('appointment 2026-12-20'));

// An appointment date recorded in Trip requests (admin_request_confirm, 0065) is the clinic's answer:
// it sets appointment_on, appointment_set_at and status 'contacted', never replied_at.
const dated = row({ created_at: ago(72), status: 'contacted', appointment_on: '2026-12-20', appointment_set_at: ago(62) });
const datedLate = row({ created_at: ago(80), status: 'contacted', appointment_on: '2026-12-20', appointment_set_at: ago(20) });
const datedNoTime = row({ created_at: ago(72), status: 'contacted', appointment_on: '2026-12-20' });
check('an appointment date ends the wait', !awaitingReply(dated) && !inView(dated, 'waiting', NOW));
check('an appointment date is never late', !overdue(dated, NOW) && !overdue(datedLate, NOW) && !overdue(datedNoTime, NOW) && !inView(dated, 'late', NOW));
check('an appointment date is not an older untracked row', !inView(dated, 'older', NOW) && !inView(datedNoTime, 'older', NOW));
check('the answer time of an appointment is when the date was recorded', replyHours(dated) === 10, replyHours(dated));
check('a written reply before the date is the answer time', replyHours({ ...dated, replied_at: ago(70) }) === 2, replyHours({ ...dated, replied_at: ago(70) }));
// The clinic gave a date 5 h after the question; the team types up its written message the next day
// (Clinic replied, When empty, so replied_at = now). The answer still came after 5 h.
const datedFast = row({ created_at: ago(30), status: 'contacted', contacted_at: ago(25), appointment_on: '2026-12-20', appointment_set_at: ago(25) });
const datedThenWritten = { ...datedFast, status: 'replied', replied_at: ago(0), clinic_reply: 'See you Friday' };
check('a written reply typed up after the date does not make the answer later', replyHours(datedThenWritten) === 5, replyHours(datedThenWritten));
const sw = stageLine(datedThenWritten, NOW);
check('stage line of a date then a later written reply says the date came within 24 h', sw.includes('clinic gave a date after 5 h (within 24 h)') && !sw.includes('over 24 h'), sw);
const cw = queueCounts([datedThenWritten], NOW);
check('a later written reply keeps the question within 24 h in the counts', cw.replied === 1 && cw.within24h === 1, cw);
check('withdrawing that later reply leaves the date as the answer', replyHours({ ...datedThenWritten, replied_at: null, clinic_reply: null, status: 'contacted' }) === 5);
// Rescheduled in Trip requests: 0072's admin_request_confirm keeps appointment_set_at (checked in exercise.sql),
// so the row has a new date and the first answer time.
const rescheduled = { ...datedFast, appointment_on: '2026-12-27' };
check('a rescheduled appointment keeps its first answer time', replyHours(rescheduled) === 5 && stageLine(rescheduled, NOW).includes('(within 24 h)'), stageLine(rescheduled, NOW));
const cd = queueCounts([dated, datedLate, datedNoTime], NOW);
check('appointment dates count in the 24-hour measure', cd.waiting === 0 && cd.late === 0 && cd.replied === 2 && cd.within24h === 1 && cd.older === 0, cd);
const sd = stageLine(dated, NOW);
check('stage line of an appointment says the clinic gave a date, not waiting', sd.includes('clinic gave a date after 10 h (within 24 h)') && !sd.includes('waiting') && !sd.includes('time not recorded'), sd);
check('stage line of an appointment with no recorded time invents none', stageLine(datedNoTime, NOW).includes('clinic gave a date (time not recorded)'), stageLine(datedNoTime, NOW));

// Rows marked 'contacted' before 0072 have no contacted_at and no answer.
check('an older contacted row with no time is not waiting or late', !awaitingReply(legacyContacted) && !overdue(legacyContacted, NOW));
check('pressing Clinic contacted on it gives it a time, so it waits again', awaitingReply({ ...legacyContacted, contacted_at: ago(1) }) && overdue({ ...legacyContacted, contacted_at: ago(1) }, NOW));
check('stage line of an older contacted row does not claim it is waiting', !stageLine(legacyContacted, NOW).includes('waiting'), stageLine(legacyContacted, NOW));

// The rows the database now leaves behind (checked there by supabase/tests/inquiry-queue/exercise.sql).
// A date set then cleared in Trip requests: 0072's admin_request_confirm keeps a contact time.
const dateCleared = row({ created_at: ago(30), status: 'contacted', contacted_at: ago(20) });
check('a cleared appointment date waits again and is late after 24 h', awaitingReply(dateCleared) && overdue(dateCleared, NOW) && inView(dateCleared, 'waiting', NOW) && !inView(dateCleared, 'older', NOW));
const sc = stageLine(dateCleared, NOW);
check('stage line of a cleared date does not say "before this queue"', !sc.includes('before this queue') && sc.includes('waiting 30 h for the clinic'), sc);
// An older contacted row closed then reopened: 0072 puts back 'contacted' (status_before_close), not 'new'.
const legacyReopened = row({ ...legacyContacted });
check('an older contacted row closed and reopened is still older, not waiting or late', !awaitingReply(legacyReopened) && !overdue(legacyReopened, NOW) && inView(legacyReopened, 'older', NOW));
check('the same row reopened to new would be late (what 0072 now prevents)', overdue({ ...legacyContacted, status: 'new' }, NOW));

check('an empty time means now (null)', localToIso('') === null && localToIso('   ') === null);
check('a typed time becomes an ISO time', typeof localToIso('2026-12-11T09:10') === 'string' && localToIso('2026-12-11T09:10')!.endsWith('Z'));
check('a broken time is refused', localToIso('not a date') === null);

// What the panel sends for each button (InquiryQueuePanel → stepArgs → admin_inquiry_mark).
const typed = '2026-12-11T09:10';
const closeArgs = stepArgs('closed', typed, '');
check('Close keeps the time typed in When', 'at' in closeArgs && closeArgs.at === localToIso(typed), closeArgs);
const contactArgs = stepArgs('contacted', typed, 'ignored');
check('Clinic contacted keeps the typed time and sends no answer', 'at' in contactArgs && contactArgs.at === localToIso(typed) && contactArgs.reply === null, contactArgs);
const replyArgs = stepArgs('replied', '', '  Yes  ');
check('Clinic replied sends the trimmed answer, empty When = now', 'at' in replyArgs && replyArgs.at === null && replyArgs.reply === 'Yes', replyArgs);
check('Clinic replied without an answer is stopped', 'problem' in stepArgs('replied', '', '   '));
check('a broken When is stopped before any call', 'problem' in stepArgs('closed', 'nope', ''));
const reopenArgs = stepArgs('reopen', '', '');
check('Reopen sends no time', 'at' in reopenArgs && reopenArgs.at === null, reopenArgs);

// Withdrawing a step recorded by mistake (admin_inquiry_mark 'undo-contacted' / 'undo-replied').
const undoNames = (r: QueueRow) => undoSteps(r).map((u) => u.step).join(',');
check('a new question offers nothing to withdraw', undoNames(fresh) === '', undoNames(fresh));
check('a contacted question offers to withdraw the contact', undoNames(contactedLate) === 'undo-contacted', undoNames(contactedLate));
check('an older contacted row (no time) can be withdrawn too, so the chase lists it again', undoNames(legacyContacted) === 'undo-contacted', undoNames(legacyContacted));
check('a replied question offers to withdraw the reply and the contact', undoNames(repliedFast) === 'undo-contacted,undo-replied', undoNames(repliedFast));
check('a reply recorded without a contact offers only the reply', undoNames(repliedSlow) === 'undo-replied', undoNames(repliedSlow));
check('a contact that comes from an appointment date is withdrawn in Trip requests, not here', undoNames(dated) === '' && undoNames({ ...dated, contacted_at: ago(62) }) === '', undoNames(dated));
check('a closed question offers no withdraw (reopen it first)', undoNames({ ...repliedFast, status: 'closed', closed_at: ago(1) }) === '');
check('every withdraw asks before it runs', undoSteps(repliedFast).every((u) => u.label.length > 0 && u.confirm.length > 0));
const undoArgs = stepArgs('undo-replied', typed, 'ignored');
check('a withdraw sends no time and no answer', 'at' in undoArgs && undoArgs.at === null && undoArgs.reply === null, undoArgs);
check('a withdraw is not stopped by an empty answer box', 'at' in stepArgs('undo-contacted', '', ''));
// What the rows look like once the database has withdrawn the step (checked there by exercise.sql).
const unContacted = { ...contactedLate, status: 'new', contacted_at: null };
check('a withdrawn contact waits again and is late after 24 h', awaitingReply(unContacted) && overdue(unContacted, NOW) && !stageLine(unContacted, NOW).includes('contacted'), stageLine(unContacted, NOW));
const unReplied = { ...repliedFast, status: 'contacted', replied_at: null, clinic_reply: null };
check('a withdrawn reply waits again and leaves the 24-hour measure', awaitingReply(unReplied) && replyHours(unReplied) === null && queueCounts([unReplied], NOW).replied === 0);

// The visit (migration 0080, admin_visit_mark). NOW is 2026-12-12 12:00 UTC, 05:00 in Mountain time.
check('the clinics\' today is Mountain time', clinicToday(NOW) === '2026-12-12' && clinicToday(Date.parse('2026-12-13T05:00:00Z')) === '2026-12-12', clinicToday(Date.parse('2026-12-13T05:00:00Z')));
const TODAY = clinicToday(NOW);
const visitNames = (r: QueueRow) => visitChoices(r, TODAY).map((c) => `${c.step}${c.disabled ? '-' : '+'}`).join(',');
const past = row({ status: 'contacted', appointment_on: '2026-12-10', appointment_set_at: ago(60), appointment_time: '09:30:00' });
const future = row({ status: 'contacted', appointment_on: '2026-12-20', appointment_set_at: ago(20) });
const went = { ...past, visit_outcome: 'attended', visit_outcome_at: '2026-12-11T18:00:00Z', visit_outcome_on: '2026-12-10' };
check('no appointment date: no visit buttons and no visit line', visitNames(fresh) === '' && visitLine(fresh, TODAY) === '');
check('before the day only Rescheduled can be pressed', visitNames(future) === 'attended-,no_show-,rescheduled+', visitNames(future));
check('the reason a button is off is shown', visitChoices(future, TODAY)[0].disabled === 'The appointment is on 2026-12-20.');
check('on the day itself Went and No-show can be pressed', visitNames({ ...future, appointment_on: TODAY }) === 'attended+,no_show+,rescheduled+');
check('after the day everything can be pressed, nothing to clear', visitNames(past) === 'attended+,no_show+,rescheduled+', visitNames(past));
check('once marked, the same button is off and Clear appears and asks first',
    visitNames(went) === 'attended-,no_show+,rescheduled+,clear+' && !!visitChoices(went, TODAY).find((c) => c.step === 'clear')?.confirm, visitNames(went));
check('the visit line shows the time and the mark', visitLine(went, TODAY) === 'appointment time 09:30 · patient went (marked 2026-12-11 18:00 UTC)', visitLine(went, TODAY));
check('a passed appointment with no mark says so, and invents no outcome', visitLine(past, TODAY).endsWith('visit not marked yet') && !/went|no-show/.test(visitLine(past, TODAY)), visitLine(past, TODAY));
check('a future appointment says when to mark it', visitLine(future, TODAY) === 'mark the visit on or after the day', visitLine(future, TODAY));
// Rescheduled, then Trip requests saves the new date: the mark stays about the earlier date.
const moved = { ...future, visit_outcome: 'rescheduled', visit_outcome_at: ago(5), visit_outcome_on: '2026-12-15', appointment_on: '2026-12-22' };
check('a mark about an earlier date is not the current visit', currentVisit(moved) === null && visitLine(moved, TODAY).includes('the earlier date 2026-12-15 was marked rescheduled'), visitLine(moved, TODAY));
// Review of #124 (round 2): clearing that old rescheduled mark would erase the only record of the move.
check('an earlier date marked rescheduled, with a new date saved, offers no Clear', visitNames(moved) === 'attended-,no_show-,rescheduled+', visitNames(moved));
check('it still counts and reads as moved', wasRescheduled(moved) && visitCounts([moved], NOW).rescheduled === 1 && visitLine(moved, TODAY).includes('was marked rescheduled'), visitLine(moved, TODAY));
const wentThenMoved = { ...went, appointment_on: '2026-12-22' };
check('a went or no-show mark about an earlier date can still be cleared', visitNames(wentThenMoved).endsWith('clear+'), visitNames(wentThenMoved));
check('a rescheduled mark on the current date can still be cleared (a wrong press)',
    visitNames({ ...moved, visit_outcome_on: moved.appointment_on }).endsWith('clear+'), visitNames({ ...moved, visit_outcome_on: moved.appointment_on }));
check('a rescheduled mark whose date was cleared in Trip requests can still be cleared', visitNames({ ...moved, appointment_on: null }) === 'clear+', visitNames({ ...moved, appointment_on: null }));
const dateCleared2 = { ...went, appointment_on: null };
check('a mark whose date was cleared in Trip requests offers only Clear', visitNames(dateCleared2) === 'clear+' && currentVisit(dateCleared2) === null, visitNames(dateCleared2));
check('an unknown outcome value is ignored, not shown', currentVisit({ ...past, visit_outcome: 'maybe', visit_outcome_on: past.appointment_on }) === null);
// What the rows look like once the database has cleared a mark (checked there by visit-outcome/exercise.sql).
const cleared = { ...went, visit_outcome: null, visit_outcome_at: null, visit_outcome_on: null };
check('a cleared mark is back to not marked', visitUnmarked(cleared, TODAY) && visitNames(cleared) === visitNames(past));
check('rows from before 0080 (no visit columns) still work', visitLine(dated, TODAY).length > 0 && currentVisit(dated) === null);
check('view "visit" lists passed appointments with no mark', [past, future, went, moved, fresh].filter((r) => inView(r, 'visit', NOW)).length === 1 && inView(past, 'visit', NOW));
const vc = visitCounts([past, future, went, moved, fresh, cleared], NOW);
// `moved` was marked rescheduled and the new date is saved (the normal next step): it is a reschedule.
check('visit counts', vc.attended === 1 && vc.noShow === 0 && vc.rescheduled === 1 && vc.unmarked === 2, vc);
// Review of #124: reschedules stay counted after the new date is saved, and after the new date is marked.
const waitingForDate = { ...future, visit_outcome: 'rescheduled', visit_outcome_at: ago(5), visit_outcome_on: future.appointment_on };
const wentAfterMove = { ...went, visit_rescheduled_from: '2026-12-05' };
check('a reschedule still waiting for its new date is counted', visitCounts([waitingForDate], NOW).rescheduled === 1);
check('a reschedule whose new date is saved is counted', visitCounts([moved], NOW).rescheduled === 1, visitCounts([moved], NOW));
const vm = visitCounts([wentAfterMove], NOW);
check('a visit that was moved and then marked went counts in both', vm.rescheduled === 1 && vm.attended === 1, vm);
check('each question counts once as rescheduled', visitCounts([{ ...moved, visit_rescheduled_from: '2026-12-01' }], NOW).rescheduled === 1);
check('a went mark corrected on the same date is not a reschedule', visitCounts([went], NOW).rescheduled === 0);
check('the visit line keeps the earlier rescheduled date after the new date is marked',
    visitLine(wentAfterMove, TODAY) === 'appointment time 09:30 · patient went (marked 2026-12-11 18:00 UTC) · moved from 2026-12-05 (marked rescheduled)', visitLine(wentAfterMove, TODAY));
check('the visit line does not repeat a move the stale mark already shows',
    (visitLine({ ...moved, visit_rescheduled_from: '2026-12-15' }, TODAY).match(/2026-12-15/g) ?? []).length === 1, visitLine({ ...moved, visit_rescheduled_from: '2026-12-15' }, TODAY));
check('Clear stays off when only the earlier move is on record', !visitNames({ ...cleared, visit_rescheduled_from: '2026-12-05' }).includes('clear'));
check('the reason Went is off is visible, not only in a tooltip', visitHint(future, TODAY) === 'Patient went and No-show can be marked from 2026-12-20 (Mountain time).' && visitHint(past, TODAY) === null && visitHint(fresh, TODAY) === null, visitHint(future, TODAY));
check('the queue counts are unchanged by visits', JSON.stringify(queueCounts([went], NOW)) === JSON.stringify(queueCounts([past], NOW)));

// Right after "Clinic replied" / "Update reply" is saved (InquiryQueuePanel → run('replied') → offerAnswerEmail).
// `ask` stands in for confirmDialog (resolves true/false), `send` for emailClinicAnswer, which resolves to the
// masked address or throws an Error with the panel's own words (src/lib/inquiryAnswer.ts).
{
    const fake = (answer: boolean, sendResult: string | Error) => {
        const log = { asked: [] as string[], sent: 0 };
        return {
            log,
            ask: async (q: string) => { log.asked.push(q); return answer; },
            send: async () => { log.sent++; if (sendResult instanceof Error) throw sendResult; return sendResult; },
        };
    };
    let f = fake(true, 'an•••@example.com');
    let n = await offerAnswerEmail({ patient: 'Ana', before: null, saved: 'Yes, Tuesday at 10', ask: f.ask, send: f.send });
    check('first reply saved: asks once, sends once after Yes, says where it went', f.log.asked.length === 1 && f.log.sent === 1 && n === 'Reply saved. The answer was e-mailed to Ana at an•••@example.com.', { log: f.log, n });
    check('the question names the patient and says it cannot be taken back', /^Reply saved\. E-mail Ana the clinic’s answer, in the language they wrote in\? An e-mail cannot be taken back\.$/.test(f.log.asked[0] ?? ''), f.log.asked);
    f = fake(false, 'x');
    n = await offerAnswerEmail({ patient: 'Ana', before: null, saved: 'Yes', ask: f.ask, send: f.send });
    check('Not now: nothing is sent and no notice (the button stays on the row)', f.log.asked.length === 1 && f.log.sent === 0 && n === undefined, { log: f.log, n });
    f = fake(true, 'x');
    n = await offerAnswerEmail({ patient: 'Ana', before: 'Yes, Tuesday at 10', saved: 'Yes, Tuesday at 10', ask: f.ask, send: f.send });
    check('Update reply with the same words (only the time changed): no question, nothing sent', f.log.asked.length === 0 && f.log.sent === 0 && n === undefined, { log: f.log, n });
    n = await offerAnswerEmail({ patient: 'Ana', before: 'Yes, Tuesday at 10 ', saved: 'Yes, Tuesday at 10', ask: f.ask, send: f.send });
    check('only spaces differ: treated as the same answer', f.log.asked.length === 0, f.log);
    f = fake(true, 'an•••@example.com');
    n = await offerAnswerEmail({ patient: 'Ana', before: 'Yes, Tuesday at 10', saved: 'Yes, Wednesday at 10', ask: f.ask, send: f.send });
    check('a corrected answer: asked again, says "Reply updated."', f.log.asked.length === 1 && /^Reply updated\./.test(f.log.asked[0]) && n === 'Reply updated. The answer was e-mailed to Ana at an•••@example.com.', { log: f.log, n });
    // Review of #203: the errors are the ones emailClinicAnswer throws (answerEmailError), and the retry
    // button is named only when pressing it again could work.
    f = fake(true, answerEmailError('no_email', 400));
    n = await offerAnswerEmail({ patient: 'Ana', before: null, saved: 'Yes', ask: f.ask, send: f.send });
    check('send fails (no e-mail on file): never throws, the reply stays saved, the reason is named and the retry button is not', f.log.sent === 1 && n === 'Reply saved. The answer was not e-mailed to Ana: This patient left only a phone number and their account has no confirmed e-mail. Call or message them instead.', n);
    for (const code of ['not_found', 'admins_only', 'no_reply', 'not_configured']) {
        const g = fake(true, answerEmailError(code, 400));
        n = await offerAnswerEmail({ patient: 'Ana', before: null, saved: 'Yes', ask: g.ask, send: g.send });
        check(`send fails (${code}): a retry cannot work, so the button is not named`, typeof n === 'string' && n.startsWith('Reply saved. The answer was not e-mailed') && !n.includes('E-mail the patient the answer'), n);
    }
    const retryable: [string | undefined, number | undefined, string][] = [
        ['unreachable', undefined, 'Could not reach the server'], ['not_signed_in', 401, 'Sign in again'],
        ['send_failed', 502, 'refused it'], [undefined, 500, 'HTTP 500'],
    ];
    for (const [code, status, words] of retryable) {
        const g = fake(true, answerEmailError(code, status));
        n = await offerAnswerEmail({ patient: 'Ana', before: null, saved: 'Yes', ask: g.ask, send: g.send });
        check(`send fails (${code ?? 'unknown code'}): told, not thrown, and the retry button is named`, typeof n === 'string' && n.startsWith('Reply saved. The answer was not e-mailed') && n.includes(words) && n.endsWith('You can send it later with “E-mail the patient the answer”.'), n);
    }
    f = fake(true, new Error('boom'));
    n = await offerAnswerEmail({ patient: 'Ana', before: null, saved: 'Yes', ask: f.ask, send: f.send });
    check('an error not from emailClinicAnswer: the retry button is named', n === 'Reply saved. The answer was not e-mailed to Ana: boom You can send it later with “E-mail the patient the answer”.', n);
    f = fake(true, 'x');
    n = await offerAnswerEmail({ patient: 'Ana', before: null, saved: null, ask: f.ask, send: f.send });
    check('nothing saved as an answer: no question', f.log.asked.length === 0 && n === undefined);
    n = await offerAnswerEmail({ patient: 'Ana', before: null, saved: '   ', ask: f.ask, send: f.send });
    check('a blank answer: no question', f.log.asked.length === 0 && n === undefined);
}

{
    console.log('\nwas the patient e-mailed the answer? (0105)');
    // PostgREST returns timestamptz as "2027-01-02T14:03:27.123+00:00".
    const at = '2027-01-02T14:03:27.123+00:00';
    check('before 0105 (no column): no line, the plain question', answerEmailLine({}) === null && answerEmailConfirm({}) === 'E-mail the patient the clinic’s answer?');
    check('never sent: no line, the plain question', answerEmailLine({ answer_emailed_at: null, answer_emailed_current: null }) === null && answerEmailConfirm({ answer_emailed_at: null }) === 'E-mail the patient the clinic’s answer?');
    const same = { answer_emailed_at: at, answer_emailed_current: true };
    check('sent, answer unchanged: says when, in UTC', answerEmailLine(same) === 'Patient e-mailed the answer on 2027-01-02 14:03 UTC.', answerEmailLine(same));
    check('…and pressing send again asks before a second e-mail', answerEmailConfirm(same) === 'The patient was already e-mailed this answer on 2027-01-02 14:03 UTC. Send it again?', answerEmailConfirm(same));
    const changed = { answer_emailed_at: at, answer_emailed_current: false };
    check('sent, then the answer was corrected: says the saved one was not sent', answerEmailLine(changed) === 'Patient e-mailed an earlier answer on 2027-01-02 14:03 UTC. The saved answer was changed after that and has not been sent.', answerEmailLine(changed));
    check('…and the send question names the earlier e-mail', answerEmailConfirm(changed) === 'The patient was e-mailed an earlier answer on 2027-01-02 14:03 UTC. E-mail them the saved answer now?', answerEmailConfirm(changed));
    check('a time without the flag is read as sent (never as "changed")', answerEmailLine({ answer_emailed_at: at }) === 'Patient e-mailed the answer on 2027-01-02 14:03 UTC.');
    const undone = { answer_emailed_at: at, answer_emailed_current: false, clinic_reply: null };
    check('sent, then "Clinic replied" was undone: says the answer was withdrawn, not "changed"',
        answerEmailLine(undone) === 'Patient e-mailed an answer on 2027-01-02 14:03 UTC. The answer was withdrawn after that.', answerEmailLine(undone));
    check('…also for a blank saved answer', answerEmailLine({ ...undone, clinic_reply: '  ' }) === answerEmailLine(undone));
    check('…and a corrected answer still says "changed"', answerEmailLine({ ...changed, clinic_reply: 'No, Friday' })?.includes('The saved answer was changed after that') === true);
}

{
    // "E-mail the patient the answer" (InquiryQueuePanel → sendAnswerEmail → emailClinicAnswer → api/inquiry-answer).
    console.log('\na send the page did not know of (another admin, after this page loaded)');
    const at = '2027-01-02T14:03:27.123+00:00';
    const fake = (answers: boolean[], replies: (string | Error)[]) => {
        const log = { asked: [] as string[], sent: [] as boolean[] };
        return {
            log,
            ask: async (q: string) => { log.asked.push(q); return answers.shift() ?? false; },
            send: async (again: boolean) => { log.sent.push(again); const r = replies.shift() ?? 'an•••@example.com'; if (r instanceof Error) throw r; return r; },
        };
    };
    const refused = () => answerEmailError('already_sent', 409, at);

    let f = fake([true, false], [refused()]);
    let to = await sendAnswerEmail({ row: { answer_emailed_at: null }, ask: f.ask, send: f.send });
    check('stale page: the plain question, then the server refuses and names the earlier send',
        f.log.asked.length === 2 && f.log.asked[0] === 'E-mail the patient the clinic’s answer?'
        && f.log.asked[1] === 'The patient was already e-mailed this answer on 2027-01-02 14:03 UTC. Send it again?', f.log.asked);
    check('…"No" at the second question: nothing more is sent', to === undefined && f.log.sent.join() === 'false', f.log.sent);

    f = fake([true, true], [refused(), 'an•••@example.com']);
    to = await sendAnswerEmail({ row: {}, ask: f.ask, send: f.send });
    check('…"Send" at the second question: sent once more, with again', to === 'an•••@example.com' && f.log.sent.join() === 'false,true', f.log.sent);

    f = fake([true], []);
    to = await sendAnswerEmail({ row: { answer_emailed_at: at, answer_emailed_current: true }, ask: f.ask, send: f.send });
    check('page already showed this send and the person agreed: one question, sent with again',
        to === 'an•••@example.com' && f.log.asked.length === 1 && f.log.sent.join() === 'true', f.log);

    f = fake([true, true], [refused(), 'x']);
    await sendAnswerEmail({ row: { answer_emailed_at: at, answer_emailed_current: false }, ask: f.ask, send: f.send });
    check('page showed an earlier answer: sent without again, so a later send of this one is still caught', f.log.sent[0] === false && f.log.asked.length === 2, f.log);

    f = fake([false], []);
    to = await sendAnswerEmail({ row: {}, ask: f.ask, send: f.send });
    check('"No" at the first question: nothing is sent', to === undefined && f.log.sent.length === 0);

    f = fake([true], [answerEmailError('send_failed', 502)]);
    let thrown: unknown;
    try { await sendAnswerEmail({ row: {}, ask: f.ask, send: f.send }); } catch (e) { thrown = e; }
    check('other errors are thrown to the panel, not retried', (thrown as AnswerEmailError)?.code === 'send_failed' && f.log.sent.length === 1 && f.log.asked.length === 1);

    const e = answerEmailError('already_sent', 409, at);
    check('already_sent keeps the time and does not invite a retry', e.sentAt === at && e.retry === false && e.message.includes('not sent again'));
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall inquiry queue checks passed');
process.exit(failures ? 1 : 0);
