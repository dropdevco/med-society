import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    ENDABLE, MessagingError, SECTIONS, messagingApi, summaryChanged, useMessagingGet,
    type Section, type Summary, type SummaryEntry,
} from '../../lib/messaging';
import { Select } from '../form/Select';
import { messageAnchor, type CiteRequest } from './cite';
import { promptDialog } from '../form/confirm';
import { IconCheck, IconChevronDown, IconChevronRight, IconClose, IconLock, IconSearch } from '../icons/Icons';

/** A request to open the add form: empty, ready filled to correct an entry or bring one back, or resting on a message. */
interface AddRequest { nonce: number; section?: Section; body?: string; replacesId?: string; bringBack?: boolean; onset?: string | null; message?: { id: string; body: string } }

type HistoryEntry = SummaryEntry & { replacedBy: string | null };

const NONE_OK: readonly Section[] = ['history', 'medication', 'allergy'];
/** Ask "still true?" about a medication nobody has checked for this long. */
const NUDGE_MONTHS = 6;

const monthsSince = (iso: string) => {
    const a = new Date(iso);
    const b = new Date();
    return (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
};

/**
 * The patient summary. "Now" shows what is true today, section by section; "History"
 * lists every change, searchable, including what ended and when (and brings it back).
 * Entries are never edited: correcting, ending and bringing back each add an entry. An
 * entry can rest on one of the patient's messages (`cite`, from "Add to summary" on a
 * message): it shows the message, and clicking it goes to it in the conversation.
 */
export function SummaryBlock({ listing, patient, version, threadId, cite, onCiteDone, beforeGoTo, onSummary }: {
    listing: string;
    patient: string;
    version: number;
    /** The conversation, for going to a linked message from a page that doesn't show it. */
    threadId?: string;
    /** A message to add to the summary, asked for from the conversation. */
    cite?: CiteRequest | null;
    /** The add form for `cite` was saved or cancelled: it is not to open again. */
    onCiteDone?: () => void;
    /** Before going to a linked message: where the panel covers the conversation (narrow screens), close it. */
    beforeGoTo?: () => void;
    /** The summary as last read, for a page that shows part of it elsewhere (no second request for it). */
    onSummary?: (summary: Summary) => void;
}) {
    const { t, i18n } = useTranslation();
    const navigate = useNavigate();
    // The last message asked for that has been handled (saved or cancelled), so it opens once.
    const [citeDone, setCiteDone] = useState(0);
    const lang = i18n.language;
    const [view, setView] = useState<'now' | 'history'>('now');
    const [tick, setTick] = useState(0);
    const path = `/listings/${listing}/patients/${patient}/summary`;
    // Keep the last answer on screen while the next loads, so switching views doesn't flash empty.
    const summary = useMessagingGet<Summary & { history?: HistoryEntry[] }>(`${path}?history=${view === 'history'}&v=${version}.${tick}`, { keepWhileLoading: true });
    const reload = () => setTick((n) => n + 1);
    const read = summary.data;
    useEffect(() => { if (read) onSummary?.(read); }, [read, onSummary]);
    const [asked, setRequest] = useState<AddRequest | null>(null);
    const [ending, setEnding] = useState<{ section: Section; entry: SummaryEntry } | null>(null);
    const [earlierOpen, setEarlierOpen] = useState(false);
    const [error, setError] = useState<string | null>(null);

    if (summary.error?.code === 'cannot_read_summary') {
        return <section className="msg-panel-block"><p className="msg-note"><IconLock size={12} /> {t('messaging.summaryNoAccess')}</p></section>;
    }
    const s = summary.data;
    const role = s?.me.role;
    // A message asked for from the conversation opens the form, once, for whoever may add.
    const citing = cite && cite.nonce !== citeDone && s?.me.canAdd ? { nonce: cite.nonce, message: { id: cite.messageId, body: cite.body } } : null;
    const request = citing ?? asked;
    /** Go to a linked message: in the conversation on screen, or by opening it. */
    const goTo = (messageId: string) => {
        if (!document.getElementById(messageAnchor(messageId))) {
            if (threadId) navigate(`/messages/${threadId}#${messageAnchor(messageId)}`);
            return;
        }
        // The conversation is on this page. Where the panel sits over it, the panel closes first,
        // then the message is brought into view and outlined.
        beforeGoTo?.();
        window.setTimeout(() => {
            const el = document.getElementById(messageAnchor(messageId));
            if (!el) return;
            el.scrollIntoView({ block: 'center', behavior: 'smooth' });
            el.classList.remove('is-flash');
            void el.offsetWidth;
            el.classList.add('is-flash');
        }, beforeGoTo ? 80 : 0);
    };
    const patientName = s?.patient.name ?? '';

    const month = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString(lang, { month: 'short', year: 'numeric', timeZone: 'UTC' });
    // A start known only to the month (YYYY-MM) is shown as the month, never as its first day.
    const day = (iso: string) => (iso.length === 7 ? month(iso)
        : new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric', timeZone: iso.length === 10 ? 'UTC' : undefined }));
    const authorText = (e: { author: SummaryEntry['author'] }) => (e.author.mine ? t('messaging.author.you') : t(`messaging.author.${e.author.role}`));

    async function act(fn: () => Promise<unknown>) {
        setError(null);
        try { await fn(); reload(); } catch { setError(t('messaging.actionFailed')); }
    }
    // A doctor's check: "Mark as checked" the first time, "Yes, still true" months later. Each is kept.
    const check = (id: string) => act(() => messagingApi('POST', `/summary/entries/${id}/check`));
    const end = (section: Section, entry: SummaryEntry, endedOn: string, note: string) => act(() =>
        messagingApi('POST', `${path}/entries`, { section, kind: 'ended', replacesId: entry.id, endedOn, ...(note ? { body: note } : {}) }).then(summaryChanged));
    // Withdrawing is for something written by mistake that was never true (ending is for
    // something that was true and stopped). It asks first, with an optional reason.
    async function withdraw(section: Section, entry: SummaryEntry) {
        const words = entry.kind === 'none_reported' ? t('messaging.noneReported') : entry.body ?? '';
        const reason = await promptDialog(t('messaging.summaryNow.withdrawPrompt', { entry: words.length > 80 ? `${words.slice(0, 80)}…` : words }), {
            label: t('messaging.summaryNow.withdrawReason'), confirm: t('messaging.summaryNow.withdraw'), maxLength: 2000,
        });
        if (reason === null) return;
        await act(() => messagingApi('POST', `${path}/entries`, { section, kind: 'retraction', replacesId: entry.id, ...(reason ? { body: reason } : {}) }).then(summaryChanged));
    }

    const entryRow = (sec: Section, e: SummaryEntry) => {
        // Checking is a doctor's job: only a doctor is asked "still taking it?".
        const nudge = s!.me.canCheck && sec === 'medication' && e.kind === 'entry' && monthsSince(e.lastCheckedAt) >= NUDGE_MONTHS;
        return (
            <div key={e.id} className="msg-sum-entry">
                {/* Resting on a message: the patient's words, a link to them, and the writer's note under them. */}
                {e.message && (
                    <button type="button" className="msg-sum-quote" title={t('messaging.cite.goTo')} onClick={() => goTo(e.message!.id)}>
                        {e.message.takenBack || e.message.body === null ? <em>{t('messaging.removedMessage')}</em> : <q>{e.message.body}</q>}
                    </button>
                )}
                {(e.kind === 'none_reported' || e.body) && <span className="msg-sum-body">{e.kind === 'none_reported' ? t('messaging.noneReported') : e.body}</span>}
                <span className="msg-sum-meta">
                    {e.kind === 'entry' && <span>{t('messaging.summaryNow.since', { date: day(e.onset ?? e.createdAt) })}</span>}
                    <span>{authorText(e)}</span>
                    {e.checks.count > 0 && <span className="msg-checked"><IconCheck size={12} /> {e.checks.byMe ? t('messaging.checkedByYou') : t('messaging.checkedByDoctor')}</span>}
                </span>
                {nudge && (
                    <span className="msg-sum-nudge">
                        <span><strong>{t('messaging.summaryNow.lastChecked', { count: monthsSince(e.lastCheckedAt) })}</strong> {t('messaging.summaryNow.stillTaking')}</span>
                        <button type="button" className="ms-mytrips-ghost" onClick={() => void check(e.id)}>{t('messaging.summaryNow.stillTrue')}</button>
                        <button type="button" className="inq-link inq-link-inline" onClick={() => setEnding({ section: sec, entry: e })}>{t(`messaging.summaryEnd.verb.${sec}`)}</button>
                    </span>
                )}
                <span className="msg-sum-actions">
                    {/* A doctor checks what the front desk wrote; a doctor's entry (theirs or a colleague's) needs none. */}
                    {s!.me.canCheck && !e.checks.byMe && e.author.role === 'front_desk' && (
                        <button type="button" className="inq-link inq-link-inline" title={t('messaging.hint.check')} onClick={() => void check(e.id)}>{t('messaging.markChecked')}</button>
                    )}
                    {(sec !== 'assessment' || e.author.mine) && (
                        <button type="button" className="inq-link inq-link-inline msg-sum-edit" title={t('messaging.hint.edit')} aria-label={t('messaging.correctEntry')}
                            onClick={() => setRequest({ nonce: Date.now(), section: sec, body: e.body ?? '', replacesId: e.id, onset: e.onset ?? e.createdAt.slice(0, 10) })}>
                            <PencilIcon />
                        </button>
                    )}
                    {ENDABLE.includes(sec) && e.kind === 'entry' && (
                        <button type="button" className="inq-link inq-link-inline" title={t('messaging.hint.end')} onClick={() => setEnding({ section: sec, entry: e })}>{t(`messaging.summaryEnd.verb.${sec}`)}</button>
                    )}
                    {/* Whoever may correct an entry may withdraw it (an assessment: only its author). */}
                    {(sec !== 'assessment' || e.author.mine) && (
                        <button type="button" className="inq-link inq-link-inline" title={t('messaging.hint.withdraw')} onClick={() => void withdraw(sec, e)}>{t('messaging.summaryNow.withdraw')}</button>
                    )}
                </span>
            </div>
        );
    };

    return (
        <section className="msg-panel-block msg-summary-block">
            <div className="msg-panel-headrow">
                <h2 className="msg-panel-head">{t('messaging.summary')}</h2>
                <div className="ms-mytrips-tabs msg-tabs msg-sum-tabs" role="tablist" aria-label={t('messaging.summaryNow.views')}>
                    {(['now', 'history'] as const).map((v) => (
                        <button key={v} type="button" role="tab" aria-selected={view === v} className={view === v ? 'is-on' : ''} onClick={() => setView(v)}>
                            {t(`messaging.summaryNow.view.${v}`)}
                        </button>
                    ))}
                </div>
            </div>
            {!s && <p className="msg-note">{t('messaging.loading')}</p>}
            {error && <p className="ms-book-error" role="alert">{error}</p>}

            {s && view === 'now' && (
                <div className="msg-card msg-summary">
                    {SECTIONS.filter((sec) => sec in s.sections).map((sec) => {
                        let entries = s.sections[sec] ?? [];
                        // Assessments: the newest in sight, earlier ones folded.
                        const earlier = sec === 'assessment' ? [...entries].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(1) : [];
                        if (sec === 'assessment') entries = [...entries].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 1);
                        return (
                            <div key={sec} className={`msg-sum-section${sec === 'assessment' ? ' is-assessment' : ''}`}>
                                <span className="msg-sum-label">{t(`messaging.section.${sec}`)}</span>
                                {entries.length === 0 && <span className="msg-sum-empty">{NONE_OK.includes(sec) ? t('messaging.notAsked') : t('messaging.nothingYet')}</span>}
                                {entries.map((e) => entryRow(sec, e))}
                                {earlier.length > 0 && (
                                    <>
                                        <button type="button" className="msg-sum-fold" aria-expanded={earlierOpen} onClick={() => setEarlierOpen((v) => !v)}>
                                            {earlierOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
                                            {t('messaging.summaryNow.earlierAssessments', { count: earlier.length })}
                                        </button>
                                        {earlierOpen && earlier.map((e) => entryRow(sec, e))}
                                    </>
                                )}
                            </div>
                        );
                    })}
                    {!s.me.canSeeAssessments && <p className="msg-note"><IconLock size={12} /> {t('messaging.assessmentsHidden')}</p>}
                </div>
            )}

            {s && view === 'history' && (s.history
                ? <HistoryView history={s.history} day={day} month={month} authorText={authorText} canAdd={s.me.canAdd}
                    onBringBack={(e, endId) => setRequest({ nonce: Date.now(), section: e.section, body: e.body ?? '', replacesId: endId, bringBack: true, onset: e.onset })} />
                : <p className="msg-note">{t('messaging.loading')}</p>)}

            {s && view === 'now' && (
                <button type="button" className="ms-mytrips-ghost msg-add" onClick={() => setRequest({ nonce: Date.now() })}>{role === 'doctor' ? t('messaging.addOrAssess') : t('messaging.add')}</button>
            )}
            {/* Add, correct and bring back open over the page, like ending does. */}
            {s && request && (
                <AddEntry key={request.nonce} listing={listing} patient={patient} role={role!} request={request}
                    onDone={(saved) => { setRequest(null); if (citing) { setCiteDone(citing.nonce); onCiteDone?.(); } if (saved) { reload(); setView('now'); } }} />
            )}

            {ending && (
                <EndDialog
                    section={ending.section}
                    entry={ending.entry}
                    patientName={patientName}
                    onClose={() => setEnding(null)}
                    onSave={(endedOn, note) => { const e = ending; setEnding(null); void end(e.section, e.entry, endedOn, note); }}
                />
            )}
        </section>
    );
}

/** "Correct" reads as editing: a small pencil beside the word. */
function PencilIcon() {
    return (
        <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
        </svg>
    );
}

/** Accents and case don't matter: "ibuprofeno" finds "Ibuprofeno", "dolor" finds "Dolór". */
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();

/**
 * Every change, newest first: added, corrected, withdrawn, ended, brought back. Filter by
 * section and search the words (the entry and what it replaced, and any note), e.g. to
 * find when a medication was started or stopped. An end that still stands can be brought back.
 */
function HistoryView({ history, day, month, authorText, canAdd, onBringBack }: {
    history: HistoryEntry[];
    day: (iso: string) => string;
    month: (ym: string) => string;
    authorText: (e: { author: SummaryEntry['author'] }) => string;
    canAdd: boolean;
    onBringBack: (entry: HistoryEntry, endId: string) => void;
}) {
    const { t } = useTranslation();
    const [only, setOnly] = useState<Section | null>(null);
    const [search, setSearch] = useState('');
    const byId = new Map(history.map((e) => [e.id, e]));
    const present = SECTIONS.filter((sec) => history.some((e) => e.section === sec));
    const text = (e: HistoryEntry) => (e.kind === 'none_reported' ? t('messaging.noneReported') : e.body ?? '');
    const needle = fold(search.trim());
    // A line matches on its own words, the words it replaced (an end names what ended), or its note.
    const words = (e: HistoryEntry) => fold([text(e), e.replacesId ? text(byId.get(e.replacesId) ?? e) : ''].join(' '));
    const rows = [...history]
        .filter((e) => (!only || e.section === only) && (!needle || words(e).includes(needle)))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const line = (e: HistoryEntry) => {
        const old = e.replacesId ? byId.get(e.replacesId) : undefined;
        if (e.kind === 'ended') {
            return <><strong>{t(`messaging.summaryEnd.historyVerb.${e.section}`)}</strong> {old ? text(old) : ''} · {t('messaging.summaryNow.endedOn', { date: month(e.endedOn ?? '') })}{e.body && <> · <q>{e.body}</q></>}</>;
        }
        if (e.kind === 'retraction') {
            return <><strong>{t('messaging.summaryNow.history.withdrew')}</strong> <s>{old ? text(old) : ''}</s>{e.body && <> · <q>{e.body}</q></>}</>;
        }
        // When it started, if someone said: the day it was written down is the line's date.
        const started = e.onset ? <> · {t('messaging.summaryNow.startedOn', { date: day(e.onset) })}</> : null;
        if (old?.kind === 'ended') return <><strong>{t('messaging.summaryNow.history.broughtBack')}</strong> {text(e)}{started}</>;
        if (old) return <><strong>{t('messaging.summaryNow.history.corrected')}</strong> <s>{text(old)}</s> → {text(e)}{started}</>;
        return <><strong>{t('messaging.summaryNow.history.added')}</strong> {text(e)}{started}</>;
    };

    return (
        <div className="msg-sum-history">
            <div className="msg-search msg-sum-search">
                <IconSearch size={16} />
                <label className="inq-sr" htmlFor="msg-sum-search">{t('messaging.summaryNow.searchHistory')}</label>
                <input id="msg-sum-search" type="search" placeholder={t('messaging.summaryNow.searchHistory')} value={search} maxLength={100} autoComplete="off"
                    onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setSearch(''); }} />
                {search && <button type="button" className="msg-search-clear" aria-label={t('messaging.clearSearch')} onClick={() => setSearch('')}><IconClose size={14} /></button>}
            </div>
            <div className="msg-sum-chips" role="group" aria-label={t('messaging.summaryNow.filterSections')}>
                <button type="button" aria-pressed={only === null} className={only === null ? 'is-on' : ''} onClick={() => setOnly(null)}>{t('messaging.summaryNow.allSections')}</button>
                {present.map((sec) => (
                    <button key={sec} type="button" aria-pressed={only === sec} className={only === sec ? 'is-on' : ''} onClick={() => setOnly(sec)}>{t(`messaging.section.${sec}`)}</button>
                ))}
            </div>
            {rows.length === 0 && <p className="msg-note">{needle ? t('messaging.summaryNow.noHistoryMatch', { q: search.trim() }) : t('messaging.nothingYet')}</p>}
            {rows.length > 0 && (
                <ol className="msg-card msg-history">
                    {rows.map((e) => (
                        <li key={e.id}>
                            <time dateTime={e.createdAt}>{day(e.createdAt)}</time>
                            <span>{!only && <span className="msg-sum-label">{t(`messaging.section.${e.section}`)} · </span>}{line(e)}</span>
                            <small>
                                {authorText(e)}
                                {/* The end still stands: it can be brought back from here. */}
                                {canAdd && e.kind === 'ended' && !e.replacedBy && byId.get(e.replacesId ?? '') && (
                                    <> · <button type="button" className="inq-link inq-link-inline" onClick={() => onBringBack(byId.get(e.replacesId!)!, e.id)}>{t('messaging.summaryNow.bringBack')}</button></>
                                )}
                            </small>
                        </li>
                    ))}
                </ol>
            )}
            <p className="msg-note">{t('messaging.summaryNow.historyNote')}</p>
        </div>
    );
}

