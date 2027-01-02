import type { i18n } from 'i18next';
import { TYPE_KINDS, type TypeKind } from '../../../lib/appointments';

/** How long a service can take, as tiles. */
export const LENGTHS = [15, 30, 45, 60, 90, 120];

/** The common kind a typed name is, in either language: kept as that, so patients read it in theirs. Null: a name of its own. */
export function kindNamed(name: string, i18n: i18n): TypeKind | null {
    const plain = (s: string) => s.trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
    return TYPE_KINDS.find((k) => k !== 'other' && ['en', 'es'].some((lang) => plain(i18n.getFixedT(lang)(`appointments.kind.${k}`)) === plain(name))) ?? null;
}
