/**
 * Checks for src/lib/inquiryDraft.ts: the message a patient is writing to a
 * clinic is kept on this device until it is sent, shown only to the signed-in
 * account it belongs to, and a draft saved on the way to the account page is
 * marked as such and claimed by the first account that signs in. The autosave
 * checks drive createDraftAutosave, the code InquiryForm's effect runs, with a
 * short delay. localStorage is stubbed.
 *
 *   npx tsx scripts/inquiry-draft-selftest.ts
 */
const store = new Map<string, string>();
let blocked = false;
const guard = () => {
    if (blocked) throw new Error('site data blocked');
};
(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => (guard(), store.get(k) ?? null),
    setItem: (k: string, v: string) => (guard(), void store.set(k, String(v))),
    removeItem: (k: string) => (guard(), void store.delete(k)),
    key: (i: number) => (guard(), [...store.keys()][i] ?? null),
    get length() {
        guard();
        return store.size;
    },
};

const { saveDraft, loadDraft, clearDraft, clearUnclaimedDrafts, clearOldDrafts, clearAllDrafts, createDraftAutosave, MAX_DRAFT, UNCLAIMED_TTL_MS } = await import(
    '../src/lib/inquiryDraft'
);

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

const A = 'provider-a';
const B = 'provider-b';
const ANA = 'user-ana';
const BEN = 'user-ben';
const ownKey = (u: string, p: string) => `ms-inquiry-draft:user:${u}:${p}`;
const anonKey = (p: string) => `ms-inquiry-draft:anon:${p}`;

check('nothing saved, nothing loaded', loadDraft(A, ANA) === null);

saveDraft(A, { message: '¿Cuánto cuesta una limpieza?' }, ANA);
let d = loadDraft(A, ANA);
check('an autosaved draft comes back to its account', d?.message === '¿Cuánto cuesta una limpieza?', d);
check('an autosaved draft is not marked as from the account round trip', d?.fromAuth === false, d);
check('drafts are kept per provider', loadDraft(B, ANA) === null);

// Whose draft it is.
check('another account on the same browser does not see it', loadDraft(A, BEN) === null);
check('a signed-out visitor does not see it', loadDraft(A, null) === null);

saveDraft(A, { message: 'Hello, do you speak English?', fromAuth: true }, null);
check('a draft saved on the way to sign up is not shown to a signed-out visitor', loadDraft(A, null) === null);
check('it is kept in the unclaimed slot, not under an account', store.has(anonKey(A)) && !store.has(ownKey(BEN, A)));
d = loadDraft(A, BEN);
check('the first account to sign in claims it, marked fromAuth', d?.fromAuth === true && d.message === 'Hello, do you speak English?', d);
check('claiming empties the unclaimed slot', !store.has(anonKey(A)));
check('claiming moves it into that account', loadDraft(A, BEN)?.message === 'Hello, do you speak English?');
check('claiming does not take over another account’s own draft', loadDraft(A, ANA)?.message === '¿Cuánto cuesta una limpieza?');
check('a second account does not get the claimed draft', loadDraft(A, 'user-cleo') === null);

saveDraft(A, { message: 'Hello, do you speak English? And prices?' }, BEN);
check('a later autosave replaces it and drops the mark', loadDraft(A, BEN)?.fromAuth === false);

saveDraft(A, { message: '   ' }, BEN);
check('an emptied box removes the draft', loadDraft(A, BEN) === null && !store.has(ownKey(BEN, A)));

// The unclaimed slot has a short life.
store.set(anonKey(A), JSON.stringify({ message: 'old', savedAt: Date.now() - UNCLAIMED_TTL_MS - 60_000, fromAuth: true }));
check('an unclaimed draft past its short life is dropped, not claimed', loadDraft(A, BEN) === null && !store.has(anonKey(A)));

