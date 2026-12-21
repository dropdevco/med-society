/**
 * Checks for how the organization badges (the first six, then Juárez Med Travel) reach a patient: which group each
 * sits in, where its link goes, how a card lays them out, the structured data,
 * the agent API, both languages, and that nothing is left out of the seed or
 * the logo list. Made-up clinic and doctor; no network.
 *
 *   npm run badges:selftest
 */
import { existsSync, readFileSync, statSync } from 'fs';
import { readdirSync } from 'fs';
import i18next from 'i18next';
import { __test } from '../api/agent';
import en from '../src/i18n/locales/en.json';
import es from '../src/i18n/locales/es.json';
import type { Provider, ProviderBadge } from '../src/types/provider';
import { normalizeProvider } from '../src/utils/normalizeProvider';
import { GHA_SEALS } from './sources/adapters/gha';
import { badgeImage, badgeLink, cardRow, currentBadges, GROUPS, groupOf, idOf, isWebLink, monogram, licenceCheckedText, orgName, verifiedAsOf } from '../src/utils/orgBadges';
import { buildFacets } from '../src/utils/facets';
import { countActiveFilters, defaultFilters, matchesFilters } from '../src/utils/filters';
import { providerJsonLd } from '../src/utils/structuredData';
import { compareRows, defaultCandidate } from '../src/components/admin/compare';
import type { MatchCompare } from '../src/lib/adminApi';
import { isDate, isWebLink as manualLink, levelFor, parseArgs, pick, removal, type Row } from './sources/badges-manual';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

const badge = (org: string, name: string, kind: ProviderBadge['kind'], label: string, url: string | null, info: string, extra: Partial<ProviderBadge> = {}): ProviderBadge => ({
    org, name, kind, label, logo: null, url, info_url: info, confirmed_at: '2026-11-06T00:00:00Z', valid_from: null, valid_to: null, ...extra,
});

const angeles = badge('hospital-angeles', 'Hospital Ángeles', 'hospital', 'Hospital Angeles Tijuana', 'https://hospitalangeles.com/medico/ana-prueba', 'https://hospitalangeles.com');
const star = badge('starmedica', 'Star Médica', 'hospital', 'Star Médica Ciudad Juárez', 'https://starmedica.com/directorio-medico/?hospital=ciudad-juarez&nombre=Ana%20Prueba', 'https://www.starmedica.com');
const conacem = badge('conacem', 'CONACEM', 'consejo', 'Pediatría', null, 'https://conacem.org.mx/quienes-somos', { valid_to: '2029-01-01', facts: { consejo: 'Consejo de Prueba', certificate: '9999' } });
const coepris = badge('coepris-bc', 'COEPRIS Baja California', 'regulator', 'REPSSABI', 'https://bajahealthtourism.com/catalogo/casa-prueba', 'https://www.coeprisbc.gob.mx', { valid_to: '2028-09-03', facts: { register: '20260000001' } });
const padron = badge('padron-salud-bc', 'Padrón Estatal de Salud', 'regulator', 'Padrón Estatal de Salud', 'https://bajahealthtourism.com/catalogo/casa-prueba', 'https://bajahealthtourism.com', { facts: { register: '20260000001' } });
const cluster = badge('baja-health-cluster', 'Baja Health Cluster', 'cluster', 'Recovery centers', 'https://bajahealthcluster.mx/institucion/casa-prueba/', 'https://bajahealthcluster.mx');
const all = [angeles, star, conacem, coepris, padron, cluster];

// ── Each badge's group and link ──────────────────────────────────────────────
const expected: [ProviderBadge, string, 'source' | 'about'][] = [
    [angeles, 'affiliation', 'source'],
    [star, 'affiliation', 'source'],
    [conacem, 'credential', 'about'],
    [coepris, 'facility', 'source'],
    [padron, 'facility', 'source'],
    [cluster, 'affiliation', 'source'],
];
for (const [b, group, kind] of expected) {
    check(`${b.org}: group ${group}`, groupOf(b) === group, groupOf(b));
    check(`${b.org}: link is "${kind}"`, badgeLink(b)?.kind === kind, badgeLink(b));
}
check('Hospital Ángeles links to one doctor', badgeLink(angeles)?.href.includes('/medico/') === true);
check('Star Médica links to one doctor', badgeLink(star)?.href.includes('nombre=') === true);
check('CONACEM links to what it is, never the empty search', badgeLink(conacem)?.href.endsWith('/quienes-somos') === true && !badgeLink(conacem)?.href.includes('/buscador'));
for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.test', 'www.example.test', ' ', 'https://a b']) {
    check(`a scraped address never becomes a link: ${bad}`, !isWebLink(bad) && badgeLink({ ...cluster, url: bad, info_url: null }) === null);
}
for (const slug of ['gha', 'jci']) {
    const b = badge(slug, orgName(slug), 'accreditor', 'Programa de prueba', null, `https://${slug}.example.test/list`);
    check(`${slug}: links to its official list`, badgeLink(b)?.kind === 'list' && badgeLink(b)?.href === b.info_url, badgeLink(b));
}
check('a bad doctor link falls back to the information page', badgeLink({ ...cluster, url: 'javascript:x', info_url: 'https://example.test/about' })?.kind === 'about');
check('http and https are links', isWebLink('http://example.test/a?b=1') && isWebLink('HTTPS://example.test'));
check('agent: a scraped script address is not passed on', __test.organizationsOf([{ ...cluster, url: 'javascript:x', info_url: 'data:x' }])[0].source_url === null && __test.organizationsOf([{ ...cluster, url: 'javascript:x', info_url: 'data:x' }])[0].organization_url === null);
check('no link at all when nothing is known', badgeLink({ ...cluster, url: null, info_url: null }) === null);
check('every badge has its own key', new Set(all.map(idOf)).size === all.length);

