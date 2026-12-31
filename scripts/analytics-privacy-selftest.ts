// Self-test: analytics knows nothing about patient–clinic messaging, nor who reviews whom.
// Checks src/lib/analyticsPrivacy.ts (the last stop before an event leaves the
// browser) and that no screen-recording script is back in the page or the
// security policy. No network, no browser.
//   npx tsx scripts/analytics-privacy-selftest.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MESSAGING_URLS, NO_AUTOCAPTURE_URLS, NO_CAPTURE, PRIVATE_URLS, REVIEW_URLS, guardMessagingEvent, isMessagingPath, isPrivatePath, isReviewPath, scrubAddress } from '../src/lib/analyticsPrivacy';

let passed = 0;
function check(label: string, fn: () => void): void {
    try { fn(); passed += 1; console.info(`  ok ${label}`); } catch (err) { process.exitCode = 1; console.error(`FAIL ${label}\n     ${err instanceof Error ? err.message : err}`); }
}

const THREAD = '/messages/a0000000-0000-4000-8000-000000000001';
const PATIENT = '/messages/patients/c1000000-0000-4000-8000-000000000001/b1000000-0000-4000-8000-000000000001';

const BOOK = '/appointments/book/c1000000-0000-4000-8000-000000000001';

check('messaging pages are /messages, /appointments and everything under them, nothing else', () => {
    for (const p of ['/messages', '/messages/', THREAD, PATIENT, '/messages/patients', '/appointments', BOOK, '/appointments/clinic']) assert.ok(isMessagingPath(p), p);
    for (const p of ['/', '/providers/x', '/messagesx', '/my/messages', '/trips', '/appointmentsx', '/my/appointments']) assert.ok(!isMessagingPath(p), p);
});
check('click capture is switched off by address on messaging pages only', () => {
    const hit = (url: string) => MESSAGING_URLS.some((r) => r.test(url));
    assert.ok(hit(`https://medsociety.one${THREAD}`) && hit('http://localhost:5177/messages') && hit('https://medsociety.one/messages?x=1') && hit(`https://medsociety.one${BOOK}`));
    assert.ok(!hit('https://medsociety.one/providers/abc') && !hit('https://medsociety.one/messagesx'));
});
check('every event from a messaging page is dropped: views, clicks, leaves, custom events', () => {
    for (const event of ['$pageview', '$autocapture', '$pageleave', '$web_vitals', 'feedback_opened', '$exception']) {
        assert.equal(guardMessagingEvent({ event, properties: { $current_url: `https://medsociety.one${THREAD}` } }, THREAD), null, event);
    }
});
check('sign-in bookkeeping is kept on a messaging page, without the address', () => {
    const out = guardMessagingEvent({ event: '$identify', properties: { $current_url: `https://medsociety.one${PATIENT}?tab=1`, $pathname: PATIENT }, $set: { $initial_current_url: `https://medsociety.one${THREAD}` } }, PATIENT);
    assert.deepEqual(out, { event: '$identify', properties: { $current_url: 'https://medsociety.one/messages', $pathname: '/messages' }, $set: { $initial_current_url: 'https://medsociety.one/messages' } });
});
check('elsewhere, an event keeps going but never carries a messaging address (the page just left, the referrer)', () => {
    const out = guardMessagingEvent({ event: '$pageview', properties: { path: '/providers/abc', $prev_pageview_pathname: THREAD, $referrer: `https://medsociety.one${PATIENT}#x`, nested: { list: [`see ${THREAD} now`] }, count: 3 } }, '/providers/abc');
    const text = JSON.stringify(out);
    assert.ok(!text.includes('a0000000') && !text.includes('b1000000') && !text.includes('c1000000'), text);
    assert.deepEqual(out?.properties, { path: '/providers/abc', $prev_pageview_pathname: '/messages', $referrer: 'https://medsociety.one/messages', nested: { list: ['see /messages now'] }, count: 3 });
});
check('an encoded messaging address inside another address is cut back too (a sign-in link)', () => {
    const enc = encodeURIComponent(THREAD);
    const out = guardMessagingEvent({ event: '$pageview', properties: {
        $current_url: `https://medsociety.one/login?next=${enc}&lang=es`,
        twice: `https://medsociety.one/x?r=${encodeURIComponent(`https://medsociety.one/login?next=${enc}`)}`,
        upper: `/login?next=${enc.replace(/%2F/g, '%2f')}`,
    } }, '/login');
    assert.deepEqual(out?.properties, {
        $current_url: 'https://medsociety.one/login?next=%2Fmessages&lang=es',
        twice: 'https://medsociety.one/x?r=https%3A%2F%2Fmedsociety.one%2Flogin%3Fnext%3D%2Fmessages',
        upper: '/login?next=%2Fmessages',
    });
    const plain = { event: '$pageview', properties: { $current_url: 'https://medsociety.one/login?next=%2Fmessagesx' } };
    assert.deepEqual(guardMessagingEvent(plain, '/login'), plain);
});