// Signing out empties what is unclaimed (and the old single-slot drafts) and leaves accounts’ own.
saveDraft(A, { message: 'left on the way to sign up', fromAuth: true }, null);
store.set('ms-inquiry-draft:provider-a', JSON.stringify({ message: 'old single slot', savedAt: Date.now() }));
saveDraft(B, { message: 'ana is mid-sentence' }, ANA);
clearUnclaimedDrafts();
check('sign-out empties the unclaimed draft', !store.has(anonKey(A)) && loadDraft(A, BEN) === null);
check('sign-out empties old single-slot drafts', !store.has('ms-inquiry-draft:provider-a'));
check('sign-out leaves an account’s own draft', loadDraft(B, ANA)?.message === 'ana is mid-sentence');
clearDraft(B, ANA);

// The form's 1000-character limit is enforced on send (the counter turns red),
// not by the box, so a longer message must come back whole, not cut on reload.
const long = 'y'.repeat(999) + ' and the part that matters';
saveDraft(A, { message: long }, ANA);
check('a message over the 1000-character send limit comes back whole', loadDraft(A, ANA)?.message === long, loadDraft(A, ANA)?.message.length);
saveDraft(A, { message: 'x'.repeat(MAX_DRAFT + 500) }, ANA);
const raw = JSON.parse(store.get(ownKey(ANA, A)) ?? '{}') as { message?: string };
check('what is restored is exactly what was stored (one cap for both)', loadDraft(A, ANA)?.message === raw.message, loadDraft(A, ANA)?.message.length);

store.set(ownKey(ANA, A), JSON.stringify({ message: 'old', savedAt: Date.now() - 49 * 60 * 60 * 1000 }));
check('a draft older than 48 hours is dropped', loadDraft(A, ANA) === null && !store.has(ownKey(ANA, A)));

store.set(ownKey(ANA, A), JSON.stringify({ message: 'no date' }));
check('a draft without a date is dropped', loadDraft(A, ANA) === null);

store.set(ownKey(ANA, A), '{not json');
check('a corrupt draft is ignored', loadDraft(A, ANA) === null);

store.set(ownKey(ANA, A), JSON.stringify({ message: 'kept', savedAt: Date.now(), fromAuth: 'yes' }));
check('only a literal true counts as fromAuth', loadDraft(A, ANA)?.fromAuth === false);

clearDraft(A, ANA);
check('clearDraft removes it', loadDraft(A, ANA) === null);

saveDraft(A, { message: 'both slots' }, null);
saveDraft(A, { message: 'both slots' }, ANA);
clearDraft(A, ANA);
check('clearDraft (sent) removes the unclaimed slot too', !store.has(anonKey(A)) && !store.has(ownKey(ANA, A)));

blocked = true;
let threw = false;
try {
    saveDraft(A, { message: 'blocked' }, ANA);
    loadDraft(A, ANA);
    clearDraft(A, ANA);
    clearUnclaimedDrafts();
} catch {
    threw = true;
}
check('blocked site data never throws', !threw);
blocked = false;

// The autosave the form runs (createDraftAutosave), driven the way the form's
// effect drives it: `change` on each new message, account or status.
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DELAY = 10;
const SETTLE = 40;
const typing = { userId: ANA as string | null, status: 'idle' };
const stored = (id: string, u: string | null = ANA) => loadDraft(id, u)?.message ?? null;
const at = (id: string, initial: string) => {
    clearDraft(id, ANA);
    if (initial) saveDraft(id, { message: initial }, ANA);
    return createDraftAutosave(id, initial, DELAY);
};

let auto = at(A, '');
auto.change('My question about implants', typing);
await wait(SETTLE);
check('autosave keeps what is typed, under the account', stored(A) === 'My question about implants' && stored(A, BEN) === null, stored(A));
auto.change('', typing);
await wait(SETTLE);
check('emptying the box removes the kept message', stored(A) === null, stored(A));

auto = at(A, 'A');
auto.change('AB', typing);
await wait(SETTLE);
auto.change('A', typing);
await wait(SETTLE);
check('going back to the text the page opened with is kept too', stored(A) === 'A', stored(A));

