import { useEffect, useState } from 'react';
import { openForBooking } from '../lib/messaging';

/**
 * Which of these listings patients can ask for an appointment at, as the messaging API says: somebody
 * runs it, and its clinic has set its appointments up. Undefined while asking. No answer counts as
 * "no": nothing is offered on a guess.
 */
export function useBookableListings(ids: readonly string[]): string[] | undefined {
    const key = [...new Set(ids)].sort().join(',');
    const [result, setResult] = useState<{ key: string; open: string[] } | null>(null);

    useEffect(() => {
        if (!key) return;
        let cancelled = false;
        void openForBooking(key.split(',')).catch(() => []).then((open) => { if (!cancelled) setResult({ key, open }); });
        return () => { cancelled = true; };
    }, [key]);

    if (!key) return [];
    return result?.key === key ? result.open : undefined;
}
