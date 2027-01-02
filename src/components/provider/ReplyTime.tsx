import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { supabase } from '../../lib/supabase';
import { replyLang, showsReplyTime } from '../../utils/replyTime';
import { ReplyTimeNote } from './ReplyTimeNote';

/** One answer per listing per page load; the records behind it change slowly. */
const cache = new Map<string, boolean>();
/** The database doesn't have the function (0075 not applied): the same answer for every listing, so asked once. */
let missing = false;

/**
 * "Usually replies within a day", only when provider_replies_within_day
 * (migration 0075) says so. Shows nothing while loading, on error, or when
 * the records do not support it. Runs in the browser after the page loads,
 * so server-rendered pages and crawlers never carry the claim.
 */
export function ReplyTime({ providerId }: { providerId: string }) {
    const { i18n } = useTranslation();
    const [state, setState] = useState<{ id: string; show: boolean } | null>(null);

    useEffect(() => {
        if (!supabase || missing || cache.has(providerId)) return;
        let live = true;
        void supabase.rpc('provider_replies_within_day', { p_id: providerId }).then(({ data, error }) => {
            const show = showsReplyTime(data, error);
            if (!error) cache.set(providerId, show);
            else if (error.code === 'PGRST202') missing = true;
            if (live) setState({ id: providerId, show });
        });
        return () => { live = false; };
    }, [providerId]);

    const show = cache.get(providerId) ?? (state?.id === providerId && state.show);
    return <ReplyTimeNote show={show} lang={replyLang(i18n.language)} />;
}
