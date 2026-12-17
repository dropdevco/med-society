/**
 * The note under a profile's insurance list, in both languages.
 *
 * Kept here rather than in src/i18n/locales/*.json while another open change
 * holds those files; move it to `drawer.insuranceDisclaimer` once that lands.
 * scripts/profile-strings-selftest.ts checks both languages are filled.
 */
const DISCLAIMER = {
    en: 'Coverage varies by service and location. Confirm with the doctor or clinic before your visit.',
    es: 'La cobertura varía según el servicio y la sede. Confírmala con el médico o la clínica antes de tu visita.',
} as const;

export function insuranceDisclaimer(language: string | undefined): string {
    return language?.toLowerCase().startsWith('es') ? DISCLAIMER.es : DISCLAIMER.en;
}
