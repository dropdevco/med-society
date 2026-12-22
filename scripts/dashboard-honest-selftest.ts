/**
 * The doctor's dashboard says when a read failed, instead of showing a wrong
 * empty state ("no clinic", "no photos", Subscribe to a paying listing,
 * "no matches" then Create profile).
 *
 *   npx tsx scripts/dashboard-honest-selftest.ts
 *
 * Reads the sources only; no network, no secrets.
 */
import { readFileSync } from 'node:fs';

let failures = 0;
function check(name: string, ok: boolean) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
    if (!ok) failures++;
}
const read = (p: string) => readFileSync(p, 'utf8');
const hook = read('src/hooks/useMyClinic.ts');
const page = read('src/pages/DashboardPage.tsx');
const billing = read('src/lib/billing.ts');
const plan = read('src/components/account/ClinicPlanPanel.tsx');
const team = read('src/lib/team.ts');
const teamPanel = read('src/components/account/ClinicTeamPanel.tsx');
const photos = read('src/components/account/ClinicPhotoManager.tsx');
const en = JSON.parse(read('src/i18n/locales/en.json'));
const es = JSON.parse(read('src/i18n/locales/es.json'));

check('useMyClinic: a failed owners or claims read fails, not "no clinic"', /if \(ownerRes\.error \|\| claimRes\.error\) \{ fail\(\); return; \}/.test(hook));
check('useMyClinic: a failed clinic-link read fails', /if \(managedRes\.error \|\| pendingRes\.error\) \{ fail\(\); return; \}/.test(hook));
check('useMyClinic: a failed listing read fails (no more .catch(() => []))', !/fetchMyProviderRows\(ids\)\.catch\(\(\) => \[\]\)/.test(hook) && /catch \{ fail\(\); return; \}/.test(hook));
check('Dashboard: a failed first load offers Try again', /if \(failed && owned\.length === 0\)[\s\S]{0,400}onClick=\{\(\) => void reload\(\)\}/.test(page));
check('Dashboard: clinic-link answers show errors and wait while sending', /function ClinicLinkRequest[\s\S]*?if \(res\.error\)[\s\S]*?disabled=\{busy\}/.test(page));
check('Dashboard: a failed photo count keeps the last count', /!cancelled && !error\) setGalleryCount/.test(page));
check('Plan: a failed status read returns null, not []', /if \(error \|\| !Array\.isArray\(data\)\) return null;/.test(billing));
check('Plan: buttons wait and the tab says so', /if \(rows === null\) \{ setStatusFailed\(true\); return; \}/.test(plan) && /statusFailed && !statusLoaded/.test(plan));
check('Team: a failed directory search returns null, not []', /if \(error\) return null;/.test(team));
check('Team: a failed search does not offer Create profile', /searchFailed && q\.length >= 3/.test(teamPanel) && /list: list && list\.filter/.test(teamPanel));
check('Photos: a failed read says so instead of "no photos yet"', /if \(readError\) \{ setLoadFailed\(true\); return; \}/.test(photos) && /\{loadFailed && \(/.test(photos));
const forumHook = read('src/hooks/useIsClinician.ts');
check('Forum: the page asks the same function the database does who is a doctor', /\.rpc\('is_clinician'\)/.test(forumHook));
check('Forum: nobody signs a post as a listing that is not published', /access\[p\.id\] === 'owner' && !unpublished\.has\(p\.id\)/.test(hook));
check('Dashboard: a profile that is not public says so', /\{!published && \([\s\S]{0,250}<NotPublic/.test(page) && /function NotPublic[\s\S]{0,900}account\.notPublicTitle/.test(page));
check('Team: no invitation or doctor form before the profile is published', /\{published\s*\? <InviteForm/.test(teamPanel) && /\{!published \? <p[\s\S]{0,120}: adding/.test(teamPanel));
for (const [k, path] of [['loadFailedTitle', 'account'], ['loadFailedBody', 'account'], ['tryAgain', 'account'], ['planStatusFailed', 'account'], ['photosLoadFailed', 'account'], ['notPublicTitle', 'account'], ['notPublicBody', 'account'], ['notPublishedInvite', 'team'], ['notPublishedDoctors', 'team'], ['searchFailed', 'team']] as const) {
    check(`texts: ${path}.${k} in English and Spanish`, typeof en[path][k] === 'string' && typeof es[path][k] === 'string' && en[path][k] !== es[path][k]);
}

if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nall dashboard checks passed');
