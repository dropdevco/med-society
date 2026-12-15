import { useEffect, useState } from 'react';
import { find } from '../lib/findApi';
import type { SuggestVocabulary } from '../utils/facets';
import type { RegionId } from '../utils/region';

type Names = SuggestVocabulary['providers'];
const NONE: Names = [];
/** Long enough to skip the letters of a word typed in one go. */
const PAUSE_MS = 120;

/**
 * Provider names for what is being typed, when the server holds them (see
 * Directory.namesFrom). The last ones stay until new ones arrive; `suggest`
 * drops those that no longer match. A failure only means no names.
 */
export function useProviderNames(region: RegionId | null, text: string): Names {
    const [names, setNames] = useState<{ region: RegionId; list: Names } | null>(null);
    const typed = text.trim().slice(0, 100);
    const ask = region !== null && typed.length >= 2;

    useEffect(() => {
        if (!ask) return;
        let live = true;
        const timer = window.setTimeout(() => {
            find<{ names: Names }>(`/api/find/${region}/names?q=${encodeURIComponent(typed.toLowerCase())}`)
                .then((a) => { if (live) setNames({ region, list: a.names }); })
                .catch(() => { /* the other suggestions still show */ });
        }, PAUSE_MS);
        return () => { live = false; window.clearTimeout(timer); };
    }, [ask, region, typed]);

    return ask && names?.region === region ? names.list : NONE;
}