auto = at(A, 'A');
auto.change('AB', typing);
auto.change('A', typing); // back before the pause ends
await wait(SETTLE);
check('a change undone within the pause leaves the draft (and its age) alone', stored(A) === 'A' && loadDraft(A, ANA) !== null, stored(A));

auto = at(A, 'A');
const before = store.get(ownKey(ANA, A));
await wait(5);
auto.change('A', typing);
await wait(SETTLE);
check('opening the page does not save anything (the draft keeps its age)', store.get(ownKey(ANA, A)) === before);

// The account is only known once the session loads: the form tells the autosave
// what it put in the box, so that is not written back (and aged) again.
auto = at(A, '');
saveDraft(A, { message: 'found after the session loaded' }, ANA);
const beforeRestore = store.get(ownKey(ANA, A));
auto.restored('found after the session loaded');
await wait(5);
auto.change('found after the session loaded', typing);
await wait(SETTLE);
check('a restored draft is not saved again', store.get(ownKey(ANA, A)) === beforeRestore);

auto = at(B, '');
auto.change('typed while signed out', { userId: null, status: 'idle' });
await wait(SETTLE);
check('a signed-out visitor’s typing is not kept', stored(B) === null && stored(B, null) === null && !store.has(anonKey(B)), stored(B));

// Signed out, emptying the box still removes what is in the unclaimed slot.
auto = createDraftAutosave(B, 'left on the way to sign up', DELAY);
saveDraft(B, { message: 'left on the way to sign up', fromAuth: true }, null);
auto.change('', { userId: null, status: 'idle' });
await wait(SETTLE);
check('signed out, emptying the box removes the unclaimed message', !store.has(anonKey(B)));

auto = at(B, '');
auto.change('Hello clinic', typing);
auto.change('Hello clinic', { userId: ANA, status: 'sending' });
await wait(SETTLE);
check('a save pending when Send is pressed is dropped', stored(B) === null, stored(B));

auto = at(B, '');
auto.change('Hello clinic', typing);
auto.cancel(); // the form leaves the page
await wait(SETTLE);
check('cancel stops a pending save', stored(B) === null, stored(B));

auto = at(B, '');
auto.change('Hello clinic', typing);
await wait(SETTLE);
auto.clear(ANA); // sent
check('clear removes the draft once sent', stored(B) === null, stored(B));
auto.change('', typing); // "Send another"
auto.change('Hello clinic', typing); // the same words again
await wait(SETTLE);
check('after sending, the same words typed again are kept', stored(B) === 'Hello clinic', stored(B));
clearDraft(A, ANA);
clearDraft(B, ANA);

// When the site starts, and on signing out (shared computers).
{
    store.clear();
    const now = Date.now();
    const put = (k: string, ageMs: number) => store.set(k, JSON.stringify({ message: 'x', savedAt: now - ageMs }));
    put(anonKey(A), UNCLAIMED_TTL_MS + 1000);
    put(anonKey(B), 1000);
    put(ownKey(ANA, A), 49 * 60 * 60 * 1000);
    put(ownKey(ANA, B), 1000);
    put('ms-inquiry-draft:provider-a', 1000); // the old single-slot form
    store.set('unrelated', 'kept');
    clearOldDrafts();
    check('at start: an unclaimed draft past its time goes, a fresh one stays', !store.has(anonKey(A)) && store.has(anonKey(B)));
    check("at start: an account's draft past 48 hours goes, a fresh one stays", !store.has(ownKey(ANA, A)) && store.has(ownKey(ANA, B)));
    check('at start: old single-slot drafts go, other site data stays', !store.has('ms-inquiry-draft:provider-a') && store.get('unrelated') === 'kept');
    clearAllDrafts();
    check("signing out takes every draft, the account's own too, and nothing else", [...store.keys()].join() === 'unrelated', [...store.keys()]);
    blocked = true;
    clearOldDrafts();
    clearAllDrafts();
    blocked = false;
    check('blocked site data: neither throws', true);
    store.clear();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall inquiry draft checks passed');
process.exit(failures ? 1 : 0);
