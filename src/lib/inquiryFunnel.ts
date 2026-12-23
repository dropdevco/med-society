/**
 * How many questions to a clinic are started and never sent.
 *
 * The pilot scoreboard could only count questions once they were sent, so a
 * patient who typed a question and gave up (often at "create an account") left
 * no trace. This records four facts about the message box on a profile, in the
 * same `form_events` table the /borderhealth forms use (migrations 0010-0012),
 * through the same endpoint (api/form-event.ts):
 *
 *   page_view      the box was shown            (form_visits.opened)
 *   first_answer   the patient started typing    (form_visits.started)
 *   step_view 1    they were sent to sign up or sign in ('account')
 *   submit_success the question was sent         (form_visits.submitted)
 *   submit_error   sending failed                (form_visits.had_send_error)
 *
 * form_visits then counts "started, never sent" as `abandoned`, and Admin →
 * Forms shows it under the form "inquiry" (form_slug is the first part of
 * page_path, which is always FUNNEL_PATH here).
 *
 * What is sent, and only this (funnelPayload): the event, a random visit id,
 * the page language, the step, and `session` ('test' with ?session=test, so
 * dry runs stay out). Never the message, its length, the name or contact,
 * which clinic, the account, the page URL or a per-browser id. The server adds
 * a coarse place and a daily-rotating IP hash, as it does for every form event.
 *
 * One visit is one question. The visit id lives in memory, and in the draft
 * when one is kept (src/lib/inquiryDraft.ts), so a patient who leaves to create
 * an account and comes back through the confirmation e-mail, maybe in a new
 * tab, is still one visit that ends in "sent". After a question is sent, or
 * when the account on the page changes (the box is emptied then), the next
 * question gets a new visit.
 *
 * Fire and forget: nothing here can throw into the form, block it or slow it.
 */

/** Every event goes under this path, so form_slug is 'inquiry'. */
export const FUNNEL_PATH = '/inquiry';

export type FunnelEvent = 'page_view' | 'first_answer' | 'step_view' | 'submit_success' | 'submit_error';

export interface FunnelPayload {
    event: FunnelEvent;
    visit_id: string;
    lang: 'en' | 'es';
    session: 'live' | 'test';
    page_path: typeof FUNNEL_PATH;
    step?: number;
    step_id?: string;
}

export function newVisitId(): string {
    try {
        if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    } catch {
        // fall through
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Exactly what leaves the browser for one event. */
export function funnelPayload(
    event: FunnelEvent,
    visit: string,
    lang: string | undefined,
    search: string,
    step?: { n: number; id: string },
): FunnelPayload {
    return {
        event,
        visit_id: visit,
        lang: lang?.startsWith('en') ? 'en' : 'es',
        session: new URLSearchParams(search).get('session') === 'test' ? 'test' : 'live',
        page_path: FUNNEL_PATH,
        ...(step ? { step: step.n, step_id: step.id } : {}),
    };
}

/** To /api/form-event, as the borderhealth tracker sends it. */
export function sendFunnelEvent(p: FunnelPayload): void {
    try {
        const body = JSON.stringify(p);
        if (navigator.sendBeacon && navigator.sendBeacon('/api/form-event', new Blob([body], { type: 'application/json' }))) return;
        void fetch('/api/form-event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true })
            .catch(() => { /* counting must never surface an error */ });
    } catch {
        // ignore
    }
}

/**
 * The funnel for one message box, as InquiryForm runs it. `send` and `newId`
 * are swappable so scripts/inquiry-funnel-selftest.ts drives this same code.
 */
export function createInquiryFunnel(
    lang: () => string | undefined,
    search: () => string,
    send: (p: FunnelPayload) => void = sendFunnelEvent,
    newId: () => string = newVisitId,
) {
    let visit = newId();
    let opened = false;
    let started = false;
    let account = false;
    // The account the page was last known to be for: undefined until one is
    // seen, null when signed out.
    let who: string | null | undefined;
    /** A new visit: the next question is opened and started on its own. */
    const reset = () => {
        visit = newId();
        opened = false;
        started = false;
        account = false;
    };
    const emit = (event: FunnelEvent, step?: { n: number; id: string }) => {
        try {
            send(funnelPayload(event, visit, lang(), search(), step));
        } catch {
            // ignore
        }
    };
    const open = () => {
        if (opened) return;
        opened = true;
        emit('page_view');
    };
    return {
        get visit() {
            return visit;
        },
        /** The box is on screen (once the session is known). Once per visit. */
        shown: open,
        /**
         * A kept draft came back with the visit it was started in: carry on
         * with that visit. It was opened and started there, so neither is sent again.
         */
        adopt(id: string | undefined) {
            if (!id || id === visit) return;
            visit = id;
            opened = true;
            started = true;
            account = false;
        },
        /**
         * The account on the page, each time it may have changed. When a known
         * account signs out or another one signs in, InquiryForm empties the
         * box: the question in it was that account's, so its visit ends there
         * (started and never sent, if it was started) and the next question is
         * a new visit, opened when its first word is typed, as after sent().
         * Signing in from signed out keeps the visit, as the box keeps its text.
         */
        accountIs(id: string | null) {
            if (who && id !== who) reset();
            who = id;
        },
        /** The box's text changed. The first non-empty text is "started". */
        typed(message: string) {
            if (started || !message.trim()) return;
            open();
            started = true;
            emit('first_answer');
        },
        /** Sent to the account page to sign up or sign in. Once per visit. */
        toAccount() {
            if (account) return;
            account = true;
            emit('step_view', { n: 1, id: 'account' });
        },
        sent() {
            emit('submit_success');
            // The next question, from "send another", is a new visit; it is
            // opened when its first word is typed.
            reset();
        },
        failed() {
            emit('submit_error');
        },
    };
}
