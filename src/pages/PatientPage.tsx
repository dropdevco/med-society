import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    MESSAGING_DEMO, initials, isUuid, messagingApi, myDoctorIds, useMediaQuery, openDemoPicker, useListingNames, useMessagingGet, useMessagingMe,
    type Activity, type CloseReason, type PatientOverview, type Summary,
} from '../lib/messaging';
import { useSession } from '../hooks/useSession';
import { ClinicTabs } from '../components/messages/ClinicTabs';
import { CareTeam } from '../components/messages/CareTeam';
import { Menu, type MenuItem } from '../components/messages/Menu';
import { confirmDialog } from '../components/form/confirm';
import { SummaryBlock } from '../components/messages/SummaryBlock';
import { TeamNote } from '../components/messages/TeamNote';
import { standingText } from '../components/messages/threadTitle';
import { changeStatus, statusItems } from '../components/messages/status';
import { IconCheck, IconChevronLeft } from '../components/icons/Icons';
import '../components/messages/messages.css';

type Tab = 'team' | 'summary' | 'activity';
const NARROW = '(max-width: 900px)';


/**
 * /messages/patients/:listingId/:patientId: one patient at one clinic, for the clinic team
 * and for the doctors on the patient's care team. The patient panel grown into a page: where
 * things stand, the care team (add a doctor, take off, step off), the full summary, and the
 * activity: who did what and when, never what was said.
 */
