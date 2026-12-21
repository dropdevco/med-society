/**
 * Checks for the profile-analytics pipeline's pure parts: the visit classifier,
 * the search-term dictionary, the PostHog → daily-stats roll-up and the report
 * emails. Nothing here touches the network.
 *
 *   npx tsx scripts/stats-selftest.ts
 */
import handler, {
    aggregateDemand, aggregateProviderEvents, chaseLists, chaseMail, clampInt, isoWeek, localHour, reportMail, syncDays, utcDay,
    type ChaseRow, type ImpressionRow, type ProfileEventRow, type SearchRow, type StatsPayload,
} from '../api/stats';
import { classifyVisit } from '../src/lib/attribution';
import { matchSearchTerms } from '../src/utils/searchTerms';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

// ── Where a visit came from ──────────────────────────────────────────────────
const HOST = 'medsociety.one';
check('no referrer is direct', classifyVisit('', '', HOST).channel === 'direct');
check('google is search', classifyVisit('https://www.google.com/', '', HOST).channel === 'search');
check('chatgpt referrer is ai', classifyVisit('https://chatgpt.com/', '', HOST).channel === 'ai');
check('chatgpt utm_source is ai', classifyVisit('', '?utm_source=chatgpt.com', HOST).channel === 'ai');
check('whatsapp referrer', classifyVisit('https://wa.me/', '', HOST).channel === 'whatsapp');
check('instagram is social', classifyVisit('https://l.instagram.com/?u=x', '', HOST).channel === 'social');
check('newsletter beats a gmail referrer',
    classifyVisit('https://mail.google.com/', '?utm_medium=email&utm_campaign=Weekly', HOST).channel === 'email');
check('campaign is kept, lower-cased',
    classifyVisit('', '?utm_medium=email&utm_campaign=Weekly', HOST).utm_campaign === 'weekly');
check('own host is internal', classifyVisit('https://medsociety.one/search', '', HOST).channel === 'internal');
check('unknown site is a referral, host only',
    classifyVisit('https://blog.example.com/post?x=secret', '', HOST).channel_source === 'blog.example.com');
check('garbage referrer does not throw', classifyVisit('not a url', '', HOST).channel === 'direct');

// ── Search terms: services only, never conditions ────────────────────────────
const m1 = matchSearchTerms('Cuánto cuesta un IMPLANTE dental en Juárez');
check('matches implants through accent/case/plural', m1.terms.includes('dental_implants'), m1);
check('implants imply dentist', m1.specialties.includes('dentist'), m1);
check('English works', matchSearchTerms('teeth whitening near me').terms.includes('teeth_whitening'));
check('a symptom matches nothing', matchSearchTerms('me duele la espalda y tengo diabetes').terms.length === 0);
check('a condition is not in the vocabulary', matchSearchTerms('depression anxiety').terms.length === 0);
check('short words need to be whole words', !matchSearchTerms('diurno').terms.includes('contraception'));
check('lipo does not match a polyp', matchSearchTerms('polipo').terms.length === 0);
check('empty text is empty', matchSearchTerms('').terms.length === 0);
check('capped at five', matchSearchTerms('implantes brackets blanqueamiento botox lasik rinoplastia masaje').terms.length === 5);

