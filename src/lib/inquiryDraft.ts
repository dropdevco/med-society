/**
 * A message written before signing up, kept until the patient is back.
 *
 * Sending needs an account, and creating one means leaving the page — often to
 * an inbox and back through a confirmation link, which can open in a new tab.
 * Without this the patient would return to an empty box and the question they
 * had just written would be gone. localStorage (not sessionStorage) because
 * that email round trip crosses tabs; a day or two is long enough for it and
 * short enough that an abandoned medical question does not linger on a shared
 * computer.
 *
 * A signed-in patient's message is also kept while they type (InquiryForm saves
 * it a moment after each change, see createDraftAutosave below), so a reload, a dropped connection or a stray tap on a phone
 * does not throw a written question away. `fromAuth` tells the two apart: only
 * a draft saved on the way to the account page greets the patient with
 * "welcome back".
 *
 * Whose draft it is. A medical question must not show up for the next person
 * on a shared computer, so a draft is only ever shown to a signed-in account:
 *
 *  - Kept while signed in, it is stored under the account's id. Another account
 *    on the same browser never sees it, and signing out leaves it where only
 *    that account can read it.
 *  - Saved on the way to sign up or sign in there is no account yet, so it sits
 *    in an "unclaimed" slot and is never put back in front of a signed-out
 *    visitor. The first account that signs in (the patient, back from the
 *    confirmation e-mail) claims it: it moves into that account's slot. The
 *    unclaimed slot has a short life, and signing out empties it, so nothing
 *    waits for whoever signs in next.
 *
 * What is left: a draft saved on the way to sign up and never claimed can be
 * claimed by a different person who signs in within the unclaimed window
 * (UNCLAIMED_TTL_MS) without signing out first.
 *
 * Every read and write is guarded: blocked site data throws on the accessor
 * itself, and a draft that cannot be kept must never break the form.
 */

export interface InquiryDraft {
    message: string;
    /** Saved on the way to sign up or sign in, not by the autosave. */
    fromAuth?: boolean;
    /**
     * The question's funnel visit (src/lib/inquiryFunnel.ts), kept with the
     * draft so the e-mail round trip of creating an account, often in a new
     * tab, still counts as one question started, not one abandoned and one
     * sent. A random id; it leaves with the draft.
     */
    visit?: string;
}

interface Stored extends InquiryDraft {
    savedAt: number;
}

/** Long enough for the e-mail round trip of creating an account. */
export const UNCLAIMED_TTL_MS = 6 * 60 * 60 * 1000;
/** An account's own draft, readable only by that account. */
const ACCOUNT_TTL_MS = 48 * 60 * 60 * 1000;

const PREFIX = 'ms-inquiry-draft:';
const unclaimedKey = (providerId: string) => `${PREFIX}anon:${providerId}`;
const accountKey = (userId: string, providerId: string) => `${PREFIX}user:${userId}:${providerId}`;

/**
 * The most a draft keeps, on the way in and on the way back, so a reload
 * restores exactly what was stored. Well above the form's 1000-character send
 * limit on purpose: the box lets a patient go over it (the counter turns red
 * and asks them to shorten), and cutting at 1000 on reload would silently
 * throw away the end of what they wrote.
 */
export const MAX_DRAFT = 10_000;

/** What a kept funnel visit id may look like; anything else is dropped on read. */
const VISIT_ID = /^[A-Za-z0-9-]{8,64}$/;

function readStored(storageKey: string, ttl: number): InquiryDraft | null {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    try {
        const d = JSON.parse(raw) as Partial<Stored>;
        if (typeof d.message === 'string' && d.message.trim() && typeof d.savedAt === 'number' && Date.now() - d.savedAt <= ttl) {
            const visit = typeof d.visit === 'string' && VISIT_ID.test(d.visit) ? d.visit : undefined;
            return { message: d.message.slice(0, MAX_DRAFT), fromAuth: d.fromAuth === true, ...(visit ? { visit } : {}) };
        }
    } catch {
        // unreadable: dropped below
    }
    localStorage.removeItem(storageKey);
    return null;
}

function write(storageKey: string, draft: InquiryDraft): void {
    if (!draft.message.trim()) {
        localStorage.removeItem(storageKey);
        return;
    }
    const stored: Stored = { ...draft, message: draft.message.slice(0, MAX_DRAFT), savedAt: Date.now() };
    localStorage.setItem(storageKey, JSON.stringify(stored));
}

/** Keep a draft: under the account when `userId` is given, else unclaimed. */
export function saveDraft(providerId: string, draft: InquiryDraft, userId: string | null): void {
    try {
        write(userId ? accountKey(userId, providerId) : unclaimedKey(providerId), draft);
    } catch {
        // Only the convenience is lost.
    }
}

