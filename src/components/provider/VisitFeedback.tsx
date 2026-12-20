import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../hooks/useSession';
import { loadVisitFeedback, saveVisitFeedback, withdrawVisitFeedback } from '../../lib/myVisitFeedback';
import { errorKind, fromSaved, langOf, settle, tijuanaToday, toPayload, type Saved } from '../../utils/visitFeedback';
import { VisitFeedbackView, type ViewState } from './VisitFeedbackView';
import './visitFeedback.css';

/**
 * The patient's "How did your visit go?" form for one question, shown on the
 * clinic's page when the link carries `?visit=<question id>`.
 */
export function VisitFeedback({ inquiryId, providerId, clinicName }: { inquiryId: string; providerId: string; clinicName: string }) {
    const { i18n } = useTranslation();
    const lang = langOf(i18n.resolvedLanguage ?? i18n.language);
    const { session, loading: sessionLoading } = useSession();
    const location = useLocation();
    const userId = session?.user.id ?? null;
    // What was loaded, and for which account and question: a different account on this
    // device (or signing out) never sees the previous one's answer, even for a moment.
    const [loaded, setLoaded] = useState<{ key: string; s: ViewState } | null>(null);
    const key = `${userId}:${inquiryId}`;
    // The account and question on screen now. A load or save that returns after it
    // changed is dropped by settle(), so it can't leave the new account on "Loading…".
    const liveKey = useRef(key);
    useLayoutEffect(() => { liveKey.current = key; }, [key]);
    const setState = useCallback((f: (s: ViewState) => ViewState) =>
        setLoaded((l) => settle<ViewState>(l, key, liveKey.current, f, { kind: 'loading' })), [key]);

    const load = useCallback(() => {
        loadVisitFeedback(inquiryId).then(({ question, saved }) => {
            // A question this account did not send, or one about another clinic, looks the same.
            if (!question || (question.provider_id && question.provider_id !== providerId)) { setState(() => ({ kind: 'error', error: 'notMine' })); return; }
            setState(() => ({ kind: 'ready', clinic: question.provider_name || clinicName, appointmentOn: question.appointment_on ?? null, saved, editing: false, draft: fromSaved(saved), busy: false, problem: null, withdrawn: false }));
        }, (e: Error) => setState(() => ({ kind: 'error', error: errorKind(e.message) })));
    }, [inquiryId, providerId, clinicName, setState]);

    // Runs again when the account changes (signing in, or in as someone else on this device).
    useEffect(() => { if (userId) load(); }, [userId, load]);

    const state: ViewState = sessionLoading ? { kind: 'loading' }
        : !userId ? { kind: 'signedOut', next: `${location.pathname}${location.search}` }
        : loaded && loaded.key === key ? loaded.s : { kind: 'loading' };
    const patch = (p: Partial<Extract<ViewState, { kind: 'ready' }>>) => setState((s) => (s.kind === 'ready' ? { ...s, ...p } : s));
    const ready = state.kind === 'ready' ? state : null;

    const send = async () => {
        if (!ready) return;
        const p = toPayload(inquiryId, ready.draft, lang, ready.appointmentOn, tijuanaToday());
        if ('problem' in p) { patch({ problem: p.problem }); return; }
        patch({ busy: true, problem: null });
        try {
            await saveVisitFeedback(p);
            const saved: Saved = { went: p.p_went, rating: p.p_rating, would_recommend: p.p_recommend, comment: p.p_comment, updated_at: new Date().toISOString() };
            patch({ busy: false, saved, editing: false, draft: fromSaved(saved), withdrawn: false });
        } catch (e) {
            const k = errorKind((e as Error).message);
            if (k !== 'failed') setState(() => ({ kind: 'error', error: k }));
            else patch({ busy: false, problem: 'failed' });
        }
    };
    const withdraw = async () => {
        if (!ready) return;
        patch({ busy: true, problem: null });
        try {
            await withdrawVisitFeedback(inquiryId);
            // The form keeps what was deleted, so pressing Send puts it back (the undo).
            patch({ busy: false, saved: null, editing: false, draft: ready.saved ? fromSaved(ready.saved) : ready.draft, withdrawn: true });
        } catch { patch({ busy: false, problem: 'failed' }); }
    };

    return (
        <VisitFeedbackView state={state} lang={lang} today={tijuanaToday()} a={{
            onDraft: (draft) => patch({ draft, problem: null }),
            onSend: () => void send(),
            onEdit: () => patch({ editing: true, withdrawn: false }),
            onWithdraw: () => void withdraw(),
            onRetry: () => { setState(() => ({ kind: 'loading' })); load(); },
        }} />
    );
}