// ── Roll-up ──────────────────────────────────────────────────────────────────
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const T0 = Date.UTC(2026, 10, 2, 18, 0, 0) / 1000;    // 2 Nov 2026 18:00Z
const ev = (p: Partial<ProfileEventRow>): ProfileEventRow => ({
    event: 'provider_viewed', providerId: A, distinctId: 'u1', ts: T0, method: null,
    channel: 'search', country: 'US', lang: 'en', device: 'Mobile', section: null, ...p,
});
const events: ProfileEventRow[] = [
    ev({}),
    ev({ distinctId: 'u1', ts: T0 + 60 }),                       // same person again
    ev({ distinctId: 'u2', channel: 'ai', country: 'MX', lang: 'es' }),
    ev({ event: 'provider_clicked' }),
    ev({ event: 'provider_contact_click', method: 'whatsapp' }),
    ev({ event: 'provider_contact_click', method: 'phone' }),
    ev({ event: 'provider_section_viewed', section: 'reviews' }),
    ev({ distinctId: 'owner1' }),                                // the doctor, signed in
    ev({ providerId: 'not-a-uuid' }),
    ev({ providerId: B }),
    ev({ ts: T0 - 5 * 864e2 * 1000 }),                           // far outside the window
];
const imps: ImpressionRow[] = [
    { distinctId: 'u1', ts: T0, ids: `${A}:1,${B}:4` },
    { distinctId: 'u2', ts: T0, ids: `${A}:3` },
    { distinctId: 'owner1', ts: T0, ids: `${A}:1` },
    { distinctId: 'u3', ts: T0, ids: `bad:1,${A}:x` },
];
const day = utcDay(T0);
const stats = aggregateProviderEvents(events, imps, {
    fromDay: day, toDay: day,
    regionOf: () => 'sandiego-tijuana',
    owners: new Map([[A, new Set(['owner1'])]]),
});
const a = stats.get(`${A}|${day}`)!;
check('views counted, owner and junk excluded', a.views === 3, a.views);
check('visitors are distinct people', a.visitors.size === 2, a.visitors.size);
check('sources split', a.sources.search === 2 && a.sources.ai === 1, a.sources);
check('countries and langs', a.countries.US === 2 && a.countries.MX === 1 && a.langs.es === 1, [a.countries, a.langs]);
check('clicks and contacts', a.clicks === 1 && a.contacts === 2, [a.clicks, a.contacts]);
check('contacts by method', a.contacts_by_method.whatsapp === 1 && a.contacts_by_method.phone === 1, a.contacts_by_method);
check('sections', a.sections.reviews === 1, a.sections);
check('impressions without the owner', a.impressions === 3, a.impressions);   // u1:1, u2:3, u3:A:x counts, no position
check('position sum ignores a bad position', a.position_sum === 4, a.position_sum);
check('hour is the clinic\'s local hour (Pacific, 18:00Z = 10:00 in Nov)', a.by_hour[10] === 3, a.by_hour);
check('a second listing is separate', stats.get(`${B}|${day}`)?.views === 1);
check('out-of-window event is dropped', [...stats.keys()].every((k) => k.endsWith(day)));
check('Denver clock for El Paso', localHour(T0, 'elpaso-juarez') === 11, localHour(T0, 'elpaso-juarez'));

// ── Demand ───────────────────────────────────────────────────────────────────
const search = (p: Partial<SearchRow>): SearchRow => ({
    ts: T0, region: 'sandiego-tijuana', demandSpecialties: '["dentist"]', terms: '["dental_implants"]',
    insuranceFilter: 'true', languageFilter: '[]', verifiedOnly: 'false', noResults: 'false', ...p,
});
const demand = aggregateDemand([
    search({}),
    search({ noResults: 'true', insuranceFilter: 'false' }),
    search({ demandSpecialties: '[]', terms: '[]' }),
    search({ region: null }),
], { fromDay: day, toDay: day });
const pick = (spec: string, kind: string, key: string) =>
    demand.find((d) => d.specialty === spec && d.kind === kind && d.key === key);
check('searches per specialty', pick('dentist', 'searches', 'all')?.searches === 2, pick('dentist', 'searches', 'all'));
check('no_results counted', pick('dentist', 'searches', 'all')?.no_results === 1);
check('term counted', pick('dentist', 'term', 'dental_implants')?.searches === 2);
check('filter counted only when used', pick('dentist', 'filter', 'insurance')?.searches === 1);
check('unspecified searches go to _any', pick('_any', 'searches', 'all')?.searches === 1);
check('a search with no region is dropped', demand.every((d) => d.region === 'sandiego-tijuana'));
{
    // "Clinics only" (sent only while VITE_CLINIC_FILTER is on): counted when used, absent on older events.
    const withClinics = aggregateDemand([search({ clinicsOnly: 'true' }), search({ clinicsOnly: 'false' }), search({})], { fromDay: day, toDay: day });
    const clinicRow = withClinics.find((d) => d.specialty === 'dentist' && d.kind === 'filter' && d.key === 'clinic');
    check('"Clinics only" counted as filter clinic, only when used', clinicRow?.searches === 1, clinicRow);
}

// ── Dates ────────────────────────────────────────────────────────────────────
check('ISO week', isoWeek(new Date(Date.UTC(2026, 10, 2))) === '2026-W45', isoWeek(new Date(Date.UTC(2026, 10, 2))));
check('ISO week across new year', isoWeek(new Date(Date.UTC(2027, 0, 1))) === '2026-W53', isoWeek(new Date(Date.UTC(2027, 0, 1))));

