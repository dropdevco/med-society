import { linkLanding } from './authRules';

/**
 * Runs before the Supabase client is made (lib/supabase.ts imports it), so
 * before the client consumes the link and before the router reads the address.
 * A redirect made later is undone by the page the link was aimed at, and the
 * client's "password recovery" signal has fired before the app is listening.
 */
const to = typeof window === 'undefined' ? null : linkLanding(window.location.pathname, window.location.search, window.location.hash);
if (to) window.history.replaceState(null, '', to);