/** "Mark as stopped / resolved / done": the month it ended (not in the future) and an optional note. */
function EndDialog({ section, entry, patientName, onClose, onSave }: {
    section: Section;
    entry: SummaryEntry;
    patientName: string;
    onClose: () => void;
    onSave: (endedOn: string, note: string) => void;
}) {
    const { t, i18n } = useTranslation();
    const ref = useRef<HTMLDialogElement>(null);
    const now = new Date();
    const thisYear = now.getFullYear();
    const startYear = Math.min(thisYear, new Date(entry.onset ?? entry.createdAt).getFullYear());
    const [year, setYear] = useState(thisYear);
    const [mon, setMon] = useState(now.getMonth() + 1);
    const [note, setNote] = useState('');
    const lastMonth = year === thisYear ? now.getMonth() + 1 : 12;
    const chosenMonth = Math.min(mon, lastMonth);
    useEffect(() => { ref.current?.showModal(); }, []);

    function save(e: FormEvent) {
        e.preventDefault();
        onSave(`${year}-${String(chosenMonth).padStart(2, '0')}`, note.trim());
    }
    const monthName = (m: number) => new Date(Date.UTC(2000, m - 1, 1)).toLocaleDateString(i18n.language, { month: 'long', timeZone: 'UTC' });
    const years = Array.from({ length: Math.max(1, thisYear - startYear + 1) }, (_, i) => thisYear - i);

    return (
        <dialog ref={ref} className="ms-confirm ms-prompt msg-end-dialog" aria-labelledby="msg-end-title" onClose={onClose}
            onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}>
            <form onSubmit={save}>
                <h2 id="msg-end-title">{t(`messaging.summaryEnd.title.${section}`)}</h2>
                <p className="msg-end-entry">{entry.body}</p>
                <span className="msg-end-label" id="msg-end-when">{t(`messaging.summaryEnd.when.${section}`, { patient: patientName })}</span>
                <div className="msg-end-when" role="group" aria-labelledby="msg-end-when">
                    <Select aria-label={t('messaging.summaryEnd.month')} value={String(chosenMonth)} onChange={(v) => setMon(Number(v))}>
                        {Array.from({ length: lastMonth }, (_, i) => i + 1).map((m) => <option key={m} value={String(m)}>{monthName(m)}</option>)}
                    </Select>
                    <Select aria-label={t('messaging.summaryEnd.year')} value={String(year)} onChange={(v) => setYear(Number(v))}>
                        {years.map((y) => <option key={y} value={String(y)}>{y}</option>)}
                    </Select>
                </div>
                <small className="msg-end-hint">{t('messaging.summaryEnd.unsure')}</small>
                <label htmlFor="msg-end-note">{t('messaging.summaryEnd.note')}</label>
                <textarea id="msg-end-note" rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
                <p className="msg-end-hint">{t(`messaging.summaryEnd.after.${section}`)}</p>
                <div>
                    <button type="button" className="ms-confirm-no" onClick={() => ref.current?.close()}>{t('mytrips.cancel')}</button>
                    <button type="submit" className="ms-confirm-yes">{t(`messaging.summaryEnd.confirm.${section}`)}</button>
                </div>
            </form>
        </dialog>
    );
}