check('appointment pages are treated the same: which clinic someone books at never reaches analytics', () => {
    assert.equal(guardMessagingEvent({ event: '$pageview', properties: {} }, BOOK), null);
    const out = guardMessagingEvent({ event: '$pageview', properties: { $referrer: `https://medsociety.one${BOOK}?with=x`, $current_url: `https://medsociety.one/login?next=${encodeURIComponent(BOOK)}&lang=es` } }, '/login');
    assert.deepEqual(out?.properties, { $referrer: 'https://medsociety.one/appointments', $current_url: 'https://medsociety.one/login?next=%2Fappointments&lang=es' });
});

// Patient reviews (docs/patient-reviews.md): writing a review says the person was that listing's patient.
const WRITE = '/providers/d0000000-0000-4000-8000-000000000001/review';
check('review pages are the write-a-review page and My reviews, nothing else', () => {
    for (const p of [WRITE, `${WRITE}/`, '/my-reviews', '/my-reviews/']) assert.ok(isReviewPath(p) && isPrivatePath(p), p);
    for (const p of ['/providers/x', '/providers/x/reviews', '/providers/x/review/y', '/review', '/my-reviewsx', '/dashboard']) assert.ok(!isReviewPath(p), p);
    assert.ok(isPrivatePath(THREAD) && !isPrivatePath('/providers/x'));
});
check('click capture is switched off on the review pages, and the ignore list holds both kinds', () => {
    const hit = (url: string) => REVIEW_URLS.some((r) => r.test(url));
    assert.ok(hit(`https://medsociety.one${WRITE}`) && hit(`https://medsociety.one${WRITE}?edit=1`) && hit('https://medsociety.one/my-reviews') && hit('http://localhost:5174/my-reviews#x'));
    assert.ok(!hit('https://medsociety.one/providers/abc') && !hit('https://medsociety.one/providers/abc/reviews') && !hit('https://medsociety.one/my-reviewsx'));
    assert.deepEqual(PRIVATE_URLS, [...MESSAGING_URLS, ...REVIEW_URLS]);
});
check('every event from a review page is dropped; sign-in bookkeeping is kept without the listing', () => {
    for (const path of [WRITE, '/my-reviews']) for (const event of ['$pageview', '$autocapture', '$pageleave', 'feedback_opened']) {
        assert.equal(guardMessagingEvent({ event, properties: { $current_url: `https://medsociety.one${path}` } }, path), null, `${path} ${event}`);
    }
    const out = guardMessagingEvent({ event: '$identify', properties: { $current_url: `https://medsociety.one${WRITE}?x=1` } }, WRITE);
    assert.deepEqual(out, { event: '$identify', properties: { $current_url: 'https://medsociety.one/review' } });
});
check('elsewhere, a write-a-review address (plain or encoded in a sign-in link) is cut back to /review', () => {
    const out = guardMessagingEvent({ event: '$pageview', properties: {
        $referrer: `https://medsociety.one${WRITE}`,
        $current_url: `https://medsociety.one/login?next=${encodeURIComponent(WRITE)}&lang=es`,
        $elements: [{ attr__href: WRITE }],
        profile: '/providers/d0000000-0000-4000-8000-000000000001',
    } }, '/login');
    const text = JSON.stringify(out);
    assert.ok(!/d0000000[^"]*review/.test(text) && !/d0000000[^"]*%2Freview/i.test(text), text);
    assert.deepEqual(out?.properties, {
        $referrer: 'https://medsociety.one/review',
        $current_url: 'https://medsociety.one/login?next=%2Freview&lang=es',
        $elements: [{ attr__href: '/review' }],
        profile: '/providers/d0000000-0000-4000-8000-000000000001',
    });
});

