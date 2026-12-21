import { Link } from 'react-router-dom';
import { COMMENT_MAX, COPY, dayLabel, pickWent, savedDayLabel, visitAhead, type Draft, type Lang, type LoadError, type Problem, type Saved, type Went } from '../../utils/visitFeedback';
import { NO_CAPTURE } from '../../lib/analyticsPrivacy';
// Styles: ./visitFeedback.css, imported by VisitFeedback.tsx. No data calls here, so the self-test renders it in Node.

/** Every state of the form: kept out of PostHog's click capture with everything inside it. */
const VF = `vf ${NO_CAPTURE}`;

export type ViewState =
    | { kind: 'loading' }
    | { kind: 'signedOut'; next: string }
    | { kind: 'error'; error: LoadError }
    | { kind: 'ready'; clinic: string; appointmentOn: string | null; saved: Saved | null; editing: boolean; draft: Draft; busy: boolean; problem: Problem | 'failed' | null; withdrawn: boolean };

export interface ViewActions {
    onDraft: (d: Draft) => void;
    onSend: () => void;
    onEdit: () => void;
    onWithdraw: () => void;
    onRetry: () => void;
}

const WENT: { v: Went; k: 'wentYes' | 'wentNo' | 'wentRescheduled' }[] = [
    { v: 'yes', k: 'wentYes' }, { v: 'no', k: 'wentNo' }, { v: 'rescheduled', k: 'wentRescheduled' },
];

/** The "How did your visit go?" form as it looks in each state (VisitFeedback.tsx loads and saves). */
export function VisitFeedbackView({ state, lang, today, a }: { state: ViewState; lang: Lang; today: string; a: ViewActions }) {
    const c = COPY[lang];
    if (state.kind === 'loading') return <section className={VF} aria-busy="true"><p className="vf-muted">{c.loading}</p></section>;
    if (state.kind === 'signedOut') {
        return (
            <section className={VF}>
                <p>{c.signIn}</p>
                <Link className="vf-btn" to={`/login?next=${encodeURIComponent(state.next)}`}>{c.signInButton}</Link>
            </section>
        );
    }
    if (state.kind === 'error') {
        return (
            <section className={VF} role="alert">
                <p>{c[state.error]}</p>
                {state.error === 'failed' && <button type="button" className="vf-btn" onClick={a.onRetry}>{c.retry}</button>}
            </section>
        );
    }
    const { clinic, appointmentOn, saved, editing, draft, busy, problem, withdrawn } = state;
    const ahead = visitAhead(appointmentOn, today);
    const titleId = 'vf-title';
    if (saved && !editing) {
        return (
            <section className={VF} aria-labelledby={titleId}>
                <h2 id={titleId} className="vf-title">{c.title(clinic)}</h2>
                <p className="vf-ok" role="status">{c.saved}</p>
                <p className="vf-muted">{c.savedOn(savedDayLabel(saved.updated_at, lang))}</p>
                <div className="vf-row">
                    <button type="button" className="vf-btn" onClick={a.onEdit} disabled={busy}>{c.edit}</button>
                    <button type="button" className="vf-link" onClick={a.onWithdraw} disabled={busy}>{c.withdraw}</button>
                </div>
                {problem === 'failed' && <p className="vf-err" role="alert">{c.failed}</p>}
            </section>
        );
    }
    const problemText = problem === 'notYet' && appointmentOn ? c.notYet(dayLabel(appointmentOn, lang)) : problem && problem !== 'notYet' ? c[problem] : null;
    return (
        <section className={VF} aria-labelledby={titleId}>
            <h2 id={titleId} className="vf-title">{c.title(clinic)}</h2>
            <p className="vf-muted">{c.intro}</p>
            {withdrawn && <p className="vf-ok" role="status">{c.withdrawn}</p>}
            <form className={NO_CAPTURE} onSubmit={(e) => { e.preventDefault(); a.onSend(); }}>
                <fieldset className="vf-q">
                    <legend>{c.went}</legend>
                    <div className="vf-row">
                        {WENT.map(({ v, k }) => (
                            <label key={v} className={`vf-chip${draft.went === v ? ' is-on' : ''}${v === 'yes' && ahead ? ' is-off' : ''}`}>
                                <input type="radio" name="vf-went" value={v} checked={draft.went === v} disabled={busy || (v === 'yes' && ahead)}
                                    onChange={() => a.onDraft(pickWent(draft, v))} />
                                {c[k]}
                            </label>
                        ))}
                    </div>
                    {ahead && appointmentOn && <p className="vf-muted">{c.notYet(dayLabel(appointmentOn, lang))}</p>}
                </fieldset>
                {draft.went === 'yes' && (
                    <fieldset className="vf-q" aria-describedby="vf-scale">
                        <legend>{c.rating}</legend>
                        <div className="vf-row">
                            {[1, 2, 3, 4, 5].map((n) => (
                                <label key={n} className={`vf-chip vf-num${draft.rating === n ? ' is-on' : ''}`}>
                                    <input type="radio" name="vf-rating" value={n} checked={draft.rating === n} disabled={busy}
                                        aria-label={c.ratingOf(n)} onChange={() => a.onDraft({ ...draft, rating: n })} />
                                    {n}
                                </label>
                            ))}
                        </div>
                        <p id="vf-scale" className="vf-muted vf-scale"><span>1 = {c.ratingLow}</span><span>5 = {c.ratingHigh}</span></p>
                    </fieldset>
                )}
                <fieldset className="vf-q">
                    <legend>{c.recommend}</legend>
                    <div className="vf-row">
                        {([true, false] as const).map((v) => (
                            <label key={String(v)} className={`vf-chip${draft.recommend === v ? ' is-on' : ''}`}>
                                <input type="radio" name="vf-recommend" checked={draft.recommend === v} disabled={busy}
                                    onChange={() => a.onDraft({ ...draft, recommend: v })} />
                                {v ? c.yes : c.no}
                            </label>
                        ))}
                    </div>
                </fieldset>
                <label className="vf-q vf-comment">
                    <span>{c.comment}</span>
                    <textarea rows={3} maxLength={COMMENT_MAX} value={draft.comment} disabled={busy} aria-describedby="vf-hint"
                        onChange={(e) => a.onDraft({ ...draft, comment: e.target.value })} />
                    <span id="vf-hint" className="vf-muted vf-scale"><span>{c.commentHint}</span><span>{c.count(draft.comment.length)}</span></span>
                </label>
                {problemText && <p className="vf-err" role="alert">{problemText}</p>}
                <button type="submit" className="vf-btn" disabled={busy}>{busy ? c.sending : saved ? c.update : c.send}</button>
            </form>
        </section>
    );
}
