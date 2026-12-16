# UAT (pre-production) for Med Society

> **Draft. Med Society UAT is not set up yet. Do not deploy.** The open questions at the end need answers first. Comment on this PR or propose changes in it.

## What UAT is

UAT is our pre-production copy of the site. When you build a feature on a branch, you deploy that branch to UAT so the team (and later, testers) can try it on a real address before it goes to production. Production is never touched by a UAT deploy.

How it works: UAT is its own Vercel project (for example `medsociety-marketplace-uat`). Its "production" address is the UAT address, so it is not hidden behind Vercel's login. The site's own gate is the only lock.

UAT always shows the last branch someone deployed. There is one UAT, so we take turns (see "Who holds UAT").

## What you need

- Node and npm, git, python3
- The Vercel CLI (`npm i -g vercel`), logged in to the DropDev team (see open question 1)
- A `.env.uat.local` file in the repo root (gitignored, never commit it). Ask David for the values:

```
UAT_URL=https://<uat address>
UAT_PROJECT_ID=<the UAT project id, not production>
UAT_ORG_ID=<DropDev team id>
UAT_SCOPE=<DropDev team scope>
UAT_DEMO_CODE=<only if the site has a PIN gate>
```

- `.vercel/project.json` from `vercel link` to the **production** project. The script uses it to make sure it never deploys to production by mistake.

## Who holds UAT

Before you deploy, post in Discord #healthatlas-medsociety: `UAT: <branch>@<short sha>, <what to test>`. When you are done, post `UAT free`. If someone holds it, wait or ask them.

## Deploy a branch

```bash
git checkout <your-branch>
git status            # must be clean: commit first
scripts/uat-deploy.sh . -- <check command>
```

The script:
1. Refuses if your tree has uncommitted changes or untracked files (Vercel uploads every file in the folder, so a stray export or note would go up too) (use `--allow-dirty` only for a quick look, and say so in Discord). Gitignored files are not covered by that check, so `.vercelignore` keeps `.env*.local` (including `.env.uat.local`) off the upload.
2. Refuses if `.vercel/project.json` is missing or if the UAT project id is the production one.
3. Refuses if `.env.uat.local` contains production-only secrets (service role key, GHL, Resend, cron secret).
4. Deploys the branch to the UAT project, waits for the address, and fails if Vercel's login is in front.
5. Runs your check with `BASE_URL` (and `DEMO_CODE`) set to UAT, if you gave one. Report its exit code.

## Roll back

Check out the previous commit (or `main`) and deploy again. Post the new `branch@sha` in Discord.

## Rules

- No real patient data in UAT, ever. Test data only.
- UAT never sends texts, WhatsApp or email to real people, and never runs scheduled jobs (no `CRON_SECRET` on UAT).
- Never commit `.env*` files. Never paste UAT links with access codes in public places.

## Propose a change

This doc and `scripts/uat-deploy.sh` are the one shared version. To change either, open a PR.

## Open questions (David decides; comment with your view)

1. **Who can deploy?** Vercel seats for each developer, David deploys on request, or a GitHub Action deploys a `uat` branch.
2. **Which database?** A separate Supabase project or branch with synthetic data. Never production, never patient data.
3. **Which keys does UAT get?** Proposed: no service role key, no GHL, Resend only to internal addresses, no `CRON_SECRET`, low AI budget.
4. **What gate?** Per-person links or an allowlist rather than one shared PIN, plus a no-index build.
5. **Acceptance check and sign-off:** a check script that takes `BASE_URL`, and who says "ready for production".