// ── Letters, until a logo may show ───────────────────────────────────────────
check('monograms', [monogram('Hospital Ángeles'), monogram('Star Médica'), monogram('CONACEM'), monogram('Baja Health Cluster')].join() === 'HA,SM,CON,BHC');
check('monograms: the accreditors read GHA and JCI', [monogram(orgName('gha')), monogram(orgName('jci'))].join() === 'GHA,JCI');
check('monograms: small words are skipped', monogram('Padrón Estatal de Salud') === 'PES');

// ── The card ─────────────────────────────────────────────────────────────────
const doctor = cardRow([angeles, star, conacem]);
check('doctor card: credential first, both hospitals shown', doctor.verified[0] === conacem && doctor.shown.length === 2 && doctor.hidden === 0);
const clinic = cardRow([coepris, padron, cluster]);
check('clinic card: both registers verified, cluster after the separator', clinic.verified.length === 2 && clinic.shown[0] === cluster && clinic.hidden === 0);
const many = cardRow([angeles, star, cluster, conacem]);
check('a third affiliation folds into "+1"', many.shown.length === 2 && many.hidden === 1);
check('groups are listed verified first', GROUPS.join() === 'credential,facility,affiliation');

// ── Reaching the page ────────────────────────────────────────────────────────
const row = { id: '00000000-0000-4000-8000-0000000000c1', name: 'Casa Prueba', specialty: [], country: 'MX', region: 'sandiego-tijuana', badges: all };
const provider = normalizeProvider(row as unknown as Provider);
check('badges survive normalizing, in order', provider.badges?.length === 6 && provider.badges[0].org === 'hospital-angeles');
check('a listing without badges has an empty list', normalizeProvider({ ...row, badges: null } as unknown as Provider).badges?.length === 0);

const ld = providerJsonLd(provider) as { memberOf?: { name: string; url?: string; parentOrganization?: { name: string } }[]; hasCredential?: { credentialCategory: string; recognizedBy: { name: string } }[] };
const memberNames = (ld.memberOf ?? []).map((m) => m.name);
// A hospital badge names the hospital (its label); a cluster's label ("Recovery centers") is a directory section, so the cluster is named.
check('JSON-LD: hospitals and the cluster are memberships, each named as an organization', memberNames.join('|') === 'Hospital Angeles Tijuana|Star Médica Ciudad Juárez|Baja Health Cluster', memberNames);
check('JSON-LD: a hospital site sits inside its group', ld.memberOf?.[0]?.parentOrganization?.name === 'Hospital Ángeles', ld.memberOf?.[0]);
const categories = (ld.hasCredential ?? []).map((c) => c.credentialCategory);
check('JSON-LD: the certification and two registers are credentials', categories.filter((c) => c === 'Board certification').length === 1 && categories.filter((c) => c === 'Health registration').length === 2, categories);

// ── The agent API ────────────────────────────────────────────────────────────
const out = __test.organizationsOf(all);
check('agent: six organizations', out.length === 6);
check('agent: CONACEM has no doctor link, and says what it is', out[2].source_url === null && out[2].organization_url === 'https://conacem.org.mx/quienes-somos', out[2]);
check('agent: a register keeps its expiry and page', out[3].valid_until === '2028-09-03' && out[3].source_url === coepris.url, out[3]);
check('agent: bad data becomes an empty list', __test.organizationsOf(null).length === 0);

