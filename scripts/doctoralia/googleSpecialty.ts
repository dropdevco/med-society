import type { Specialty } from '../../src/types/provider';
import { classifyEnglish } from './sweep-targets';

/**
 * Specialty rules for Google-only businesses, used by promote-google.ts.
 * No env, no network: scripts/google-specialty-selftest.ts runs them on
 * synthetic names.
 *
 * Google's `types` are coarse ('doctor', 'dentist', 'hospital'), so both
 * classifiers are best effort. Anything unrecognised ends in 'general' rather
 * than being dropped: a mislabelled provider is recoverable, a missing one is
 * invisible. 'general' is shown to patients as primary care, though, so a
 * name or a search query that plainly names a specialist must win over it.
 */

/** Accent-folded, lower-case: 'Neumología' → 'neumologia'. */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/**
 * Specialists named in a business name or a search query, in Spanish or
 * English. Same keys and stems as scripts/doctoralia/specialties.ts
 * (gastroenterologo, neumologo, neurologo, otorrinolaringologo) and the
 * survey's keyword list in src/components/borderhealth/onboarding/logic.ts.
 */
const SPECIALIST_RULES: [RegExp, Specialty][] = [
  [/gastroenterolog|\bgastro\b|digestiv|endoscop|colonoscop/, 'gastroenterology'],
  [/neumolog|pulmon|\blungs?\b|\btorax\b|toracic|thoracic surg/, 'thoracic_pulmonology'],
  [/neurolog|neurocirug|neurosurg/, 'neurology'],
  [/otorrino|otolaryng|audiolog/, 'otolaryngology'],
];

export function specialistsIn(text: string): Specialty[] {
  const n = fold(text);
  return SPECIALIST_RULES.filter(([re]) => re.test(n)).map(([, key]) => key);
}

/**
 * A classification that came out as plain 'general', corrected by text that
 * names a specialist (the business name, or the query that found it). Any
 * other classification is returned unchanged.
 */
export function refineGeneral(specialty: Specialty[], ...texts: string[]): Specialty[] {
  if (specialty.length !== 1 || specialty[0] !== 'general') return specialty;
  for (const text of texts) {
    const found = specialistsIn(text);
    if (found.length) return found;
  }
  return specialty;
}

/** Spanish classifier for the Mexican side (the juarez target): name and types. */
export function classifySpanish(types: string[], name: string): Specialty[] {
  const t = new Set(types);
  // Accent-fold before matching: 'Psicóloga' must hit the /psicolog/ pattern,
  // and Spanish business names are full of accents.
  const n = fold(name);
  const out = new Set<Specialty>();

  if (t.has('dentist') || /dental|odontolog|dentist/.test(n)) out.add('dentist');
  if (/ortodon|bracket/.test(n)) out.add('orthodontist');
  if (/plastic|estetic|cirugia pl/.test(n)) out.add('plastic_surgery');
  if (/spa|belleza|skin|piel|dermat/.test(n)) out.add('aesthetician');
  if (/ginec|obstetr|mujer|matern/.test(n)) out.add('obgyn');
  if (/laboratorio|analisis clinic|patolog/.test(n)) out.add('general');
  if (t.has('physiotherapist') || /fisioterap|rehabilitac|quiropr|terapia fisica/.test(n)) out.add('physical_therapy');
  if (/masaje|massage/.test(n)) out.add('massage');
  if (/optic|oftalmolog|vista|ojos|ocular|lentes/.test(n)) out.add('optometry');
  if (/pediatr|ninos|infantil/.test(n)) out.add('pediatrics');
  if (/cardiolog|corazon|cardiaco/.test(n)) out.add('cardiology');
  if (t.has('hospital') || /urgencia|emergenc/.test(n)) out.add('urgent_care');
  if (/psicolog|psiquiatr|salud mental|psicoterap|psicoanal/.test(n)) out.add('mental_health');
  if (t.has('pharmacy') || t.has('drugstore') || /farmacia/.test(n)) out.add('pharmacy');
  for (const s of specialistsIn(n)) out.add(s);

  if (!out.size) out.add('general');
  return [...out];
}

/** What a static sweep query says about the businesses it found. */
export interface QueryInfo {
  specialty: Specialty[];
  generic: boolean;
  /**
   * The search runs in every town (pediatrician, OB-GYN, psychologist, urgent
   * care, …), not only as a specialist search in the main area.
   */
  everyArea: boolean;
}

/** Query text → what it says, built the same way for promote-google.ts and the self-test. */
export function queryInfoMap(
  queries: readonly { text: string; specialty?: Specialty[]; generic?: boolean; everyArea?: boolean }[],
): Map<string, QueryInfo> {
  return new Map(
    queries.map((q) => [q.text, { specialty: q.specialty ?? [], generic: !!q.generic, everyArea: !!q.everyArea }]),
  );
}

/**
 * US-side classifier (the san-diego target), in the order the importer applies it:
 *   1. classifyEnglish on Google types + name;
 *   2. a specialist named in the business name ('Digestive Health Center');
 *   3. the first specific (non-generic) query in `foundVia` that has a specialty.
 *
 * In step 3, when that first query gives plain 'general' ('internal medicine
 * doctor', 'family medicine doctor'), a later specialist query
 * that carries its own specialty ('cardiologist' → cardiology) is used instead
 * (never one of the searches that run in every town, such as 'pediatrician' or
 * 'urgent care', which family practices turn up in); failing
 * that, every text in `foundVia` is checked for a named specialist (a search
 * whose own table entry still says 'general', or one not in the table) before
 * settling on 'general'. sweep.ts appends to found_via in query order, and the primary-care
 * searches run before the specialist ones, so a specialist that Google also
 * returned for a primary-care search would otherwise stay primary care.
 * The cost: a primary-care practice that Google also returned for a specialist
 * search moves to that specialty. 'general' is shown to patients as primary care,
 * so hiding a specialist there is the worse error.
 */
export function classifyUs(
  types: string[],
  name: string,
  foundVia: readonly string[],
  querySpecialty: ReadonlyMap<string, QueryInfo>,
): Specialty[] {
  const byName = classifyEnglish(types, name);
  if (byName.length) return byName;
  // Safety net for specialist stems classifyEnglish does not have (Spanish
  // ones such as 'neumología' in a San Diego name), so they never fall
  // through to 'general'.
  const specialist = specialistsIn(name);
  if (specialist.length) return specialist;
  const specific = foundVia
    .map((q) => querySpecialty.get(q))
    .filter((hit): hit is QueryInfo => !!hit && !hit.generic && hit.specialty.length > 0);
  if (!specific.length) return ['general'];
  if (!isPlainGeneral(specific[0].specialty)) return specific[0].specialty;
  // The first search said primary care. A later specialist search that carries
  // its own specialty ('cardiologist', 'psychiatrist') wins, so the business gets
  // the same key it would get from that search alone. The searches that run in
  // every town ('pediatrician', 'urgent care', 'gynecologist OB-GYN',
  // 'psychologist') do not: a family practice sees children, women and walk-ins,
  // so Google returns it for those too, and it must stay primary care. Only then
  // look for a named specialist in the search texts, for any search whose
  // table entry still says 'general'.
  const later = specific.find((hit) => !hit.everyArea && !isPlainGeneral(hit.specialty));
  if (later) return later.specialty;
  return refineGeneral(['general'], ...foundVia);
}

function isPlainGeneral(specialty: readonly Specialty[]): boolean {
  return specialty.length === 1 && specialty[0] === 'general';
}
