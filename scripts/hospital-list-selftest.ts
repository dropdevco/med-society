/**
 * Loading a hospital's list of doctors (/admin → Hospital lists, migration 0096): reading the
 * list, what is chosen for the admin, and what is sent. Made-up people, no network.
 *
 *   npx tsx scripts/hospital-list-selftest.ts
 *
 * The matching and the rules about who may be listed are checked in a throwaway Postgres
 * by `bash supabase/tests/clinic-teams/run.sh`.
 */
import { readFileSync } from 'node:fs';
import { SPECIALTIES } from '../src/lib/addDoctorRules';
import { firstChoices, loadRows, nameKey, parseList, runId, specialtiesOf, tidyName, type Candidate, type RowCheck } from '../src/lib/hospitalListRules';
import { SPECIALTY_MAP } from './doctoralia/specialties';

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : `\n      ${JSON.stringify(detail)}`}`);
    if (!ok) failures++;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const brief = (text: string) => parseList(text).rows.map((r) => [r.name, r.specialty.join('+'), r.cedula]);

/* ── Reading a list ── */
const sheet = parseList('Directorio médico 2027\n\nNo.\tNombre del médico\tEspecialidad\tCédula profesional\tTeléfono\tCorreo\n1\tDRA. MARÍA DE LA LUZ PÉREZ\tCardiología Pediátrica\t1234567\t656 123 4567\tm@x.test\n2\tDr. Juan Ñúñez\tCirugía General\t765 4321\t\t\n');
check('a pasted spreadsheet: title above the headings, names tidied, cédulas cleaned', same(sheet.rows.map((r) => [r.name, r.specialty, r.cedula]), [
    ['Dra. María de la Luz Pérez', ['pediatrics', 'cardiology'], '1234567'], ['Dr. Juan Ñúñez', ['general_surgery'], '7654321']]), sheet);
check('phones and e-mails are never read', !JSON.stringify(sheet.rows).includes('@') && !JSON.stringify(sheet.rows).includes('656')
    && same(sheet.ignored, ['No.', 'Teléfono', 'Correo']), sheet.ignored);
check('surnames in columns of their own', same(brief('Apellido paterno,Apellido materno,Nombre(s),Especialidad\nPÉREZ,LÓPEZ,ANA SOFÍA,Pediatría'), [['Ana Sofía Pérez López', 'pediatrics', null]]), brief('Apellido paterno,Apellido materno,Nombre(s),Especialidad\nPÉREZ,LÓPEZ,ANA SOFÍA,Pediatría'));
check('"Nombre" beside "Apellidos" is the first name', same(brief('Apellidos;Nombre;Especialidad\nPérez López;Ana;Urología'), [['Ana Pérez López', 'general', null]]), brief('Apellidos;Nombre;Especialidad\nPérez López;Ana;Urología'));
check('one name per line', same(brief('Dra. Ana Pérez\nDr. Luis Soto Ruiz\n'), [['Dra. Ana Pérez', '', null], ['Dr. Luis Soto Ruiz', '', null]]), brief('Dra. Ana Pérez\nDr. Luis Soto Ruiz\n'));
check('one name per line under a heading', same(brief('Nombre completo\nDra. Ana Pérez'), [['Dra. Ana Pérez', '', null]]), brief('Nombre completo\nDra. Ana Pérez'));
check('no headings: each column is known by what is in it', same(brief('1234567,Ana Pérez,"Ginecología y Obstetricia, Perinatología"\n7654321,Luis Soto,Neurología'),
    [['Ana Pérez', 'obgyn', '1234567'], ['Luis Soto', 'neurology', '7654321']]), brief('1234567,Ana Pérez,"Ginecología y Obstetricia, Perinatología"\n7654321,Luis Soto,Neurología'));
check('"Surnames, first name" is one name', same(brief('Pérez López, Ana\nSoto Ruiz, Luis Ángel'), [['Ana Pérez López', '', null], ['Luis Ángel Soto Ruiz', '', null]]), brief('Pérez López, Ana\nSoto Ruiz, Luis Ángel'));
check('two cédula columns: the professional one first', same(brief('Nombre,Cédula de especialidad,Cédula profesional\nAna Pérez,9999999,1111111\nLuis Soto,8888888,')
    .map((r) => r[2]), ['1111111', '8888888']));
check('something that is no cédula is dropped, not guessed', brief('Nombre,Cédula\nAna Pérez,en trámite')[0][2] === null);
check('a repeat is the same name another way round, or the same cédula', same(parseList('Nombre,Cédula\nDra. Ana Pérez López,\nPEREZ LOPEZ ANA,\nAna P. López,1234567\nOtra Persona,1234567').repeats, [2, 4]));
check('nothing pasted is nothing read', parseList(' \n,,\n').rows.length === 0);
check('a doctor whose name starts like a heading is not one', same(brief('Doctor Luis Soto\nDoctora Ana Pérez').length, 2), brief('Doctor Luis Soto\nDoctora Ana Pérez'));
check('mixed case is left as sent', tidyName('Ana  McAllister de Pérez') === 'Ana McAllister de Pérez');
check('name keys ignore accents, titles and order', nameKey('Dra. María de la Luz Pérez') === nameKey('PEREZ MARIA LUZ'));

/* ── Specialties ── */
const wrong: string[] = [];
for (const [slug, keys] of Object.entries(SPECIALTY_MAP)) {
    if (/^clinicas\//.test(slug)) continue;
    const got = specialtiesOf(slug.replace(/-/g, ' '));
    if (got.length && !got.some((k) => keys.includes(k))) wrong.push(`${slug}: ${got} not ${keys}`);
}
check('never contradicts the Doctoralia map', wrong.length === 0, wrong);
const cases: [string, string][] = [['Ortopedia y Traumatología', 'orthopedics'], ['Cirujano Dentista; Ortodoncia y Ortopedia Maxilar', 'dentist+orthodontist'],
    ['Cirugía Neurológica', 'neurology'], ['Cirugía Plástica, Estética y Reconstructiva', 'plastic_surgery'], ['Medicina Interna', 'general'],
    ['Otorrinolaringología y Cirugía de Cabeza y Cuello', 'otolaryngology'], ['Cirugía de Tórax', 'thoracic_pulmonology'], ['Oftalmología', 'optometry'],
    ['Radio - Oncología', 'general'], ['Psiquiatría', 'mental_health'], ['Medicina Crítica', 'urgent_care'], ['Cirugía Bariátrica', 'bariatric_surgery'],
    ['Biología de Reproducción N. M.', 'obgyn'], ['Consultorio 204', ''], ['', '']];
for (const [text, want] of cases) check(`"${text}" is ${want || 'left for a person'}`, specialtiesOf(text).join('+') === want, specialtiesOf(text));

/* ── What is chosen, and what is sent ── */
const cand = (id: string): Candidate => ({ id, name: id, city: null, region: null, specialty: null, ced: false, sim: 1, claimed: false, listed: null, badge: false, address: false, other_cedula: false });
const checks: RowCheck[] = [
    { row: 1, state: 'sure', pick: 'a', candidates: [cand('a')] }, { row: 2, state: 'same_name', pick: 'b', candidates: [cand('b')] },
    { row: 3, state: 'look', candidates: [cand('c'), cand('d')] }, { row: 4, state: 'new', candidates: [] },
    { row: 5, state: 'sure', pick: 'a', candidates: [cand('a')] }, { row: 6, state: 'held', candidates: [] }, { row: 7, state: 'sure', pick: 'e', candidates: [cand('e')] }];
const first = firstChoices(checks, [7]);
check('only a sure row is chosen for the admin, once per doctor', Object.entries(first).filter(([, c]) => c.action !== 'skip').map(([r]) => r).join() === '1', first);
const rows = parseList('Nombre,Especialidad,Cédula\nUno Uno,Urología,1111111\nDos Dos,,\nTres Tres,Urología,3333333\nCuatro Cuatro,Pediatría,4444444').rows;
const sent = loadRows(rows, checks, { ...first, 3: { action: 'new' }, 4: { action: 'new' } });
check('rows left out are not sent, and no cédula ever is', same(sent, [
    { row: 1, action: 'link', provider_id: 'a' }, { row: 3, action: 'new', name: 'Tres Tres', specialty: ['general'], not_them: true },
    { row: 4, action: 'new', name: 'Cuatro Cuatro', specialty: ['pediatrics'], not_them: false }]), sent);
check('run IDs are UUIDv7 and sort by time', /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(runId()) && runId(1) < runId(1e12) && runId() !== runId());

/* ── The database's copy of the rules ── */
const sql = readFileSync('supabase/migrations/0096_hospital_lists.sql', 'utf8').replace(/\r\n/g, '\n');
const listed = [...sql.slice(sql.indexOf("where k in ('dentist'")).split(');')[0].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
check('the database takes every specialty the page offers', same([...listed].sort(), [...SPECIALTIES].sort()), listed);
check('listing a doctor never lets the hospital edit them', /case when v_owned then 'pending' else 'active' end, false, v_uid\)/.test(sql));
check('every admin call checks for an admin first', ['check', 'load', 'known'].every((f) => new RegExp(`function public\\.admin_hospital_list_${f}\\([\\s\\S]*?:= public\\._hospital_list_clinic\\(p_clinic\\);`).test(sql))
    && /function public\.admin_hospital_lists\([\s\S]*?perform public\._hospital_list_clinic\(p_clinic\);/.test(sql)
    && /function public\.admin_hospital_list_undo\([\s\S]*?if not public\.is_app_admin\(\)/.test(sql));

console.log(failures ? `\n${failures} failed` : '\nAll passed');
process.exit(failures ? 1 : 0);
