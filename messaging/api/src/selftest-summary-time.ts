// Self-test for the summary over time: ending an entry (stopped, resolved, done) and
// bringing it back, what can't end, and doctors checking "still true". Runs after the
// earlier checks, which leave Dra. Ruiz on Ana's care team (Dr. López stepped off).
import assert from 'node:assert/strict';
import type { Db } from './db.js';
import { L, P, startApp, type Check } from './selftest-helpers.js';

export async function summaryTimeChecks(db: Db, check: Check): Promise<void> {
    const { call, patients, close } = await startApp(db);

    try {
        // ------------------------------------------------ the summary over time
        await check('summary: a stopped medication leaves "now" for the history, with its month and note; it can come back', async () => {
            const base = `/v1/listings/${L.juarez}/patients/${P.ana}/summary`;
            const added = await call('POST', `${base}/entries`, P.desk, { section: 'medication', body: 'Ibuprofen 400 mg as needed (selftest)' });
            const med = added.json.entries[0].id;
            const d = new Date();
            const lastMonth = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
            // The first that is future on every clock: on a month's last day, the next one has begun somewhere and is taken.
            const tomorrow = new Date(d.getTime() + 86_400_000);
            const nextMonth = new Date(Date.UTC(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, 1)).toISOString().slice(0, 7);
            assert.equal((await call('POST', `${base}/entries`, P.desk, { section: 'medication', kind: 'ended', replacesId: med, endedOn: nextMonth })).json.field, 'endedOn');
            assert.equal((await call('POST', `${base}/entries`, P.desk, { section: 'medication', kind: 'ended', replacesId: med })).json.field, 'endedOn');
            const end = await call('POST', `${base}/entries`, P.desk, { section: 'medication', kind: 'ended', replacesId: med, endedOn: lastMonth, body: 'Healed' });
            assert.equal(end.status, 201);
            let s = (await call('GET', base, P.desk)).json;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok(!s.sections.medication.some((e: any) => e.id === med), 'still under now');
            // What ended is only in the history: the end, pointing at what it ended, with its month and note.
            const endId = end.json.entries[0].id;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const ended = (await call('GET', `${base}?history=true`, P.desk)).json.history.find((e: any) => e.id === endId);
            assert.deepEqual([ended.kind, ended.replacesId, ended.endedOn, ended.body, ended.author.role], ['ended', med, lastMonth, 'Healed', 'front_desk']);
            assert.ok(!('past' in s));
            assert.equal((await call('POST', `${base}/entries`, P.desk, { section: 'medication', kind: 'ended', replacesId: med, endedOn: lastMonth })).status, 409);
            // Bring it back: a new entry that replaces the end.
            const back = await call('POST', `${base}/entries`, P.desk, { section: 'medication', body: 'Ibuprofen 400 mg as needed (selftest)', replacesId: endId });
            s = (await call('GET', base, P.desk)).json;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok(s.sections.medication.some((e: any) => e.id === back.json.entries[0].id));
            const history = (await call('GET', `${base}?history=true`, P.desk)).json.history;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok(history.some((e: any) => e.kind === 'ended' && e.endedOn === lastMonth), 'history keeps the end');
        });
        await check('summary: allergies and "none reported" don\'t end; only a doctor checks "still true"', async () => {
            const base = `/v1/listings/${L.juarez}/patients/${P.ana}/summary`;
            const allergy = await call('POST', `${base}/entries`, P.desk, { section: 'allergy', body: 'Latex (selftest)' });
            const d = new Date(); const thisMonth = d.toISOString().slice(0, 7);
            assert.equal((await call('POST', `${base}/entries`, P.desk, { section: 'allergy', kind: 'ended', replacesId: allergy.json.entries[0].id, endedOn: thisMonth })).json.field, 'kind');
            const none = await call('POST', `${base}/entries`, P.desk, { section: 'history', kind: 'none_reported' });
            assert.equal((await call('POST', `${base}/entries`, P.desk, { section: 'history', kind: 'ended', replacesId: none.json.entries[0].id, endedOn: thisMonth })).json.field, 'kind');
            const logistics = await call('POST', `${base}/entries`, P.desk, { section: 'logistics', body: 'Hotel booked (selftest)' });
            const id = logistics.json.entries[0].id;
            const before = logistics.json.entries[0].lastCheckedAt;
            await new Promise((ok) => setTimeout(ok, 20));
            assert.deepEqual([(await call('POST', `/v1/summary/entries/${id}/check`, P.desk)).json.error], ['cannot_check']);
            assert.equal((await call('POST', `/v1/summary/entries/${id}/check`, P.ana)).status, 403);
            const confirmed = await call('POST', `/v1/summary/entries/${id}/check`, P.ruiz);
            assert.equal(confirmed.status, 200);
            assert.ok(confirmed.json.entry.lastCheckedAt > before, 'confirming moves last checked');
            assert.equal((await call('POST', `/v1/summary/entries/${id}/check`, P.tijuana)).status, 404);
            assert.equal((await call('POST', `/v1/summary/entries/${id}/check`, P.lopez)).status, 200, 'off the care team, still a doctor at the clinic');
        });
        await check('summary: a start is a month (YYYY-MM) or a day, real and not in the future; a correction keeps it', async () => {
            const base = `/v1/listings/${L.juarez}/patients/${P.ana}/summary`;
            const d = new Date();
            const thisMonth = d.toISOString().slice(0, 7);
            // The first that is future on every clock: on a month's last day, the next one has begun somewhere and is taken.
            const tomorrow = new Date(d.getTime() + 86_400_000);
            const nextMonth = new Date(Date.UTC(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, 1)).toISOString().slice(0, 7);
            const month = await call('POST', `${base}/entries`, P.desk, { section: 'symptom', body: 'Jaw pain (selftest)', onset: thisMonth });
            assert.deepEqual([month.status, month.json.entries[0].onset], [201, thisMonth], 'a month comes back as a month, not its first day');
            const day = await call('POST', `${base}/entries`, P.desk, { section: 'symptom', body: 'Swelling (selftest)', onset: `${thisMonth}-01` });
            assert.equal(day.json.entries[0].onset, `${thisMonth}-01`, 'a day stays a day, even the first');
            for (const bad of [nextMonth, '2024-13', '1899-12', '2024-02-30', 'March 2024', 202403]) {
                const r = await call('POST', `${base}/entries`, P.desk, { section: 'symptom', body: 'x', onset: bad });
                assert.deepEqual([r.status, r.json.field], [400, 'onset'], `accepted ${String(bad)}`);
            }
            const fixed = await call('POST', `${base}/entries`, P.desk,
                { section: 'symptom', body: 'Jaw pain, left side (selftest)', onset: thisMonth, replacesId: month.json.entries[0].id });
            assert.equal(fixed.json.entries[0].onset, thisMonth);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const now = (await call('GET', base, P.desk)).json.sections.symptom.find((e: any) => e.id === fixed.json.entries[0].id);
            assert.equal(now.onset, thisMonth);
        });
        await check('to check: a doctor on the care team sees how many entries of each patient wait for their check; the front desk gets none', async () => {
            const base = `/v1/listings/${L.juarez}/patients/${P.ana}/summary`;
            const waiting = async () => (await patients(L.juarez, P.ruiz, '?q=Ana')).json.patients[0].toCheck as number;
            const before = await waiting();
            assert.ok(before >= 1, 'the earlier checks left entries she has not checked');
            const added = await call('POST', `${base}/entries`, P.desk, { section: 'logistics', body: 'Arrives on Tuesday (selftest)' });
            assert.equal(await waiting(), before + 1);
            assert.equal((await call('POST', `/v1/summary/entries/${added.json.entries[0].id}/check`, P.ruiz)).status, 200);
            assert.equal(await waiting(), before, 'her check takes it off the count');
            // Only what the front desk wrote needs a check: not a doctor's own entry, in any section.
            assert.equal((await call('POST', `${base}/entries`, P.ruiz, { section: 'assessment', body: 'Stable (selftest)' })).status, 201);
            assert.equal((await call('POST', `${base}/entries`, P.ruiz, { section: 'medication', body: 'Amoxicillin 500 mg (selftest)' })).status, 201);
            assert.equal(await waiting(), before);
            // A withdrawn entry leaves the count.
            const wrong = await call('POST', `${base}/entries`, P.desk, { section: 'logistics', body: 'Wrong patient (selftest)' });
            assert.equal(await waiting(), before + 1);
            await call('POST', `${base}/entries`, P.desk, { section: 'logistics', kind: 'retraction', replacesId: wrong.json.entries[0].id });
            assert.equal(await waiting(), before);
            // The "To check" filter holds exactly the patients with something to check.
            const list = (await patients(L.juarez, P.ruiz, '?filter=to_check')).json;
            assert.equal(list.counts.to_check, list.total);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok(list.total >= 1 && list.patients.every((p: any) => p.toCheck > 0));
            // Checking is a doctor's job: the front desk has no count and an empty filter.
            const desk = (await patients(L.juarez, P.desk, '?q=Ana')).json;
            assert.deepEqual([desk.patients[0].toCheck, desk.counts.to_check], [null, 0]);
        });
    } finally {
        close();
    }
}
