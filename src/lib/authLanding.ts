import { expiredLinkLanding } from './authRules';

/**
 * Runs as the app loads, before the router reads the address: a redirect made
 * later is undone by the page the link was aimed at, which rewrites the address
 * while the sign-in page is still loading.
 */
const to = typeof window === 'undefined' ? null : expiredLinkLanding(window.location.pathname, window.location.search, window.location.hash);
if (to) window.history.replaceState(null, '', to);