/**
 * The draft for a signed-in account; a signed-out visitor (`userId` null) never
 * gets one. A draft saved on the way to the account page is claimed here: it
 * moves into this account's slot and the unclaimed one is emptied.
 */
export function loadDraft(providerId: string, userId: string | null): InquiryDraft | null {
    if (!userId) return null;
    try {
        const unclaimed = readStored(unclaimedKey(providerId), UNCLAIMED_TTL_MS);
        if (unclaimed) {
            localStorage.removeItem(unclaimedKey(providerId));
            // Written a moment ago, on the way here: newer than anything kept before.
            write(accountKey(userId, providerId), unclaimed);
            return unclaimed;
        }
        return readStored(accountKey(userId, providerId), ACCOUNT_TTL_MS);
    } catch {
        return null;
    }
}

export function clearDraft(providerId: string, userId: string | null): void {
    try {
        localStorage.removeItem(unclaimedKey(providerId));
        if (userId) localStorage.removeItem(accountKey(userId, providerId));
    } catch {
        // nothing to clear
    }
}

/**
 * On sign-out: nothing unclaimed is left for whoever signs in next. Also takes
 * the old single-slot drafts (kept before accounts had their own), which any
 * account on the browser could have read. Accounts' own drafts stay.
 */
export function clearUnclaimedDrafts(): void {
    try {
        const doomed: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k?.startsWith(PREFIX) && !k.startsWith(`${PREFIX}user:`)) doomed.push(k);
        }
        for (const k of doomed) localStorage.removeItem(k);
    } catch {
        // nothing to clear
    }
}

/**
 * When the site starts: drops every draft past its time (unclaimed after
 * UNCLAIMED_TTL_MS, an account's after 48 hours) and the old single-slot drafts,
 * for every listing, so a question never stays on a shared computer longer than
 * that just because its page was not opened again.
 */
export function clearOldDrafts(): void {
    try {
        const keys: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k?.startsWith(PREFIX)) keys.push(k);
        }
        for (const k of keys) {
            if (k.startsWith(`${PREFIX}user:`)) readStored(k, ACCOUNT_TTL_MS);
            else if (k.startsWith(`${PREFIX}anon:`)) readStored(k, UNCLAIMED_TTL_MS);
            else localStorage.removeItem(k);
        }
    } catch {
        // storage unavailable: nothing to clear
    }
}

/**
 * Every kept draft, the accounts' own included: on signing out (by hand or after
 * a clinic account's idle time), so a health question written on a shared
 * computer leaves with the person rather than waiting in this browser.
 */
export function clearAllDrafts(): void {
    try {
        const doomed: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k?.startsWith(PREFIX)) doomed.push(k);
        }
        for (const k of doomed) localStorage.removeItem(k);
    } catch {
        // nothing to clear
    }
}

/**
 * The autosave behind InquiryForm's message box, kept here so the self-test
 * drives the same code the form runs. The form's effect calls `change` with
 * the box's text whenever the text, the session or the send status changes,
 * and `cancel` when that effect is cleaned up.
 *
 * - Storing text is only for a signed-in patient, under their account. A
 *   signed-out visitor's message is kept only when they choose "Create an
 *   account" / "Sign in" (saveDraft with fromAuth), so text typed on a public
 *   computer and abandoned is not stored.
 * - Emptying the box removes the kept message, signed in or out.
 * - Never while sending or after sending; that also drops a save still
 *   pending from the last keystroke.
 * - Compared with what was last written to storage, not with what the page
 *   opened with: emptying the box removes the draft, and going back to the
 *   opening text stores it again. An unchanged box saves nothing, so a
 *   revisit does not keep an old draft alive past 48 hours.
 * - `restored` tells it what the page opened with once the account's draft has
 *   been found (the account is only known after the session loads).
 * - `visit` gives the question's funnel visit id, kept with the draft.
 */
export function createDraftAutosave(providerId: string, initial: string, delayMs = 500, visit: () => string | undefined = () => undefined) {
    let saved = initial;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => {
        clearTimeout(timer);
        timer = undefined;
    };
    return {
        change(message: string, { userId, status }: { userId: string | null; status: string }) {
            cancel();
            if (status === 'sent' || status === 'sending') return;
            if (message === saved) return;
            // Signed out, only an emptied box is acted on (it removes the draft).
            if (!userId && message.trim()) return;
            timer = setTimeout(() => {
                timer = undefined;
                const v = visit();
                saveDraft(providerId, { message, ...(v ? { visit: v } : {}) }, userId);
                saved = message;
            }, delayMs);
        },
        cancel,
        /** The account's kept message was put in the box: that is what is stored. */
        restored(message: string) {
            saved = message;
        },
        /** Sent: remove the draft and start again from an empty box. */
        clear(userId: string | null) {
            cancel();
            clearDraft(providerId, userId);
            saved = '';
        },
    };
}