// ── Emails ───────────────────────────────────────────────────────────────────
const r = (tier: 'basic' | 'promoted' | 'featured', lang: 'en' | 'es') => ({
    user_id: 'u', email: 'dr@example.com', lang, token: 't0k3n', provider_id: A, provider_name: 'Clínica <Sol>', tier,
});
const base: StatsPayload = { tier: 'basic', ready: true, views_30d: 120 };
const basic = reportMail(r('basic', 'en'), base, 'monthly');
check('basic: subject has the number', basic.subject.includes('120'), basic.subject);
check('basic: points at the plans', basic.html.includes('tab=plan'));
check('basic: unsubscribe is the reports kind', basic.unsubscribeUrl.endsWith('&k=reports'), basic.unsubscribeUrl);
check('html-escapes the clinic name', !basic.html.includes('<Sol>') && basic.html.includes('&lt;Sol&gt;'));

const promoted: StatsPayload = {
    tier: 'promoted', ready: true, views_30d: 200,
    totals: { impressions: 900, avg_position: 4.2, clicks: 150, views: 200, visitors: 160, contacts: 30, inquiries: 4 },
    prev: { views: 100, contacts: 10 }, prev_complete: true,
    contacts_by_method: { whatsapp: 18, phone: 12 }, sources: { search: 120, ai: 40 },
    plan_lift: { since: '2026-10-01', before_per_day: 3.1, after_per_day: 6.8 },
};
const pm = reportMail(r('promoted', 'es'), promoted, 'monthly');
check('promoted es: change vs last month', pm.text.includes('subió 100%'), pm.text);
check('promoted es: contacts by method', pm.text.includes('18 toques en WhatsApp'), pm.text);
check('promoted es: plan lift', pm.text.includes('6.8') && pm.text.includes('3.1'));
const noPrev = reportMail(r('promoted', 'en'), { ...promoted, prev_complete: false }, 'monthly');
check('no comparison when last month is incomplete', !/ up |down /.test(noPrev.text.split('\n')[2] ?? ''), noPrev.text);

const daily = Array.from({ length: 14 }, (_, i) => ({ day: `2026-10-${String(20 + i).padStart(2, '0')}`, views: i < 7 ? 2 : 4, contacts: 1 }));
const featured: StatsPayload = {
    ...promoted, tier: 'featured', daily, by_hour: Array.from({ length: 24 }, (_, h) => (h === 14 ? 9 : 1)),
    benchmark: { percentile: 80, peers: 25 },
};
const wm = reportMail(r('featured', 'en'), featured, 'weekly');
check('featured: weekly numbers from the last 7 days', wm.text.includes('28 profile views') && wm.text.includes('up 100%'), wm.text);
check('featured: busiest hour', wm.text.includes('14:00'));
check('featured: benchmark', wm.text.includes('80%'));