// ── Both languages ───────────────────────────────────────────────────────────
for (const key of ['title', 'type', 'consejo', 'certificate', 'register', 'verifiedAsOf', 'validFrom', 'validTo', 'source', 'list', 'about']) {
    check(`text "${key}" in English and Spanish`, !!(en.badges as Record<string, unknown>)[key] && !!(es.badges as Record<string, unknown>)[key]);
}
check('one section: "Credentials and affiliations", with no sub-headings', en.badges.title === 'Credentials and affiliations' && es.badges.title === 'Credenciales y afiliaciones'
    && !('groups' in en.badges) && !('groups' in es.badges) && !/<h4|ms-orggroup/.test(readFileSync(new URL('../src/components/provider/OrgBadges.tsx', import.meta.url), 'utf-8')));
check('the "about" link names the organization', en.badges.about.includes('{{name}}') && es.badges.about.includes('{{name}}'));

// ── Nothing left out ─────────────────────────────────────────────────────────
const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf-8');
const seeds = read('supabase/migrations/0043_sources_and_badges.sql') + read('supabase/migrations/0044_facility_badges.sql');
const logos = read('supabase/migrations/0045_organization_logos.sql');
const register = read('docs/sources/README.md');
for (const b of all) {
    check(`${b.org}: seeded`, seeds.includes(`('${b.org}', `));
    check(`${b.org}: logo turned on`, logos.includes(`'${b.org}'`));
    const file = new URL(`../public/logos/orgs/${b.org}.png`, import.meta.url);
    check(`${b.org}: logo file exists`, existsSync(file));
    check(`${b.org}: logo file is small enough for a card`, existsSync(file) && statSync(file).size < 40_000);
    check(`${b.org}: in the permissions register`, register.includes(`\`${b.org}\``));
}

// ── Juárez Med Travel (0067): a cluster like Baja Health Cluster, named in both languages ──
{
    const jmt = badge('juarez-med-travel', 'Juárez Med Travel', 'cluster', 'Juárez Med Travel', 'https://juarezmedtravel.org/directorio-salud-turismo-medico-ciudad-juarez/medicina/oftalmologia', 'https://juarezmedtravel.org/quienes-somos');
    check('juarez-med-travel: group affiliation', groupOf(jmt) === 'affiliation', groupOf(jmt));
    check('juarez-med-travel: links to the page that lists the member', badgeLink(jmt)?.kind === 'source' && badgeLink(jmt)?.href === jmt.url, badgeLink(jmt));
    check('juarez-med-travel: without a page it says what the cluster is', badgeLink({ ...jmt, url: null })?.kind === 'about');
    check('juarez-med-travel: the label is its name, so the card shows no English-only text', jmt.label === jmt.name);
    check('juarez-med-travel: sits with the affiliations on a card', cardRow([conacem, jmt]).verified.length === 1 && cardRow([conacem, jmt]).shown[0] === jmt);
    check('juarez-med-travel: chip name before any listing loads', orgName('juarez-med-travel') === 'Juárez Med Travel');
    const jApi = __test.organizationsOf([jmt])[0];
    check('juarez-med-travel: the API names it by slug, with both links', jApi?.slug === 'juarez-med-travel' && jApi.source_url === jmt.url && jApi.organization_url === jmt.info_url, jApi);
    check('juarez-med-travel: the agent lists its slug for the organization filter', read('api/agent.ts').includes('baja-health-cluster, juarez-med-travel.'));
    const ld = providerJsonLd({ id: 'p-jmt', name: 'Dra. Eva Prueba', region: 'elpaso-juarez', specialty: [], badges: [jmt] } as unknown as Provider) as { memberOf?: Array<{ name?: string }> };
    check('juarez-med-travel: JSON-LD has it as a membership', (ld.memberOf ?? []).some((m) => m.name === 'Juárez Med Travel'), ld.memberOf);
    const m = read('supabase/migrations/0067_juarez_med_travel.sql');
    check('juarez-med-travel: seeded as a cluster with a doctor source', m.includes("('juarez-med-travel', 'Juárez Med Travel', 'cluster'") && /'permission'/.test(m) && m.includes("true, 'doctor'"));
    check('juarez-med-travel: in the permissions register, with its source page', register.includes('`juarez-med-travel`') && existsSync(new URL('../docs/sources/juarez-med-travel.md', import.meta.url)));
    const logo = new URL('../public/logos/orgs/juarez-med-travel.png', import.meta.url);
    check('juarez-med-travel: logo turned on, its file ships and is small enough for a card', m.includes("'/logos/orgs/juarez-med-travel.png', timestamptz '2026-11-30") && existsSync(logo) && statSync(logo).size < 40_000);
    check('juarez-med-travel: its logo use is in the register', /\| Juárez Med Travel \| `juarez-med-travel` \| `juarez-med-travel\.png` \|/.test(register));
}

