/**
 * A doctor who becomes the owner of their listing takes back sole control of it
 * (migration 0095), and a clinic that still has the form open is never told "Saved".
 *
 *   npx tsx scripts/clinic-control-selftest.ts
 *
 * Reads the sources only: the database behaviour is checked in a throwaway Postgres
 * by `bash supabase/tests/clinic-teams/run.sh` and `claim-flow/run.sh`. No network.
 */
import { readFileSync } from 'node:fs';

let failures = 0;
function check(name: string, ok: boolean) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
    if (!ok) failures++;
}
const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

const sql = read('supabase/migrations/0095_doctor_takes_back_control.sql');
check('0095 runs whenever an owner is added, or someone is made one',
    /after insert or update of role on public\.provider_owners\s+for each row when \(new\.role = 'owner'\)/.test(sql));
check('0095 only acts for the first owner, so a co-owner never undoes the doctor\'s choice',
    /if not exists \(select 1 from public\.provider_owners o\s+where o\.provider_id = new\.provider_id and o\.role = 'owner' and o\.user_id <> new\.user_id\)/.test(sql));
check('0095 takes away editing and leaves the link', /set managed = false/.test(sql) && !/delete from/.test(sql));

const form = read('src/components/account/ClinicProfileForm.tsx');
// Since the stale-save check (src/utils/staleSave.ts) the update also carries `.eq('updated_at', version)`.
check('the profile form asks which listing was saved',
    /\.update\(patch\)\.eq\('id', clinic\.id\)/.test(form) && /\.select\('id, updated_at'\)/.test(form));
check('and says nothing was saved when none was',
    /!err && !changed\?\.length[\s\S]{0,1600}'account\.saveNotYours'/.test(form) && /return \{ kind: 'not_yours' \}/.test(form));

for (const lang of ['en', 'es']) {
    const text = JSON.parse(read(`src/i18n/locales/${lang}.json`));
    check(`${lang}: the refused save has words of its own`, (text.account?.saveNotYours ?? '').length > 40);
}

check('the reviews placeholder never makes a phone page wider than the screen',
    /overflow: 'hidden' \}\}>\s*\{\[1, 2\]\.map/.test(read('src/components/provider/ReviewCarousel.tsx')));

for (const [test, file] of [['clinic-teams', 'control.sql'], ['claim-flow', 'exercise.sql']] as const) {
    check(`the ${test} database test covers 0095`,
        read(`supabase/tests/${test}/run.sh`).includes('0095_doctor_takes_back_control')
        && read(`supabase/tests/${test}/run.sh`).includes(file)
        && read(`supabase/tests/${test}/${file}`).includes('0095'));
}

if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nall clinic control checks passed');
