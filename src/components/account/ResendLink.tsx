import { useEffect, useState } from 'react';
import { resendConfirmation } from '../../lib/auth';
import { authProblem, RESEND_WAIT_SECONDS } from '../../lib/authRules';

export interface ResendLabels {
    again: string;
    waiting: (seconds: number) => string;
    sent: string;
    rateLimited: string;
    failed: string;
}

/**
 * "Send the link again", for a sign-up that was never confirmed. Supabase
 * answers the same whether or not the address is waiting, and so do the words.
 */
export function ResendLink({ email, redirectTo, labels, justSent = false }: {
    email: string;
    redirectTo: string;
    labels: ResendLabels;
    /** An e-mail left moments ago, so start with the wait. */
    justSent?: boolean;
}) {
    const [wait, setWait] = useState(justSent ? RESEND_WAIT_SECONDS : 0);
    const [busy, setBusy] = useState(false);
    const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);

    useEffect(() => {
        if (wait <= 0) return;
        const timer = setTimeout(() => setWait(wait - 1), 1000);
        return () => clearTimeout(timer);
    }, [wait]);

    const address = email.trim();
    const send = async () => {
        setBusy(true);
        setSaid(null);
        const r = await resendConfirmation(address, redirectTo);
        setBusy(false);
        if (!r.error) { setSaid({ ok: true, text: labels.sent }); setWait(RESEND_WAIT_SECONDS); return; }
        const limited = authProblem(r.error) === 'rate_limited';
        setSaid({ ok: false, text: limited ? labels.rateLimited : labels.failed });
        if (limited) setWait(RESEND_WAIT_SECONDS);
    };

    return (
        <div style={{ display: 'grid', gap: '0.4rem', justifyItems: 'center', textAlign: 'center' }}>
            <button
                type="button"
                disabled={busy || wait > 0 || !/^\S+@\S+\.\S+$/.test(address)}
                onClick={() => void send()}
                style={{ background: 'none', color: 'var(--accent)', fontWeight: 700, textDecoration: 'underline', fontSize: '0.88rem', opacity: busy || wait > 0 ? 0.6 : 1 }}
            >
                {wait > 0 ? labels.waiting(wait) : labels.again}
            </button>
            {said && <p role={said.ok ? 'status' : 'alert'} style={{ fontSize: '0.83rem', lineHeight: 1.5, color: said.ok ? 'var(--gray-500)' : 'var(--red)' }}>{said.text}</p>}
        </div>
    );
}
