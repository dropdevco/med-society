/**
 * Two people editing one profile (a doctor and the front desk, two receptionists).
 *
 * Every save of the profile form is a compare-and-set on `providers.updated_at`:
 * the UPDATE carries `.eq('updated_at', <the version this copy was read at>)`, so a
 * save made from an out-of-date copy changes no row instead of silently undoing
 * the other person's work. Every write to a listing from the dashboard (this
 * form, the social links, the profile picture, the listing kind) and from Admin
 * sets `updated_at`, which is what makes it a version. No database change.
 *
 * When a save changes no row, the form reads the listing again and decides here:
 *   - it is no longer yours              → "not_yours" (the message that existed before)
 *   - it changed, but nothing this form edits (a new profile picture, the kind):
 *                                          "adopt" the new version and save again, quietly
 *   - someone changed what this form edits → "conflict": nothing is saved, the typed
 *                                          changes stay in the boxes, and the person
 *                                          chooses: load the latest and keep their
 *                                          changes (mergeOnReload), or drop them.
 *
 * Pure functions, no React and no Supabase: scripts/stale-save-selftest.ts checks them.
 */

export type Same<D> = { [K in keyof D]?: (a: D[K], b: D[K]) => boolean };

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function isEqual<D>(same: Same<D>, k: keyof D, a: D[keyof D], b: D[keyof D]): boolean {
    const f = same[k] as ((x: D[keyof D], y: D[keyof D]) => boolean) | undefined;
    return f ? f(a, b) : sameJson(a, b);
}

/** The fields that differ between two copies, in the order of `a`'s keys. */
export function changedKeys<D extends object>(a: D, b: D, same: Same<D> = {}): (keyof D)[] {
    return (Object.keys(a) as (keyof D)[]).filter((k) => !isEqual(same, k, a[k], b[k]));
}

export type Miss = 'not_yours' | 'adopt' | 'conflict';

/**
 * A save changed no row. `fresh` is the listing as it is now (null: the user can no
 * longer read it as theirs), `saved` the copy the form was editing from.
 */
export function classifyMiss<D extends object>(fresh: D | null, saved: D, same: Same<D> = {}): Miss {
    if (!fresh) return 'not_yours';
    return changedKeys(saved, fresh, same).length === 0 ? 'adopt' : 'conflict';
}

/**
 * The listing changed under an open form (the dashboard read it again). Not dirty:
 * show the new copy ("reset"). Dirty, but none of this form's fields changed:
 * take the new version and keep typing ("adopt"). Otherwise leave it ("keep"):
 * the next save is refused and offers the choice.
 */
export function onNewerCopy<D extends object>(dirty: boolean, fresh: D, saved: D, same: Same<D> = {}): 'reset' | 'adopt' | 'keep' {
    if (!dirty) return 'reset';
    return changedKeys(saved, fresh, same).length === 0 ? 'adopt' : 'keep';
}

/**
 * "Load the latest and keep my changes": every field the person changed keeps their
 * value, every other field takes the other person's. `clashes` are the fields both
 * changed to different values: keeping theirs there replaces the other person's, and
 * the notice names them. `nested` fields (the social links) merge one key at a time,
 * so one person adding Instagram and the other Facebook keeps both.
 */
export function mergeOnReload<D extends object>(
    mine: D, base: D, theirs: D, same: Same<D> = {}, nested: (keyof D)[] = [],
): { draft: D; clashes: (keyof D)[] } {
    const draft = { ...theirs } as D;
    const clashes: (keyof D)[] = [];
    for (const k of Object.keys(theirs) as (keyof D)[]) {
        if (nested.includes(k)) {
            const sub = mergeOnReload(
                (mine[k] ?? {}) as Record<string, unknown>,
                (base[k] ?? {}) as Record<string, unknown>,
                (theirs[k] ?? {}) as Record<string, unknown>,
            );
            draft[k] = sub.draft as D[keyof D];
            if (sub.clashes.length) clashes.push(k);
            continue;
        }
        if (isEqual(same, k, mine[k], base[k])) continue;
        draft[k] = mine[k];
        if (!isEqual(same, k, theirs[k], base[k]) && !isEqual(same, k, mine[k], theirs[k])) clashes.push(k);
    }
    return { draft, clashes };
}

/**
 * The photo order is saved row by row. A row's new position is written only if it
 * still has the position this copy showed (`.eq('sort', from)`); a row that was moved
 * or deleted meanwhile is left alone, and the gallery is read again.
 */
export function orderChanges<P extends { id: string; sort: number }>(before: P[], after: P[]): { id: string; from: number; to: number }[] {
    const was = new Map(before.map((p) => [p.id, p.sort]));
    return after
        .map((p, i) => ({ id: p.id, from: was.get(p.id) ?? -1, to: i }))
        .filter((c) => c.from !== c.to);
}
