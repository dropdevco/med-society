/**
 * /oauth/consent?authorization_id=…: where Supabase Auth's OAuth 2.1 server
 * sends a traveller when an AI assistant (Claude, ChatGPT…) asks to use their
 * trips through /mcp/account (docs/roadmap/ai-trip-planner.md). Set this path
 * as the "authorization path" when the OAuth server is switched on in Supabase.
 * NOT SAFE TO TURN ON YET (VITE_TRIP_AI_ACCOUNT). The assistant gets a token
 * with the traveller's full access, not only trips, so this page's "cannot see"
 * line is not enforced. See "Account connections" in the roadmap doc.
 */
import { useEffect, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { supabase } from '../lib/supabase';
import { useSession } from '../hooks/useSession';

interface Details { authorization_id: string; client: { name: string; uri: string }; user: { email: string } }

export function OAuthConsentPage() {
    const { t } = useTranslation();
    const { user, loading } = useSession();
    const [params] = useSearchParams();
    const id = params.get('authorization_id') ?? '';
    const [details, setDetails] = useState<Details | null | 'bad'>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (!user || !supabase || !id) return;
        let live = true;
        void supabase.auth.oauth.getAuthorizationDetails(id).then(({ data, error }) => {
            if (!live) return;
            if (error || !data) { setDetails('bad'); return; }
            // Already allowed before: straight back to the assistant.
            if ('redirect_url' in data) { window.location.assign(data.redirect_url); return; }
            setDetails(data as unknown as Details);
        }, () => { if (live) setDetails('bad'); });
        return () => { live = false; };
    }, [user, id]);

    if (!loading && !user) return <Navigate to={`/login?next=${encodeURIComponent(`/oauth/consent?authorization_id=${id}`)}`} replace />;

    const decide = async (allow: boolean) => {
        if (!supabase || !details || details === 'bad') return;
        setBusy(true);
        const r = allow ? await supabase.auth.oauth.approveAuthorization(details.authorization_id) : await supabase.auth.oauth.denyAuthorization(details.authorization_id);
        if (r.error) { setDetails('bad'); setBusy(false); }
        // On success the browser is sent back to the assistant.
    };

    return (
        <main id="main-content" className="ms-book ms-mytrips">
            <section className="ms-planner ms-oauth" aria-live="polite">
                <h1>{t('planner.oauthTitle')}</h1>
                {!id || details === 'bad' ? <p className="ms-book-error" role="alert">{t('planner.oauthBad')}</p>
                    : !details ? <p className="ms-mytrips-note" role="status">{t('planner.oauthLoading')}</p>
                        : (
                            <>
                                <p className="ms-planner-summary">{t('planner.oauthText', { client: details.client.name || details.client.uri })}</p>
                                <ul>
                                    <li>{t('planner.oauthCan')}</li>
                                    <li>{t('planner.oauthCannot')}</li>
                                </ul>
                                <p className="ms-planner-fine">{t('planner.oauthAs', { email: details.user.email })}</p>
                                <div className="ms-mytrips-actions">
                                    <button type="button" className="ms-mytrips-ghost is-start" disabled={busy} onClick={() => void decide(false)}>{t('planner.oauthDeny')}</button>
                                    <button type="button" className="ms-mytrips-primary" disabled={busy} onClick={() => void decide(true)}>{t('planner.oauthAllow')}</button>
                                </div>
                            </>
                        )}
            </section>
        </main>
    );
}
