# Messaging on AWS

How the messaging database and API run on AWS for the pilot ([ADR 0023](../../docs/adr/0023-messaging-hosting-on-aws.md)): one CloudFormation stack in us-west-2 (Oregon), a small second one in us-east-1 for the outside health check and permission alerts, and a few scripts that use the AWS CLI. Nothing here holds a secret, and nothing is created in AWS until you run `stack.sh`.

**Creating the stack starts paid services, about $29–33 a month while running and about $6 while stopped. Tell David before creating it.**

## What it creates

| Piece | What | Monthly (14 Dec 2026 prices) |
|---|---|---|
| Database | RDS PostgreSQL 17, db.t4g.micro, one zone, 20 GB gp3, encrypted, 7 days of backups, private, encrypted connections only | $14 |
| API server | EC2 t4g.micro (ARM), Amazon Linux 2023, the API behind Caddy (HTTPS, Let's Encrypt), only port 443 open, reached by Session Manager (no SSH) | $6.77 |
| Fixed address | So the DNS record survives stop and start | $3.65 |
| Audit trail | CloudTrail for every action in the account, kept 6 years | about $0 |
| Threat detection | GuardDuty, with database sign-in monitoring | $2–5 |
| Alerts | E-mail for GuardDuty findings and sensitive changes; a budget alert at 50% and 100% | $0 |
| Stop at the budget | While testing, passing the monthly budget ($50) stops the server and the database (a small Lambda function); never once alerts are live | $0 |
| Settings | Parameter Store under `/medsociety/messaging/` (the GHL token, and Google's secret and key, encrypted) | $0 |
| Monitoring | The API's log in CloudWatch, kept a year (request ids and routes, never text); alarms by e-mail for the server, its disk, the database's storage and CPU, failing deletions, failing or held-back alerts, and server errors; the server is moved to healthy hardware by itself if AWS's fails | about $0 (free allowance: 10 alarms, 5 GB of logs a month) |
| Health check (us-east-1, `health.sh`) | Route 53 asks `https://<API address>/v1/health` over HTTPS every 30 seconds and e-mails if it stops answering; the same stack e-mails account-wide permission changes (users, keys, roles, policies, MFA) | $1–2 |

The API signs in to the database with the server's AWS identity (no password on the server). Encryption uses AWS-managed keys.

## First time

You need:
- the AWS CLI, signed in to DropDev's account;
- the [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html);
- Docker (for `psql`).

Before any real patient data, accept the AWS Business Associate Addendum in AWS Artifact. That moves the account to paid billing, which is why the budget alert comes with the stack.

0. `cp messaging/infra/target.env.example messaging/infra/target.env` and fill it in. It holds:
   - the AWS profile and the account's id;
   - the region;
   - the API address;
   - the alert e-mail.

   It is ignored by git, so the account id stays out of this public repository. Every script refuses to run while a value is still a placeholder, or when the profile is signed in to another account.
1. `bash messaging/infra/stack.sh`. It shows the account, region, address and e-mail, asks you to confirm, then asks for a database admin password (20+ characters). Save the password in the password manager first; nothing else keeps it. It takes about 15 minutes.
2. Confirm the subscription e-mail AWS sends to the alert address.
3. Add a DNS **A** record for the API address, pointing at the `ApiAddress` the script prints. Caddy gets its certificate on its own once the record resolves.
4. `bash messaging/infra/settings.sh`: the Supabase URL and public key, the site URL, and whether alerts are sent. If they are, it also asks who hears what is meant for a clinic (`team`: MedSociety's own address, which it asks for; `clinic`: each clinic's contacts), the GHL token and a test e-mail and test phone; a blank answer removes that test recipient (anything else must be a real address or number, or no alert setting is changed; the API also refuses to start on an unusable one), and turning alerts off removes both, so a test recipient is never left behind to receive every real alert. It asks everything before writing any alert setting, turns alerts off before changing test recipients and on only as the last step (so a failure part-way leaves them off), and stops with an error if AWS refuses to remove one. Leaving both test answers blank means real alerts to clinics and patients, so it asks you to type `live` first. `status.sh` says when alerts are in test mode (never the addresses).
5. `bash messaging/infra/migrate.sh`: applies `messaging/db/migrations` and the API's sign-in role (`rds-roles.sql`) through an encrypted tunnel. psql asks for the admin password. It applies the `.sql` files exactly as they are in the current commit (never the copies on disk), refuses uncommitted changes or untracked (including ignored) `.sql` files, asks you to type `yes` when the commit isn't on `origin/main` (merged after review), refuses when port 15432 is already in use (a tunnel left open) or is taken by anything but its own tunnel, has psql check the certificate is for this stack's database (`verify-full`, by its endpoint name), closes its tunnel when it ends (also on Ctrl-C or Ctrl-\) and warns if the port stays open, runs everything in one transaction (a failure changes nothing), and records each run in `messaging.applied_migrations` (file, SHA-256, commit), warning when a file already applied has changed. Once 0001 is on RDS, changes to its tables go in new migrations (0002 and on): `create table if not exists` never alters a table that exists.
6. `bash messaging/infra/release.sh`: builds the API, uploads it and starts it.
7. `bash messaging/infra/status.sh`: everything running, and the API answering 200 at `/v1/health`.
8. `bash messaging/infra/health.sh`: creates the outside health check and the permission alerts in us-east-1, once the API answers 200. Confirm the second subscription e-mail AWS sends (the first was for us-west-2).
9. In Vercel, set `VITE_MESSAGING_API_URL=https://<API address>` for the **Production** environment only (and `VITE_MESSAGING=on`, set since the release on 30 Dec 2026). Preview deployments then have no messaging API and show messages as temporarily unavailable, so a preview never writes to the pilot's database. Development uses the local database (`npm run messaging:dev`). `vercel.json` already allows `https://messaging-api.medsociety.one` in the CSP; change both if the address differs.

From here on, every database change is a new numbered migration (ADR 0017): `0001` to `0006` are in production and are no longer edited in place, nor is any other file once `migrate.sh` has applied it.

## Day to day

| Command | What it does |
|---|---|
| `bash messaging/infra/stop.sh` | Stops the server and the database between tests, and silences the alarms and the outside health check (security alerts stay on) (while stopped, patients' deletions wait: they run at the next start), and keeps the database stopped (AWS starts a stopped database after 7 days; a daily schedule stops it again). The site shows messages as temporarily unavailable meanwhile. **Never during the pilot;** to stop messaging during the pilot, pause it |
| `bash messaging/infra/start.sh` | Starts both (the database takes 5–10 minutes), turns the keep-stopped schedule off, and turns the alarms and the health check back on once the API answers. Starts paused if it was paused |
| `bash messaging/infra/autostop.sh on` or `off` | Whether passing the budget stops the server and the database by itself. On when the stack is created. **Turn it off before the pilot** (see [Stopping at the budget](#stopping-at-the-budget)) |
| `bash messaging/infra/status.sh` | Database, server, schedule, whether it stops at the budget, the saved pause, alert and Google Calendar settings (alerts live or test mode; the API uses them from its next start), what the API answers, which alarms are going off, and whether their e-mails are on |
| `bash messaging/infra/pause.sh` | Pauses messaging without stopping AWS: the site shows "Messages are temporarily unavailable", nothing is read or written, and the hourly sweeps keep running. For when something is wrong. Restarts the API (a few seconds). The outside health check then alarms (the API answers 503), as a reminder that messaging is off |
| `bash messaging/infra/resume.sh` | Turns messaging back on; the site notices within 30 seconds |
| `bash messaging/infra/google-calendar.sh on` or `off` | Whether clinics can connect their Google Calendar (see [Google Calendar](#google-calendar)) |
| `bash messaging/infra/release.sh` | A new version of the API |
| `bash messaging/infra/release.sh --restart` | Restarts the API (after `settings.sh` or `google-calendar.sh`) |
| `bash messaging/infra/stack.sh` | Applies changes to `messaging.yaml` (keeps the password and settings) |
| `bash messaging/infra/health.sh` | Applies changes to `messaging-health.yaml` |

To look at the server: `aws ssm start-session --region us-west-2 --target <ApiServerId>`. The API's log is `/var/log/messaging/api.log` on the server (a week, rotated daily) and the log group `/medsociety/messaging/api` in CloudWatch (a year); it holds request ids, routes, statuses and each alert's result (with the clinic's listing id), never message text, addresses or tokens. To see the alerts themselves, use Admin → Message alerts on the site. `journalctl -u messaging-api` shows only starts and stops.

A stack update that brings a newer Amazon Linux image replaces the server. It holds no data, so run `release.sh` again afterwards.

## Stopping at the budget

When the month's actual spending in the account passes the budget (`MonthlyBudgetUsd`, $50), AWS Budgets tells a small function, which does what `stop.sh` does: stops the server and the database, and turns on the schedule that keeps the database stopped. It e-mails the alert address what it did. `start.sh` brings everything back.

- **It is not a hard cap.** AWS's billing figures run hours behind, and a stopped setup still costs about $6 a month. It stops only messaging; anything else in the account keeps running.
- **Once a month.** After `start.sh` it doesn't stop by itself again until the next month, so find the cause first.
- **Never with real patients.** It stops nothing while alerts are live (`settings.sh`, `live`), when it is off, or when it can't read the settings; it e-mails instead. Still turn it off before the pilot, since real patients could write before alerts are live.
- **The alarms stay on,** unlike with `stop.sh`, so expect their e-mails (the server, the outside health check) after an automatic stop.
- **Checks:** `python3 messaging/infra/autostop-selftest.py` (no AWS, no network).

## Releasing live updates (once)

The database first, then the API, then the site ([what they are](../README.md#live-updates)). From the branch, with nothing uncommitted:

1. `bash messaging/infra/status.sh`: everything is running and no alarm is going off.
2. `bash messaging/infra/migrate.sh`: applies `0007_live_updates.sql`, and `0008_visits.sql`, `0009_hours_and_services.sql` and `0010_calendar.sql` if they are merged by then. The API that is running works with all four.
3. `bash messaging/infra/release.sh`. The site that is live goes on asking every 4 seconds, and its alerts are still held back while someone looks.
4. `curl -N -H "Authorization: Bearer <a test account's token>" https://<API address>/v1/live` shows `event: ready` at once and a `:` every 5 seconds. This proves that Caddy passes each line on as it comes, which is not tested before AWS.
5. Merge, and wait for Vercel. With two test accounts, a message shows on the other screen within a second or so.

To go back: the old site and the old API both work with the new database. The new site with the old API asks every 30 seconds, so take the site back first.

## Releasing appointments (once)

Messaging is on for the public and stays on. Merging the appointments branch puts its pages on the live site at once, so the database and the API go first.

**The privacy notice changes with it.** The new one covers appointments too. For a week after `migrate.sh`, the old one still counts for messages, so patients can write on the old site until the new one is out. The new site asks everyone for the new notice, and an appointment needs it from the start ([ADR 0019](../../docs/adr/0019-messaging-consent.md)).

**Before the day**
- The notice's words are final: `npx tsx scripts/messaging-consent-selftest.ts` passes. Merging publishes them; any later edit is an update that everyone is asked to review ([how](../README.md#updating-the-terms)).
- The AWS Business Associate Addendum is accepted.
- The pull request is reviewed, its checks pass and it is up to date with `main`.
- `bash messaging/infra/autostop.sh off`.

**On the day,** from the branch, with nothing uncommitted:
1. `bash messaging/infra/status.sh`: everything is running and no alarm is going off.
2. `bash messaging/infra/migrate.sh`. It says the commit isn't on `origin/main` yet; type `yes`. If it warns that `0001` or `0004` changed, stop and look.
3. `bash messaging/infra/release.sh`. The API restarts, which takes a few seconds.
4. Merge the pull request, and wait until Vercel's production deployment is ready.
5. `bash messaging/infra/status.sh`: the API answers 200.
6. On the live site, with the demo clinic and two test accounts: a patient who agreed before sees what changed in the notice, agrees again and sends a message; the clinic sets up its appointments; the patient asks for one; the clinic confirms it; the patient cancels it. Admin → Message alerts shows each alert as sent.
7. Hide the demo clinic again.

**If something goes wrong**
- `migrate.sh` fails: the database is as it was, and nothing was released.
- Later: the old API and the old site both work with the new database, so you can stop at any step or go back. Finish within the week; after it, the old site can no longer record an agreement.

Google Calendar can stay off through all of this and be turned on any day after (below).

## Google Calendar

Off until you turn it on ([ADR 0026](../../docs/adr/0026-google-calendar-busy-times.md)). It costs nothing in AWS. You need the Google project's web client ([steps](../README.md#google-calendar)), with `https://<the site>/appointments/google` as an authorized redirect address, and migration `0003_google_calendar.sql` applied (`migrate.sh`).

**The live site has a Google project of its own**, not the one used for testing: [Google's rules](https://developers.google.com/identity/protocols/oauth2/production-readiness/policy-compliance) ask for separate projects, and a live client can't list `localhost`. Make it under a company account, turn on the Google Calendar API, set the consent screen to External with the site's home page and privacy policy, and give its web client only the live redirect address. While it is in Testing, only the accounts on its list can connect (up to 100) and [each connects again every seven days](https://support.google.com/cloud/answer/15549945). To open it to every clinic, publish it; its scopes page shows whether Google counts our two permissions as sensitive. If so, Google checks the app, which [can take up to 10 days](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification). Calendars connected through the test project don't carry over.

- **On:** `bash messaging/infra/google-calendar.sh on`, with the server running. It shows the redirect address to add at Google (now `https://medsociety.one/appointments/google`, without `www`: the site's address in `settings.sh`; the live site then sends people on to `www` with Google's answer intact), and asks for the client's ID and secret (hidden, saved encrypted). It checks both, and the address, with Google before saving anything. Then it makes the key that seals clinics' connections the first time and keeps it from then on, and works the return address out from the site's. A server made before this feature is taught to pass the four settings on, since a stack update doesn't run its setup script again. Then `release.sh --restart`.
- **Off:** `bash messaging/infra/google-calendar.sh off`, then `release.sh --restart`. Clinics' connections stay, sealed, for when it is on again.
- `status.sh` says whether it is on. The API refuses to start with only one of the ID and the secret, so if the script stops part-way, run it again before a restart.
- **Checks:** `npx tsx scripts/messaging-infra-selftest.ts` (no AWS, no network).

## Security checks

- **Monthly, and before the pilot,** run [Prowler](https://github.com/prowler-cloud/prowler) with read-only credentials: `prowler aws --region us-west-2 --compliance hipaa_aws`. Fix or record every high finding.
- **Someone named reads the alert e-mails** (GuardDuty findings of medium severity or higher, any use of the root user in this region, sensitive changes: network rules and routes, the database and its snapshots and exports, the audit trail, GuardDuty's settings, S3 access; account-wide permission changes; and the monitoring alarms: the API unreachable, the server, its disk, the database, failing deletions and alerts, server errors). Each alarm says what it watches; the API's log in CloudWatch says which requests, by request id. Creating or updating a stack sends a permission-change e-mail or two (it makes roles): that one is expected.
- **What the alerts don't cover yet** is listed in the private review notes (ask Isaac). Protect the root user with MFA and keep its keys deleted.
- Turn on MFA for every AWS sign-in, and don't use the root account day to day.

## If something exists already

- **A GuardDuty detector already in the region:** stack creation fails. Delete the `Detector` resource from the template, or remove the old detector.
- **Another CloudTrail trail in the account:** the first trail's management events are free, but a second one's are billed. Remove the `Trail` from the template if the account already has one.
- **Deleting the stack** keeps a final database snapshot, keeps the release and audit buckets, and keeps the API's fixed address (`Retain`). Deletion protection on the database has to be turned off first. **Delete that final snapshot within 7 days** (or once its data is safely elsewhere): the privacy notice tells patients that deleted information stays in backups for at most 7 more days, and a kept snapshot would hold it for good. Before releasing the address, **delete the DNS A record for the API's name** (`ApiDomain`): an address released while the name still points at it can go to someone else, who could then get a certificate for that name, and the site would send them sign-in tokens and messages. Then `aws ec2 release-address --profile <AWS_PROFILE> --region <MESSAGING_REGION> --allocation-id <its id>` (both from `target.env`). The kept address costs $3.65 a month until released, and a new stack gets a new one.
- **Limit who can issue certificates for the API's name:** a CAA record allowing only Let's Encrypt (`0 issue "letsencrypt.org"`) on the API's own name (`ApiDomain`, e.g. `messaging-api.medsociety.one`), not on `medsociety.one` itself, which would bind every other subdomain to Let's Encrypt too. Caddy is set to use only Let's Encrypt (`acme_ca` in the template), so the record never blocks a renewal. Add it with the A record. Changing the template's Caddy settings reaches a running server only when it is replaced: a stack update with a changed setup script stops and starts the API server (a short outage) without running that script again. To apply a Caddy change, replace the server, or edit `/etc/caddy/Caddyfile` on it the same way and restart Caddy.
