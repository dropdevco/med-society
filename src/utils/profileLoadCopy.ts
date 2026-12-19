/**
 * The words a patient sees when a doctor's profile could not be loaded (as
 * opposed to "this listing does not exist").
 *
 * Kept here in both languages rather than in src/i18n/locales/*.json while
 * another open change holds those files; move them into the
 * `providerPage` section once it lands. scripts/directory-selftest.ts checks
 * that both languages are filled and different.
 */
export interface ProfileLoadFailedCopy {
    title: string;
    body: string;
    retry: string;
}

const COPY: Record<'en' | 'es', ProfileLoadFailedCopy> = {
    en: {
        title: "We couldn't load this page",
        body: 'The listing may be fine; the connection or our server did not answer in time. Please try again.',
        retry: 'Try again',
    },
    es: {
        title: 'No pudimos cargar esta página',
        body: 'Es posible que el perfil esté bien; la conexión o nuestro servidor no respondió a tiempo. Inténtalo de nuevo.',
        retry: 'Intentar de nuevo',
    },
};

export function profileLoadFailedCopy(language: string | undefined): ProfileLoadFailedCopy {
    return language?.toLowerCase().startsWith('es') ? COPY.es : COPY.en;
}