/**
 * Add, correct or bring back an entry, in a dialog over the page. Closing it any way
 * (Cancel, Escape, the backdrop) saves nothing; Save closes it once the entry is stored.
 */
function AddEntry({ listing, patient, role, request, onDone }: {
    listing: string;
    patient: string;
    role: Summary['me']['role'];
    request: AddRequest;
    onDone: (saved: boolean) => void;
}) {
    const { t, i18n } = useTranslation();
    const sections = SECTIONS.filter((s) => s !== 'assessment' || role === 'doctor');
    const [section, setSection] = useState<Section>(request.section ?? sections[0]!);
    const [none, setNone] = useState(false);
    const [body, setBody] = useState(request.body ?? '');
    // Resting on a message: the message says it, so the writer's own words are optional.
    const quoted = request.message ?? null;
    // When it started: a month and a year, both or neither. Left alone on a correction or a
    // return, the entry keeps the start it had (to the day, if that is how it was given).
    const [since, setSince] = useState({ m: request.onset?.slice(5, 7) ?? '', y: request.onset?.slice(0, 4) ?? '', touched: false });
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const noneOk = NONE_OK.includes(section) && !request.replacesId;
    const ref = useRef<HTMLDialogElement>(null);
    const saved = useRef(false);
    const textRef = useRef<HTMLTextAreaElement>(null);
    useEffect(() => {
        ref.current?.showModal();
        // Correcting or bringing back: straight into the words, cursor at the end.
        const box = textRef.current;
        if (box && request.replacesId) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
    }, [request.replacesId]);

    // An assessment is dated by when it was written; "none reported" has no start.
    const asksSince = section !== 'assessment' && !(none && noneOk);
    const monthName = (m: number) => new Date(Date.UTC(2000, m - 1, 1)).toLocaleDateString(i18n.language, { month: 'long', timeZone: 'UTC' });

    async function save(e: FormEvent) {
        e.preventDefault();
        // A correction or a return keeps when it started (for a correction, the original's
        // "since", so fixing a typo doesn't make it look new), unless a new month is chosen here.
        let onset = request.onset ?? null;
        if (asksSince && since.touched) {
            const now = new Date();
            const chosen = `${since.y}-${since.m}`;
            const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
            if (!since.m && !since.y) onset = null;
            else if (/^\d{4}-\d{2}$/.test(chosen) && chosen >= '1900-01' && chosen <= thisMonth) onset = chosen;
            else { setError(t('messaging.summaryNow.sinceIncomplete')); return; }
        }
        setBusy(true);
        setError(null);
        try {
            await messagingApi('POST', `/listings/${listing}/patients/${patient}/summary/entries`, {
                section,
                ...(none && noneOk ? { kind: 'none_reported' } : body.trim() ? { body } : {}),
                ...(quoted && !(none && noneOk) ? { messageId: quoted.id } : {}),
                ...(onset && !(none && noneOk) ? { onset } : {}),
                ...(request.replacesId ? { replacesId: request.replacesId } : {}),
            });
            saved.current = true;
            summaryChanged();
            ref.current?.close();
        } catch (err) {
            const code = err instanceof MessagingError ? err.code : 'network';
            setError(code === 'already_replaced' ? t('messaging.alreadyReplaced') : code === 'cannot_cite' ? t('messaging.cite.cannot')
                : code === 'invalid_request' ? t('messaging.checkEntry') : t('messaging.actionFailed'));
        } finally { setBusy(false); }
    }

    const title = request.bringBack ? t('messaging.summaryNow.bringBackTitle') : request.replacesId ? t('messaging.correctEntry') : quoted ? t('messaging.cite.title') : t('messaging.add');
    return (
        <dialog ref={ref} className="ms-confirm ms-prompt msg-entry-dialog" aria-labelledby="msg-entry-title"
            onClose={() => onDone(saved.current)}
            onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}>
            <form onSubmit={(e) => void save(e)}>
                <h2 id="msg-entry-title">{title}</h2>
                {quoted && <blockquote className="msg-cite-quote">{quoted.body}</blockquote>}
                <div className="msg-add-row">
                    <Select aria-label={t('messaging.sectionLabel')} value={section} disabled={Boolean(request.replacesId)} onChange={(v) => setSection(v as Section)}>
                        {sections.map((s) => <option key={s} value={s}>{t(`messaging.section.${s}`)}</option>)}
                    </Select>
                    {noneOk && (
                        <label className="msg-check"><input type="checkbox" checked={none} onChange={(e) => setNone(e.target.checked)} /> {t('messaging.noneReported')}</label>
                    )}
                </div>
                {!(none && noneOk) && (
                    <>
                        <label htmlFor="msg-entry">{quoted ? t('messaging.cite.noteLabel') : t('messaging.entryLabel')}</label>
                        <textarea ref={textRef} id="msg-entry" rows={quoted ? 2 : 4} maxLength={2000} required={!quoted} value={body} onChange={(e) => setBody(e.target.value)} />
                    </>
                )}
                {asksSince && (
                    <>
                        <span className="msg-end-label" id="msg-since-label">{t('messaging.summaryNow.sinceLabel')}</span>
                        <div className="msg-end-when msg-since" role="group" aria-labelledby="msg-since-label">
                            <Select aria-label={t('form.month')} value={since.m} onChange={(m) => setSince((v) => ({ ...v, m, touched: true }))}>
                                <option value="">{t('form.month')}</option>
                                {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => <option key={m} value={String(m).padStart(2, '0')}>{monthName(m)}</option>)}
                            </Select>
                            <input aria-label={t('form.year')} placeholder={t('form.year')} inputMode="numeric" autoComplete="off" maxLength={4} value={since.y}
                                onChange={(e) => setSince((v) => ({ ...v, y: e.target.value.replace(/\D/g, '').slice(0, 4), touched: true }))} />
                        </div>
                        <small className="msg-end-hint">{t('messaging.summaryNow.sinceHint')}</small>
                    </>
                )}
                {section === 'assessment' && <p className="msg-end-hint">{t('messaging.assessmentNote')}</p>}
                {error && <p className="ms-book-error" role="alert">{error}</p>}
                <div>
                    <button type="button" className="ms-confirm-no" onClick={() => ref.current?.close()}>{t('mytrips.cancel')}</button>
                    <button type="submit" className="ms-confirm-yes" disabled={busy}>{t('messaging.save')}</button>
                </div>
            </form>
        </dialog>
    );
}
