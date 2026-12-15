/**
 * Hotels, flights and trips are built but not shown: the homepage is about
 * doctors. Nothing links to them, no tab, menu entry or row mentions them, and
 * the pages themselves stay where they were. They come back for whoever has a
 * secret link:
 *
 *   /?travel=on    shows them on every page, and remembers it in this browser
 *   /?travel=off   hides them again
 *   /?tab=hotels   (or ?tab=flights), /hotels, /flights, /trips: shown for that visit
 *
 * Or for everyone, in a build with VITE_TRAVEL=on. Read once, when the page
 * loads, so a visit never changes halfway through.
 */
const KEY = 'ms_travel';
const SECRET_PATHS = ['/hotels', '/flights', '/trips'];

function read(): boolean {
    if (import.meta.env?.VITE_TRAVEL === 'on') return true;
    if (typeof window === 'undefined') return false;
    try {
        const params = new URLSearchParams(window.location.search);
        const flag = params.get('travel');
        if (flag === 'on') localStorage.setItem(KEY, '1');
        else if (flag === 'off') localStorage.removeItem(KEY);
        if (flag === 'on' || (flag !== 'off' && localStorage.getItem(KEY) === '1')) return true;
        const tab = params.get('tab');
        return tab === 'hotels' || tab === 'flights' || SECRET_PATHS.some((p) => window.location.pathname.startsWith(p));
    } catch {
        return false;
    }
}

/** Whether hotels, flights and the Hotels/Flights tabs are shown on this visit. */
export const TRAVEL_SHOWN = read();
