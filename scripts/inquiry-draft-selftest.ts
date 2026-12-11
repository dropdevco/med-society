/**
 * Checks for src/lib/inquiryDraft.ts: the message a patient is writing to a
 * clinic is kept on this device until it is sent, and only a draft saved on
 * the way to the account page is marked as such. The autosave checks drive
 * createDraftAutosave, the code InquiryForm's effect runs, with a short delay.
 * localStorage is stubbed.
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
};

const { saveDraft, loadDraft, clearDraft, createDraftAutosave, MAX_DRAFT } = await import('../src/lib/inquiryDraft');

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

const A = 'provider-a';
const B = 'provider-b';

check('nothing saved, nothing loaded', loadDraft(A) === null);

saveDraft(A, { message: '¿Cuánto cuesta una limpieza?' });
let d = loadDraft(A);
check('an autosaved draft comes back', d?.message === '¿Cuánto cuesta una limpieza?', d);
check('an autosaved draft is not marked as from the account round trip', d?.fromAuth === false, d);
check('drafts are kept per provider', loadDraft(B) === null);

saveDraft(A, { message: 'Hello, do you speak English?', fromAuth: true });
d = loadDraft(A);
check('a draft saved on the way to sign up is marked fromAuth', d?.fromAuth === true && d.message === 'Hello, do you speak English?', d);

saveDraft(A, { message: 'Hello, do you speak English? And prices?' });
check('a later autosave replaces it and drops the mark', loadDraft(A)?.fromAuth === false);

saveDraft(A, { message: '   ' });
check('an emptied box removes the draft', loadDraft(A) === null && !store.has('ms-inquiry-draft:provider-a'));

// The form's 1000-character limit is enforced on send (the counter turns red),
// not by the box, so a longer message must come back whole, not cut on reload.
const long = 'y'.repeat(999) + ' and the part that matters';
saveDraft(A, { message: long });
check('a message over the 1000-character send limit comes back whole', loadDraft(A)?.message === long, loadDraft(A)?.message.length);
saveDraft(A, { message: 'x'.repeat(MAX_DRAFT + 500) });
const raw = JSON.parse(store.get('ms-inquiry-draft:provider-a') ?? '{}') as { message?: string };
check('what is restored is exactly what was stored (one cap for both)', loadDraft(A)?.message === raw.message, loadDraft(A)?.message.length);

store.set('ms-inquiry-draft:provider-a', JSON.stringify({ message: 'old', savedAt: Date.now() - 49 * 60 * 60 * 1000 }));
check('a draft older than 48 hours is dropped', loadDraft(A) === null && !store.has('ms-inquiry-draft:provider-a'));

store.set('ms-inquiry-draft:provider-a', JSON.stringify({ message: 'no date' }));
check('a draft without a date is dropped', loadDraft(A) === null);

store.set('ms-inquiry-draft:provider-a', '{not json');
check('a corrupt draft is ignored', loadDraft(A) === null);

store.set('ms-inquiry-draft:provider-a', JSON.stringify({ message: 'kept', savedAt: Date.now(), fromAuth: 'yes' }));
check('only a literal true counts as fromAuth', loadDraft(A)?.fromAuth === false);

clearDraft(A);
check('clearDraft removes it', loadDraft(A) === null);

blocked = true;
let threw = false;
try {
    saveDraft(A, { message: 'blocked' });
    loadDraft(A);
    clearDraft(A);
} catch {
    threw = true;
}
check('blocked site data never throws', !threw);
blocked = false;

// The autosave the form runs (createDraftAutosave), driven the way the form's
// effect drives it: `change` on each new message, session or status.
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DELAY = 10;
const SETTLE = 40;
const typing = { signedIn: true, status: 'idle' };
const stored = (id: string) => loadDraft(id)?.message ?? null;
const at = (id: string, initial: string) => {
    clearDraft(id);
    if (initial) saveDraft(id, { message: initial });
    return createDraftAutosave(id, initial, DELAY);
};

let auto = at(A, '');
auto.change('My question about implants', typing);
await wait(SETTLE);
check('autosave keeps what is typed', stored(A) === 'My question about implants', stored(A));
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
check('a change undone within the pause leaves the draft (and its age) alone', stored(A) === 'A' && loadDraft(A) !== null, stored(A));

auto = at(A, 'A');
const before = store.get('ms-inquiry-draft:provider-a');
await wait(5);
auto.change('A', typing);
await wait(SETTLE);
check('opening the page does not save anything (the draft keeps its age)', store.get('ms-inquiry-draft:provider-a') === before);

auto = at(B, '');
auto.change('typed while signed out', { signedIn: false, status: 'idle' });
await wait(SETTLE);
check('a signed-out visitor’s typing is not kept', stored(B) === null, stored(B));

// Kept while signed in, then signed out on a shared computer: whoever sees
// the message in the box must be able to delete it for good.
const signedOut = { signedIn: false, status: 'idle' };
auto = at(B, 'private question');
auto.change('private question', signedOut);
await wait(SETTLE);
check('signed out, opening the page leaves a kept message alone', stored(B) === 'private question', stored(B));
auto.change('', signedOut);
await wait(SETTLE);
check('signed out, emptying the box removes the kept message', stored(B) === null, stored(B));
auto.change('typed again', signedOut);
await wait(SETTLE);
check('signed out, typing after emptying still keeps nothing', stored(B) === null, stored(B));

auto = at(B, '');
auto.change('Hello clinic', typing);
auto.change('Hello clinic', { signedIn: true, status: 'sending' });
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
auto.clear(); // sent
check('clear removes the draft once sent', stored(B) === null, stored(B));
auto.change('', typing); // "Send another"
auto.change('Hello clinic', typing); // the same words again
await wait(SETTLE);
check('after sending, the same words typed again are kept', stored(B) === 'Hello clinic', stored(B));
clearDraft(A);
clearDraft(B);

console.log(failures ? `\n${failures} check(s) failed` : '\nall inquiry draft checks passed');
process.exit(failures ? 1 : 0);
