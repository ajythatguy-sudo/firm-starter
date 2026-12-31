import { BRAND } from '@/config/brand'

export interface CompetitorComparison {
  slug: string
  name: string
  homepageHook: string

  searchIntent: string

  whereTheyWin: string

  wherePilotWins: string

  rows: Array<{
    label: string
    pilot: string
    competitor: string
  }>
}

const COMMON_PILOT_ROW = (label: string, pilot: string) => ({ label, pilot })

export const PILOT_FACTS = {
  pricing: '$99 (25K) · $119 (50K) · $238 (100K) · $298 (150K) — one-time, no monthly subscription',
  activation: 'Free on Standard; $129 Activation tier available with lower upfront price',
  accountSizes: '$25K, $50K, $100K, $150K',
  profitTarget: '5.5% of account size (e.g. $1,375 on 25K, $8,250 on 150K)',
  drawdown: 'Trailing — $1K / $2K / $3.5K / $5K by size; never resets down. It trails your highest live account equity (open positions included) on both DeepCharts and WealthCharts',

  accountStyles: 'Two styles at the same sizes with the same evaluation targets: Gas (intraday trailing drawdown on eval and funded, no daily loss limit, no consistency rule, 30% single-trade MAE) and Electric (end-of-day trailing drawdown — the floor moves up only at session close — on eval and funded, no daily loss limit, a 30% consistency rule on funded payouts, and a 50% single-trade MAE). Diesel is instant-funded with a trailing intraday drawdown like Gas, plus Electric\'s funded guardrails (30% consistency, 50% MAE).',
  drawdownStyles: 'Pick your drawdown style from the evaluation onward: Gas = intraday trailing drawdown ($1K / $2K / $3.5K / $5K by size) on eval and funded; Electric = end-of-day trailing drawdown at the same ceiling — the floor trails your highest end-of-session balance and moves up only at session close, never intraday — on eval and funded; Diesel = instant-funded with the same intraday trailing drawdown as Gas',
  dailyLossLimit: 'No daily loss limit on any style — Gas, Electric, or Diesel, eval or funded. Gas and Diesel are governed only by the trailing intraday drawdown; Electric only by its end-of-day drawdown.',
  holds: 'No overnight/weekend holds — flat by session close',
  consistencyRule: 'No consistency rule to PASS either style — evals share the same targets. Funded Gas has none. Funded Electric (and Diesel) adds a 30% consistency rule on payouts (no single day may exceed 30% of the cycle profit; a breach is an automatic payout denial — rebalance and request again).',
  minTradingDays: '1 day minimum to pass eval',
  payoutSplit: '90% trader / 10% firm — flat, no thresholds, no holding-period gotchas',
  payoutCap: '$1,000-$2,500 per cycle by account size (25K-150K)',
  payoutEligibility: '8 trading days + 6 winning days of $130+ profit',
  payoutMethods: 'ACH, domestic wire, Wise (international)',
  payoutSpeed: '24-48 hours after request',
  platforms: 'DeepCharts (free), Deepdom L2 (+$50/mo), ATAS, Quantower — one dxFeed agreement',
  marketData: 'CME-licensed dxFeed; L2 (DOM) optional upgrade',
  instruments: 'Full CME futures suite (ES, NQ, YM, RTY, CL, GC, ZB, etc.) + their micros',
  copyTrading: `Allowed between your own ${BRAND.name} accounts only (not signals/trade rooms)`,
  funding: 'Auto-funded on pass (Standard) or after $129 activation fee (Activation tier)',
  maxConcurrent: '5 active funded accounts per trader',
  affiliateProgram: 'Yes — public affiliate program at /affiliates',
}

