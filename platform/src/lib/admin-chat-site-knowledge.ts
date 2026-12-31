import { RULES_FAQ } from '@/app/rules/faqs'
import { ALLOWED_COUNTRIES, BLOCKED_COUNTRIES } from '@/lib/countries'
import {
  ACCOUNT_SIZES,
  GAS_MAE_30_EFFECTIVE_ISO,
  GEN2_FLAT_CAP_USD,
  MAX_PAYOUT_GROSS_BY_SIZE,
  PAYOUT_RULES,
  PROFIT_REQUEST_RULE,
  accountTraderSharePct,
  getAccountRules,
  maeDenyPct,
  type AccountSize,
} from '@/lib/accountRules'

const usd = (n: number) => `$${n.toLocaleString('en-US')}`

const isoDay = (iso: string) => iso.slice(0, 10)

const isoDayBefore = (iso: string) =>
  new Date(new Date(iso).getTime() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10)

const MAE_STREET_PCT = maeDenyPct('street', 3, null)
const MAE_GAS_NEW_PCT = maeDenyPct('track', 3, null)
const MAE_GAS_LEGACY_PCT = maeDenyPct('track', 1, null)

const MAE_GAS_LOCKED_PCT = maeDenyPct('track', 2, PROFIT_REQUEST_RULE.ACTIVATION_ISO)

const ACTIVATION_DAY = isoDay(PROFIT_REQUEST_RULE.ACTIVATION_ISO)
const GAS_MAE_30_DAY = isoDay(GAS_MAE_30_EFFECTIVE_ISO)
const GAS_MAE_LOCKED_THROUGH_DAY = isoDayBefore(GAS_MAE_30_EFFECTIVE_ISO)

const NEW_TIER_SHARE = accountTraderSharePct(PROFIT_REQUEST_RULE.ACTIVATION_ISO)
const LEGACY_TIER_SHARE = accountTraderSharePct('2020-01-01T00:00:00Z')

const NEW_TIER_TRADER_PCT = Math.round(NEW_TIER_SHARE * 100)
const NEW_TIER_FIRM_PCT = 100 - NEW_TIER_TRADER_PCT
const LEGACY_TIER_TRADER_PCT = Math.round(LEGACY_TIER_SHARE * 100)
const LEGACY_TIER_FIRM_PCT = 100 - LEGACY_TIER_TRADER_PCT

const sizeLabel = (size: AccountSize) => `${size / 1000}K`
const GROSS_CAP_LIST = ACCOUNT_SIZES
  .map(size => `${sizeLabel(size)} ${usd(MAX_PAYOUT_GROSS_BY_SIZE[size])}`)
  .join(' / ')
const NET_CAP_LIST = ACCOUNT_SIZES
  .map(size => usd(Math.round(MAX_PAYOUT_GROSS_BY_SIZE[size] * NEW_TIER_SHARE)))
  .join(' / ')

const paramLines = (style: 'track' | 'street', drawdownLabel: string) =>
  ACCOUNT_SIZES.map(size => {
    const r = getAccountRules(size, style)
    return `- $${sizeLabel(size)}: ${usd(r.profitTarget)} profit target · ${usd(r.maxDrawdown)} ${drawdownLabel}`
  }).join('\n')

const TRACK_RULE_50K = getAccountRules(50000, 'track')
const STREET_RULE_50K = getAccountRules(50000, 'street')
const FUNDED_CONSISTENCY_PCT = STREET_RULE_50K.fundedConsistencyPct ?? 0
const MIN_WINNING_DAY_PNL = PAYOUT_RULES.MIN_WINNING_DAY_PNL

export type SiteInfoTopic = 'faq' | 'rules' | 'countries' | 'all'

function renderFaq(): string {
  return RULES_FAQ.map((f, i) => `Q${i + 1}. ${f.q}\nA. ${f.a}`).join('\n\n')
}

