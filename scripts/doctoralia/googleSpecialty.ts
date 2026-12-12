import type { Specialty } from '../../src/types/provider';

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
  [/gastroenterolog|\bgastro\b|digestiv/, 'gastroenterology'],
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