{
    const m = read('supabase/migrations/0088_accreditor_logos.sql');
    for (const [slug, name] of [['gha', 'Global Healthcare Accreditation'], ['jci', 'Joint Commission International']]) {
        const file = new URL(`../public/logos/orgs/${slug}.png`, import.meta.url);
        check(`${slug}: logo turned on, its file ships and is small enough for a card`, m.includes(`'${slug}'`) && existsSync(file) && statSync(file).size < 40_000);
        check(`${slug}: its logo use is in the register`, register.includes(`| ${name} | \`${slug}\` | \`${slug}.png\` |`));
    }
}
for (const [org, key] of [...GHA_SEALS.map(([, k]) => ['gha', k]), ['jci', 'accredited'], ['jci', 'certified']]) {
    const file = new URL(`../public/logos/orgs/${org}/${key}.png`, import.meta.url);
    check(`${org} seal ${key}: the file ships and is small enough for a card`, existsSync(file) && statSync(file).size < 60_000);
}
{
    const gha = { ...badge('gha', 'Global Healthcare Accreditation', 'accreditor', 'Ambulatory Center Accreditation for Medical Travel', null, 'https://example.test'), logo: '/logos/orgs/gha.png' };
    check('gha: a badge shows its program\'s seal', badgeImage({ ...gha, facts: { seal: 'medical-travel' } }) === '/logos/orgs/gha/medical-travel.png');
    check('gha: no seal known, the logo shows', badgeImage(gha) === '/logos/orgs/gha.png');
    check('gha: without permission neither shows', badgeImage({ ...gha, logo: null, facts: { seal: 'medical-travel' } }) === null);
    check('gha: a strange seal value never becomes an address', badgeImage({ ...gha, facts: { seal: '../../x' } }) === '/logos/orgs/gha.png');
}
check('logos ship with the site', !read('.gitignore').includes('public/logos/orgs'));

// ── A doctor is never asked for the internal ID ───────────────────────────
{
    const walk = (dir: string): string[] => readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true })
        .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
    const publicCode = walk('src').filter((f) => /\.tsx?$/.test(f) && !f.includes('/admin/') && f !== 'src/lib/adminApi.ts');
    // In patient–clinic messaging `doctorId` is the doctor's listing (providers.id, what /providers/:id
    // shows; messaging.care_team.practitioner_id), never doctors.id. Only that one name is let through, only there.
    const messagingCode = (f: string) => f.startsWith('src/components/messages/') || f === 'src/lib/messaging.ts'
        || ['MessagesPage', 'PatientPage', 'PatientsPage'].some((p) => f === `src/pages/${p}.tsx`);
    const leaks = publicCode.filter((f) => (messagingCode(f) ? /doctor_id|doctors\.id/ : /doctor_id|doctorId|doctors\.id/).test(read(f)));
    check('no public page or form uses the doctor ID', leaks.length === 0, leaks);
    check('the agent API never sends the doctor ID', !/doctor_id|doctorId/.test(read('api/agent.ts')));
    check('neither language asks for a doctor ID', ![en, es].some((l) => /doctor id|id del doctor|id de doctor|uuid/i.test(JSON.stringify(l))));
}

// ── Migrations ────────────────────────────────────────────────────────────
{
    const files = readdirSync(new URL('../supabase/migrations', import.meta.url)).filter((f) => f.endsWith('.sql'));
    const ours = ['0042_doctor_identity.sql', '0043_sources_and_badges.sql', '0044_facility_badges.sql', '0045_organization_logos.sql', '0046_facility_candidates_index.sql', '0050_organization_groups.sql', '0051_match_scores.sql', '0055_review_compare.sql', '0067_juarez_med_travel.sql', '0088_accreditor_logos.sql', '0089_accreditor_listings.sql', '0094_one_badge_per_duplicate_page.sql'];
    for (const f of ours) {
        check(`${f}: exists and no other file has its number`, files.filter((x) => x.startsWith(f.slice(0, 4))).join() === f);
        check(`${f}: says how to undo it`, /rollback/i.test(read(`supabase/migrations/${f}`)));
    }
    const identity = read('supabase/migrations/0042_doctor_identity.sql');
    const tables = [...identity.matchAll(/^create table public\.(\w+)/gm)].map((m) => m[1]);
    check('identity migration: the five doctor tables', ['doctors', 'doctor_cedulas', 'doctor_source_ids', 'doctor_listings', 'doctor_merges'].every((t) => tables.includes(t)));
    check('identity migration: every table locked down', tables.every((t) => identity.includes(`'${t}'`)));
    check('identity migration: no RPCs', [...identity.matchAll(/^create function public\.(\w+)/gm)].map((m) => m[1]).join() === 'sources_name_norm_trg');
    const all = ours.map((f) => read(`supabase/migrations/${f}`)).join('\n');
    check('no migration brings back the unthrottled cédula lookup', !all.includes('listings_for_cedula'));
    // A view can only gain columns at the end: badges must follow production's last columns (0040_providers_kind).
    const view = /create or replace view public\.provider_list[\s\S]*?from public\.providers p/.exec(read('supabase/migrations/0043_sources_and_badges.sql'))?.[0] ?? '';
    check('provider_list keeps service_names and kind, then adds badges last', /"googlePlaceId",\s*service_names,\s*kind,\s*badges\s*from/.test(view));
    // Every migration in `ours` that is not in `unapplied` is in production (schema_migrations, checked 30 Nov 2026: 0067 applied that day, the last).
    // A new badge migration goes in `unapplied` until it is applied: it must be numbered after every other file, or
    // production would run it out of order. Before choosing a number, check production and open PRs (AGENTS.md).
    const unapplied: string[] = [];
    for (const f of unapplied) {
        check(`unapplied ${f} is in the list above`, ours.includes(f));
        check(`unapplied ${f} comes after every other migration`, files.filter((x) => /^\d{4}/.test(x) && !unapplied.includes(x)).every((x) => x.slice(0, 4) < f.slice(0, 4)));
    }
    for (const n of ['0005b_borderhealth_match_tighten', '0005c_borderhealth_match_speed', '0005d_borderhealth_match_materialize', '0005e_borderhealth_grants', '0005f_borderhealth_claim_fix', '0005g_borderhealth_hardening', '0015b_forum_trigger_grants', '0017b_forum_recipients_conflict', '0020b_clinic_teams', '0009b_grant_owner_update_socials']) {
        check(`production-only ${n} is in the repo and marked not to re-apply`, files.includes(`${n}.sql`) && read(`supabase/migrations/${n}.sql`).includes('Do not apply it again'));
    }
}

