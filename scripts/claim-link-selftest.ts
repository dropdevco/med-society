/**
 * The profile's "Claim it" links follow who runs the listing, not its plan.
 *
 *   npx tsx scripts/claim-link-selftest.ts
 *
 * `showClaimLink` decides; the last checks read the page sources to make sure
 * both links still go through it, and that migration 0091 grants the check to
 * signed-out visitors. No network, no secrets.
 */
import { readFileSync } from 'node:fs';
import { showClaimLink } from '../src/utils/claimLink';

let failures = 0;
function check(name: string, ok: boolean) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
    if (!ok) failures++;
}

check('a free listing nobody runs invites a claim', showClaimLink(false, 'basic'));
check('a free listing someone runs does not', !showClaimLink(true, 'basic'));
check('a paid listing nobody runs (an admin set the plan) still invites one', showClaimLink(false, 'featured'));
check('while asking, no link (an owned listing never flashes one)', !showClaimLink(undefined, 'basic'));
check('no answer (0091 not applied): the plan decides, free → link', showClaimLink(null, 'basic'));
check('no answer (0091 not applied): the plan decides, paid → no link', !showClaimLink(null, 'promoted'));

const view = readFileSync('src/components/provider/ProviderView.tsx', 'utf8');
const clinic = readFileSync('src/components/provider/ClinicView.tsx', 'utf8');
const sql = readFileSync('supabase/migrations/0091_listing_has_team.sql', 'utf8');
check('ProviderView asks listing_has_team and decides with showClaimLink',
    /showClaimLink\(useListingHasTeam\(provider\.id\), provider\.tier\)/.test(view));
check('neither claim link is gated on the plan any more',
    !/tier === 'basic'[^\n]*\n[^\n]*\/claim\//.test(view) && !/tier === 'basic'[^\n]*\n[^\n]*\/claim\//.test(clinic));
check('ClinicView shows its claim link only when claimable', /\{claimable && \(\s*<Link to=\{`\/claim\//.test(clinic));
check('0091 lets signed-out visitors ask', /grant execute on function public\.listing_has_team\(uuid\) to anon/.test(sql));
check('0091 says only whether, never who', /select exists \(select 1 from public\.provider_owners/.test(sql));

if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nall claim-link checks passed');
