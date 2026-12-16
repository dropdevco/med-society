/**
 * What a profile says when it could not be loaded (as opposed to "not found").
 *
 * The text lives here rather than in src/i18n/locales because it is three
 * short strings in two languages, and open PR #97 changes both locale files.
 * Both languages are checked by scripts/directory-selftest.ts.
 */
export type ProfileLoadLang = 'en' | 'es';

export const PROFILE_LOAD_FAILED_TEXT: Record<ProfileLoadLang, { title: string; body: string; retry: string }> = {
    en: {
        title: "We couldn't load this page",
        body: 'The listing may be fine; our connection to it failed. Check your internet and try again.',
        retry: 'Try again',
    },
    es: {
        title: 'No pudimos cargar esta página',
        body: 'Puede que el perfil esté bien; falló nuestra conexión. Revisa tu internet e inténtalo de nuevo.',
        retry: 'Intentar de nuevo',
    },
};

export function profileLoadLang(language: string | undefined): ProfileLoadLang {
    return language?.startsWith('es') ? 'es' : 'en';
}