// ── Groups: "doctors at Hospital Ángeles" (org= filter) ──────────────────────
{
    const ctx = { index: new Map(), terms: [], centre: null, prior: 4 };
    const at = (slug: string, name: string) => normalizeProvider({ id: `p-${slug}`, name: `Dr. ${slug}`, specialty: [], region: 'elpaso-juarez', badges: [{ org: slug, name, kind: 'hospital', label: '', logo: null, url: null, confirmed_at: null, valid_from: null, valid_to: null }] });
    const none = normalizeProvider({ id: 'p-none', name: 'Dr. Nobody', specialty: [], region: 'elpaso-juarez', badges: [] });
    const people = [at('starmedica', 'Star Médica'), at('hospital-angeles', 'Hospital Ángeles'), none];
    const f = { ...defaultFilters, region: 'elpaso-juarez' as const, orgs: ['starmedica'] };
    check('groups: org filter keeps only listings with that badge', people.filter((p) => matchesFilters(p, f, ctx)).map((p) => p.id).join() === 'p-starmedica');
    check('groups: several orgs match any of them', people.filter((p) => matchesFilters(p, { ...f, orgs: ['starmedica', 'hospital-angeles'] }, ctx)).length === 2);
    check('groups: no org chosen filters nothing', people.filter((p) => matchesFilters(p, { ...f, orgs: [] }, ctx)).length === 3);
    check('groups: a chosen org counts as an active filter', countActiveFilters(f) === countActiveFilters({ ...f, orgs: [] }) + 1);
    const facets = buildFacets(people, { ...f, orgs: [] }, ctx);
    check('groups: the filter panel lists each organization with its count', facets.org.get('starmedica')?.count === 1 && facets.org.get('hospital-angeles')?.name === 'Hospital Ángeles');
    check('groups: an expired badge does not put a listing in the group', normalizeProvider({ id: 'x', name: 'x', badges: [{ ...at('conacem', 'CONACEM').badges![0], valid_to: '2000-01-01' }] }).badges?.length === 0);
    check('groups: chip names, known and unknown', orgName('starmedica') === 'Star Médica' && orgName('clinica-nueva-tijuana') === 'Clinica Nueva Tijuana');
    check('groups: a cluster and a wellness center read as affiliations', groupOf({ ...cluster, kind: 'cluster' }) === 'affiliation' && groupOf({ ...cluster, kind: 'wellness_center' }) === 'affiliation');
    const api = __test.organizationsOf([{ org: 'starmedica', name: 'Star Médica', kind: 'hospital', label: 'x', url: null, info_url: null, confirmed_at: null, valid_to: null }]);
    check('groups: the API names each organization by slug, the value its filter takes', api[0]?.slug === 'starmedica');
    check('groups: the filter label exists in both languages', !!(en.filters as Record<string, unknown> | undefined)?.orgGroup && !!(es.filters as Record<string, unknown> | undefined)?.orgGroup);
}