// ── Daily chase, through the cron's own entry point (GET /api/stats?job=reports) ──
// fetch is replaced: Supabase answers with made-up rows, GoHighLevel calls are recorded.
// The made-up keys below are not secrets; nothing leaves this process.
{
    const H = 36e5;
    const ago = (h: number) => new Date(Date.now() - h * H).toISOString();
    const row = (id: string, name: string, createdH: number, status: string, extra: Partial<ChaseRow> = {}): ChaseRow => ({
        id, provider_name: name, created_at: ago(createdH), status, contacted_at: null, replied_at: null, appointment_on: null, ...extra,
    });
    const ALL: ChaseRow[] = [
        row('a', 'Clinica Nadie', 30, 'new'),                                                    // not contacted after a day
        row('b', 'Clinica Pronto', 14, 'new'),                                                   // not contacted, under a day: not yet
        row('c', 'Clinica Callada', 14, 'contacted', { contacted_at: ago(13) }),                  // contacted, no answer at 14 h
        row('d', 'Clinica Contesto', 20, 'contacted', { contacted_at: ago(19), replied_at: ago(2) }),
        row('e', 'Clinica Fecha', 20, 'contacted', { contacted_at: ago(19), appointment_on: '2026-12-20' }),
        row('f', 'Clinica Vieja', 40, 'contacted'),                                              // marked before 0072, no time
        row('g', 'Clinica Semana', 31 * 24, 'contacted', { contacted_at: ago(31 * 24 - 1) }),     // older than 30 days
        row('h', 'Clinica Reciente', 10, 'contacted', { contacted_at: ago(9) }),                  // under 12 h
    ];
    let served: ChaseRow[] = ALL;
    const sent: { subject: string; text: string; to: string[] }[] = [];
    const queries: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const u = String(input);
        if (u.startsWith('https://db.test/rest/v1/patient_inquiries')) { queries.push(decodeURIComponent(u)); return new Response(JSON.stringify(served), { status: 200 }); }
        if (u.startsWith('https://services.leadconnectorhq.com/contacts/?')) return new Response('{}', { status: 200 }); // the token check
        if (u.endsWith('/contacts/upsert')) return new Response(JSON.stringify({ contact: { id: `c:${JSON.parse(String(init?.body)).email}` } }), { status: 200 });
        if (u.endsWith('/conversations/messages')) {
            const b = JSON.parse(String(init?.body)) as { contactId: string; subject: string; html: string };
            const text = b.html.replace(/<\/p>/g, '\n').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&').trim();
            sent.push({ subject: b.subject, text, to: [b.contactId.replace(/^c:/, '')] });
            return new Response(JSON.stringify({ messageId: 'm1' }), { status: 200 });
        }
        throw new Error(`unexpected fetch ${u}`);
    }) as typeof fetch;
    Object.assign(process.env, {
        CRON_SECRET: 'test-cron', VITE_SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'test-only',
        GHL_PIT_MEDSOCIETY: 'test-only', EMAIL_FROM: 'team@example.com', TEAM_NOTIFY_TO: 'a@example.com, b@example.com',
    });
    const call = async (q: string) => {
        let code = 0; let body: Record<string, unknown> = {};
        const res = { status(c: number) { code = c; return res; }, json(b: unknown) { body = b as Record<string, unknown>; } };
        // 2026-12-16 is a Wednesday and not the 1st: no doctor reports, only the chase.
        await handler({ url: `/api/stats?job=reports&date=2026-12-16${q}`, headers: { authorization: 'Bearer test-cron' } } as never, res as never);
        return { code, team: body.team as { waiting: number; clinic_silent: number; emailed: boolean } };
    };

    const dry = await call('&dry=1');
    check('chase dry run: counts, sends nothing', dry.code === 200 && dry.team.waiting === 1 && dry.team.clinic_silent === 1 && sent.length === 0, dry);
    check('chase reads new and contacted questions only', queries[0]?.includes('status=in.(new,contacted)') && queries[0]?.includes('replied_at') && queries[0]?.includes('contacted_at'), queries[0]);

    const live = await call('');
    const m = sent[0];
    check('chase sends the e-mail to each team address', live.team.emailed && sent.length === 2 && sent.map((x) => x.to[0]).join() === 'a@example.com,b@example.com', { live, sent: sent.length });
    check('lists the clinic nobody contacted after a day', m?.text.includes('Clinica Nadie — 30h'), m?.text);
    check('lists the clinic contacted with no answer at 12 h+, with the time left', m?.text.includes('Clinica Callada — patient wrote 14h ago, clinic contacted 13h ago, 9h left of the 24'), m?.text);
    for (const [name, why] of [['Clinica Pronto', 'not contacted, under a day'], ['Clinica Contesto', 'clinic replied'], ['Clinica Fecha', 'appointment date recorded'],
        ['Clinica Vieja', 'contacted before 0072, no time'], ['Clinica Semana', 'over 30 days old'], ['Clinica Reciente', 'under 12 hours']] as const) {
        check(`leaves out ${name} (${why})`, !m?.text.includes(name));
    }
    check('subject counts both lists', m?.subject === '2 patient inquiries are waiting', m?.subject);

    served = [ALL[2]];
    sent.length = 0;
    await call('');
    check('only a silent clinic: subject says so', sent[0]?.subject === '1 clinic has not answered a patient yet' && !sent[0].text.includes('no one marked as contacted'), sent[0]);

    // Only the first list: the e-mail must be the one sent before this list had a sibling,
    // hours rounded (30 h 40 m reads 31h) and the link closing the sentence.
    served = [row('r', 'Clinica Redondeo', 30 + 40 / 60, 'new')];
    sent.length = 0;
    await call('');
    const site = (process.env.PUBLIC_SITE_URL || 'https://medsociety.one').replace(/\/$/, '');
    const before = `1 patient inquiry has been waiting over a day with no one marked as contacted:\n\nClinica Redondeo — 31h\n\n`
        + `Press "Clinic contacted" on each in Admin → Inquiries once the clinic has been reached: ${site}/admin?tab=inquiries`;
    check('only the first list: e-mail says the same as before (blank lines aside)', sent[0]?.text === before.split('\n').filter(Boolean).join('\n') && sent[0]?.subject === '1 patient inquiry is waiting', sent[0]);

    served = [ALL[1], ALL[3], ALL[7]];
    sent.length = 0;
    const quiet = await call('');
    check('nothing to chase: no e-mail', sent.length === 0 && quiet.team.emailed === false && quiet.team.clinic_silent === 0, quiet);

    // Eight days is no longer too old: the window is 30 days.
    served = [row('w', 'Clinica Octava', 8 * 24, 'contacted', { contacted_at: ago(8 * 24 - 1) })];
    sent.length = 0;
    await call('');
    check('a question 8 days old is still chased', sent[0]?.text.includes('Clinica Octava'), sent[0]?.text);

    served = ALL;
    delete process.env.TEAM_NOTIFY_TO;
    sent.length = 0;
    const noTo = await call('');
    check('no team inbox set: no e-mail, counts still reported', sent.length === 0 && noTo.team.clinic_silent === 1, noTo);

    {
        // Several rows per list, given newest first: both lists must come back oldest first.
        const given = [
            row('n1', 'Nueva 1', 26, 'new'), row('s1', 'Callada 1', 13, 'contacted', { contacted_at: ago(12) }),
            row('n2', 'Nueva 2', 50, 'new'), row('s2', 'Callada 2', 20, 'contacted', { contacted_at: ago(19) }),
            row('n3', 'Nueva 3', 100, 'new'), row('s3', 'Callada 3', 30, 'contacted', { contacted_at: ago(29) }),
        ];
        const sorted = chaseLists(given, Date.now());
        const ids = (rs: ChaseRow[]) => rs.map((r) => r.id).join(',');
        check('chaseLists keeps oldest first', ids(sorted.uncontacted) === 'n3,n2,n1' && ids(sorted.clinicSilent) === 's3,s2,s1', { u: ids(sorted.uncontacted), s: ids(sorted.clinicSilent) });
    }
    check('chaseMail is null when both lists are empty', chaseMail({ uncontacted: [], clinicSilent: [] }, Date.now()) === null);
    globalThis.fetch = realFetch;
}

