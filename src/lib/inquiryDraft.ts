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
 * Every read and write is guarded: blocked site data throws on the accessor
 * itself, and a draft that cannot be kept must never break the form.
 */

export interface InquiryDraft {
    message: string;
    /** Saved on the way to sign up or sign in, not by the autosave. */
    fromAuth?: boolean;
}

interface Stored extends InquiryDraft {
    savedAt: number;
}

const TTL_MS = 48 * 60 * 60 * 1000;
const key = (providerId: string) => `ms-inquiry-draft:${providerId}`;

/**
 * The most a draft keeps, on the way in and on the way back, so a reload
 * restores exactly what was stored. Well above the form's 1000-character send
 * limit on purpose: the box lets a patient go over it (the counter turns red
 * and asks them to shorten), and cutting at 1000 on reload would silently
 * throw away the end of what they wrote.
 */
export const MAX_DRAFT = 10_000;

export function saveDraft(providerId: string, draft: InquiryDraft): void {
    try {
        if (!draft.message.trim()) {
            localStorage.removeItem(key(providerId));
            return;
        }
        const stored: Stored = { ...draft, message: draft.message.slice(0, MAX_DRAFT), savedAt: Date.now() };
        localStorage.setItem(key(providerId), JSON.stringify(stored));
    } catch {
        // Only the convenience is lost.
    }
}

export function loadDraft(providerId: string): InquiryDraft | null {
    try {
        const raw = localStorage.getItem(key(providerId));
        if (!raw) return null;
        const d = JSON.parse(raw) as Partial<Stored>;
        if (typeof d.message !== 'string' || !d.message.trim()) return null;
        if (typeof d.savedAt !== 'number' || Date.now() - d.savedAt > TTL_MS) {
            localStorage.removeItem(key(providerId));
            return null;
        }
        return { message: d.message.slice(0, MAX_DRAFT), fromAuth: d.fromAuth === true };
    } catch {
        return null;
    }
}

export function clearDraft(providerId: string): void {
    try {
        localStorage.removeItem(key(providerId));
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
 * - Storing text is only for a signed-in patient. A signed-out visitor's
 *   message is kept only when they choose "Create an account" / "Sign in"
 *   (saveDraft with fromAuth), so text typed on a public computer and
 *   abandoned is not stored.
 * - Removing is for everyone: emptying the box deletes a kept message even
 *   when signed out, so whoever sees a message left on a shared computer (often
 *   the patient after signing out) can get rid of it.
 * - Never while sending or after sending; that also drops a save still
 *   pending from the last keystroke.
 * - Compared with what was last written to storage, not with what the page
 *   opened with: emptying the box removes the draft, and going back to the
 *   opening text stores it again. An unchanged box saves nothing, so a
 *   revisit does not keep an old draft alive past 48 hours.
 */
export function createDraftAutosave(providerId: string, initial: string, delayMs = 500) {
    let saved = initial;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => {
        clearTimeout(timer);
        timer = undefined;
    };
    return {
        change(message: string, { signedIn, status }: { signedIn: boolean; status: string }) {
            cancel();
            if (status === 'sent' || status === 'sending') return;
            if (message === saved) return;
            // Signed out, only an emptied box is acted on (it removes the draft).
            if (!signedIn && message.trim()) return;
            timer = setTimeout(() => {
                timer = undefined;
                saveDraft(providerId, { message });
                saved = message;
            }, delayMs);
        },
        cancel,
        /** Sent: remove the draft and start again from an empty box. */
        clear() {
            cancel();
            clearDraft(providerId);
            saved = '';
        },
    };
}
