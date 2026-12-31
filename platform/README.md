# Platform setup

This directory is the full web application. For a walk-through that needs no database or integrations, open [the offline demo](../Pilot-Firm-Demo.html) from the downloaded archive. Read [the handbook](../docs/Firm-Starter-Handbook.pdf) and [the source reference](../docs/Firm-Starter-Reference.pdf) alongside the code.

## Local development

Use a disposable workspace, Node.js 22.13 or later, and npm. Start from the repository root.

```sh
cd platform
npm ci
npm run verify:tradesea-coming-soon
npm run dev
```

Inspect the development server at [localhost:3000](http://localhost:3000). A successful page load only checks that page. Authentication, data reads, checkout and admin routes have independent prerequisites. Treat this as a source release until your environment passes the checks below.

1. **Set your identity.** Review [brand settings](src/config/brand.ts), [public assets](public/), metadata, navigation, transactional emails and [rules](src/lib/accountRules.ts). Search the tree for the sample firm name and reserved example domains. Publish only claims you can substantiate.
2. **Map storage.** Examine [db.ts](src/lib/db.ts), especially `ensureSchema`, and the [payout write client](src/lib/payout-write-db.ts). The primary driver is `@vercel/postgres`. Use a compatible isolated PostgreSQL instance. Inspect every schema change before connecting. Check the Redis and rate-limit adapters against a disposable namespace. Never point integration tests at production.
3. **Configure authentication separately.** Inspect [session code](src/lib/auth.ts), [admin authorization](src/lib/admin-auth.ts), [support checks](src/lib/support-auth.ts) and [cron access](src/lib/cron-auth.ts). Issue your own independent secrets through your development secret manager. Any `NEXT_PUBLIC_` value must be safe to expose to a browser. Check for variables consumed implicitly by SDKs as well as direct reads in the reference.
4. **Keep side effects isolated.** Use mock endpoints, sandbox accounts or blocked outbound traffic. Review each provider adapter before supplying even test credentials. Test signed callbacks and duplicate deliveries before enabling payments. Verify that retries never issue an extra grant, reversal or transfer. Review [sales controls](src/lib/sales-shutdown.ts) separately from [pipeline controls](src/lib/pipeline-switch.ts).
5. **Check the operator experience.** Rehearse one passing account, a breach, an investigation, a refunded order and a held payout. Check the trader view after each decision. Verify that a second trader cannot view the first trader’s records. Record what happened in the audit trail.
6. **Test independent services separately.** The [bot](services/discord-bot/) and [control probe](services/rithmic-control-probe/) have their own dependencies and privileges. Inspect their package files, deployment inputs and external actions. The [schedule example](deployment/vercel.example.json) is deliberately separate. Review each job before installing a schedule.

## Checks for your environment

```sh
npm run test:smoke
npm test
npm run build
```

Run these from this directory after setting up an isolated test environment. Some integration suites need additional services or test-specific inputs. Inspect skipped tests and keep a record of what ran. Test provider reconciliation with timeouts, stale snapshots, duplicate webhooks and partial failures. Run dependency and security reviews before exposing a server. Exercise backup restoration and payment holds before any real rollout.

Use the source reference’s bookmarks to find a route, function or configuration name. The reference follows direct code reads and static declarations. Review package-specific configuration, build-time inputs, SQL migrations and vendor agreements separately. No credentials or contractual permissions are distributed.

