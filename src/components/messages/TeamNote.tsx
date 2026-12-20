import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { messagingApi, newClientId, noteAdded, type Me, type Thread } from '../../lib/messaging';
import { IconLock } from '../icons/Icons';
import { noteBoxId } from './cite';

/**
 * A note for colleagues about this patient, written in the patient panel, away from the reply
 * to the patient (M21), so a note can't go to the patient by mistake. It shows in the
 * conversation, marked as a note; the patient never sees it (the database hides it from them).
 * A colleague named under "Notify" is alerted and has it in their Needs reply until marked done.
 */
export function TeamNote({ me, thread, names, onChanged }: {
    me: Me;
    thread: Thread;
    names: Record<string, string>;
    onChanged: () => void;
}) {
    const { t } = useTranslation();
    const [draft, setDraft] = useState('');
    const [asking, setAsking] = useState<string[]>([]);
    const [state, setState] = useState<'idle' | 'sending' | 'added' | 'failed'>('idle');
    // One id per note, kept while it is retried, so a retried send is stored once.
    const clientId = useRef(newClientId());

    if (thread.me.role === 'patient' || !thread.me.canReply) return null;

    const isTeam = me.listings.includes(thread.listingId);
    const mine = new Set([...(isTeam ? [thread.listingId] : []), ...(thread.me.doctorId ? [thread.me.doctorId] : [])]);
    const askable = [thread.listingId, ...thread.careTeam.filter((m) => !m.removedAt).map((m) => m.doctorId)].filter((id) => !mine.has(id));
    const askName = (id: string) => (id === thread.listingId ? t('messaging.frontDesk') : names[id] ?? t('messaging.aDoctor'));
    const asked = asking.filter((id) => askable.includes(id));
    const patient = thread.patient.name;

    async function submit(e: FormEvent) {
        e.preventDefault();
        const body = draft.trim();
        if (!body || state === 'sending') return;
        setState('sending');
        try {
            await messagingApi('POST', `/threads/${thread.id}/messages`, { body, clientId: clientId.current, teamOnly: true, mentions: asked });
            clientId.current = newClientId();
            setDraft('');
            setAsking([]);
            setState('added');
            noteAdded();
            onChanged();
        } catch {
            // What was written stays in the box, to try again.
            setState('failed');
        }
    }

    return (
        <section className="msg-panel-block msg-team-note" aria-labelledby={`${noteBoxId(thread.id)}-head`}>
            <h2 id={`${noteBoxId(thread.id)}-head`} className="msg-panel-head"><IconLock size={12} /> {t('messaging.note.panelHead')}</h2>
            <form className="msg-compose is-note msg-note-form" onSubmit={(e) => void submit(e)}>
                {askable.length > 0 && (
                    <div className="msg-ask" role="group" aria-label={t('messaging.ask.label')}>
                        <span className="msg-ask-label">{t('messaging.ask.label')}</span>
                        {askable.map((id) => {
                            const on = asked.includes(id);
                            return (
                                <button key={id} type="button" aria-pressed={on} className={`msg-ask-chip${on ? ' is-on' : ''}`}
                                    onClick={() => setAsking((a) => (on ? a.filter((x) => x !== id) : [...a, id]))}>
                                    @{askName(id)}
                                </button>
                            );
                        })}
                    </div>
                )}
                <label className="inq-sr" htmlFor={noteBoxId(thread.id)}>{t('messaging.note.placeholder', { patient })}</label>
                <textarea
                    id={noteBoxId(thread.id)}
                    className="inq-textarea"
                    rows={3}
                    maxLength={4000}
                    placeholder={t('messaging.note.placeholder', { patient })}
                    value={draft}
                    onChange={(e) => { setDraft(e.target.value); if (state !== 'sending') setState('idle'); }}
                />
                <div className="msg-note-actions">
                    <button type="submit" className="msg-note-send" disabled={!draft.trim() || state === 'sending'}>
                        <IconLock size={12} /> {t('messaging.note.send')}
                    </button>
                </div>
                <p className="inq-privacy msg-compose-note" role="status">
                    {state === 'added' ? t('messaging.note.added')
                        : state === 'failed' ? t('messaging.note.failed')
                            : t('messaging.note.composeNote', { patient })}
                    {state !== 'added' && asked.length > 0 && ` ${t('messaging.ask.alerted', { names: asked.map(askName).join(', ') })}`}
                </p>
            </form>
        </section>
    );
}