// ── How many days the daily sync recomputes (GET /api/stats?job=sync) ─────────
// The cron calls it with no `days`. That must mean two days (yesterday in full,
// and today so far), not one: with one, every day lost its visits after 10:00 UTC.
check('sync with no days: 2', syncDays(null) === 2);
check('sync with an empty days: 2', syncDays('') === 2 && syncDays(' ') === 2);
check('sync days=7: 7', syncDays('7') === 7);
check('sync days=0 and days=-3: at least 1', syncDays('0') === 1 && syncDays('-3') === 1);
check('sync days=100: at most 45', syncDays('100') === 45);
check('sync days=abc or 2.5: the default', syncDays('abc') === 2 && syncDays('2.5') === 2);
check('clampInt keeps a value inside the range', clampInt('12', 1, 45, 2) === 12);
{
    // Through the cron's own entry point: PostHog and Supabase are stubbed, and the
    // window PostHog is asked for is read back from the queries.
    const realFetch = globalThis.fetch;
    const hog: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const u = String(input);
        if (u.startsWith('https://posthog.test/api/projects/')) {
            hog.push((JSON.parse(String(init?.body)) as { query: { query: string } }).query.query);
            return new Response(JSON.stringify({ results: [] }), { status: 200 });
        }
        throw new Error(`unexpected fetch ${u}`);
    }) as typeof fetch;
    Object.assign(process.env, {
        CRON_SECRET: 'test-cron', VITE_SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'test-only',
        POSTHOG_PERSONAL_API_KEY: 'test-only', POSTHOG_PROJECT_ID: '1', POSTHOG_API_HOST: 'https://posthog.test',
    });
    const sync = async (q: string) => {
        hog.length = 0;
        let code = 0; let body: Record<string, unknown> = {};
        const res = { status(c: number) { code = c; return res; }, json(b: unknown) { body = b as Record<string, unknown>; } };
        await handler({ url: `/api/stats?job=sync${q}`, headers: { authorization: 'Bearer test-cron' } } as never, res as never);
        return { code, body, windows: hog.map((h) => /timestamp >= toDateTime\('(\d{4}-\d{2}-\d{2}) 00:00:00'/.exec(h)?.[1]) };
    };
    const DAY = 86_400_000;
    const yesterday = utcDay((Date.now() - DAY) / 1000);
    const cron = await sync('');
    check('the cron (no days) recomputes from yesterday', cron.code === 200 && cron.body.from === yesterday, cron.body);
    check('…and asks PostHog from yesterday 00:00 UTC, all three queries', cron.windows.length === 3 && cron.windows.every((d) => d === yesterday), cron.windows);
    const back = await sync('&days=45');
    check('a recount with days=45 starts 44 days back', back.body.from === utcDay((Date.now() - 44 * DAY) / 1000), back.body);
    globalThis.fetch = realFetch;
}

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