export function PatientPage() {
    const { t, i18n } = useTranslation();
    const { listingId = '', patientId = '' } = useParams();
    const { me, loading } = useMessagingMe();
    const { loading: sessionLoading } = useSession();
    const [version, setVersion] = useState(0);
    const [tab, setTab] = useState<Tab>('team');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // On a phone-sized screen the page's sections become tabs.
    const narrow = useMediaQuery(NARROW);

    const valid = isUuid(listingId) && isUuid(patientId);
    const overview = useMessagingGet<PatientOverview>(me && valid ? `/listings/${listingId}/patients/${patientId}?v=${version}&u=${me.userId}` : null);
    // The reason and allergies at the top on a phone come from the summary block below (it reads the summary anyway).
    // The copy belongs to who is looking and to this patient: another person or patient never sees it.
    const summaryKey = me ? `${me.userId}:${listingId}:${patientId}` : '';
    const [kept, setKept] = useState<{ key: string; summary: Summary } | null>(null);
    const onSummary = useCallback((s: Summary) => setKept({ key: summaryKey, summary: s }), [summaryKey]);
    const summary = kept?.key === summaryKey ? kept.summary : null;
    const o = overview.data;
    const names = useListingNames([listingId, ...(o?.thread.careTeam ?? []).map((m) => m.doctorId), o?.firstContact.aboutDoctorId ?? ''].filter(Boolean));
    const changed = useCallback(() => setVersion((v) => v + 1), []);

    const name = o?.patient.name ?? '';
    // The tab's title stays general: a patient's name there would sit in the browser's history.
    const title = t('messaging.patients.onePatient');
    useEffect(() => {
        const prev = document.title;
        document.title = `${title} | MedSociety`;
        return () => { document.title = prev; };
    }, [title]);

    if (loading || (!MESSAGING_DEMO && sessionLoading)) {
        return <main id="main-content" className="msg-pp"><p className="msg-empty">{t('messaging.loading')}</p></main>;
    }
    if (!me) {
        return (
            <main id="main-content" className="ms-book">
                <h1>{t('messaging.patients.title')}</h1>
                <p className="ms-book-sub">{t('messaging.signInFirst')}</p>
                {MESSAGING_DEMO && <button type="button" className="ms-mytrips-primary" onClick={openDemoPicker}>{t('messaging.demo.signInAs')}</button>}
            </main>
        );
    }
    const isTeam = me.listings.includes(listingId);
    const mine = myDoctorIds(me, listingId);
    const allowed = isTeam || mine.length > 0;
    if (!allowed || !valid || overview.error?.status === 404) {
        return (
            <main id="main-content" className="ms-book">
                <h1>{t('messaging.patients.title')}</h1>
                <p className="ms-book-sub">{allowed ? t('messaging.patients.notFound') : t('messaging.patients.teamOnly')}</p>
                <Link className="ms-mytrips-primary msg-signin" to={allowed ? '/messages/patients' : '/messages'}>{allowed ? t('messaging.patients.all') : t('messaging.patients.toMessages')}</Link>
            </main>
        );
    }

    // The one conversation with this patient here.
    const own = o?.thread ?? null;
    const doctorName = (id: string | null) => (id ? names[id] ?? t('messaging.aDoctor') : t('messaging.frontDesk'));
    const day = (iso: string) => new Date(iso).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short' });
    const standing = o ? standingText(o.standing, name, names, t, mine) : null;
    const onCareTeam = Boolean(own && own.me.role === 'doctor' && own.me.onCareTeam && own.me.doctorId && own.me.doctorId !== listingId);
    // The clinic team and every doctor at the clinic can bring a doctor onto the patient (ADR 0022).
    const canConnect = Boolean(own && (isTeam || own.me.role === 'doctor'));

    async function act(path: string, body?: unknown) {
        setBusy(true);
        setError(null);
        try {
            await messagingApi('POST', path, body);
            changed();
        } catch {
            setError(t('messaging.actionFailed'));
        } finally { setBusy(false); }
    }
    /** Close the conversation with a reason (asked first), or reopen it. */
    async function setStatus(to: 'open' | CloseReason) {
        if (!own || busy) return;
        setBusy(true);
        setError(null);
        try {
            if (await changeStatus(own.id, name, to, t)) changed();
        } catch {
            setError(t('messaging.actionFailed'));
        } finally { setBusy(false); }
    }
    /** A doctor steps off this patient: it leaves their My patients; as a doctor at the clinic they still read and answer. */
    async function stepOff() {
        if (!own?.me.doctorId) return;
        if (await confirmDialog(t('messaging.confirmStepOff', { patient: name }), { confirm: t('messaging.stepOff'), danger: true })) {
            await act(`/threads/${own.id}/care-team/remove`, { doctorId: own.me.doctorId });
        }
    }

    function connectDoctor() {
        setTab('team');
        // After the tab shows, bring the doctor picker into view and focus it.
        window.setTimeout(() => {
            const el = document.getElementById('msg-connect');
            el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
            el?.focus();
        }, 0);
    }

    const menu: MenuItem[] = [
        ...(own && own.me.canReply ? statusItems(own, t, (to) => void setStatus(to)) : []),
        ...(onCareTeam ? [{ label: t('messaging.stepOff'), onSelect: () => void stepOff(), danger: true }] : []),
    ];

    const reason = summary?.sections.reason?.[0];
    const allergies = summary?.sections.allergy ?? [];

    return (
        <main id="main-content" className="msg-pp msg-pd" data-tab={tab}>
            <div className="msg-pp-bar">
                <ClinicTabs />
                <Link to="/messages/patients" className="msg-pd-back"><IconChevronLeft size={16} /> {t('messaging.patients.all')}</Link>
            </div>

            <section className="msg-pd-head">
                <span className="msg-avatar msg-pd-avatar" aria-hidden="true">{initials(name || '?')}</span>
                <div className="msg-pd-who">
                    <h1>{name || t('messaging.loading')}</h1>
                    {o?.firstContact && (
                        <span>
                            {o.firstContact.aboutDoctorId
                                ? t('messaging.patients.firstWroteFrom', { date: day(o.firstContact.at), doctor: doctorName(o.firstContact.aboutDoctorId) })
                                : t('messaging.patients.firstWrote', { date: day(o.firstContact.at) })}
                            {` · ${names[listingId] ?? t('messaging.aClinic')}`}
                        </span>
                    )}
                </div>
                {standing && <span className={`msg-pill msg-pd-standing${standing.tone}`}>{standing.text}</span>}
                <div className="msg-pd-actions">
                    {own && own.me.canRead && (
                        <Link to={`/messages/${own.id}`} className="ms-mytrips-primary msg-pd-message">{t('messaging.patients.message', { name: name.split(' ')[0] })}</Link>
                    )}
                    {narrow && canConnect && <button type="button" className="ms-mytrips-ghost" onClick={connectDoctor}>{isTeam ? t('messaging.connectDoctor') : t('messaging.bringColleague')}</button>}
                    <Menu label={t('messaging.moreActions')} items={menu} />
                </div>
                {error && <p className="ms-book-error" role="alert">{error}</p>}
            </section>

            {narrow && (
                <>
                    <div className="msg-pd-tabs" role="tablist" aria-label={t('messaging.patients.sections')}>
                        {(['team', 'summary', 'activity'] as const).map((k) => (
                            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={() => setTab(k)}>
                                {t(`messaging.patients.tab.${k}`)}
                            </button>
                        ))}
                    </div>
                    {tab === 'team' && (reason || allergies.length > 0) && (
                        <div className="msg-pd-glance">
                            <span className="msg-sum-label">{t('messaging.patients.atAGlance')}</span>
                            {reason?.body && <span>{reason.body}</span>}
                            {allergies.map((a) => (
                                <span key={a.id} className="msg-pd-allergy">
                                    {a.kind === 'none_reported' ? t('messaging.patients.noAllergies') : t('messaging.patients.allergicTo', { what: a.body })}
                                    {a.checks.count > 0 && <span className="msg-checked"><IconCheck size={12} /> {t('messaging.patients.checked')}</span>}
                                </span>
                            ))}
                        </div>
                    )}
                </>
            )}

            <div className="msg-pd-grid">
                <section className="msg-pd-card msg-pd-summary" aria-label={t('messaging.summary')}>
                    {/* Keyed by who is looking and which patient, so switching either reads that view of the summary. */}
                    <SummaryBlock key={summaryKey} listing={listingId} patient={patientId} version={version} threadId={own?.id} onSummary={onSummary} />
                </section>

                <div className="msg-pd-side">
                    <section className="msg-pd-card msg-pd-team" aria-labelledby="msg-pd-team">
                        <h2 id="msg-pd-team" className="msg-panel-head">{t('messaging.patients.careTeam')}</h2>
                        <CareTeam me={me} thread={own} patientName={name} names={names} onChanged={changed} />
                    </section>

                    {own && own.me.canReply && own.me.role !== 'patient' && (
                        <div className="msg-pd-card">
                            <TeamNote me={me} thread={own} names={names} onChanged={changed} />
                        </div>
                    )}

                    <section className="msg-pd-card msg-pd-activity" aria-labelledby="msg-pd-activity">
                        <h2 id="msg-pd-activity" className="msg-panel-head">{t('messaging.patients.activity')}</h2>
                        {o && <ActivityList overview={o} names={names} mine={mine} />}
                        <p className="msg-note">{t('messaging.patients.activityNote')}</p>
                    </section>
                </div>
            </div>
        </main>
    );
}

