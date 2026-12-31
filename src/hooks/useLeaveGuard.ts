import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { confirmDialog } from '../components/form/confirm';

/**
 * What the page on screen does when the browser steps back or forward. Listened for from the start (App.tsx
 * loads this file): the browser tells whoever asked first, and the router would have left the page by then.
 */
let onStep: ((e: PopStateEvent) => void) | null = null;
if (typeof window !== 'undefined') window.addEventListener('popstate', (e) => onStep?.(e));

/** Where this page is in the browser's history: the router numbers its entries. */
const place = () => (window.history.state as { idx?: number } | null)?.idx;

/**
 * While `on`, asks before anything takes the person off the page: a link inside the site, the browser's
 * Back and Forward, and (in the browser's own words) closing the tab or going to another site. Links
 * that open elsewhere, and the one to the page itself, go through.
 */
export function useLeaveGuard(on: boolean, question: string, leave: string): void {
    const { key } = useLocation();
    useEffect(() => {
        if (!on) return;
        const here = place();
        let asking = false;
        /** The next step is ours: coming back here to ask, or going where they said yes to. */
        let ours: 'back' | 'go' | null = null;
        const ask = async (go: () => void) => {
            if (asking) return;
            asking = true;
            const yes = await confirmDialog(question, { confirm: leave, danger: true });
            asking = false;
            if (yes) go();
        };
        const onClick = (e: MouseEvent) => {
            const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href]') : null;
            if (!link || ours === 'go' || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            if ((link.target && link.target !== '_self') || link.hasAttribute('download') || link.getAttribute('aria-current') === 'page') return;
            const samePage = link.pathname === window.location.pathname && link.search === window.location.search;
            if (link.origin !== window.location.origin || samePage) return;
            e.preventDefault();
            e.stopPropagation();
            void ask(() => { ours = 'go'; link.click(); ours = null; });
        };
        const step = (e: PopStateEvent) => {
            if (ours === 'go') { ours = null; return; }
            const now = place();
            if (ours !== 'back' && (here === undefined || now === undefined || now === here)) return;
            // The address has changed by now; the page hasn't, as long as the router isn't told.
            e.stopImmediatePropagation();
            if (ours === 'back') { ours = null; return; }
            const by = now! - here!;
            ours = 'back';
            window.history.go(-by);
            void ask(() => { ours = 'go'; window.history.go(by); });
        };
        const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
        document.addEventListener('click', onClick, true);
        onStep = step;
        window.addEventListener('beforeunload', onUnload);
        return () => {
            document.removeEventListener('click', onClick, true);
            if (onStep === step) onStep = null;
            window.removeEventListener('beforeunload', onUnload);
        };
    }, [on, key, question, leave]);
}
