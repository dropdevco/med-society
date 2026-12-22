import type { Specialty } from '../types/provider';

/**
 * Reading the list of doctors a hospital sends (/admin → Hospital lists), with no
 * Supabase in it so scripts/hospital-list-selftest.ts can load it. The matching and
 * every rule about who may be listed are the database's (migration 0096).
 */

export interface ListRow {
    /** 1 for the first doctor in the list. */
    row: number;
    name: string;
    /** The specialty as the hospital wrote it. */
    specialtyText: string;
    specialty: Specialty[];
    cedula: string | null;
}
export interface ParsedList {
    rows: ListRow[];
    /** What each column was read as, for the admin to check. */
    used: string[];
    /** Columns left out. Phones and e-mails are never read from a list. */
    ignored: string[];
    /** Rows that repeat an earlier doctor: same name, or same cédula. */
    repeats: number[];
}

export const MAX_ROWS = 400;

const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/**
 * Specialty words → our specialties, in Spanish or English. Agrees with SPECIALTY_MAP in
 * scripts/doctoralia/specialties.ts, which knows Doctoralia's slugs, not a hospital's words
 * (the self-test compares the two). Every pattern that fits counts, so "Cardiología
 * Pediátrica" is both. `general` is only for a specialty with no other home.
 */
const WORDS: [Specialty, RegExp][] = [
    ['dentist', /odontolog|dentista|dental|dentist|endodonc|periodonc|implantolog|maxilofacial|bucal|estomatolog|odontopediatr/],
    ['orthodontist', /ortodonc|orthodont/],
    ['plastic_surgery', /plastic|cirugia estetica|cirujano estetico|maxilofacial/],
    ['aesthetician', /dermatolog|medicina estetica|medico estetico/],
    ['obgyn', /ginecolog|obstetr|perinatolog|materno ?fetal|reproducci|gynecolog/],
    ['physical_therapy', /fisioterap|medicina fisica|medicina del deporte|quiropract|physical therap|terapia (fisica|ocupacional)/],
    ['optometry', /oftalmolog|optometr|retina|ophthalmolog/],
    ['pediatrics', /pediatr|neonatolog|infantil/],
    ['cardiology', /cardio|angiolog|vascular/],
    ['urgent_care', /urgenci|urgenciolog|medicina critica|terapia intensiva|emergency/],
    ['mental_health', /psicolog|psiquiatr|psicoanal|psycholog|psychiatr/],
    ['neurology', /neurolog|neurocirug|neurociruj|neurofisiolog|neurosurg/],
    ['otolaryngology', /otorrino|audiolog|foniatr|otolaryngolog|terapia del? lenguaje/],
    ['orthopedics', /ortopedia(?! maxilar)|ortopedista|ortopedico|traumatolog|artroscop|(cirugia|cirujano) de (la )?mano|podiatr|podolog|orthoped/],
    ['gastroenterology', /gastroenterolog/],
    ['thoracic_pulmonology', /neumolog|torax|toracic|pulmonolog|thoracic/],
    ['bariatric_surgery', /bariatr/],
    ['general_surgery', /cirugia general|cirujano general|general surg/],
];
const GENERAL = new RegExp([
    'medicina general', 'medico general', 'medicina interna', 'internista', 'medicina familiar', 'medico familiar', 'medico de familia',
    'medicina integrada', 'medicina del trabajo', 'geriatr', 'nutri', 'dietetic', 'endocrinolog', 'diabet', 'hematolog', 'infectolog',
    'inmunolog', 'alergi', 'alergolog', 'algolog', 'nefrolog', 'reumatolog', 'urolog', 'proctolog', 'oncolog', 'radiolog', 'radioterap',
    'imagen', 'anestesi', 'patolog', 'genetic', 'endoscop', 'medicina nuclear', 'homeopat', 'enfermer',
    'internal medicine', 'family medicine', 'primary care', 'allerg', 'nephrolog', 'rheumatolog', 'anesthesi',
].join('|'));

export function specialtiesOf(text: string): Specialty[] {
    const t = fold(text).replace(/[^a-z0-9]+/g, ' ').trim();
    if (!t) return [];
    const found = WORDS.filter(([, re]) => re.test(t)).map(([key]) => key);
    return found.length ? found.slice(0, 5) : GENERAL.test(t) ? ['general'] : [];
}

