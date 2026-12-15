import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * A horizontally scrolling row: which edge it is at (read from the scroll
 * position, so swipes, wheels and resizes all count) and a function that pages
 * it by most of its width. Pair it with RowArrows.
 */
export function useRail<T extends HTMLElement>(watch?: unknown) {
    const ref = useRef<T>(null);
    const [edges, setEdges] = useState({ start: true, end: true });
    const measure = useCallback(() => {
        const el = ref.current;
        if (!el) return;
        const start = el.scrollLeft <= 4;
        const end = el.scrollLeft >= el.scrollWidth - el.clientWidth - 4;
        setEdges((e) => (e.start === start && e.end === end ? e : { start, end }));
    }, []);
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, [measure, watch]);
    const page = useCallback((dir: 1 | -1) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.85, behavior: 'smooth' }), []);
    return { ref, edges, measure, page };
}
