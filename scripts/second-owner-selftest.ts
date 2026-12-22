/**
 * A claim never adds someone to a listing's team without someone on it agreeing
 * (migration 0093, the guard from 0085 on its own).
 *
 *   npx tsx scripts/second-owner-selftest.ts
 *
 * Reads the sources only: the database behaviour is checked in a throwaway
 * Postgres by `bash supabase/tests/claim-flow/run.sh`. No network.
 */
import { readFileSync } from 'node:fs';

let failures = 0;
function check(name: string, ok: boolean) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
    if (!ok) failures++;
}

const sql = readFileSync('supabase/migrations/0093_second_owner_guard.sql', 'utf8');
const held = readFileSync('supabase/migrations/0085_claims_and_contacts.sql', 'utf8');
const panel = readFileSync('src/components/admin/ClaimsPanel.tsx', 'utf8');
const db = readFileSync('supabase/tests/claim-flow/run.sh', 'utf8');

const guard = /if exists \(select 1 from public\.provider_owners o\s+where o\.provider_id = c\.provider_id and o\.user_id <> c\.user_id\)\s+and \(not coalesce\(\(p_checks ->> 'existing_owner_consent'\)::boolean, false\) or coalesce\(char_length\(v_note\), 0\) < 20\) then\s+raise exception 'owner_consent_required'/;
check('0093 refuses a second person without an owner\'s agreement and a note', guard.test(sql));
check('0085 (held) keeps the same guard, so applying it after 0093 loses nothing', guard.test(held));
check('0093 locks the listing while deciding', /from public\.providers where id = c\.provider_id for no key update/.test(sql));
check('0093 keeps the live checks (ID, credential, contact or reason)',
    /'check_id_required'/.test(sql) && /'check_credential_required'/.test(sql) && /'contact_or_reason_required'/.test(sql));
check('0093 says 0085 must come after it', /apply it after this one, never before/.test(sql));
check('Admin > Claims shows the agreement box whenever the listing has owners',
    /\(contact\?\.has_team \|\| d\.owners\.length > 0\) && \(\s*<label><input type="checkbox" checked=\{checks\.existing_owner_consent/.test(panel));
check('the database test applies 0093 before 0085', /0081_claim_auto_approval 0093_second_owner_guard (?:\d{4}_\w+ )*\$last/.test(db));

if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nall second-owner checks passed');
