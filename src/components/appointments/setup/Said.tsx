import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

/** What just happened, and how to take it back. */
export interface Saying { text: string; bad?: boolean; undo?: () => void }

/** The line at the bottom after a change. It goes by itself, but not while the pointer or the keyboard is on it. */
export function Said({ said, onDone }: { said: Saying | null; onDone: () => void }) {
    const { t } = useTranslation();
    const held = useRef(false);
    useEffect(() => {
        if (!said) return;
        held.current = false;
        let left = 12;
        const timer = setInterval(() => { if (!held.current && (left -= 1) <= 0) onDone(); }, 1_000);
        return () => clearInterval(timer);
    }, [said, onDone]);
    const hold = (on: boolean) => () => { held.current = on; };
    return (
        // Always there, so a screen reader hears what is put in it.
        <div role="status" className={`su-said${said ? '' : ' is-none'}${said?.bad ? ' is-bad' : ''}`} onPointerEnter={hold(true)} onPointerLeave={hold(false)} onFocus={hold(true)} onBlur={hold(false)}>
            {said && <span>{said.text}</span>}
            {said?.undo && <button type="button" onClick={() => { const { undo } = said; onDone(); undo!(); }}>{t('appointments.setup.undo')}</button>}
        </div>
    );
}
