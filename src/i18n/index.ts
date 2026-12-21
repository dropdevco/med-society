import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import en from './locales/en.json';
import es from './locales/es.json';

i18n
    .use(LanguageDetector)       // auto-detect browser language
    .use(initReactI18next)
    .init({
        resources: {
            en: { translation: en },
            es: { translation: es },
        },
        fallbackLng: 'en',
        supportedLngs: ['en', 'es'],
        // Detection order: ?lng= → localStorage → browser language. `?lng=` is
        // first so a link in a patient e-mail (api/appointment-notify.ts
        // gettingHereLink) opens in the e-mail's language even on a phone set
        // to the other one; it is then remembered like a toggle choice, and
        // dropLngFromAddress (below) removes it so a reload keeps the toggle.
        detection: {
            order: ['querystring', 'localStorage', 'navigator'],
            lookupQuerystring: 'lng',
            caches: ['localStorage'],
            lookupLocalStorage: 'medsociety-language',
        },
        interpolation: {
            escapeValue: false, // React already escapes
        },
    });

/**
 * Take `?lng=` out of the address once the detector has read it (and saved it
 * as the choice). Left in, it would win again on every reload and overwrite
 * the patient's own toggle choice. Other parameters, the hash and the router's
 * history state are kept; no navigation, no reload.
 */
export function dropLngFromAddress(win: Pick<Window, 'location' | 'history'> | undefined = typeof window === 'undefined' ? undefined : window): void {
    if (!win?.location || !win.history?.replaceState) return;
    const params = new URLSearchParams(win.location.search);
    if (!params.has('lng')) return;
    params.delete('lng');
    const search = params.toString();
    win.history.replaceState(win.history.state, '', `${win.location.pathname}${search ? `?${search}` : ''}${win.location.hash}`);
}
dropLngFromAddress();

/**
 * Keep `<html lang>` in step with the UI language. index.html ships "en", and
 * without this a screen reader kept reading the Spanish site with English
 * pronunciation rules (and the browser offered to "translate from English").
 * Registered before any change can fire; the detector has already resolved
 * the initial language synchronously by the time init returns.
 */
const syncHtmlLang = (lng: string | undefined) => {
    if (typeof document === 'undefined' || !lng) return;
    document.documentElement.lang = lng.toLowerCase().startsWith('es') ? 'es' : 'en';
};
i18n.on('languageChanged', syncHtmlLang);
syncHtmlLang(i18n.resolvedLanguage ?? i18n.language);

export default i18n;