check('an ordinary event is passed through unchanged; a dropped one stays dropped', () => {
    const event = { event: 'search_performed', properties: { q_len: 7, path: '/', note: 'my/messagesx' } };
    assert.deepEqual(guardMessagingEvent(event, '/'), event);
    assert.equal(guardMessagingEvent(null, '/'), null);
});

// "How did your visit go?" links: /providers/<id>?visit=<question id>. The question id ties a
// patient to a clinic, so it never reaches analytics.
const Q = '3f2b6c1e-8a4d-4c2b-9e1f-0a1b2c3d4e5f';
check('a feedback link ?visit=<id> is taken out of every address an event carries', () => {
    const out = guardMessagingEvent({ event: '$pageview', properties: {
        $current_url: `https://medsociety.one/providers/p1?visit=${Q}`,
        first: `https://medsociety.one/providers/p1?visit=${Q}&lang=es#top`,
        middle: `https://medsociety.one/providers/p1?lang=es&visit=${Q}&utm_source=x`,
        last: `https://medsociety.one/providers/p1?lang=es&visit=${Q}`,
        hash: `/providers/p1?visit=${Q}#reviews`,
        nested: { list: [`opened https://medsociety.one/providers/p1?visit=${Q} today`] },
    }, $set_once: { $initial_current_url: `https://medsociety.one/providers/p1?visit=${Q}` } }, '/providers/p1');
    assert.ok(!JSON.stringify(out).includes(Q), JSON.stringify(out));
    assert.deepEqual(out?.properties, {
        $current_url: 'https://medsociety.one/providers/p1',
        first: 'https://medsociety.one/providers/p1?lang=es#top',
        middle: 'https://medsociety.one/providers/p1?lang=es&utm_source=x',
        last: 'https://medsociety.one/providers/p1?lang=es',
        hash: '/providers/p1#reviews',
        nested: { list: ['opened https://medsociety.one/providers/p1 today'] },
    });
    assert.deepEqual(out?.$set_once, { $initial_current_url: 'https://medsociety.one/providers/p1' });
});
check('an encoded feedback link inside a sign-in address loses its ?visit= too', () => {
    const next = encodeURIComponent(`/providers/p1?visit=${Q}`);
    const out = guardMessagingEvent({ event: '$pageview', properties: {
        $current_url: `https://medsociety.one/login?next=${next}&lang=es`,
        withMore: `/login?next=${encodeURIComponent(`/providers/p1?visit=${Q}&x=1`)}`,
        twice: `https://medsociety.one/x?r=${encodeURIComponent(`https://medsociety.one/login?next=${next}`)}`,
        lower: `/login?next=${next.toLowerCase()}`,
    } }, '/login');
    assert.ok(!JSON.stringify(out).toLowerCase().includes(Q), JSON.stringify(out));
    assert.deepEqual(out?.properties, {
        $current_url: 'https://medsociety.one/login?next=%2Fproviders%2Fp1&lang=es',
        withMore: '/login?next=%2Fproviders%2Fp1%3Fx%3D1',
        twice: 'https://medsociety.one/x?r=https%3A%2F%2Fmedsociety.one%2Flogin%3Fnext%3D%252Fproviders%252Fp1',
        lower: '/login?next=%2fproviders%2fp1',
    });
});
check('other parameters that merely contain "visit" are left alone', () => {
    const event = { event: '$pageview', properties: { $current_url: 'https://medsociety.one/providers/p1?revisit=1&visits=2&lastvisit=3' } };
    assert.deepEqual(guardMessagingEvent(event, '/providers/p1'), event);
});
check('click capture is off on a page opened from a feedback link, and on messaging pages', () => {
    const hit = (url: string) => NO_AUTOCAPTURE_URLS.some((r) => r.test(url));
    assert.ok(hit(`https://medsociety.one/providers/p1?visit=${Q}`) && hit(`https://medsociety.one/providers/p1?lang=es&visit=${Q}`) && hit('https://medsociety.one/messages/x'));
    assert.ok(!hit('https://medsociety.one/providers/p1') && !hit('https://medsociety.one/providers/p1?revisit=1'));
});
check('the feedback form is never in click capture', () => {
    const view = readFileSync('src/components/provider/VisitFeedbackView.tsx', 'utf8');
    assert.ok(view.includes('<form className={NO_CAPTURE}') && view.includes('const VF = `vf ${NO_CAPTURE}`'), 'form or its section lost ph-no-capture');
    assert.ok(!/className="vf"/.test(view), 'a section of the form is missing ph-no-capture');
    assert.equal(NO_CAPTURE, 'ph-no-capture');
});

