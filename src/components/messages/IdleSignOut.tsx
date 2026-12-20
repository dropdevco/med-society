import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MESSAGING_DEMO, openDemoPicker, setDemoToken, useMessagingMe } from '../../lib/messaging';
import { supabase } from '../../lib/supabase';
import { IDLE_KEY, IDLE_LIMIT_MS, idleState } from '../../lib/idle';
import { clearAllDrafts } from '../../lib/inquiryDraft';

const ACTIVITY = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;
/** The time of the last activity is written at most this often: moving the mouse fires constantly. */
const WRITE_EVERY_MS = 2000;

/**
 * Signs a clinic's team or doctor out after 75 minutes without activity (src/lib/idle.ts),
 * on every page of the site, so a screen left open on a shared computer doesn't stay
 * signed in to patients' conversations. A minute before, it asks whether they are still
 * there; any activity keeps them in. Activity in one tab counts for all of them, and a
 * browser reopened after the limit is signed out before it shows anything.
 *
 * Only this browser is signed out (not the person's phone). In the local demo, "signing
 * out" is un-picking the invented person. Patients are left alone.
 */
export function IdleSignOut() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const { me, loading, error } = useMessagingMe();
    const clinicSide = Boolean(me && (me.listings.length > 0 || me.doctorAt.length > 0));
    // Someone known to be on the clinic side stays counted while the API can't say who they are
    // (down a moment): a failed check must not keep a shared screen signed in.
    const [known, setKnown] = useState(false);
    if (clinicSide && !known) setKnown(true);
    else if (!clinicSide && known && !loading && !error) setKnown(false);
    const applies = clinicSide || (Boolean(error) && known);
    const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
    const [signedOut, setSignedOut] = useState(false);
    // With storage blocked (private mode), the time is kept for this tab only.
    const memory = useRef(0);

    useEffect(() => {
        const read = () => {
            try { return Number(localStorage.getItem(IDLE_KEY)) || 0; } catch { return memory.current; }
        };
        const write = (at: number | null) => {
            memory.current = at ?? 0;
            try {
                if (at === null) localStorage.removeItem(IDLE_KEY);
                else localStorage.setItem(IDLE_KEY, String(at));
            } catch { /* kept in memory */ }
        };

        if (!applies) {
            // Signed out, or a patient: nothing is counted, and the next clinic sign-in starts afresh.
            // Not when the API merely couldn't say who this is: another tab may be counting.
            if (!loading && !error) write(null);
            return;
        }

        let live = true;
        // No time on record: this is a new sign-in, and the count starts now. A time on record
        // from before (the browser was closed, the computer slept) is judged as it stands.
        if (!read()) write(Date.now());

        const out = async () => {
            if (!live) return;
            live = false;
            write(null);
            clearAllDrafts();
            setSecondsLeft(null);
            setSignedOut(true);
            if (MESSAGING_DEMO) setDemoToken(null);
            // Only this browser: the same person on another device is not signed out.
            else await supabase?.auth.signOut({ scope: 'local' }).catch(() => undefined);
        };
        const check = () => {
            if (!live) return;
            const state = idleState(Date.now(), read());
            if (state.phase === 'out') void out();
            else setSecondsLeft(state.phase === 'warn' ? state.secondsLeft : null);
        };
        let lastWrite = 0;
        const active = () => {
            const now = Date.now();
            if (now - lastWrite < WRITE_EVERY_MS) return;
            // Coming back to a screen that should already have been signed out is not activity.
            if (idleState(now, read()).phase === 'out') return check();
            lastWrite = now;
            write(now);
            setSecondsLeft(null);
        };

        check();
        const timer = window.setInterval(check, 1000);
        for (const name of ACTIVITY) window.addEventListener(name, active, { capture: true, passive: true });
        document.addEventListener('visibilitychange', check);
        return () => {
            live = false;
            window.clearInterval(timer);
            for (const name of ACTIVITY) window.removeEventListener(name, active, { capture: true });
            document.removeEventListener('visibilitychange', check);
        };
    }, [applies, loading, error]);

    if (signedOut) {
        const again = () => {
            setSignedOut(false);
            if (MESSAGING_DEMO) openDemoPicker();
            // Back to the inbox, not this page: its address names a conversation or a patient.
            else navigate(`/login?next=${encodeURIComponent('/messages')}`);
        };
        return (
            <ModalNote
                text={t('messaging.idle.out', { minutes: IDLE_LIMIT_MS / 60_000 })}
                button={t('messaging.idle.signIn')}
                onButton={again}
                onClose={() => setSignedOut(false)}
            />
        );
    }
    if (applies && secondsLeft !== null) {
        // Pressing the button is activity like any other: the activity listener does the rest.
        return <ModalNote text={t('messaging.idle.warn', { count: secondsLeft })} button={t('messaging.idle.stay')} onButton={() => undefined} onClose={() => undefined} />;
    }
    return null;
}

/** A short notice over the page with one button, in the look of our confirm dialog. */
function ModalNote({ text, button, onButton, onClose }: { text: string; button: string; onButton: () => void; onClose: () => void }) {
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const dialog = ref.current;
        if (dialog && !dialog.open) dialog.showModal();
    }, []);
    return (
        <dialog ref={ref} className="ms-confirm" role="alertdialog" aria-label={text} onClose={onClose}>
            <p>{text}</p>
            <div>
                <button type="button" className="ms-confirm-yes" onClick={onButton}>{button}</button>
            </div>
        </dialog>
    );
}
