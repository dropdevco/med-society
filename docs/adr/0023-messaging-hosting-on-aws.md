# 0023. Messaging runs on one small server and a Postgres database in AWS, with low-cost security choices

Status: Accepted for development · Owner: Isaac · 15 Dec 2026 · Builds on [ADR 0017](0017-messaging-own-database.md) · Setup: [messaging/infra/README.md](../../messaging/infra/README.md)

## Context

ADR 0017 put messages in their own Postgres on the company's AWS account, without saying how. The cost breakdown (3 Dec) assumed the API would run as Lambda functions. The API we built keeps who has a conversation open and who is typing in memory, and runs the hourly auto-close itself, so it wants one always-on process. The pilot is small (one region, about 100 users), money is tight, and the setup has to be turned off between tests and on for the pilot. Prices below are AWS's own price lists for us-west-2, checked on 14 Dec 2026.

## Decision

**Where it runs (us-west-2, Oregon)**

- **Database:** RDS for PostgreSQL 17, db.t4g.micro, one availability zone, 20 GB gp3, encrypted, 7 days of backups, not reachable from the internet, encrypted connections only. About $14 a month.
- **API:** one EC2 t4g.micro (ARM) running the API behind Caddy, which serves HTTPS with a free Let's Encrypt certificate. Only port 443 is open; administrators reach the server through AWS Session Manager, never SSH. About $6 a month, plus $3.65 for its fixed public address.
- **The site calls the API at its own address** (`https://messaging-api.medsociety.one` until decided otherwise), straight from the browser. Requests are not routed through Vercel, which holds no agreement for health information.

**Low-cost choices that keep the same protection**

- **AWS-managed encryption keys** (free) instead of our own ($1 each). Same encryption; we give up per-key rules and instant revocation, which a pilot doesn't need.
- **No database password on the server.** The API signs in to the database with the server's AWS identity (IAM authentication), a pass valid 15 minutes. The admin password lives in a password manager only.
- **Settings in Parameter Store** (free) instead of Secrets Manager ($0.40 each): the GHL token encrypted, the Supabase address and public key as plain values. No automatic rotation; a leaked token is replaced by hand.

**Security monitoring for the pilot**

- **CloudTrail** (free): every action in the account, kept 6 years.
- **GuardDuty** (about $2–5): alerts on real threats, such as stolen credentials and odd database sign-ins, and on any use of the root user in the region (its own rule, since GuardDuty rates that low).
- **E-mail alerts** for sensitive changes in the region (network rules, the database, logging, GuardDuty itself), and a **budget alert**. While testing, passing the budget also stops the server and the database (22 Dec 2026); never with real patients, whose urgent messages would go unseen.
- **Prowler** (free, open source) run before the pilot and once a month, in place of Security Hub and AWS Config (about $5–7 together). They can be switched on when US providers join or the setup grows.
- A named person reads the alerts.

**Turning it off between tests**

- Scripts stop and start the database and the server. Stopped, it costs about $6 a month (storage and the fixed address). A daily schedule stops the database again, because AWS restarts a stopped database after 7 days; starting turns that schedule off.
- During the pilot it stays on all the time: patients write at any hour, alerts must go out and the 30-day auto-close must run.

## Alternatives considered

- **Lambda for the API (the 3 Dec estimate).** Cheaper by about $13 a month, but the in-memory "who's looking" and the hourly sweep would move to the database or a scheduler, and a Lambda reaching both the private database and the internet (Supabase, GHL) normally needs a NAT gateway at about $36 a month.
- **A load balancer for HTTPS.** About $16 a month more; Caddy on the server does the same for one server.
- **Routing API calls through Vercel (a rewrite).** One origin and no CORS, but every message would pass through Vercel.
- **Security Hub and AWS Config from day one.** Continuous checks; for a small setup written as code, a monthly scan is enough until it grows.

## Consequences

- **Cost:** about $29–33 a month running (about $25 core, $2–5 GuardDuty, $1–2 for the outside HTTPS health check; CloudWatch logs and alarms fit the free allowance at pilot size), about $6 stopped. Sign-up or Activate credits should cover the pilot. Paid services are flagged to David before the stack is created.
- **The AWS BAA is accepted before any real patient data is stored.** It moves the account to paid billing, so the budget alert goes on the same day.
- **One server, one zone:** if either fails, messaging is down until it is restored (backups, or re-creating the server from the template). A standby database is about $14 a month more when the pilot justifies it.
- **The API's origin is new to the site:** the site's CSP and the API's CORS list name it, and the API answers browsers from the site's address only.
- **0001_messaging.sql is applied to RDS for the first time** with this setup; from then on every change is a new numbered migration (ADR 0017).
