import { useLayoutEffect, type RefObject } from 'react';

const EDGE = 8;

/**
 * Keeps a popover fully on screen at any width: it stays where the CSS puts it
 * and slides sideways only as far as it must, then the page scrolls just enough
 * to show it. Uses `translate`, so the popover's own `transform` still applies.
 */
export function useKeepOnScreen(ref: RefObject<HTMLElement | null>, open: boolean) {
    useLayoutEffect(() => {
        const el = open ? ref.current : null;
        if (!el) return;
        const fit = () => {
            el.style.removeProperty('translate');
            const r = el.getBoundingClientRect();
            const width = document.documentElement.clientWidth;
            let shift = 0;
            if (r.right > width - EDGE) shift = width - EDGE - r.right;
            // The left edge wins when it is wider than the screen.
            if (r.left + shift < EDGE) shift = EDGE - r.left;
            if (shift) el.style.setProperty('translate', `${Math.round(shift)}px 0`);
        };
        fit();
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        window.addEventListener('resize', fit);
        return () => window.removeEventListener('resize', fit);
    }, [ref, open]);
}
