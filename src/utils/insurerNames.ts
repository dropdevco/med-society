import { fold } from './search';

/**
 * Insurers a clinic can pick in its dashboard (InsurancePicker), spelled as the
 * directory already spells them, most listed first (counted 22 Dec 2026).
 *
 * The spelling matters: the insurance filter matches a listing's names letter
 * for letter, so "AXA" typed by a clinic would be a second filter row beside
 * the 693 listings that say "AXA Seguros". `canonicalInsurer` maps the short
 * forms people type onto this list; anything else is kept as typed.
 */
export const INSURERS: readonly string[] = [
    'AXA Seguros', 'MetLife México', 'GNP Seguros', 'Seguros Monterrey', 'Seguros Atlas', 'Allianz', 'MAPFRE', 'Zurich',
    'Bupa México', 'Seguros Inbursa', 'Plan Seguro', 'Seguros Banorte', 'Latino Seguros', 'Metropolitana', 'Pan-American',
    'BBVA Seguros', 'Sura', 'Quálitas', 'Aetna', 'Delta Dental', 'BX+', 'Chubb', 'Seguros Banamex', 'Santander Seguros', 'HSBC',
    'Cigna Healthcare', 'BCBS', 'General de Salud', 'Scotiabank', 'HDI', 'Afirme', 'Vumi', 'Blue Cross Blue Shield',
    'Best Doctors', 'AIG', 'Multiva', 'Dentegra', 'Banejercito', 'Centauro', 'Guardian Life', 'Medical Home', 'Dentalia',
    'Anthem Blue Cross', 'SIMNSA', 'Ameritas', 'Banxico', 'BANCO BANOBRAS', 'Prevem Seguros', 'Sofía', 'GEA Internacional',
    'Human Access', 'United Healthcare Global', 'United Concordia Dental', 'Integra Salud', 'Choice Net', 'Mediciplus', 'GEHA',
    'United Healthcare Dental', 'MediExcel', 'Dental First', 'Global Excel', 'Henner Group', 'Universal Assistance',
    'Odontoprev', 'MSH International', 'Thona Seguros', 'Morgan White', 'Southwest Service Administrators', 'Médica Vial',
    'Well Be', 'Seguros El Potosí', 'Lincoln Financial Group', 'Humana Dental', 'EuroCenter', 'Inter Mutuelles Assistance',
    'General de Seguros', 'CCPOA Health Benefits', 'Principal', 'Delta Health System', 'LINECO', 'UFCW Health & Welfare Trust',
    'Blueassistance', 'Red Benefit', 'HealthComp', 'ISSFAM', 'Assurant Employee Benefits', 'Bancomext', 'Meritain Health',
    'Operating Engineers Health & Welfare Fund', 'Prodental', 'Red Salud Dental', 'HanseMerkur',
];

export const MAX_INSURER_NAME = 80;
/** More than this is no longer a list a patient reads. An imported list may be longer, and keeps its length. */
export const MAX_INSURERS = 60;

const key = (s: string) => fold(s).replace(/\s+/g, ' ').trim();
/** "Seguros Monterrey" and "Monterrey" are one insurer: the words that say only "insurer" or "Mexico" are dropped. */
const core = (s: string) => key(s).split(' ').filter((w) => !['seguros', 'seguro', 'mexico', 'healthcare'].includes(w)).join(' ');

/** What the clinic typed, in the directory's spelling when we know the insurer. '' when there is nothing. */
export function canonicalInsurer(typed: string): string {
    const name = typed.replace(/\s+/g, ' ').trim().slice(0, MAX_INSURER_NAME).trim();
    if (!name) return '';
    const exact = INSURERS.find((i) => key(i) === key(name));
    if (exact) return exact;
    const c = core(name);
    const near = c ? INSURERS.filter((i) => core(i) === c) : [];
    return near.length === 1 ? near[0] : name;
}

/** Adds one name, or several separated by commas or new lines. Repeats are ignored, and so is anything past the limit. */
export function addInsurers(list: string[], typed: string, limit: number): string[] {
    const out = [...list];
    for (const part of typed.split(/[,;\n]+/)) {
        const name = canonicalInsurer(part);
        if (name && out.length < limit && !out.some((i) => key(i) === key(name))) out.push(name);
    }
    return out;
}

export const insurerLimit = (saved: string[]): number => Math.max(MAX_INSURERS, saved.length);

/** Same insurers, in any order? */
export const sameInsurers = (a: string[], b: string[]): boolean => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
