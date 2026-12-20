import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ago, initials, type Me, type Scope, type Thread } from '../../lib/messaging';
import { threadTitle } from './threadTitle';
import { IconChevronDown, IconClose, IconSearch } from '../icons/Icons';
import { Menu } from './Menu';
import { ClinicTabs } from './ClinicTabs';
import { ConsentLine } from './ConsentLine';
import { DataRights } from './DataRights';

export type View = 'all' | 'needs_reply' | 'closed';

/**
 * Your conversations, newest first: a patient's, one per clinic they wrote to; the
 * clinic side's, grouped by listing, one per patient (the front desk and the clinic's doctors
 * all in it). A doctor at a clinic switches between My patients (their care team's) and All
 * patients (ADR 0022).
 */
export function ThreadList({ me, threads, names, view, onView, selected, loading, search, onSearch, older, onOlder, scope, onScope }: {
    me: Me;
    threads: Thread[] | null;
    names: Record<string, string>;
    view: View;
    onView: (v: View) => void;
    selected: string | null;
    loading: boolean;
    /** What is typed in the patient search (clinic side), and its setter. */
    search: string;
    onSearch: (text: string) => void;
    /** Older conversations than the ones listed: 'offer' a button for them, or 'full' when the list is as long as it gets. */
    older: 'none' | 'offer' | 'full';
    onOlder: () => void;
    /** A doctor at a clinic: whose patients are listed, and its setter (absent for everyone else). */
    scope?: Scope;
    onScope?: (s: Scope) => void;
}) {
    const { t, i18n } = useTranslation();
    const clinicSide = me.listings.length > 0 || me.doctorAt.length > 0;
    // Two views in plain sight; the rarely opened ones under "More".
    const views: View[] = clinicSide ? ['all', 'needs_reply'] : [];
    const searching = search.trim().length > 0;
    const more: View[] = clinicSide ? ['closed'] : [];
    const inMore = more.includes(view);

    // The clinic side by listing; a patient's list is one conversation per clinic, so no headings.
    const groups = new Map<string, Thread[]>();
    // Urgent first (the clinic side only ever sees the mark), then newest first as the API sends them.
    const ordered = [...(threads ?? [])].sort((x, y) => Number(y.urgent) - Number(x.urgent));
    for (const th of ordered) {
        const key = clinicSide ? th.listingId : '';
        groups.set(key, [...(groups.get(key) ?? []), th]);
    }

    return (
        <section className="msg-list" aria-label={t('messaging.title')}>
            {clinicSide && <ClinicTabs />}
            <header className="msg-list-head">
                <h1>{clinicSide ? t('messaging.inbox') : t('messaging.title')}</h1>
            </header>

            {clinicSide && (
                <div className="msg-search">
                    <IconSearch size={16} />
                    <label className="inq-sr" htmlFor="msg-search">{t('messaging.searchPatients')}</label>
                    <input
                        id="msg-search"
                        type="search"
                        placeholder={t('messaging.searchPatients')}
                        value={search}
                        maxLength={100}
                        autoComplete="off"
                        onChange={(e) => onSearch(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Escape') onSearch(''); }}
                    />
                    {searching && (
                        <button type="button" className="msg-search-clear" aria-label={t('messaging.clearSearch')} onClick={() => onSearch('')}><IconClose size={14} /></button>
                    )}
                </div>
            )}
            {searching && <p className="msg-search-note">{t('messaging.searchAll')}</p>}

            {scope && onScope && !searching && (
                <div className="msg-sum-chips msg-scope" role="group" aria-label={t('messaging.scope.label')}>
                    {(['mine', 'all'] as const).map((s) => (
                        <button key={s} type="button" aria-pressed={scope === s} className={scope === s ? 'is-on' : ''} onClick={() => onScope(s)}>{t(`messaging.scope.${s}`)}</button>
                    ))}
                </div>
            )}

            {views.length > 0 && !searching && (
                <div className="ms-mytrips-tabs msg-tabs" role="tablist" aria-label={t('messaging.views')}>
                    {views.map((v) => (
                        <button key={v} type="button" role="tab" aria-selected={view === v} className={view === v ? 'is-on' : ''} onClick={() => onView(v)}>
                            {t(`messaging.view.${v}`)}
                        </button>
                    ))}
                    {inMore && <button type="button" role="tab" aria-selected="true" className="is-on">{t(`messaging.view.${view}`)}</button>}
                    <Menu
                        label={t('messaging.moreViews')}
                        className="msg-tabs-more"
                        items={more.map((v) => ({ label: t(`messaging.view.${v}`), onSelect: () => onView(v), current: view === v }))}
                    >
                        {t('messaging.more')} <IconChevronDown size={14} />
                    </Menu>
                </div>
            )}

            {threads && groups.size === 0 && !loading && (
                <p className="msg-empty">{searching ? t('messaging.noMatches', { q: search.trim() }) : scope === 'mine' ? t('messaging.scope.emptyMine') : clinicSide ? t(`messaging.empty.${view}`) : t('messaging.empty.patient')}</p>
            )}

            {[...groups.entries()].map(([listingId, list]) => {
                return (
                    <div key={listingId} className="msg-group">
                        {clinicSide && <h2 className="msg-group-head">{names[listingId] ?? t('messaging.aClinic')}</h2>}
                        <ul>
                            {list.map((th) => {
                                const last = th.lastMessage;
                                // "You:" for your own; inside the clinic, the colleague's name for theirs (a
                                // colleague whose account has no name is still a colleague); for a patient,
                                // the doctor who wrote, or nothing for the front desk.
                                const by = !last ? null : last.mine ? t('messaging.you')
                                    : last.side === 'patient' ? null
                                        : th.me.role !== 'patient' ? last.senderName ?? t('messaging.aColleague')
                                            : last.senderDoctorId && last.senderDoctorId !== th.listingId ? names[last.senderDoctorId] ?? t('messaging.aDoctor') : null;
                                const text = !last ? '' : last.takenBack ? t('messaging.removedMessage')
                                    : last.teamOnly ? `${t('messaging.note.short')}: ${last.preview ?? ''}` : last.preview ?? '';
                                const preview = last ? `${by ? `${by}: ` : ''}${text}` : t('messaging.noMessages');
                                // Whom the patient waits on, on the clinic side: you (the front desk, or you as a doctor) or a colleague.
                                const mineIds = [...(me.listings.includes(th.listingId) ? [th.listingId] : []), ...(th.me.doctorId ? [th.me.doctorId] : [])];
                                const onMe = th.waitingOn.some((id) => mineIds.includes(id));
                                const others = th.waitingOn.filter((id) => !mineIds.includes(id))
                                    .map((id) => (id === th.listingId ? t('messaging.frontDesk') : names[id] ?? t('messaging.aDoctor')));
                                // A colleague asked you here and hasn't heard back.
                                const askedMe = th.askedOf.find((a) => mineIds.includes(a.listingId));
                                // At most one status per row, the one that asks something of you first. The
                                // clinic's filing (closed, no response) never shows to the patient.
                                const status = th.urgent ? { text: t('messaging.urgent.tag'), tone: ' is-danger' }
                                    : th.needsReply && th.me.canReply && th.me.role !== 'patient' && onMe ? { text: t('messaging.needsReply'), tone: ' is-warn' }
                                        : askedMe ? { text: askedMe.byDoctorId ? t('messaging.asked.pill', { doctor: names[askedMe.byDoctorId] ?? t('messaging.aDoctor') }) : t('messaging.asked.pillFrontDesk'), tone: ' is-warn' }
                                            : th.needsReply && th.me.canReply && th.me.role !== 'patient' ? { text: t('messaging.waitingOnShort', { who: others.join(', ') }), tone: ' is-info' }
                                                    : th.status === 'closed' ? { text: t(`messaging.close.status.${th.closeReason ?? 'finished'}`), tone: '' }
                                                        : th.quiet?.noResponse ? { text: t('messaging.quick.noResponse', { count: th.quiet.days }), tone: '' }
                                                            : th.quiet?.followUp ? { text: t('messaging.quick.followUp'), tone: ' is-info' } : null;
                                return (
                                    <li key={th.id}>
                                        <Link to={`/messages/${th.id}`} className={`msg-row press${th.unread ? ' is-unread' : ''}`} aria-current={selected === th.id ? 'page' : undefined}>
                                            <span className="msg-avatar" aria-hidden="true">{initials(threadTitle(th, names, t))}</span>
                                            <span className="msg-row-main">
                                                <span className="msg-row-top">
                                                    <strong>{threadTitle(th, names, t)}</strong>
                                                    <time dateTime={th.lastMessageAt}>{ago(th.lastMessageAt, i18n.language)}</time>
                                                </span>
                                                <span className="msg-row-bottom">
                                                    <span className="msg-row-preview">{preview}</span>
                                                    {th.unread ? <span className="msg-badge" aria-label={t('messaging.unread', { count: th.unread })}>{th.unread}</span> : null}
                                                </span>
                                                {status && <span className="msg-row-tags"><span className={`msg-pill${status.tone}`}>{status.text}</span></span>}
                                            </span>
                                        </Link>
                                    </li>
                                );
                            })}
                        </ul>
                    </div>
                );
            })}

            {threads && groups.size > 0 && older === 'offer' && (
                <button type="button" className="ms-mytrips-ghost msg-list-more" disabled={loading} onClick={onOlder}>{t('messaging.showMore')}</button>
            )}
            {threads && groups.size > 0 && older === 'full' && (
                <p className="msg-search-note">{clinicSide ? t('messaging.showMoreFull', { count: threads.length }) : t('messaging.showMoreFullPatient', { count: threads.length })}</p>
            )}
            {/* A patient's agreement to the privacy notice: when, the notice itself, and taking it back. */}
            {!clinicSide && <ConsentLine />}
            {!clinicSide && <DataRights />}
        </section>
    );
}