/** Who did what and when, newest first. The first message joins it from `firstContact`. */
function ActivityList({ overview, names, mine }: { overview: PatientOverview; names: Record<string, string>; mine: string[] }) {
    const { t, i18n } = useTranslation();
    const patient = overview.patient.name;
    const first = overview.firstContact;
    const firstSecond = first.at.slice(0, 19);
    // The patient's latest message is the first one when they wrote only once.
    const items: (Activity | { kind: 'first'; at: string; doctorId: string | null })[] = [
        ...overview.activity.filter((a) => !(a.kind === 'patient_wrote' && a.at.slice(0, 19) === firstSecond)),
        { kind: 'first' as const, at: first.at, doctorId: first.aboutDoctorId },
    ].sort((a, b) => b.at.localeCompare(a.at));

    const doctor = (id: string | null) => (id ? names[id] ?? t('messaging.aDoctor') : null);
    const isMine = (a: { doctorId: string | null }) => Boolean(a.doctorId && mine.includes(a.doctorId));
    const thread = (a: { doctorId: string | null }) => doctor(a.doctorId) ?? t('messaging.activity.theFrontDesk');
    const when = (iso: string) => {
        const d = new Date(iso);
        const time = d.toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' });
        return d.toDateString() === new Date().toDateString()
            ? t('messaging.patients.todayAt', { time })
            : `${d.toLocaleDateString(i18n.language, { day: 'numeric', month: 'short' })} ${time}`;
    };
    const text = (a: (typeof items)[number]) => {
        switch (a.kind) {
            case 'first': return a.doctorId ? t('messaging.activity.firstFrom', { patient, doctor: doctor(a.doctorId) }) : t('messaging.activity.first', { patient });
            case 'patient_wrote': return t('messaging.activity.patientWroteLast', { patient });
            case 'clinic_wrote': return t('messaging.activity.clinicWrote', { patient });
            case 'summary_added': {
                const sections = (a.sections ?? []).map((s) => t(`messaging.section.${s}`).toLocaleLowerCase(i18n.language)).join(', ');
                const who = a.byMe ? t('messaging.activity.you') : t(`messaging.activity.role.${a.authorRole ?? 'front_desk'}`);
                return t('messaging.activity.saved', { who, sections });
            }
            default:
                // Things done to this doctor, by someone else or by themselves, read as "you".
                if (isMine(a) && (a.kind === 'connected' || a.kind === 'disconnected' || a.kind === 'reconnected')) {
                    return t(`messaging.activity.${a.kind}${a.byMe ? 'Self' : 'You'}`, { patient });
                }
                // Closed (with its reason), reopened, a message flagged or cleared: the clinic's own filing.
                if (a.kind === 'closed') return t(`messaging.activity.closed_${a.reason ?? 'finished'}${a.byMe ? 'ByYou' : ''}`, { patient });
                if (a.kind === 'reopened' || a.kind === 'flagged' || a.kind === 'unflagged') return t(`messaging.activity.${a.kind}${a.byMe ? 'ByYou' : ''}`, { patient });
                // An ask marked done: whose it was (the front desk, or a doctor).
                if (a.kind === 'ask_done') return t(`messaging.activity.ask_done${a.byMe ? 'ByYou' : ''}`, { who: a.doctorId === overview.listingId ? t('messaging.activity.theFrontDesk') : doctor(a.doctorId) ?? t('messaging.activity.theFrontDesk'), patient });
                // The doctor stepped off themself: not "was taken off", which is what the clinic team does.
                if (a.kind === 'disconnected' && a.byDoctor && !a.byMe) return t('messaging.activity.disconnectedByDoctor', { doctor: thread(a) });
                return t(`messaging.activity.${a.kind}${a.byMe ? 'ByYou' : ''}`, { thread: patient, doctor: thread(a) });
        }
    };

    if (items.length === 0) return <p className="msg-note">{t('messaging.patients.noActivity')}</p>;
    return (
        <ol className="msg-card msg-pd-log">
            {items.map((a, i) => (
                <li key={`${a.kind}:${a.at}:${i}`}>
                    <time dateTime={a.at}>{when(a.at)}</time>
                    <span>{text(a)}</span>
                </li>
            ))}
        </ol>
    );
}
