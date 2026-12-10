/**
 * Checks for src/lib/inquiryDraft.ts: the message a patient is writing to a
 * clinic is kept on this device until it is sent, and only a draft saved on
 * the way to the account page is marked as such. localStorage is stubbed.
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

const { saveDraft, loadDraft, clearDraft } = await import('../src/lib/inquiryDraft');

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

saveDraft(A, { message: 'x'.repeat(1500) });
check('a draft is capped at 1000 characters on the way back', loadDraft(A)?.message.length === 1000);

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

console.log(failures ? `\n${failures} check(s) failed` : '\nall inquiry draft checks passed');
process.exit(failures ? 1 : 0);