/** "DRA. MARÍA DE LA LUZ PÉREZ" → "Dra. María de la Luz Pérez". A name with small letters is left as sent. */
export function tidyName(raw: string): string {
    const s = raw.replace(/\s+/g, ' ').trim();
    if (s !== s.toUpperCase()) return s;
    return s.toLowerCase()
        .replace(/(^|[\s.\-'’])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase())
        .replace(/\s(De|Del|La|Las|Los|Y)(?=\s)/g, (w) => w.toLowerCase());
}

/** One line into cells: quotes may wrap a cell and hold the separator. */
function cells(line: string, sep: string): string[] {
    const out: string[] = [];
    let cur = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"' && quoted && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"' && (quoted || cur.trim() === '')) quoted = !quoted;
        else if (ch === sep && !quoted) { out.push(cur); cur = ''; }
        else cur += ch;
    }
    out.push(cur);
    return out.map((c) => c.replace(/\s+/g, ' ').trim());
}

type Column = 'name' | 'given' | 'paternal' | 'maternal' | 'surnames' | 'specialty' | 'cedula' | 'cedula_other';
const HEADERS: [Column, RegExp][] = [
    // Two licence columns: the professional one is the one we hold for most doctors.
    ['cedula_other', /^(cedula|ced)\b.*\besp/],
    ['cedula', /^(no|num|numero)?\s?(de )?(cedula|ced)\b|^licen[cs]e\b|^licencia\b/],
    ['paternal', /^(apellido|ap) paterno|^primer apellido/],
    ['maternal', /^(apellido|ap) materno|^segundo apellido/],
    ['surnames', /^apellidos?$|^(last name|surname)/],
    ['given', /^nombre s$|^nombres$|^(first|given) name/],
    ['name', /^(nombre|medico|doctor|doctora|dr|name|physician|especialista)\b/],
    ['specialty', /^(sub ?)?especialidad(es)?\b|^specialt/],
];
const headerOf = (cell: string): Column | null => {
    const t = fold(cell).replace(/[^a-z0-9]+/g, ' ').trim();
    return HEADERS.find(([, re]) => re.test(t))?.[0] ?? null;
};
const LABEL: Record<Column, string> = {
    name: 'name', given: 'first name', paternal: 'surname', maternal: 'second surname', surnames: 'surnames',
    specialty: 'specialty', cedula: 'cédula', cedula_other: 'cédula (specialty)',
};
const cedulaIn = (cell: string): string | null => {
    const digits = cell.replace(/[\s.,-]/g, '');
    return /^\d{6,9}$/.test(digits) ? digits : null;
};

/** Pasted from a spreadsheet (tabs), a CSV (commas or semicolons), or one name per line. */
export function parseList(text: string): ParsedList {
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.replace(/[\s,;"]/g, '') !== '');
    if (!lines.length) return { rows: [], used: [], ignored: [], repeats: [] };
    const sep = ['\t', ';', ','].find((s) => lines.filter((l) => cells(l, s).length > 1).length >= lines.length / 2) ?? '\t';
    const table = lines.map((l) => cells(l, sep));

    // A header is the first line that names a column for the doctor; anything above it is a title.
    const isHeader = (r: string[]) => r.some((c) => ['name', 'given', 'surnames', 'paternal'].includes(headerOf(c) ?? ''))
        && (r.filter((c) => headerOf(c)).length > 1 || /^(nombre|name|medico|doctor)(e?s)?( completo| del medico)?$/.test(fold(r.find(Boolean) ?? '')));
    const at = table.slice(0, 5).findIndex(isHeader);
    const body = table.slice(at + 1);
    const width = Math.max(...body.map((r) => r.length), 0);
    let columns: (Column | null)[];
    const ignored: string[] = [];
    let surnameFirst = false;

    if (at >= 0) {
        const taken = new Set<Column>();
        columns = table[at].map((cell) => {
            const col = headerOf(cell);
            if (!col || (taken.has(col) && col !== 'specialty')) { if (cell) ignored.push(cell); return null; }
            taken.add(col);
            return col;
        });
        // "Nombre" next to "Apellidos" is the first name only.
        if (['paternal', 'surnames'].some((c) => taken.has(c as Column))) columns = columns.map((c) => (c === 'name' ? 'given' : c));
    } else {
        // No header: say what each column is from what is in it.
        const share = (i: number, ok: (c: string) => boolean) => {
            const filled = body.map((r) => r[i] ?? '').filter(Boolean);
            return filled.length ? filled.filter(ok).length / filled.length : 0;
        };
        columns = Array.from({ length: width }, () => null as Column | null);
        for (let i = 0; i < width; i++) {
            if (!columns.includes('cedula') && share(i, (c) => cedulaIn(c) !== null) > 0.6) columns[i] = 'cedula';
            else if (share(i, (c) => specialtiesOf(c).length > 0) > 0.5) columns[i] = 'specialty';
            else if (!columns.includes('name') && share(i, (c) => /\p{L}{2}/u.test(c) && !/[@\d]/.test(c)) > 0.6) columns[i] = 'name';
            else if (share(i, () => true) > 0) ignored.push(`column ${i + 1}`);
        }
        // "Pérez López, Juan": two halves of one name.
        if (sep === ',' && width === 2 && columns[0] === 'name' && columns[1] === null
            && share(1, (c) => /^[\p{L}.\s'’-]+$/u.test(c)) > 0.9) {
            columns = ['surnames', 'given'];
            ignored.length = 0;
            surnameFirst = true;
        }
    }

    const rows: ListRow[] = [];
    for (const r of body) {
        const get = (c: Column) => columns.flatMap((k, i) => (k === c && r[i] ? [r[i]] : []));
        const name = tidyName([...get('name'), ...get('given'), ...get('paternal'), ...get('surnames'), ...get('maternal')].join(' '));
        const specialtyText = get('specialty').join('; ');
        const cedula = [...get('cedula'), ...get('cedula_other')].map(cedulaIn).find(Boolean) ?? null;
        if (!name && !cedula) continue;
        rows.push({ row: rows.length + 1, name: name.slice(0, 160), specialtyText, specialty: specialtiesOf(specialtyText), cedula });
    }

    const seen = new Set<string>();
    const repeats: number[] = [];
    for (const r of rows) {
        const keys = [`n:${nameKey(r.name)}`, ...(r.cedula ? [`c:${r.cedula}`] : [])];
        if (keys.some((k) => seen.has(k))) repeats.push(r.row);
        keys.forEach((k) => seen.add(k));
    }
    const used = surnameFirst ? ['surnames, first name'] : [...new Set(columns.filter((c): c is Column => c !== null))].map((c) => LABEL[c]);
    return { rows, used, ignored, repeats };
}

/** The same person written another way round, with or without "Dra." */
export const nameKey = (name: string) =>
    fold(name).replace(/[^a-z0-9]+/g, ' ').replace(/\b(dr|dra|doctor|doctora|lic|mtro|mtra|de|del|la|las|los|y)\b/g, ' ')
        .split(/\s+/).filter(Boolean).sort().join(' ');

export type RowState = 'listed' | 'sure' | 'same_name' | 'look' | 'held' | 'new' | 'unreadable';
export interface Candidate {
    id: string; name: string; city: string | null; region: string | null; specialty: string[] | null;
    ced: boolean; sim: number; claimed: boolean; listed: 'active' | 'pending' | null; badge: boolean; address: boolean; other_cedula: boolean;
}
export interface RowCheck { row: number; state: RowState; evidence?: string; pick?: string; candidates: Candidate[] }

/** What happens to a row: list this profile, make a new one, or leave it out. */
export type Choice = { action: 'link'; provider_id: string } | { action: 'new' } | { action: 'skip' };

/** Only a sure row is chosen for the admin. A doctor already chosen by an earlier row is not chosen twice. */
export function firstChoices(checks: RowCheck[], repeats: number[] = []): Record<number, Choice> {
    const taken = new Set<string>();
    const out: Record<number, Choice> = {};
    for (const c of checks) {
        const ok = c.state === 'sure' && c.pick && !taken.has(c.pick) && !repeats.includes(c.row);
        out[c.row] = ok ? { action: 'link', provider_id: c.pick! } : { action: 'skip' };
        if (ok) taken.add(c.pick!);
    }
    return out;
}

export type LoadRow =
    | { row: number; action: 'link'; provider_id: string }
    | { row: number; action: 'new'; name: string; specialty: Specialty[]; not_them: boolean };

/** The rows to send: what was left out is not sent at all, and nor is any cédula. */
export function loadRows(rows: ListRow[], checks: RowCheck[], choices: Record<number, Choice>): LoadRow[] {
    const byRow = new Map(checks.map((c) => [c.row, c]));
    return rows.flatMap((r): LoadRow[] => {
        const choice = choices[r.row];
        if (!choice || choice.action === 'skip') return [];
        if (choice.action === 'link') return [{ row: r.row, action: 'link', provider_id: choice.provider_id }];
        return [{ row: r.row, action: 'new', name: r.name, specialty: r.specialty, not_them: (byRow.get(r.row)?.candidates.length ?? 0) > 0 }];
    });
}

/** A UUIDv7 (RFC 9562), as scripts/sources/lib/snapshot.ts makes them, from the browser's random numbers. */
export function runId(ms = Date.now()): string {
    const b = crypto.getRandomValues(new Uint8Array(16));
    for (let i = 0; i < 6; i++) b[i] = Math.floor(ms / 2 ** (8 * (5 - i))) % 256;
    b[6] = (b[6] & 0x0f) | 0x70;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
