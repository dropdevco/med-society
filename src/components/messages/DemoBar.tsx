import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DEMO_OPEN_EVENT, useDemoPeople, useDemoToken } from '../../lib/messaging';
import { IconCheck, IconChevronDown } from '../icons/Icons';
import './messages.css';

/**
 * LOCAL DEMO ONLY (VITE_MESSAGING_DEMO=on): "Sign in as" one of the invented
 * people of messaging/db/seed.sql, so one browser can show the patient, the
 * front desk and the doctor in turn. Never rendered unless the demo switch is on.
 */
export function DemoBar() {
    const { t } = useTranslation();
    const data = useDemoPeople();
    const [token, setToken] = useDemoToken();
    const [open, setOpen] = useState(false);
    const panel = useRef<HTMLDivElement>(null);
    const current = data?.people.find((p) => p.token === token);

    useEffect(() => {
        const show = () => setOpen(true);
        window.addEventListener(DEMO_OPEN_EVENT, show);
        return () => window.removeEventListener(DEMO_OPEN_EVENT, show);
    }, []);
    useEffect(() => {
        if (!open) return;
        const close = (e: MouseEvent | KeyboardEvent) => {
            if (e instanceof KeyboardEvent ? e.key === 'Escape' : !panel.current?.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener('mousedown', close);
        document.addEventListener('keydown', close);
        return () => {
            document.removeEventListener('mousedown', close);
            document.removeEventListener('keydown', close);
        };
    }, [open]);

    return (
        <div className="msg-demo" ref={panel}>
            {open && (
                <div className="msg-demo-list" role="dialog" aria-label={t('messaging.demo.signInAs')}>
                    <p className="msg-demo-note">{t('messaging.demo.note')}</p>
                    {!data && <p className="msg-demo-note is-error">{t('messaging.demo.apiDown')}</p>}
                    {data?.people.map((p) => (
                        <button
                            key={p.token}
                            type="button"
                            className="msg-demo-person press"
                            aria-pressed={p.token === token}
                            onClick={() => { setToken(p.token); setOpen(false); }}
                        >
                            <span>
                                <strong>{p.name}</strong>
                                <small>{p.role}</small>
                            </span>
                            {p.token === token && <IconCheck size={16} />}
                        </button>
                    ))}
                    {token && (
                        <button type="button" className="msg-demo-person is-out press" onClick={() => { setToken(null); setOpen(false); }}>
                            <span><strong>{t('messaging.demo.signOut')}</strong></span>
                        </button>
                    )}
                </div>
            )}
            <button type="button" className="msg-demo-pill press" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
                <span className="msg-demo-tag">{t('messaging.demo.tag')}</span>
                <span className="msg-demo-who">{current ? current.name : t('messaging.demo.signInAs')}</span>
                <IconChevronDown size={14} />
            </button>
        </div>
    );
}
