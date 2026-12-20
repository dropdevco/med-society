import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    MESSAGING_DEMO, PATIENT_FILTERS, ago, clinicsOf, doctorAtClinic, initials, myDoctorIds, openDemoPicker, useListingNames, useMessagingGet, useMessagingMe, useVisibleInterval,
    type PatientFilter, type PatientList, type PatientRow, type PatientSort, type Scope,
} from '../lib/messaging';
import { useSession } from '../hooks/useSession';
import { Select } from '../components/form/Select';
import { ClinicTabs } from '../components/messages/ClinicTabs';
import { standingText } from '../components/messages/threadTitle';
import { IconChevronLeft, IconChevronRight, IconClose, IconSearch } from '../components/icons/Icons';
import '../components/messages/messages.css';

const REFRESH_MS = 20_000;
const PAGE_SIZES = [25, 50, 100] as const;

/**
 * /messages/patients: the clinic's patients, one row per person, for managing
 * them rather than replying (that is the inbox). Where each one stands, their
 * doctors and when they last wrote; a row opens the patient's page. The clinic
 * team sees everyone; a doctor at the clinic sees the patients connected with them.
 */
export function PatientsPage() {
    const { t, i18n } = useTranslation();
    const { me, loading } = useMessagingMe();
    const { loading: sessionLoading } = useSession();
    const [picked, setPicked] = useState<string | null>(null);
    const clinics = me ? clinicsOf(me) : [];
    const listing = clinics.includes(picked ?? '') ? picked! : clinics[0] ?? null;
    const asDoctor = Boolean(me && listing && !me.listings.includes(listing));
    // A doctor's filters: everyone, theirs to answer, urgent, summaries to check, closed. "With a
    // doctor" is the clinic's question; checking the summary is a doctor's job, not the team's.
    // A doctor who runs this listing as their own sees everyone, as its team does, and also checks.
    const checks = Boolean(me && listing && me.doctorAt.some((d) => d.clinicId === listing));
    const filters: readonly PatientFilter[] = asDoctor ? ['all', 'needs_reply', 'urgent', 'to_check', 'closed']
        : PATIENT_FILTERS.filter((f) => f !== 'to_check' || checks);
    // A doctor at the clinic sees every patient there (ADR 0022) and starts on their own.
    const scoping = Boolean(me && listing && asDoctor && doctorAtClinic(me, listing));
    const [chosenScope, setScope] = useState<Scope>('mine');
    const scope: Scope = scoping ? chosenScope : 'all';
    const [chosenFilter, setFilter] = useState<PatientFilter>('all');
    const filter = filters.includes(chosenFilter) ? chosenFilter : 'all';
    const [sort, setSort] = useState<PatientSort>('recent');
    const [size, setSize] = useState<number>(PAGE_SIZES[0]);
    const [search, setSearch] = useState('');
    const [query, setQuery] = useState('');
    useEffect(() => {
        const timer = window.setTimeout(() => setQuery(search.trim()), 250);
        return () => window.clearTimeout(timer);
    }, [search]);
    // Back to the first page whenever what is listed changes.
    const pageKey = [listing, scope, filter, sort, query, size].join('|');
    const [paging, setPaging] = useState({ key: '', page: 0 });
    const wanted = paging.key === pageKey ? paging.page : 0;

    const list = useMessagingGet<PatientList>(listing && me
        ? `/listings/${listing}/patients?filter=${filter}&sort=${sort}&limit=${size}&offset=${wanted * size}&u=${me.userId}${query ? `&q=${encodeURIComponent(query)}` : `&scope=${scope}`}`
        : null, { keepWhileLoading: true });
    const reload = list.reload;
    useVisibleInterval(reload, REFRESH_MS, Boolean(listing));

    const data = list.data;
    const rows = data?.patients ?? null;
    const names = useListingNames([...clinics, ...(rows ?? []).flatMap((p) => [...p.doctors.map((d) => d.doctorId), p.askedMe?.byDoctorId ?? '']).filter(Boolean)]);
    const mine = me && listing ? myDoctorIds(me, listing) : [];

    const title = t('messaging.patients.title');
    useEffect(() => {
        const prev = document.title;
        document.title = `${title} | MedSociety`;
        return () => { document.title = prev; };
    }, [title]);

    if (loading || (!MESSAGING_DEMO && sessionLoading)) {
        return <main id="main-content" className="msg-pp"><p className="msg-empty">{t('messaging.loading')}</p></main>;
    }
    if (!me || !listing) {
        return (
            <main id="main-content" className="ms-book">
                <h1>{title}</h1>
                <p className="ms-book-sub">{me ? t('messaging.patients.teamOnly') : t('messaging.signInFirst')}</p>
                {me
                    ? <Link className="ms-mytrips-primary msg-signin" to="/messages">{t('messaging.patients.toMessages')}</Link>
                    : MESSAGING_DEMO && <button type="button" className="ms-mytrips-primary" onClick={openDemoPicker}>{t('messaging.demo.signInAs')}</button>}
            </main>
        );
    }

    const searching = query.length > 0;
    const counts = data?.counts;
    const total = data?.total ?? 0;
    const pages = Math.max(1, Math.ceil(total / size));
    const page = data ? Math.floor(data.offset / size) : wanted;
    const goTo = (p: number) => {
        setPaging({ key: pageKey, page: Math.min(Math.max(0, p), pages - 1) });
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };
    // The care team as it is now: doctors taken off or stepped off are not on it.
    const doctorsText = (p: PatientRow) => {
        const on = p.doctors.filter((d) => !d.removed);
        return on.length ? on.map((d) => names[d.doctorId] ?? t('messaging.aDoctor')).join(', ') : null;
    };

    return (
        <main id="main-content" className="msg-pp">
            <div className="msg-pp-bar">
                <ClinicTabs />
                {clinics.length > 1 && (
                    <Select aria-label={t('messaging.patients.clinic')} value={listing} onChange={setPicked}>
                        {clinics.map((id) => <option key={id} value={id}>{names[id] ?? t('messaging.aClinic')}</option>)}
                    </Select>
                )}
            </div>

            <header className="msg-pp-head">
                <h1>{title}</h1>
                <p>{counts ? t(scope === 'mine' && asDoctor ? 'messaging.patients.countDoctor' : 'messaging.patients.count', { count: counts.all, clinic: names[listing] ?? t('messaging.aClinic') }) : '\u00a0'}</p>
            </header>

            {scoping && (
                <div className="msg-sum-chips msg-scope" role="group" aria-label={t('messaging.scope.label')}>
                    {(['mine', 'all'] as const).map((s) => (
                        <button key={s} type="button" aria-pressed={scope === s} className={scope === s ? 'is-on' : ''} onClick={() => setScope(s)}>{t(`messaging.scope.${s}`)}</button>
                    ))}
                </div>
            )}

            <div className="msg-pp-tools">
                <div className="msg-search">
                    <IconSearch size={16} />
                    <label className="inq-sr" htmlFor="msg-pp-search">{t('messaging.searchPatients')}</label>
                    <input
                        id="msg-pp-search"
                        type="search"
                        placeholder={t('messaging.searchPatients')}
                        value={search}
                        maxLength={100}
                        autoComplete="off"
                        onChange={(e) => setSearch(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Escape') setSearch(''); }}
                    />
                    {search && <button type="button" className="msg-search-clear" aria-label={t('messaging.clearSearch')} onClick={() => setSearch('')}><IconClose size={14} /></button>}
                </div>
                <div className="msg-pp-sort">
                    <span aria-hidden="true">{t('messaging.patients.sortBy')}</span>
                    <Select aria-label={t('messaging.patients.sortBy')} value={sort} onChange={(v) => setSort(v as PatientSort)}>
                        {(['recent', 'waiting', 'name'] as const).map((s) => <option key={s} value={s}>{t(`messaging.patients.sort.${s}`)}</option>)}
                    </Select>
                </div>
            </div>

            {/* Always in place, so nothing below moves; a search looks past them, so they dim. */}
            <div className={`ms-mytrips-tabs msg-tabs msg-pp-filters${searching ? ' is-dim' : ''}`} role="tablist" aria-label={t('messaging.patients.filters')}>
                {filters.map((f) => (
                    <button key={f} type="button" role="tab" aria-selected={!searching && filter === f} className={!searching && filter === f ? 'is-on' : ''}
                        onClick={() => { setFilter(f); setSearch(''); }}>
                        {t(`messaging.patients.filter.${asDoctor && f === 'needs_reply' ? 'waiting_on_you' : f}`)}<span className="msg-pp-count">{counts ? counts[f] : '\u00a0'}</span>
                    </button>
                ))}
            </div>

            {list.error && <p className="ms-book-error" role="alert">{t('messaging.loadFailed')}</p>}
            <div className={`msg-pp-table${asDoctor ? ' is-doctor' : ''}`} aria-busy={list.loading}>
                <div className="msg-pp-row is-head" aria-hidden="true">
                    <span>{t('messaging.patients.col.patient')}</span>
                    <span>{t('messaging.patients.col.reason')}</span>
                    <span>{t('messaging.patients.col.standing')}</span>
                    <span>{t('messaging.patients.col.doctors')}</span>
                    <span>{t('messaging.patients.col.last')}</span>
                </div>
                <ul>
                    {rows === null && <li className="msg-pp-message">{t('messaging.loading')}</li>}
                    {rows && rows.length === 0 && (
                        <li className="msg-pp-message">{searching ? t('messaging.noMatches', { q: query }) : t(`messaging.patients.${asDoctor || filter === 'to_check' ? 'emptyDoctor' : 'empty'}.${filter}`)}</li>
                    )}
                    {(rows ?? []).map((p) => {
                        const s = standingText(p.standing, p.patient.name, names, t, mine);
                        const doctors = doctorsText(p);
                        return (
                            <li key={p.patient.userId}>
                                <Link to={`/messages/patients/${listing}/${p.patient.userId}`} className={`msg-pp-row press${p.standing.stage === 'closed' || p.standing.stage === 'no_response' ? ' is-quiet' : ''}`}>
                                    <span className="msg-pp-name">
                                        <span className="msg-avatar" aria-hidden="true">{initials(p.patient.name)}</span>
                                        <strong>{p.patient.name}</strong>
                                    </span>
                                    <span className="msg-pp-reason">{p.reason ?? <em>{t('messaging.patients.noReason')}</em>}</span>
                                    <span className="msg-pp-standing">
                                        {p.urgent && <span className="msg-pill is-danger">{t('messaging.urgent.tag')}</span>}
                                        {/* A colleague asked you about this patient and hasn't heard back. */}
                                        {p.askedMe && (
                                            <span className="msg-pill is-warn">
                                                {p.askedMe.byDoctorId ? t('messaging.asked.pill', { doctor: names[p.askedMe.byDoctorId] ?? t('messaging.aDoctor') }) : t('messaging.asked.pillFrontDesk')}
                                            </span>
                                        )}
                                        <span className={`msg-pill${s.tone}`}>{s.text}</span>
                                        {/* For a doctor: entries of this patient's summary they haven't checked yet. */}
                                        {p.toCheck ? <span className="msg-pill is-info">{t('messaging.patients.toCheck', { count: p.toCheck })}</span> : null}
                                    </span>
                                    <span className="msg-pp-doctors">{doctors ?? <em>{t('messaging.patients.noDoctor')}</em>}</span>
                                    <time className="msg-pp-last" dateTime={p.lastContactAt}>{ago(p.lastContactAt, i18n.language)}</time>
                                </Link>
                            </li>
                        );
                    })}
                </ul>
            </div>

            {data && total > 0 && (
                <footer className="msg-pp-foot">
                    <span className="msg-pp-range">
                        {t('messaging.patients.range', { from: data.offset + 1, to: data.offset + (rows?.length ?? 0), total })}
                        {searching && ` · ${t('messaging.patients.searchAll')}`}
                    </span>
                    {pages > 1 && (
                        <nav className="msg-pager" aria-label={t('messaging.patients.pages')}>
                            <button type="button" className="msg-pager-step" disabled={page === 0} onClick={() => goTo(page - 1)} aria-label={t('messaging.patients.prev')}><IconChevronLeft size={16} /></button>
                            {pageList(page, pages).map((p, i) => p === null
                                ? <span key={`gap${i}`} className="msg-pager-gap" aria-hidden="true">…</span>
                                : (
                                    <button key={p} type="button" className={p === page ? 'is-on' : ''} aria-current={p === page ? 'page' : undefined}
                                        aria-label={t('messaging.patients.page', { n: p + 1 })} onClick={() => goTo(p)}>
                                        {p + 1}
                                    </button>
                                ))}
                            <button type="button" className="msg-pager-step" disabled={page >= pages - 1} onClick={() => goTo(page + 1)} aria-label={t('messaging.patients.next')}><IconChevronRight size={16} /></button>
                        </nav>
                    )}
                    {total > PAGE_SIZES[0] && (
                        <div className="msg-pp-size">
                            <span aria-hidden="true">{t('messaging.patients.perPage')}</span>
                            <Select aria-label={t('messaging.patients.perPage')} value={String(size)} onChange={(v) => setSize(Number(v))}>
                                {PAGE_SIZES.map((n) => <option key={n} value={String(n)}>{n}</option>)}
                            </Select>
                        </div>
                    )}
                </footer>
            )}
        </main>
    );
}

/** Page numbers to show (0-based): the first, the last, and the ones around this page; null is a gap. */
function pageList(page: number, pages: number): (number | null)[] {
    const keep = [...new Set([0, pages - 1, page - 1, page, page + 1])].filter((p) => p >= 0 && p < pages).sort((a, b) => a - b);
    const out: (number | null)[] = [];
    keep.forEach((p, i) => {
        if (i > 0 && p - keep[i - 1]! > 1) out.push(p - keep[i - 1]! === 2 ? p - 1 : null);
        out.push(p);
    });
    return out;
}
