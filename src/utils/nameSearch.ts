/** Finding a name in a long list: accents, capitals and the order of the words don't matter. */
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** From this many on, a list gets a search box. */
export const LONG_LIST = 9;

export function nameMatches(name: string, query: string): boolean {
    const text = fold(name);
    return fold(query).split(/\s+/).every((word) => text.includes(word));
}

/** Alphabetical, by the name after "Dr." or "Dra.". */
export function compareNames(a: string, b: string): number {
    const bare = (name: string) => name.trim().replace(/^dra?\b\.?\s*/i, '');
    return bare(a).localeCompare(bare(b), 'es', { sensitivity: 'base', numeric: true });
}
