import { useCallback, useEffect, useState } from 'react';
import { useNews } from '../../../lib/messaging';
import type { News } from '../../../lib/liveUpdates';

/** An address of this clinic's, as the person who asks: an answer kept on screen is never another's. */
export function pathAt(listingId: string, userId: string) {
    return (rest: string, params: Record<string, string | number | null | undefined> = {}) => {
        const given = Object.entries(params).filter((x): x is [string, string | number] => x[1] !== null && x[1] !== undefined && x[1] !== '');
        return `/listings/${listingId}/${rest}?${new URLSearchParams([...given.map(([k, v]) => [k, String(v)]), ['u', userId]]).toString()}`;
    };
}
export type PathAt = ReturnType<typeof pathAt>;

export const VIEWS = ['day', 'week', 'month'] as const;
export type View = (typeof VIEWS)[number];
export const isView = (v: string | null): v is View => (VIEWS as readonly (string | null)[]).includes(v);
/** Where the calendar is, kept in the address so a reload or Back from a conversation comes back to it. */
export interface Spot { view: View; day: string; /** One person's alone. */ who: string | null }

/** Asks again when an appointment here changes: one of them (`visit`), or any. `ask` stays the same between renders. */
export function useVisitNews(listingId: string, ask: () => void, failed: unknown, visit?: string) {
    const wants = useCallback((n: News) => n.kind === 'visit' && n.listing === listingId && (visit === undefined || n.visit === visit), [listingId, visit]);
    useNews(ask, wants, true, failed);
}

/** The time, a minute at a time. */
export function useMinute(): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 60_000);
        return () => clearInterval(timer);
    }, []);
    return now;
}

/** What was typed, once the person stops: one search, not one a letter. */
export function useSettled(text: string, ms = 400): string {
    const [value, setValue] = useState(text);
    useEffect(() => {
        const timer = setTimeout(() => setValue(text), ms);
        return () => clearTimeout(timer);
    }, [text, ms]);
    return value;
}