// ── Expired certifications, read again at display time ─────────────────────
{
    const b = (valid_to: string | null) => ({ org: 'conacem', name: 'CONACEM', kind: 'consejo', label: 'Pediatría', logo: null, url: null, confirmed_at: null, valid_from: null, valid_to });
    const raw = [b('2026-11-11'), b('2026-11-12'), b(null)];
    check('expired: the site drops a certification past its end date', currentBadges(raw, '2026-11-12').length === 2 && currentBadges(raw, '2026-11-13').length === 1);
    check('expired: the API copy drops it the same way', __test.organizationsOf(raw, '2026-11-12').length === 2 && __test.organizationsOf(raw, '2026-11-13').length === 1);
    check('expired: a provider row with an expired badge shows none of it', normalizeProvider({ id: 'x', name: 'x', badges: [b('2000-01-01')] }).badges?.length === 0);
    check('expired: anything that is not a badge is dropped', currentBadges([null, 'x', b(null)]).length === 1 && currentBadges('nope').length === 0);
}

// ── "Verified as of" and the accreditors (goal: JCI and GHA badges in production) ──
{
    // The app's own locale files through a real i18next, the way `Detail` gets `t` from useTranslation().
    const i18n = i18next.createInstance();
    void i18n.init({ resources: { en: { translation: en }, es: { translation: es } }, fallbackLng: 'en', initAsync: false, interpolation: { escapeValue: false } });
    const asOf = (iso: string | null | undefined, lng: string) => verifiedAsOf(iso, lng, i18n.getFixedT(lng));
    check('as of: English names the date', asOf('2026-12-09T03:00:00Z', 'en') === 'Verified as of Dec 9, 2026', asOf('2026-12-09T03:00:00Z', 'en'));
    check('as of: Spanish says the same', /^Verificado al 9 dic\.? 2026$/.test(asOf('2026-12-09T03:00:00Z', 'es') ?? ''), asOf('2026-12-09T03:00:00Z', 'es'));
    check('as of: es-MX and en-GB follow their language', asOf('2026-12-09', 'es-MX')?.startsWith('Verificado al') === true && asOf('2026-12-09', 'en-GB')?.startsWith('Verified as of') === true);
    check('as of: the day is the UTC day the database stored', asOf('2026-12-09T23:30:00Z', 'en') === 'Verified as of Dec 9, 2026');
    check('as of: no date, no claim', asOf(null, 'en') === null && asOf(undefined, 'es') === null && asOf('', 'en') === null);
    check('as of: an unreadable date claims nothing', asOf('not a date', 'en') === null);
    // The sentence comes from the locale files, not from the code: a different translation shows through.
    const stub = (key: string, opts: { date: string }) => `${key}|${opts.date}`;
    check('as of: the sentence is the badges.verifiedAsOf text', verifiedAsOf('2026-12-09', 'en', stub) === 'badges.verifiedAsOf|Dec 9, 2026', verifiedAsOf('2026-12-09', 'en', stub));
    check('as of: both locale files carry it with the date', en.badges.verifiedAsOf === 'Verified as of {{date}}' && es.badges.verifiedAsOf === 'Verificado al {{date}}');
    check('as of: the weekly re-check text and the old "Verified on" row are gone from both languages',
        ![en.badges, es.badges].some((b) => 'rechecked' in b || 'verifiedOn' in b));
    const component = readFileSync(new URL('../src/components/provider/OrgBadges.tsx', import.meta.url), 'utf-8');
    check('details: a tapped badge says only its specialty, who certified it and until when',
        component.includes('badge.label || badge.name') && component.includes('badge.valid_to') && !component.includes('verifiedAsOf') && !component.includes('badge.facts'));
    check('accreditors: chips read the organization, not "Jci" and "Gha"',
        orgName('jci') === 'Joint Commission International' && orgName('gha') === 'Global Healthcare Accreditation');
    const seeded = readFileSync(new URL('../supabase/migrations/0058_accreditors_and_watch.sql', import.meta.url), 'utf-8');
    check('accreditors: chip names match the seeded organization names', seeded.includes(`'${orgName('jci')}'`) && seeded.includes(`'${orgName('gha')}'`));
    const jci = badge('jci', 'Joint Commission International', 'accreditor', 'Hospital Prueba', null, 'https://www.jointcommission.org');
    check('accreditors: a JCI badge sits with the verified tiles on a card', groupOf(jci) === 'facility' && cardRow([angeles, jci]).verified.map(idOf).join() === idOf(jci));
}

