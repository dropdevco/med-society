/**
 * Checks for src/lib/inquiryFunnel.ts: the profile message box records
 * opened / started / account / sent / failed in form_events, without the
 * message or anything about the patient or the clinic, and one question stays
 * one visit across the account round trip (the visit id travels in the draft,
 * src/lib/inquiryDraft.ts). The last block posts each payload to the real
 * api/form-event.ts handler, with Supabase's insert stubbed, and checks the
 * row it would store.
 *
 *   npx tsx scripts/inquiry-funnel-selftest.ts
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';

const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
        return store.size;
    },
};

const { createInquiryFunnel, funnelPayload, FUNNEL_PATH } = await import('../src/lib/inquiryFunnel');
const { saveDraft, loadDraft, createDraftAutosave } = await import('../src/lib/inquiryDraft');
type Payload = ReturnType<typeof funnelPayload>;

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

const QUESTION = 'Hola, ¿cuánto cuesta una corona dental? Me llamo Ana, ana@example.com';
let n = 0;
const ids = () => `visit-${String(++n).padStart(4, '0')}`;
const sent: Payload[] = [];
const events = () => sent.map((p) => `${p.event}${p.step_id ? `:${p.step_id}` : ''}@${p.visit_id}`);

console.log('one question, signed out, through the account round trip');
// Tab 1: the profile, signed out.
const tab1 = createInquiryFunnel(() => 'es-MX', () => '', (p) => sent.push(p), ids);
tab1.shown();
tab1.shown();
check('the box shown: one page_view, however often it renders', JSON.stringify(events()) === JSON.stringify(['page_view@visit-0001']), events());
tab1.typed('');
tab1.typed('   ');
check('an empty or blank box is not "started"', sent.length === 1);
tab1.typed('H');
tab1.typed('Ho');
tab1.typed(QUESTION);
check('the first word typed: one first_answer', events().filter((e) => e.startsWith('first_answer')).length === 1, events());
// What InquiryForm's goAuth does.
saveDraft('provider-a', { message: QUESTION, fromAuth: true, visit: tab1.visit }, null);
tab1.toAccount();
tab1.toAccount();
check('sent to the account page: one step_view "account"', events().filter((e) => e.startsWith('step_view:account')).length === 1, events());

// Tab 2: the confirmation link, a new page; the account signs in and claims the draft.
const tab2 = createInquiryFunnel(() => 'es', () => '', (p) => sent.push(p), ids);
const draft = loadDraft('provider-a', 'user-ana');
check('the claimed draft carries the visit it was started in', draft?.visit === 'visit-0001', draft);
tab2.adopt(draft?.visit);
tab2.shown();
tab2.typed(draft?.message ?? '');
check('back with the draft: no second page_view or first_answer', sent.length === 3, events());
tab2.sent();
check('sent: submit_success on the visit it started in', events().at(-1) === 'submit_success@visit-0001', events());
const ended = sent.length;
tab2.typed('One more question');
check('"send another" starts a new visit: page_view then first_answer',
    JSON.stringify(events().slice(ended)) === JSON.stringify(['page_view@visit-0003', 'first_answer@visit-0003']), events().slice(ended));
tab2.failed();
check('a failed send: submit_error on the current visit', events().at(-1) === 'submit_error@visit-0003', events());

console.log('\nwhat leaves the browser');
const all = JSON.stringify(sent);
check('never the message, the name, the contact or the clinic', !/corona|Ana|example\.com|provider-a|user-ana/.test(all));
const keys = new Set(sent.flatMap((p) => Object.keys(p)));
check('only event, visit_id, lang, session, page_path, step, step_id',
    [...keys].every((k) => ['event', 'visit_id', 'lang', 'session', 'page_path', 'step', 'step_id'].includes(k)), [...keys]);
check('always under /inquiry, never the profile URL', sent.every((p) => p.page_path === FUNNEL_PATH && FUNNEL_PATH === '/inquiry'));
check('the page language: es-MX → es', sent[0]!.lang === 'es');
check('English pages → en', funnelPayload('page_view', 'v-12345678', 'en-US', '').lang === 'en');
check('?session=test keeps a dry run out of the numbers', funnelPayload('page_view', 'v-12345678', 'es', '?session=test&x=1').session === 'test');
check('otherwise live', funnelPayload('page_view', 'v-12345678', 'es', '?session=nope').session === 'live');
let threw = false;
const loud = createInquiryFunnel(() => 'es', () => '', () => { throw new Error('beacon blocked'); }, ids);
try {
    loud.shown();
    loud.typed('x');
    loud.sent();
} catch {
    threw = true;
}
check('a failing send never throws into the form', !threw);

console.log('\nthe account on an open page changes (InquiryForm empties the box)');
// Kept apart from `sent`, so the round-trip numbers below stay as they are.
const swap: Payload[] = [];
const swapEvents = () => swap.map((p) => `${p.event}${p.step_id ? `:${p.step_id}` : ''}@${p.visit_id}`);
let m = 0;
const swapIds = () => `swap-${String(++m).padStart(4, '0')}`;
const page = createInquiryFunnel(() => 'es', () => '', (p) => swap.push(p), swapIds);
page.accountIs(null); // the session check: nobody yet
page.accountIs('user-a'); // A signs in on the page: same person, same visit
page.shown();
page.typed('A asks something');
check('signing in on the page keeps the visit', JSON.stringify(swapEvents()) === JSON.stringify(['page_view@swap-0001', 'first_answer@swap-0001']), swapEvents());
page.accountIs('user-a');
check('the same account again changes nothing', swap.length === 2 && page.visit === 'swap-0001');
page.accountIs(null); // A signs out in another tab; the box is emptied
page.typed('B asks their own question');
page.toAccount();
check('the next person\'s question is a new visit, counted as started',
    JSON.stringify(swapEvents().slice(2)) === JSON.stringify(['page_view@swap-0002', 'first_answer@swap-0002', 'step_view:account@swap-0002']), swapEvents());
page.accountIs('user-b');
page.sent();
check('and B\'s send never lands on A\'s visit', !swapEvents().includes('submit_success@swap-0001') && swapEvents().at(-1) === 'submit_success@swap-0002', swapEvents());
const adopted = createInquiryFunnel(() => 'es', () => '', (p) => swap.push(p), swapIds);
const before = swap.length;
adopted.accountIs('user-a');
adopted.adopt('visit-kept-by-a');
adopted.accountIs(null); // A signs out after their kept draft came back
check('a kept draft taken over, then sign out: the old visit is let go', adopted.visit !== 'visit-kept-by-a');
adopted.typed('someone else');
check('and the next question opens and starts its own visit',
    JSON.stringify(swapEvents().slice(before)) === JSON.stringify([`page_view@${adopted.visit}`, `first_answer@${adopted.visit}`]), swapEvents().slice(before));
const other = createInquiryFunnel(() => 'es', () => '', (p) => swap.push(p), swapIds);
other.accountIs('user-a');
other.typed('A types');
const v = other.visit;
other.accountIs('user-b'); // a different account signs in directly
check('a different account signing in also starts a new visit', other.visit !== v);

console.log('\nthe visit id kept with the draft');
saveDraft('provider-b', { message: 'kept', visit: '../../etc' }, 'user-ben');
check('a malformed visit id in storage is dropped on read', loadDraft('provider-b', 'user-ben')?.visit === undefined && loadDraft('provider-b', 'user-ben')?.message === 'kept');
saveDraft('provider-c', { message: 'no visit' }, 'user-ben');
check('a draft without one (saved before this change) still loads', loadDraft('provider-c', 'user-ben')?.message === 'no visit');
const auto = createDraftAutosave('provider-d', '', 5, () => 'visit-auto-0001');
auto.change('typed while signed in', { userId: 'user-ben', status: 'idle' });
await new Promise((r) => setTimeout(r, 30));
check('the autosave keeps the visit with the draft', loadDraft('provider-d', 'user-ben')?.visit === 'visit-auto-0001');
const plain = createDraftAutosave('provider-e', '', 5);
plain.change('no funnel', { userId: 'user-ben', status: 'idle' });
await new Promise((r) => setTimeout(r, 30));
const raw = JSON.parse(store.get('ms-inquiry-draft:user:user-ben:provider-e') ?? '{}') as Record<string, unknown>;
check('without a visit getter nothing extra is stored', raw.message === 'no funnel' && !('visit' in raw), raw);

console.log('\nthe real /api/form-event stores it (insert stubbed)');
process.env.VITE_SUPABASE_URL = 'https://stub.supabase.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'stub-not-a-key';
const rows: Record<string, unknown>[] = [];
globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    rows.push(JSON.parse(init?.body ?? '{}'));
    return new Response(null, { status: 201 });
}) as typeof fetch;
const { default: handler } = await import('../api/form-event');
async function post(p: Payload, ip: string): Promise<number> {
    const req = Readable.from([]) as unknown as IncomingMessage & { body?: unknown };
    Object.assign(req, { method: 'POST', headers: { 'x-forwarded-for': ip, 'user-agent': 'Mozilla/5.0 (iPhone)' }, body: p });
    let code = 200;
    const res = {
        statusCode: 200,
        setHeader() {},
        status(c: number) { code = c; return res; },
        json() {},
        end() { code = res.statusCode; },
    } as unknown as ServerResponse & { status: (c: number) => unknown; json: (b: unknown) => void };
    await handler(req as never, res as never);
    return code;
}
const codes: number[] = [];
for (const p of sent) codes.push(await post(p, '203.0.113.9'));
check('every event is accepted (204)', codes.every((c) => c === 204), codes);
check('one row per event', rows.length === sent.length, rows.length);
const slug = (path: unknown) => String(path).split('/')[1] || null; // form_slug = split_part(page_path, '/', 2)
check('form_slug comes out as "inquiry"', rows.every((r) => slug(r.page_path) === 'inquiry'));
check('no form_segment, so the survey screens stay as they were', rows.every((r) => r.form_segment === null));
check('the step is stored for the account step', rows.some((r) => r.event === 'step_view' && r.step === 1 && r.step_id === 'account'));
check('rows carry the visit id, and no message or visitor id', rows.every((r) => typeof r.visit_id === 'string' && r.visitor_id === null) && !/corona|example\.com/.test(JSON.stringify(rows)));
// form_visits: abandoned = started and never sent (supabase/migrations/0012_utm_content_term.sql).
const byVisit = new Map<string, Set<string>>();
for (const r of rows) byVisit.set(String(r.visit_id), (byVisit.get(String(r.visit_id)) ?? new Set()).add(String(r.event)));
const abandoned = [...byVisit.values()].filter((e) => e.has('first_answer') && !e.has('submit_success')).length;
check('as form_visits groups them: the round-trip question is one visit, sent', byVisit.get('visit-0001')?.has('submit_success') === true && byVisit.get('visit-0001')?.has('first_answer') === true);
check('and the second question (started, failed, not sent) counts as abandoned', byVisit.get('visit-0003')?.has('first_answer') === true && abandoned === 1, { abandoned });

console.log(failures ? `\n${failures} FAILED` : '\nall passing');
if (failures) process.exitCode = 1;
