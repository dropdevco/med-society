/**
 * Where the messaging API is: its https origin (VITE_MESSAGING_API_URL), or the dev proxy when
 * unset. The demo is local, so always the proxy. null when the setting isn't a bare https origin:
 * messaging is then unavailable. Never throws: this runs as the site loads, and a typo in a
 * setting must not take every page down.
 */
export function messagingApiBase(configured: string | undefined, demo: boolean): string | null {
    const value = (configured ?? '').trim();
    if (demo || !value) return '/messaging-api/v1';
    try {
        const url = new URL(value);
        if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash || url.username || url.password) return null;
        return `${url.origin}/v1`;
    } catch {
        return null;
    }
}
