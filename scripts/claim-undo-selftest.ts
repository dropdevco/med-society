/**
 * Admin > Claims can undo an approval a person made (migration 0092), as it
 * already could an auto-approval (0081).
 *
 *   npx tsx scripts/claim-undo-selftest.ts
 *
 * Reads the sources only: the database behaviour itself is checked in a
 * throwaway Postgres by `bash supabase/tests/claim-auto/run.sh`. No network.
 */
import { readFileSync } from 'node:fs';

let failures = 0;
function check(name: string, ok: boolean) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
    if (!ok) failures++;
}

const sql = readFileSync('supabase/migrations/0092_undo_person_approval.sql', 'utf8');
const api = readFileSync('src/lib/adminApi.ts', 'utf8');
const panel = readFileSync('src/components/admin/ClaimsPanel.tsx', 'utf8');
const db = readFileSync('supabase/tests/claim-auto/run.sh', 'utf8');

check('0092 is admins only', /perform public\._admin_guard\(\);/.test(sql) && /revoke all on function public\.admin_claim_undo\(uuid, text\) from public, anon;/.test(sql));
check('0092 refuses auto-approvals and claims nobody reviewed', /c\.reviewed_by is null/.test(sql) && /reviewer_checks ->> 'auto'/.test(sql) && /'not_person_approved'/.test(sql));
check('0092 needs a reason and keeps the documents a year', /< 10 then raise exception 'reason_required'/.test(sql) && /interval '365 days'/.test(sql));
check('0092 keeps team members a person approved', /k\.status = 'approved' and k\.reviewed_by is not null/.test(sql));
check('the admin API calls admin_claim_undo and sends the queued e-mail', /rpc<[^>]*>\('admin_claim_undo', \{ p_claim: id, p_reason: reason \}\)[\s\S]{0,80}pingClaimEmails\(\)/.test(api));
check('the panel offers it only on an approved claim a person decided',
    /c\.status === 'approved' && c\.reviewer_checks\?\.auto !== true && c\.reviewed_at && <PersonUndoSection/.test(panel));
check('the panel asks before undoing', /function PersonUndoSection[\s\S]*?confirmDialog\(/.test(panel));
check('the database test applies 0092 and runs its checks', /0092_undo_person_approval\.sql/.test(db) && /undo-person\.sql/.test(db));

if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nall claim-undo checks passed');