// ── Badges changed by hand (scripts/sources/badges-manual.ts) ─────────────
{
    const L = '3f2b6c1e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
    const refuses = (argv: string[], why: RegExp) => { try { parseArgs(argv); return false; } catch (e) { return why.test(String(e)); } };
    check('manual: add parses listing, org, label, dates, link and --commit',
        JSON.stringify(parseArgs(['add', `--listing=${L}`, '--org=starmedica', '--label=Star Médica Ciudad Juárez', '--valid-to=2028-01-31', '--url=https://x.test/a', '--commit']))
        === JSON.stringify({ command: 'add', commit: true, listing: L, org: 'starmedica', label: 'Star Médica Ciudad Juárez', validTo: '2028-01-31', url: 'https://x.test/a' }));
    check('manual: without --commit nothing is written', parseArgs(['remove', `--listing=${L}`, '--org=conacem']).commit === false);
    check('manual: find takes free text', parseArgs(['find', 'Grand', 'Care']).text === 'Grand Care');
    check('manual: an unknown command is refused', refuses(['delete', `--listing=${L}`], /first word/));
    check('manual: an unknown option is refused', refuses(['add', `--listing=${L}`, '--org=x', '--colour=red'], /unknown option/));
    check('manual: the listing must be a page ID', refuses(['list', '--listing=12345'], /page ID/));
    check('manual: a listing is required', refuses(['add', '--org=conacem'], /--listing/));
    check('manual: an organization is required to change a badge', refuses(['remove', `--listing=${L}`], /--org/));
    check('manual: a date must be real', refuses(['add', `--listing=${L}`, '--org=x', '--valid-to=2028-02-30'], /real date/) && isDate('2028-02-29') && !isDate('2027-02-29'));
    check('manual: start after end is refused', refuses(['add', `--listing=${L}`, '--org=x', '--valid-from=2029-01-01', '--valid-to=2028-01-01'], /after/));
    check('manual: only web links', refuses(['add', `--listing=${L}`, '--org=x', '--url=javascript:alert(1)'], /http/) && manualLink('https://a.test') && !manualLink('ftp://a.test'));
    check('manual: change needs something to change', refuses(['change', `--listing=${L}`, '--org=x'], /at least one/));
    check('manual: undo needs a run ID', refuses(['undo', '--run=abc'], /run ID/));
    check('manual: a hospital badge goes on the doctor', levelFor('hospital', 'd1') === 'doctor');
    check('manual: a regulator badge stays on the listing, even for a doctor', levelFor('regulator', 'd1') === 'listing' && levelFor('accreditor', 'd1') === 'listing');
    check('manual: a listing with no doctor takes the badge itself', levelFor('consejo', null) === 'listing');
    check('manual: --on=listing keeps it on this listing', levelFor('hospital', 'd1', 'listing') === 'listing');
    let noDoctor = false; try { levelFor('hospital', null, 'doctor'); } catch { noDoctor = true; }
    check('manual: --on=doctor refuses a listing with no doctor', noDoctor);
    const row = (source_slug: string, status: Row['status'], label = ''): Row => ({ source_slug, status, label });
    check('manual: remove deletes a hand-added badge', removal(row('manual', 'confirmed')) === 'delete');
    check('manual: remove hides a source badge so runs leave it out', removal(row('conacem', 'confirmed')) === 'hide' && removal(row('conacem', 'lapsed')) === 'hide');
    check('manual: removing twice does nothing', removal(row('conacem', 'hidden')) === 'already-hidden');
    const two = [row('conacem', 'confirmed', 'Pediatría'), row('conacem', 'confirmed', 'Neonatología')];
    let asks = false; try { pick(two, undefined); } catch (e) { asks = /Pediatría/.test(String(e)); }
    check('manual: two badges from one organization ask for --label', asks && pick(two, 'Neonatología').label === 'Neonatología');
}

// ── Admin side-by-side (src/components/admin/compare.ts) ─────────────────────
{
    const cand = (id: string, name: string, extra: Partial<MatchCompare['candidates'][number]> = {}): MatchCompare['candidates'][number] =>
        ({ doctor_id: id, display_name: name, similarity: 0.9, linked: false, cedulas: [], listings: [], badges: [], ...extra });
    const base: MatchCompare = {
        status: 'probable', tier: 3, confidence: 0.9, doctor_id: null,
        record: { name: 'Rosa Ejemplo Rio', label: 'Member doctor', specialties: ['Pediatría'], cedulas: ['8880001'], region: 'sandiego-tijuana', url: null, valid_to: null, facts: null },
        candidates: [
            cand('d1', 'Dra. Rosa Ejemplo Rio', { similarity: 1, cedulas: [{ cedula: '8880001', title: 'Médico Cirujano', kind: 'licenciatura' }], listings: [{ id: 'p1', name: 'Dra. Rosa', city: 'Tijuana', region: 'sandiego-tijuana', specialty: ['pediatrics'], kind: null }] }),
            cand('d2', 'Dra. Rosa Ejemplo Rios', { similarity: 0.93, cedulas: [{ cedula: '8880002', title: null, kind: 'licenciatura' }], listings: [{ id: 'p2', name: 'Dra. Rosa R', city: 'Juárez', region: 'elpaso-juarez', specialty: null, kind: null }] }),
        ],
        ai: { score: 74, verdict: 'needs_human', reason: 'Two share the name.', candidate: 'd2', model: 'test', scored_at: '2026-11-17T00:00:00Z', run: 'r', evidence: {} },
        link: null,
    };
    const state = (c: MatchCompare, id: string) => Object.fromEntries(compareRows(c, c.candidates.find((x) => x.doctor_id === id)!).map((r) => [r.label, r.state]));
    const same = state(base, 'd1');
    check('compare: same name, same cédula, same region read as same', same['Name'] === 'same' && same['Cédula'] === 'same' && same['Region'] === 'same', same);
    const other = state(base, 'd2');
    check('compare: another cédula and another region are flagged', other['Cédula'] === 'differs' && other['Region'] === 'differs' && other['Name'] === 'differs', other);
    check('compare: specialties in two vocabularies are shown, never judged', same['Specialty'] === 'unknown');
    const silent = state({ ...base, record: { ...base.record!, cedulas: [] } }, 'd2');
    check('compare: no cédula on one side is unknown, not a conflict', silent['Cédula'] === 'unknown');
    check('compare: opens on the AI pick when nothing is linked', defaultCandidate(base)?.doctor_id === 'd2');
    check('compare: opens on the linked doctor before the AI pick', defaultCandidate({ ...base, candidates: [base.candidates[0], { ...base.candidates[1], linked: false }].map((x) => (x.doctor_id === 'd1' ? { ...x, linked: true } : x)) })?.doctor_id === 'd1');
    check('compare: a rejected AI pick is not preferred', defaultCandidate({ ...base, ai: { ...base.ai!, verdict: 'reject' } })?.doctor_id === 'd1');
}

