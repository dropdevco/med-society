// Finding a patient by part of their name, the same way everywhere.
/** Accents and case don't matter in a name search: "lopez" finds "López", "PRUEBA" finds "Prúeba". */
export const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es');
/** The same folding in SQL, for a column: split accents off the letters, drop them, lower-case. */
export const foldedSql = (column: string) => `lower(regexp_replace(normalize(${column}, NFD), '[\\u0300-\\u036f]', '', 'g'))`;
/** Typed text inside a `like` pattern, taken as it is. */
export const likeText = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);