// The page and the security policy: no screen recorder loads, and none is allowed to.
const RECORDERS = /clarity|contentsquare|hotjar|fullstory|logrocket|mouseflow|smartlook/i;
check('index.html loads no screen-recording script', () => {
    assert.ok(!RECORDERS.test(readFileSync('index.html', 'utf8')));
});
check('the security policy allows no screen-recording origin', () => {
    assert.ok(!RECORDERS.test(readFileSync('vercel.json', 'utf8')));
});
check('PostHog session recording stays off and the guard is wired in', () => {
    const src = readFileSync('src/lib/posthog.ts', 'utf8');
    assert.ok(src.includes('disable_session_recording: true'));
    assert.ok(src.includes('before_send: (event) => guardMessagingEvent(event, window.location.pathname)'));
    assert.ok(src.includes('autocapture: { url_ignorelist: NO_AUTOCAPTURE_URLS }'));
    assert.ok(readFileSync('src/components/AnalyticsBridge.tsx', 'utf8').includes('if (isPrivatePath(location.pathname)) return;'));
    // Both private sets reach autocapture's ignore list: the review pages (158) and feedback links (152).
    assert.ok(PRIVATE_URLS.every((r) => NO_AUTOCAPTURE_URLS.includes(r)));
    assert.ok(NO_AUTOCAPTURE_URLS.some((r) => r.test('https://medsociety.one/providers/p1/review')));
    assert.ok(NO_AUTOCAPTURE_URLS.some((r) => r.test('https://medsociety.one/providers/p1?visit=q1')));
    assert.equal(scrubAddress('https://medsociety.one/providers/p1/review?visit=q1&a=1'), 'https://medsociety.one/review');
});

check('no Feedback button on messaging pages: a report goes to the team and to an AI model', () => {
    const src = readFileSync('src/components/feedback/FeedbackWidget.tsx', 'utf8');
    assert.match(src, /HIDDEN_ON = \[[^\]]*'\/messages'[^\]]*'\/appointments'/);
});

check('errors recorded for a report carry no ids from messaging pages or its API', () => {
    const src = readFileSync('src/lib/clientErrors.ts', 'utf8');
    assert.ok(src.includes("msg = msg.replace(UUIDS, ':id')") && src.includes("path = path.replace(UUIDS, ':id')"));
});

check("the messaging API's log names no conversation, patient or clinic", () => {
    const src = readFileSync('messaging/api/src/server.ts', 'utf8');
    assert.ok(!/console\.log\([^)]*\$\{url\.pathname\}/.test(src), 'a log line prints the raw path');
    assert.ok(src.includes('loggedPath(url.pathname)'));
});

check('a message written before signing up is cleared once past its time, whatever page is opened', () => {
    assert.ok(readFileSync('src/main.tsx', 'utf8').includes('clearOldDrafts()'));
});

check("the listing page's sent message, which shows the patient's words, is never in click capture", () => {
    const form = readFileSync('src/components/provider/InquiryForm.tsx', 'utf8');
    assert.ok(form.includes('className={`inq inq-sent ${NO_CAPTURE}`}'));
});

check('click capture never carries page text: a doctor\'s name or cédula on the claim form stays on the page', () => {
    const ph = readFileSync('src/lib/posthog.ts', 'utf8');
    assert.ok(ph.includes('mask_all_text: true') && !ph.includes('mask_all_text: false'));
});

check('signing out takes every kept draft, not only the unclaimed ones', () => {
    const auth = readFileSync('src/lib/auth.ts', 'utf8');
    assert.ok(auth.includes('clearAllDrafts()') && !auth.includes('clearUnclaimedDrafts()'));
});

console.info(process.exitCode ? `\nFAILED (${passed} passed)` : `\nall ${passed} checks passed`);