// ── "Verified" and "Licence published" stay two different claims (ADR 0005) ──
{
    const src = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    for (const [lang, text] of [['en', en], ['es', es]] as const) {
        check(`${lang}: a printed licence is never called verified`, ![text.drawer.licensed, text.filters.verified, text.analytics.filter.verified].some((label) => /verif/i.test(label)), [text.drawer.licensed, text.filters.verified, text.analytics.filter.verified]);
        check(`${lang}: no plan sells a Verified badge`, !Object.values(text.account.plan).some((line) => /verif/i.test(line)));
    }
    const written = [...src('scripts/doctoralia/load.ts').matchAll(/^\s*verified:\s*(.+?),/gm)].map((m) => m[1]);
    check('the importer never marks a listing Verified', written.length > 0 && written.every((value) => value === 'false'), written);
    for (const file of ['src/components/provider/ProviderCard.tsx', 'src/components/provider/ProviderView.tsx']) {
        const line = src(file).split('\n').find((l) => l.includes("t('drawer.licensed')")) ?? '';
        check(`${file.split('/').pop()}: a printed licence has its own icon`, line.includes('<IconLicence') && !line.includes('<IconVerified'));
    }
}

// ── Verified comes only from a stored licence check (ADR 0005, migration 0086) ──
{
    const src = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    const words = i18next.createInstance();
    await words.init({ lng: 'en', resources: { en: { translation: en }, es: { translation: es } }, interpolation: { escapeValue: false } });
    for (const lang of ['en', 'es'] as const) {
        const text = licenceCheckedText('2026-12-04', lang, words.getFixedT(lang)) ?? '';
        check(`${lang}: the badge says where and when the licence was checked`, text.includes('SEP') && /2026/.test(text) && /\b4\b/.test(text), text);
    }
    check('no date, no sentence', licenceCheckedText(undefined, 'en', words.getFixedT('en')) === null && licenceCheckedText('not a date', 'en', words.getFixedT('en')) === null);
    check('the profile reads the date from the row', normalizeProvider({ licence_checked_on: '2026-12-04', badges: [] }).licenceCheckedOn === '2026-12-04');
    const forum = (text: object) => JSON.stringify(text).match(/verif[a-z]*/gi) ?? [];
    check('the forum calls nobody verified, in both languages', forum(en.forum).length === 0 && forum(es.forum).length === 0, [forum(en.forum), forum(es.forum)]);
    check('a forum post shows the badge only for a checked doctor', /clinic\.verified && \(\s*<span className="forum-verified"/.test(src('src/components/forum/ForumParts.tsx')) && src('src/lib/forum.ts').includes('city, verified)'));
    check('forum e-mails call nobody verified', !/verified clinician|profesional verificado/i.test(src('api/forum-notify.ts')));
    check('AI tools are not told the badge is paid', !/paid.{0,20}badge|badge is part of a paid plan|paid-plan badge/i.test(src('api/agent.ts')) && src('api/agent.ts').includes('no plan includes it'));
    const plan = src('supabase/migrations/0086_licence_checks.sql').match(/function public\.recompute_provider_plan[\s\S]*?\$\$;/)?.[0] ?? '';
    check('billing sets the tier and never the badge', plan.includes('tier = want') && !plan.includes('verified'));
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