function renderCountries(): string {
  return [
    `Country policy:`,
    `- ${ALLOWED_COUNTRIES.length} allowed countries — every country Authorize.net + Volumetrica support that is NOT under active US OFAC comprehensive sanctions.`,
    `- ${BLOCKED_COUNTRIES.length} blocked: ${BLOCKED_COUNTRIES.join(', ')}.`,
    `- Source of truth: src/lib/countries.ts (BLOCKED_COUNTRIES auto-derives from OFAC list; site page is /allowed-countries).`,
  ].join('\n')
}

const RULES_SUMMARY = `Two account STYLES (Track vs Street) — same sizes ($25K/$50K/$100K/$150K) and same profit targets, but different risk rules:
- TRACK / "Gas" (Standard + Activation billing): intraday TRAILING drawdown, NO daily loss limit, NO consistency rule on either the eval or the funded phase. NOTE: "Instant Funded" (Diesel) is NOT Track — Diesel uses the TRAILING intraday drawdown (like Gas, NOT end-of-day — owner correction 2026-07-08) but carries the STREET/Electric FUNDED guardrails (${FUNDED_CONSISTENCY_PCT}% consistency on payouts, ${MAE_STREET_PCT}% MAE line, Street funded contract limits).
- STREET (separate evaluation-only style): END-OF-DAY TRAILING drawdown at the SAME dollar ceiling as Track (the floor trails the highest end-of-session balance — it moves up only at session close, never intraday; falling below it at any time fails the account) + a ${FUNDED_CONSISTENCY_PCT}% CONSISTENCY rule on funded payouts. There is NO daily loss limit on Street (same as Track). There is NO eval consistency requirement on Street — to pass you just hit the target; the ${FUNDED_CONSISTENCY_PCT}% applies only when requesting a funded payout (no single winning day may exceed ${FUNDED_CONSISTENCY_PCT}% of the CYCLE'S total net profit — a breach is an automatic denial).
- (Exact Street dollar prices are not listed here yet — describe the rules, not the Street price, until the price digest is added.)

TRACK account parameters (Standard / Activation / Instant Funded):
${paramLines('track', 'trailing drawdown')}
- Drawdown MEASUREMENT is the SAME on both platforms (2026-07-08): intraday trailing floors follow live account equity including unrealized open-position P&L on DeepCharts AND WealthCharts; end-of-day floors move only at session close on both. Ceilings identical on both.
- Contract limit (every size): ${TRACK_RULE_50K.evalContracts} minis OR ${TRACK_RULE_50K.evalContracts * 10} micros per side (1:10 ratio scales mixes)
- Daily loss limit: NONE
- Overnight + weekend holds: NOT ALLOWED (flat by session close; a hold denies that cycle's payout)
- All accounts are one-time purchases; no recurring monthly billing.

STREET account parameters (evaluation-only style; same profit targets as Track):
${paramLines('street', 'end-of-day drawdown')}
- Drawdown is END-OF-DAY TRAILING — the floor trails the highest end-of-session balance, moving up only at session close, never intraday (Track trails intraday). Falling below the floor at any time fails the account.
- Drawdown MEASUREMENT is the SAME on both platforms (2026-07-08): intraday trailing floors follow live account equity including unrealized open-position P&L on DeepCharts AND WealthCharts; end-of-day floors move only at session close on both. Ceilings identical on both.
- Daily loss limit: NONE (same as Track).
- Consistency: NONE to pass the eval; ${FUNDED_CONSISTENCY_PCT}% consistency rule on funded payouts.
- Contract limits: eval = ${STREET_RULE_50K.evalContracts} minis / ${STREET_RULE_50K.evalContracts * 10} micros (same as Track); FUNDED Street/Electric/Diesel = ${getAccountRules(50000, 'street').fundedContracts} minis / ${getAccountRules(50000, 'street').fundedContracts * 10} micros on 25K + 50K, ${getAccountRules(150000, 'street').fundedContracts} / ${getAccountRules(150000, 'street').fundedContracts * 10} on 100K + 150K. Winning-day P&L (${usd(MIN_WINNING_DAY_PNL)}), holds ban, and one-time purchase model match Track.

Trading days + winning days:
- Counted by CME futures SESSION (6pm ET prior day → 5pm ET next day), not calendar date.
- Trading day = a session where the trader placed at least one closed trade.
- Winning day = a session where net P&L closed at >= ${usd(MIN_WINNING_DAY_PNL)}.
- Counts update AFTER session close (5pm ET).
- Minimum for payout: ${PAYOUT_RULES.MIN_TRADING_DAYS} trading days, of which ${PAYOUT_RULES.MIN_WINNING_DAYS}+ must be winning days.

Payouts:
- Cap per cycle: ${usd(PAYOUT_RULES.MIN_PAYOUT)} minimum. Maximum GROSS is PER-SIZE: ${GROSS_CAP_LIST} (net to trader = gross × the split, e.g. ×${NEW_TIER_SHARE} for new ${NEW_TIER_TRADER_PCT}/${NEW_TIER_FIRM_PCT} accounts → ${NET_CAP_LIST}). ONE exception: the locked Gas cohort whose eval was purchased ${ACTIVATION_DAY} 18:00 PT → ${GAS_MAE_30_DAY} gets max(per-size, ${usd(GEN2_FLAT_CAP_USD)}) gross under its locked terms.
- Profit split (PER-ACCOUNT): keyed on the eval-lineage basis (the ORIGINATING evaluation's purchase date, split_basis_at) — on/after ${ACTIVATION_DAY} 18:00 PT → ${NEW_TIER_TRADER_PCT}/${NEW_TIER_FIRM_PCT}; before → legacy ${LEGACY_TIER_TRADER_PCT}/${LEGACY_TIER_FIRM_PCT}. A trader who bought before the cutoff stays ${LEGACY_TIER_TRADER_PCT}/${LEGACY_TIER_FIRM_PCT} even when funded after it.
- On request: account resets to base stats (balance → starting size, trailing drawdown floor → starting value, trading-day + winning-day + high-water-mark counters → 0).
- Payouts paid via Mercury (US wire) or Wise (international). Wise/Mercury 2FA enforced platform-side.
- Purchases are card-only via Authorize.net; provisioning is automatic within minutes (process-provisioning cron runs every minute). Wise is PAYOUTS-ONLY and is never involved in a purchase or provisioning delay.

Payout conduct checks (run automatically on EVERY payout request — passing the evaluation does NOT guarantee a payout):
- Every payout request is screened against your trade history. Hitting any conduct threshold DENIES that payout request; your account stays open and you can request again next cycle.
- Single-trade risk (MAE): a single trade whose worst adverse move (Maximum Adverse Excursion — the deepest it went against you before closing) reaches your style's MAE limit of your max drawdown = automatic denial. Single-trade MAE deny line: Electric/Diesel (street) = ${MAE_STREET_PCT}%; Gas (track) = ${MAE_GAS_LEGACY_PCT}% for legacy Gas and ${MAE_GAS_NEW_PCT}% for Gas funded on/after ${GAS_MAE_30_DAY}; Gas accounts funded ${ACTIVATION_DAY} through ${GAS_MAE_LOCKED_THROUGH_DAY} keep a locked ${MAE_GAS_LOCKED_PCT}% line. If unsure of a specific account's line, escalate rather than quote a number. This measures the trade's ACTUAL worst drawdown, not your intended stop. Example: a $50K Gas account (${usd(TRACK_RULE_50K.maxDrawdown)} drawdown) denies a trade that went ${usd(Math.round(TRACK_RULE_50K.maxDrawdown * MAE_GAS_NEW_PCT / 100))}+ (${MAE_GAS_NEW_PCT}%) against you; a $50K Electric/Diesel account denies at ${usd(Math.round(STREET_RULE_50K.maxDrawdown * MAE_STREET_PCT / 100))}+ (${MAE_STREET_PCT}%). So risking that share of your drawdown on one trade is NOT safe, even if the account never breaches. THREE or more such trades in one cycle terminates the account rather than denying the cycle.
- Other conduct patterns that can deny a payout on review: revenge / "doubling-down" sizing (increasing size after a loss on the same instrument), over-trading / tilt on a chaotic day, concentrating most of your cycle profit in one or two trades, large positions placed around scheduled news releases, bot-like sub-second execution, and cross-account hedging (a position held while an opposite position in the same/related instrument was open on ANOTHER of your Pilot accounts — screened automatically against all of your accounts on every payout request). Exact thresholds are published on the /rules page — do not quote a specific number for these unless it is in this knowledge base.
- Conduct warnings are tracked PER TRADER across ALL of your funded accounts, not per account — a prior warning earned on any account counts against your next payout on any account.
- Bottom line: passing the eval is step one; getting paid also requires consistent, controlled risk. Trade the funded account the same disciplined way regardless of how much drawdown room you have.

Failed-eval resets:
- 40% off the original sticker price (you pay 60% of the sticker).
- 72-hour window from breach.
- Only standard + activation evals; instant-funded NOT eligible.
- Reset wipes balance, drawdown, trading days, winning days back to starting values — same account, fresh start.

Plan pricing (priceMonthly is one-time; "monthly" is legacy naming):
- Standard: $99 / $119 / $238 / $298 for 25K / 50K / 100K / 150K
- Activation: $47 / $97 / $137 for 50K / 100K / 150K (no 25K activation tier); + $129 activation fee on pass
- Instant Funded: $197 / $327 / $427 / $527 for 25K / 50K / 100K / 150K

Allowed behavior:
- News trading
- Scalping / day trading / swing trading
- Copy trading BETWEEN your own Pilot accounts only — SAME direction (NOT signals / trade rooms / external copy services)

Prohibited behavior (zero tolerance — immediate termination + payout denial + permanent ban):
- Gambling / coin-flip strategies / martingale-style position doubling
- Hedging between Pilot accounts — INCLUDING your own (holding opposite positions in the same/related instrument across accounts). Also prohibited across different traders' accounts (collusion). This is checked automatically at payout: the compliance evaluator screens every payout request against the trader's OTHER accounts for opposite-position overlap.
- Copy trading from external signal services or trade rooms
- IP / device / KYC sharing across accounts
- Latency arbitrage against the simulator

L2 (Deepdom market data):
- $50/mo Authnet CIM auto-renewal.
- Activates DOM + Level 2 quotes on Deepdom platform.
- Cancel anytime from dashboard → Upgrades; access continues until expires_at.

Trading platforms:
- DeepCharts (browser, in-platform charts + order entry) — free with every account.
- Deepdom — L2 / DOM (requires $50/mo L2 subscription).
- WealthCharts (optional) - alternative charting/execution platform. Drawdown is measured the SAME way on both platforms (2026-07-08): intraday trailing floors track LIVE account equity including the unrealized P&L of open positions in real time on DeepCharts AND WealthCharts, so giving back an open trade's unrealized profit can hit your floor and auto-liquidate before it is booked. Same drawdown ceilings and rules on both platforms.
- CME market-data agreement signed once on DeepCharts before live prices flow.

Simulated capital:
- All trading is SIMULATED. Funded accounts are simulated capital on a CME-licensed dxFeed feed.
- Payouts are paid in REAL money by Pilot based on simulator performance, per the per-account profit split (${NEW_TIER_TRADER_PCT}/${NEW_TIER_FIRM_PCT} for accounts funded on/after ${ACTIVATION_DAY}, ${LEGACY_TIER_TRADER_PCT}/${LEGACY_TIER_FIRM_PCT} for legacy accounts funded before).
- Pilot is NOT a broker-dealer; traders have no claim on real-market positions.`

export function getSiteInfo(topic: SiteInfoTopic = 'all'): string {
  switch (topic) {
    case 'faq':
      return `# Public FAQs (canonical — same content shown on /rules)\n\n${renderFaq()}`
    case 'rules':
      return `# Trading rules + plan terms (mirrors /rules)\n\n${RULES_SUMMARY}`
    case 'countries':
      return `# Country eligibility\n\n${renderCountries()}`
    case 'all':
    default:
      return [
        `# Public FAQs (canonical — same content shown on /rules)\n${renderFaq()}`,
        `# Trading rules + plan terms (mirrors /rules)\n${RULES_SUMMARY}`,
        `# Country eligibility\n${renderCountries()}`,
      ].join('\n\n---\n\n')
  }
}
