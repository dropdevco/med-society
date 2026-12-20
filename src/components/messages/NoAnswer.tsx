import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MESSAGING_DEMO, type Thread } from '../../lib/messaging';
import { supabase } from '../../lib/supabase';
import { demoProvider } from '../../data/messagingDemo';
import { REGIONS, isRegionId, regionOf, type RegionId } from '../../utils/region';
import { DEFAULT_TIME_ZONE, REGION_TIME_ZONE, waitedTooLong } from '../../lib/workingHours';

/** Where a listing is and what it does: enough to keep its clock and to find others like it. */
interface Place { region: RegionId | null; specialty: string | null }
const NOWHERE: Place = { region: null, specialty: null };

/** A listing's region and first specialty: public listing columns, or the demo's invented listings. */
function useListingPlace(id: string): Place | null {
    const [found, setFound] = useState<{ id: string; place: Place } | null>(null);
    const demo = MESSAGING_DEMO ? demoProvider(id) : undefined;
    useEffect(() => {
        if (MESSAGING_DEMO || !supabase) return;
        let live = true;
        void supabase.from('providers').select('id,region,specialty,lng').eq('id', id).maybeSingle().then(({ data }) => {
            if (!live) return;
            const row = data as { region?: unknown; specialty?: unknown; lng?: number | null } | null;
            const first = Array.isArray(row?.specialty) ? row.specialty[0] : null;
            setFound({
                id,
                place: row
                    ? { region: isRegionId(row.region) ? row.region : regionOf(row.lng), specialty: typeof first === 'string' ? first : null }
                    : NOWHERE,
            });
        });
        return () => { live = false; };
    }, [id]);
    if (MESSAGING_DEMO) return { region: demo?.region ?? null, specialty: demo?.specialty[0] ?? null };
    if (!supabase) return NOWHERE;
    return found?.id === id ? found.place : null;
}

/**
 * For the patient only: after 8 working hours without an answer (8am to 5pm, Monday to
 * Friday, on the clinic's clock), a quiet note that their message is still waiting, with a
 * way to other doctors of the same kind in the same city. Nothing is sent to anyone and
 * the clinic isn't told; the conversation stays open and the note goes when they answer.
 */
export function NoAnswerNote({ thread, who }: { thread: Thread; who: string }) {
    const { t } = useTranslation();
    const place = useListingPlace(thread.listingId);
    // The clock is read outside rendering, and again every minute, so the note appears on time.
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 60_000);
        return () => window.clearInterval(timer);
    }, []);

    if (thread.me.role !== 'patient' || !thread.needsReply || !thread.waitingSince || !place) return null;
    const zone = (place.region && REGION_TIME_ZONE[place.region]) || DEFAULT_TIME_ZONE;
    if (!waitedTooLong(thread.waitingSince, now, zone)) return null;

    const search = new URLSearchParams();
    if (place.region) search.set('region', place.region);
    if (place.specialty) search.set('spec', place.specialty);
    const city = place.region ? REGIONS[place.region].name : null;
    return (
        <p className="msg-noanswer" role="status">
            <span>{t('messaging.noAnswer.text', { who })}</span>
            <Link to={`/?${search.toString()}`}>{city ? t('messaging.noAnswer.others', { city }) : t('messaging.noAnswer.othersAnywhere')}</Link>
        </p>
    );
}