export const COMPETITORS: CompetitorComparison[] = [
  {
    slug: 'topstep',
    name: 'Topstep',
    homepageHook: 'The Ultimate Trading Experience',
    searchIntent: 'Topstep alternative',
    whereTheyWin:
      'Topstep has the longest track record in the futures-prop space (founded 2012) and a heavy education / community arm via TopstepTV. Auto-approved payouts can clear in under nine seconds for repeat traders.',
    wherePilotWins:
      'One-time pricing from $79 instead of a recurring Trading Combine subscription. No daily loss limit and a 1-day minimum to pass — Topstep keeps a daily-loss rule on most plans and longer minimum-trade-day requirements.',
    rows: [
      { label: 'Pricing model', pilot: PILOT_FACTS.pricing, competitor: 'Monthly Trading Combine subscription (continues each month until you pass)' },
      { label: 'Account sizes', pilot: PILOT_FACTS.accountSizes, competitor: '$50K, $100K, $150K (no $25K)' },
      { label: 'Daily loss limit', pilot: PILOT_FACTS.dailyLossLimit, competitor: 'Daily loss limit applies on Trading Combine plans' },
      { label: 'Overnight / weekend holds', pilot: PILOT_FACTS.holds, competitor: 'Restricted — most plans require flat-by-close' },
      { label: 'Min trading days to pass', pilot: PILOT_FACTS.minTradingDays, competitor: 'Multi-day minimum on the Combine' },
      { label: 'Profit split', pilot: PILOT_FACTS.payoutSplit, competitor: '100% of first $5K then 90% — but with consistency rules' },
      { label: 'Payout speed', pilot: PILOT_FACTS.payoutSpeed, competitor: 'Sub-9 second for auto-approved repeat requests; manual review otherwise' },
      { label: 'Platform', pilot: PILOT_FACTS.platforms, competitor: 'TopstepX, NinjaTrader, Tradovate' },
      { label: 'Years in business', pilot: 'Example operator', competitor: 'Founded 2012' },
    ],
  },
  {
    slug: 'apex',
    name: 'Apex Trader Funding',
    homepageHook: 'The fastest growing prop firm',
    searchIntent: 'Apex Trader Funding alternative',
    whereTheyWin:
      'Apex offers very large account sizes (up to $300K) and aggressive sale pricing — discount codes routinely shave 80%+ off list. The Rithmic-based stack is well-supported across third-party platforms.',
    wherePilotWins:
      `Both pay a 90% split, but ${BRAND.name}\'s 90/10 is flat from dollar one — no scaling rule, no 30%-of-profit safety-net cap, and no consistency rule to pass an evaluation (Gas adds none even when funded; Electric/Diesel add only a 30% funded-payout consistency rule). Apex\'s 90% only applies after it withholds the first $25K of profits.`,
    rows: [
      { label: 'Pricing model', pilot: PILOT_FACTS.pricing, competitor: '$167-$657/month list price; routinely 80%+ off on promo codes (so real cost varies)' },
      { label: 'Account sizes', pilot: PILOT_FACTS.accountSizes, competitor: '$25K - $300K' },
      { label: 'Profit split', pilot: PILOT_FACTS.payoutSplit, competitor: '100% of first $25K profits to trader, 90/10 thereafter' },
      { label: 'Consistency rule', pilot: 'None on Gas; Electric/Diesel use a 30% rule on funded payouts only (never to pass)', competitor: 'No single day > 30% of total profits' },
      { label: 'Daily loss limit', pilot: PILOT_FACTS.dailyLossLimit, competitor: 'None on most plans (trailing DD only)' },
      { label: 'Overnight / weekend holds', pilot: PILOT_FACTS.holds, competitor: 'Most plans must close before 5pm ET' },
      { label: 'Payout cap', pilot: PILOT_FACTS.payoutCap, competitor: '$1,500–$2,500 by plan, with safety-net minimums' },
      { label: 'Payout methods', pilot: PILOT_FACTS.payoutMethods, competitor: 'WISE, ACH, Plane' },
      { label: 'Min trading days to pass', pilot: PILOT_FACTS.minTradingDays, competitor: '7 trading days minimum' },
    ],
  },
  {
    slug: 'tradeify',
    name: 'Tradeify',
    homepageHook: 'Trade like a Champion',
    searchIntent: 'Tradeify alternative',
    whereTheyWin:
      'Tradeify pushes "Lightning Funded" instant-fund plans hard and promotes daily payouts post-threshold. Marketing leans on $200M+ verified payouts and a 4.8 Trustpilot score.',
    wherePilotWins:
      `Tradeify\'s 90% split only activates after the trader has cleared a $15,000 threshold; below that you keep the first $15K but pricing on the Lightning tier offsets the win. ${BRAND.name}\'s 90/10 is flat from dollar one — no threshold gating, no per-tier delta.`,
    rows: [
      { label: 'Pricing model', pilot: PILOT_FACTS.pricing, competitor: '$111-$251 evaluation; Lightning Funded up to $359 (instant)' },
      { label: 'Profit split', pilot: PILOT_FACTS.payoutSplit + ' (flat)', competitor: '100% of first $15K, then 90% — threshold-gated' },
      { label: 'Account sizes', pilot: PILOT_FACTS.accountSizes, competitor: '$50K, $100K, $150K' },
      { label: 'Daily loss limit', pilot: PILOT_FACTS.dailyLossLimit, competitor: 'EOD drawdown on most plans' },
      { label: 'Consistency rule', pilot: 'None on Gas; Electric/Diesel use a 30% rule on funded payouts only (never to pass)', competitor: 'No consistency rule on funded accounts (post-threshold)' },
      { label: 'Overnight / weekend holds', pilot: PILOT_FACTS.holds, competitor: 'Restricted by plan' },
      { label: 'Min trading days', pilot: PILOT_FACTS.minTradingDays, competitor: '1 day on Lightning; 5+ on evaluation plans' },
      { label: 'Payout cadence', pilot: '24-48h after request, $1,000-$2,500/cycle by size', competitor: 'Daily payouts post-threshold' },
      { label: 'Public payout proofs', pilot: 'Public leaderboard + payout-certificate downloads', competitor: '$200M+ payouts marketed; per-trader proofs not public' },
    ],
  },
  {
    slug: 'fundednext',
    name: 'FundedNext',
    homepageHook: 'Empowering Promising Traders Worldwide',
    searchIntent: 'FundedNext alternative for futures',
    whereTheyWin:
      'FundedNext is forex/CFD-first with global reach and a marketing budget to match — $150M+ rewarded, 125K+ funded accounts, Deloitte Fast 50 + Prop Firm of the Year 2025. Their reward split tops out at 95%.',
    wherePilotWins:
      `${BRAND.name} is a futures-only specialist on CME data — no spread games, no MT5 quirks, no FX-news lockouts. If you trade ES/NQ/CL, ${BRAND.name}\'s rules are written for futures structure (trailing DD by size, no daily loss limit) instead of being bolted on top of a forex evaluation.`,
    rows: [
      { label: 'Asset class focus', pilot: 'Futures only (CME)', competitor: 'Forex + CFDs (futures secondary)' },
      { label: 'Pricing model', pilot: PILOT_FACTS.pricing, competitor: '$549.99 for a $100K (Phase 1+2)' },
      { label: 'Account sizes', pilot: PILOT_FACTS.accountSizes, competitor: '$6K-$300K' },
      { label: 'Evaluation phases', pilot: '1 phase (eval → funded)', competitor: '2 phases (8% target, then 5% target)' },
      { label: 'Profit split', pilot: PILOT_FACTS.payoutSplit, competitor: 'Up to 95% performance reward' },
      { label: 'Time limit', pilot: '25-day evaluation (funded: none)', competitor: 'No time limit (recent change)' },
      { label: 'Market data', pilot: 'CME-licensed dxFeed (real-time L1; L2 optional)', competitor: 'Broker spread (FX) / varies' },
      { label: 'Min trading days', pilot: PILOT_FACTS.minTradingDays, competitor: '5 days each phase' },
    ],
  },
  {
    slug: 'lucid-trading',
    name: 'Lucid Trading',
    homepageHook: 'Trade futures with funded capital',
    searchIntent: 'Lucid Trading alternative',
    whereTheyWin:
      'Lucid is a newer futures-only firm with a clean modern UI and aggressive intro pricing. Marketing emphasizes daily-wire-payouts on funded accounts.',
    wherePilotWins:
      `${BRAND.name}\'s evaluation rules are simpler and the firm-side rule machinery (deterministic trade-pattern checks, public leaderboard, audited payout certificates) is more transparent. ${BRAND.name}\'s payout split is flat 90/10 with no scaling tiers or post-funding thresholds.`,
    rows: [
      { label: 'Pricing model', pilot: PILOT_FACTS.pricing, competitor: 'Monthly subscription on most plans' },
      { label: 'Profit split', pilot: PILOT_FACTS.payoutSplit, competitor: 'Tiered by plan' },
      { label: 'Account sizes', pilot: PILOT_FACTS.accountSizes, competitor: '$25K-$150K' },
      { label: 'Daily loss limit', pilot: PILOT_FACTS.dailyLossLimit, competitor: 'EOD drawdown on most plans' },
      { label: 'Overnight / weekend holds', pilot: PILOT_FACTS.holds, competitor: 'Restricted by plan' },
      { label: 'Public payout proofs', pilot: 'Public leaderboard + payout-certificate downloads', competitor: 'Marketing-only' },
      { label: 'Payout methods', pilot: PILOT_FACTS.payoutMethods, competitor: 'ACH / wire (US-centric)' },
      { label: 'Min trading days', pilot: PILOT_FACTS.minTradingDays, competitor: 'Varies by plan' },
    ],
  },
]

export function getCompetitorBySlug(slug: string): CompetitorComparison | undefined {
  return COMPETITORS.find(c => c.slug === slug)
}

export function getAllCompetitorSlugs(): string[] {
  return COMPETITORS.map(c => c.slug)
}
