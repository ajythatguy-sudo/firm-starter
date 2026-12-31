import { BRAND } from '@/config/brand'

export interface FaqItem {
  q: string
  a: string
}

export const RULES_FAQ: FaqItem[] = [
  {
    q: 'Is this real money trading or simulated?',
    a: `All trading on ${BRAND.name} is SIMULATED. Your evaluation and funded accounts are simulated capital provisioned by Volumetrica on a CME-licensed dxFeed market-data feed — orders are placed in a simulator, not routed to a live exchange or broker. Payouts are paid by ${BRAND.name} from real money, based on your performance in the simulator, per the 90/10 profit split in the Trader Agreement. ${BRAND.name} is NOT a broker-dealer; you are NOT placing trades with your own capital and have no claim on real-market positions.`,
  },
  {
    q: 'What trading platforms can I use?',
    a: 'DeepCharts is included free with every account — in-browser charts and order entry on our CME-licensed dxFeed data. Your provisioning email has the credentials. For L2 / Depth-of-Market, upgrade to Deepdom for $50/mo from your dashboard → Upgrades. The CME market-data agreement is signed once on DeepCharts before live prices flow. WealthCharts is also available as an optional alternative platform — same CME-licensed data, same rules, and the same drawdown measurement (see the drawdown FAQs below).',
  },
  {
    q: 'How many trading days do I need for a payout?',
    a: `You need a minimum of 8 trading days with at least 6 winning days. Each winning day must have $130+ in profit. The per-cycle payout cap is set by your account size: minimum request $500, per-size gross cap of $1,000 (25K) / $1,500 (50K) / $2,000 (100K) / $2,500 (150K) — $900 / $1,350 / $1,800 / $2,250 net after the 90/10 split — and you may request up to 50% of your accumulated profit per cycle. The profit split applies to every payout: 90% of the requested amount lands in your bank and ${BRAND.name} retains 10%. Once you request a payout, your account resets to base stats — balance returns to its starting size, drawdown resets, and the trading/winning day counters return to 0 for a fresh cycle. On WealthCharts accounts with an intraday trailing drawdown (Gas, and Diesel funded on or after 2026-07-11), the balance itself stays where it is: the trailing floor on that platform is a provider-side high-water mark we cannot move, so resetting the balance down would place it below your own liquidation line. The cycle still resets — drawdown re-anchors and the day counters return to 0 — and your payout is unaffected.`,
  },
  {
    q: 'What happens to my account when I request a payout?',
    a: "Your account resets to base stats the moment you submit a payout request. Your account balance resets to its starting size ($25K / $50K / $100K / $150K), the trailing drawdown floor returns to its starting value, and the trading day counter, winning day counter, and high-water mark all return to 0. The current cycle's P&L is paid out and you start a new cycle from a clean slate. On WealthCharts accounts with an intraday trailing drawdown (Gas, and Diesel funded on or after 2026-07-11), the balance itself stays where it is: the trailing floor on that platform is a provider-side high-water mark we cannot move, so resetting the balance down would place it below your own liquidation line. The cycle still resets — drawdown re-anchors and the day counters return to 0 — and your payout is unaffected.",
  },
  {
    q: 'What is the difference between Standard, Activation, and Diesel (Instant Funded)?',
    a: 'All three plans are one-time purchases — no recurring monthly billing. Standard ($99/$119/$238/$298 for $25K/$50K/$100K/$150K): Pass the Gas evaluation, get funded automatically under Gas rules. Activation ($47/$97/$137 for $50K/$100K/$150K; not offered on $25K): Lower upfront price, pay a $129 activation fee after passing, funded under Gas rules. Diesel — Instant Funded ($197/$327/$427/$527 for $25K/$50K/$100K/$150K): Skip the evaluation entirely and start trading funded immediately, with a trailing intraday drawdown (the same drawdown style as Gas — NOT end-of-day) plus Electric\'s funded guardrails (30% consistency, 50% single-trade MAE, no daily loss limit).',
  },
  {
    q: 'Is there a time limit on the evaluation?',
    a: 'Yes — evaluation accounts have a 25-day lifespan. An evaluation deactivates 25 days after purchase if it has not been passed. A paid reset restarts the clock: you get a fresh 25 days from the moment of the reset. Pass your evaluation and get funded within those 25 days and the clock stops — funded accounts have no time limit. Diesel (instant-funded) accounts skip the evaluation and are not time-limited.',
  },
  {
    q: 'Can I hold positions overnight or over the weekend?',
    a: 'No. All positions must be flat by the daily futures session close on every account style, size, and phase. Holding a position overnight, or over the weekend, is a rule violation — the payout for that cycle will be denied. The trailing / end-of-day drawdown also applies the entire time a position is open.',
  },
  {
    q: 'Is there a daily loss limit?',
    a: 'No. There is no daily loss limit on any account style, size, or phase. On funded GAS and DIESEL accounts the only loss-limit rule is the trailing intraday drawdown ($1,000 / $2,000 / $3,500 / $5,000 for 25K / 50K / 100K / 150K). On funded ELECTRIC accounts the only loss-limit rule is the end-of-day trailing drawdown at those same ceilings. The evaluation has no daily loss limit on either style either.',
  },
  {
    q: 'What is the difference between Gas and Electric accounts?',
    a: 'Gas and Electric are two account styles with the same evaluation TARGETS — identical profit targets, the same 25-day window, the same contract limits, and NO consistency rule to pass on either — but a different DRAWDOWN STYLE from the evaluation onward. GAS uses a TRAILING intraday drawdown on both the eval and the funded account ($1,000 / $2,000 / $3,500 / $5,000 for 25K / 50K / 100K / 150K), has NO daily loss limit, NO consistency rule, and denies a payout if any single trade hits 30% of drawdown (MAE). ELECTRIC uses an END-OF-DAY TRAILING drawdown on both the eval and the funded account (same ceilings — the floor moves up only at session close, never intraday), has NO daily loss limit, and once funded requires 30% consistency on payouts and denies a payout if any single trade hits 50% of drawdown (MAE). Minimum trading/winning days, payout cadence, and profit split are the same on both.',
  },
  {
    q: 'What is Diesel?',
    a: 'Diesel is our instant-funded plan — you skip the evaluation entirely and start funded immediately. Diesel accounts use a TRAILING INTRADAY drawdown — the same drawdown style as Gas, NOT Electric\'s end-of-day drawdown — measured against your live account equity, including open positions. On top of that, Diesel carries Electric\'s funded guardrails: a 30% consistency rule on payouts, a 50% single-trade drawdown (MAE) limit, Electric\'s funded contract limits, and no daily loss limit. Diesel is priced as a one-time purchase ($197/$327/$427/$527 for $25K/$50K/$100K/$150K).',
  },
  {
    q: 'How does the Electric end-of-day drawdown work?',
    a: 'Electric accounts use an end-of-day trailing drawdown rather than the intraday trailing drawdown used on Gas and Diesel — on both the evaluation and the funded account. The drawdown DISTANCE is fixed at $1,000 / $2,000 / $3,500 / $5,000 for the 25K / 50K / 100K / 150K sizes, and the floor RATCHETS: it starts at starting balance minus that amount and trails your highest end-of-session balance — it moves up only at session close, never intraday, and never moves down. Gas trails intraday; Electric trails only at session close. The breach check is live on both platforms: falling below the current floor at any time fails the account — only the floor\'s movement is end-of-day. There is no daily loss limit on Electric — the end-of-day trailing drawdown is the only loss-limit rule.',
  },
  {
    q: 'Is there a consistency rule on Electric accounts?',
    a: 'There is NO consistency rule to PASS an Electric evaluation — just hit the profit target without breaching the end-of-day drawdown. The consistency requirement is on funded payouts: funded Electric accounts (and Diesel) require 30% consistency on each payout — no single trading day may make up more than 30% of the cycle profit. A consistency breach is an automatic payout denial — rebalance over more days and request again. Gas accounts have no consistency rule on either phase.',
  },
  {
    q: 'What is the single-trade (MAE) limit?',
    a: 'At each payout the compliance evaluator measures your worst single-trade drawdown — the deepest a trade went against you before it closed (Maximum Adverse Excursion, MAE) — as a percentage of your account drawdown. On funded GAS accounts a single trade reaching 30% of drawdown denies the payout; on funded ELECTRIC/Diesel accounts the line is 50%. Evaluations have no payout, so this check is funded-only.',
  },
  {
    q: 'What are the contract limits?',
    a: 'On the evaluation, every size and style allows 5 mini contracts OR 50 micro contracts per side. Once funded, Gas keeps 5 minis / 50 micros on all sizes. Funded Electric (and Diesel) allows 3 minis / 30 micros on 25K and 50K, and 5 minis / 50 micros on 100K and 150K. Mini-and-micro mixes are scaled at the same 1:10 ratio — the limit caps notional exposure, not raw contract count.',
  },
  {
    q: 'What happens if I do not trade?',
    a: `You must place at least one trade every 14 consecutive days to keep your account active. Activity means a placed trade; simply logging in or loading a chart does not count. This applies to both evaluation and funded accounts: an account with no trade placed for 14 consecutive days is subject to forfeiture (closed and access removed) at ${BRAND.name}\'s discretion. Place a trade within any 14-day window to keep the account in good standing.`,
  },
  {
    q: 'What happens if I gamble or hedge?',
    a: 'Immediate account termination, payout denial, and permanent ban. We have zero tolerance for gambling behavior or hedging between accounts.',
  },
  {
    q: 'How long does payout processing take?',
    a: 'Approved payouts are processed in up to 14 business days. That is a maximum window, not a guarantee of a specific pay date, and it runs from approval, after KYC, AML screening, and rule-compliance review are complete. Most approved payouts are processed sooner, typically within 24-48 hours of approval. All payouts are subject to trading review.',
  },
  {
    q: 'Can I have multiple accounts?',
    a: "Yes — up to 5 active funded accounts at a time per trader (evaluation accounts in progress don't count against the cap; only funded accounts do). All accounts must be under the same verified identity. No hedging between your own accounts.",
  },
  {
    q: 'What is the trailing drawdown?',
    a: 'The trailing (intraday) drawdown applies to GAS accounts — both the evaluation and the funded account — and to funded DIESEL accounts. It starts at starting balance minus max drawdown ($24,000 for 25K, $48,000 for 50K, $96,500 for 100K, $145,000 for 150K) and ratchets up as your account gains, never decreasing. It trails the same way on both platforms: the floor follows your highest LIVE ACCOUNT EQUITY, including the unrealized profit of open positions — on both DeepCharts and WealthCharts. The floor rises in real time as an open trade moves in your favor and does not fall back, so giving back that open profit can reach your floor and liquidate the position before the profit is booked. ELECTRIC accounts instead use an end-of-day trailing drawdown that trails only at session close — the floor moves up at each session close, never intraday — from the evaluation onward (see the Electric drawdown FAQ above).',
  },
  {
    q: 'How does the drawdown differ between DeepCharts and WealthCharts?',
    a: 'It does not — the drawdown ceilings, the account rules, and the drawdown measurement are the same on both platforms. The trailing (intraday) drawdown on Gas and Diesel is measured in real time against your LIVE account equity, including the unrealized profit and loss of open positions, on both DeepCharts and WealthCharts: your floor can rise as an open trade moves in your favor and will not fall back, so giving back the unrealized profit of an open trade can reach your floor and auto-liquidate the position before that profit is ever booked. The end-of-day trailing drawdown on Electric moves only at session close on both platforms, with a live breach check. Whichever platform you trade on, manage open positions with this in mind — do not let a winning trade round-trip back into your drawdown.',
  },
  {
    q: `What law governs my agreement with ${BRAND.name}?`,
    a: 'These terms and the Trader Agreement are governed by the laws of the State of [jurisdiction], USA. See the Terms of Service and Trader Agreement for the full dispute-resolution and jurisdiction provisions.',
  },
  {
    q: 'What happens if I dispute a charge or file a chargeback?',
    a: "Opening a payment dispute or chargeback while a payout is being processed will deny that cycle's payout, and may trigger an account review. If you have a billing concern, contact support before disputing so we can resolve it directly.",
  },
  {
    q: 'When do I have to complete KYC / identity verification?',
    a: 'No identity verification is required to purchase or trade. KYC is triggered after your FIRST payout request and must be completed before that payout is paid. It is a one-time verification per trader.',
  },
]
