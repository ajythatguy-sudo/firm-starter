# Firm Starter

**Build and investigate a simulated futures evaluation program.** Created by [Ash J Yaw](https://github.com/ajythatguy-sudo) and released under the [MIT License](LICENSE).

[Download the project](https://github.com/ajythatguy-sudo/firm-starter/archive/refs/heads/main.zip) · [Operator handbook](docs/Firm-Starter-Handbook.pdf) · [Developer reference](docs/Firm-Starter-Reference.pdf) · [Explore the platform](platform/)

## Why I built this

I co-founded a futures trading firm and built the software that ran it. We generated **$777,000 in revenue in under six months**. The business ultimately failed, and we shut it down.

One problem I still think about is what happens when a trader asks for a payout and the numbers don’t agree. At the firm, I had to reconstruct profit and loss from individual trades after older events expired from a cache. I checked the result against the broker’s balance and made the source of each calculation visible to the person reviewing the request.

I built Firm Starter so you can try that kind of investigation yourself. The demo uses fictional accounts and trades. Start with the two payout requests below and see why one can move forward while the other needs a closer look.

## Start in 60 seconds

Download and unzip the project. Open **[Pilot-Firm-Demo.html](Pilot-Firm-Demo.html)** locally in your browser. The single file includes the interface and fictional records. It runs offline. Reload the page to restore the opening state.

1. In **Payout review**, open **P-900**. Inspect the $950 request, run the review and check the evidence before approving. Marking it paid changes only the simulated ledger.
2. Compare **P-901**, a $600 request. Check the shared destination and device, then compare the synchronized fills. See what keeps the request on hold.
3. Switch to **Trader view** to inspect the trading history, return to the operator view to investigate the account, and open **Settings** to change the brand.

The [illustrated handbook](docs/Firm-Starter-Handbook.pdf) includes a recording outline, banking questions, a provider checklist, worked examples and links to source policies. The [353-page source reference](docs/Firm-Starter-Reference.pdf) includes workflow diagrams, 453 API paths, 529 HTTP method exports, 77 platform pages and 6,848 named functions and methods, including tests. Download the PDF to use its bookmarks and source links.

## Keep your changes locally

Use Node.js 22.13 or newer with npm. The root application uses built-in Node modules, including SQLite. No package installation or API credentials are needed for the simulator.

```sh
npm test
npm start
```

Open [localhost:4173](http://127.0.0.1:4173). The server binds to loopback and keeps local state in `data/demo.sqlite`. Use fictional data only. The role switch is a demonstration control. Keep the simulator off public networks.

## What is included

| Area | Start here | What to look for |
| --- | --- | --- |
| Rule engine | [evaluate.mjs](lib/evaluate.mjs) | Profit targets, loss boundaries, position limits, trading days, consistency and payout eligibility |
| Fraud review | [fraud.mjs](lib/fraud.mjs) | Identity and payment overlap, matching and opposing trades, evidence for staff review |
| Operations | [operations.mjs](lib/operations.mjs) | Account transitions, payout decisions, support and audit history |
| Optional model review | [review.mjs](lib/review.mjs) | Offline results and an opt-in advisory adapter for OpenAI or Anthropic |
| Web application | [App Router](platform/src/app/) | Storefront, checkout, trader dashboard, identity, admin, support, affiliate and API routes |
| Account lifecycle | [Application services](platform/src/lib/) | Billing, account grants, trade ingestion, evaluation, resets, risk checks and receipts |
| Admin portal | [Admin components](platform/src/components/admin/) | Investigations, settlement health, charges, disputes, refunds, promotions, reporting and staff access |
| Background work | [Services](platform/services/) and [scheduled handlers](platform/src/app/api/cron/) | Bot workflows, provider control checks and reconciliation |
| Tests | [Simulator](test/) and [platform](platform/tests/) | Rule boundaries, workflow regressions and provider-specific checks |

## Work on the full application

The `platform/` directory is a separate Next.js and TypeScript codebase with its own lockfile. Use an isolated development environment. Read [the setup notes](platform/README.md) before running provider-dependent features. The simulator and the platform have separate stores, configurations and run commands.

- Edit [brand.ts](platform/src/config/brand.ts), replace the sample graphics and review all public copy, legal terms, email templates, offers, payouts and limits. The simulator’s settings apply only to the simulator.
- There is no supplied environment file, production database, private key, provider account or live customer data. Some code reads environment **names** at runtime. Store your own approved settings outside version control.
- The source includes provider-specific implementations. Their presence grants no vendor, banking, brokerage, payment or market-data rights. Confirm that each provider accepts your exact activity before connecting anything. Keep transfers, sales, automated actions and scheduled work off during development.
- The local simulator has automated coverage. Full platform builds, live payment flows, provider connectivity and deployment readiness require separate validation. This project is an educational starting point with no production certification.

## License

Copyright © 2026 **Ash J Yaw**. You can use, change, distribute and sell copies under the [MIT License](LICENSE). Keep the copyright and permission notice in all copies or substantial portions. The bundled Great Vibes font has its [own license](platform/public/fonts/GreatVibes-OFL.txt). Third-party services and marks remain subject to their own terms.

