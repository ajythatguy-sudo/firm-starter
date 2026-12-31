import { BRAND } from '@/config/brand'

import { PRODUCTS, ACTIVATION_FEE } from '@/lib/stripe'
import { COMPETITORS } from '@/app/vs/_data'

export type BillingStyle = 'standard' | 'activation' | 'instant'

export const ACTIVATION_FEE_LABEL = `$${ACTIVATION_FEE / 100}`

export interface NavLink {
  label: string
  href: string
  external?: boolean
}

export const NAV_LINKS: NavLink[] = [
  { label: 'Pricing', href: '/#pricing' },
  ...(BRAND.publishReviews ? [{ label: 'Reviews', href: '/#reviews' }] : []),
  { label: 'Rules', href: '/rules' },
  { label: 'Instruments', href: '/#instruments' },
  { label: 'FAQ', href: '/#faq' },
]

export const HERO = {
  pillText: 'No daily loss limit · Pass in 1 day · Instant payouts',

  headlineLines: [
    { text: 'Your skill.' },
    { lead: 'Our ', accent: '$150K', trail: '.' },
    { text: 'Instant payouts.' },
  ],
  bullets: [
    { strong: 'No daily loss limit', rest: ' — only the trailing drawdown applies.' },
    { strong: 'Pass in as little as 1 day', rest: ' — no minimum trading days, no consistency rule.' },
    { strong: 'Instant payouts', rest: ' — approved funds in your bank in minutes, not days.' },
  ],
  disclaimer: 'Results not typical. Most evaluation accounts do not pass.',
} as const

export interface FooterLink {
  label: string
  href: string
}

export const FOOTER_LINKS: FooterLink[] = [
  { label: 'About', href: '/about' },
  { label: 'Contact', href: '/contact' },
  { label: 'Trading Rules', href: '/rules' },
  { label: 'Funded Accounts', href: '/accounts' },
  { label: 'Allowed Countries', href: '/allowed-countries' },
  { label: 'Affiliate Program', href: '/affiliates' },
  { label: 'Terms of Service', href: '/legal/terms' },
  { label: 'Privacy Policy', href: '/legal/privacy' },
  { label: 'Risk Disclosure', href: '/legal/risk-disclosure' },
  { label: 'Accessibility', href: '/legal/accessibility' },
]

export interface SocialLink {
  label: string
  href: string
}

export const SOCIAL_LINKS: SocialLink[] = [
  { label: 'Reddit', href: BRAND.reddit },
  { label: 'Instagram', href: BRAND.instagram },
  { label: 'X', href: BRAND.x },
].filter((link) => Boolean(link.href))

export const FOOTER_DISCLAIMERS = [
  `${BRAND.name} · ${BRAND.entity}`,
  'Account limits describe simulated buying power. They are not cash deposits or amounts available for withdrawal.',
  'Trading involves risk. Simulated performance does not predict actual results. Eligibility and payout conditions vary by plan.',
] as const

export interface PricingTier {
  productKey: keyof typeof PRODUCTS
  label: string
  size: '25k' | '50k' | '100k' | '150k'
  priceUsd: number
  accountSize: number
  profitTarget: number
  maxDrawdown: number
  accountType: 'evaluation' | 'funded'
  activationFeeUsd: number
}

function sizeKey(accountSize: number): PricingTier['size'] {
  if (accountSize >= 150_000) return '150k'
  if (accountSize >= 100_000) return '100k'
  if (accountSize >= 50_000) return '50k'
  return '25k'
}

function toTier(productKey: keyof typeof PRODUCTS): PricingTier {
  const p = PRODUCTS[productKey]
  return {
    productKey,
    label: `$${(p.accountSize / 1000).toLocaleString('en-US')}K`,
    size: sizeKey(p.accountSize),
    priceUsd: p.priceMonthly / 100,
    accountSize: p.accountSize,
    profitTarget: p.profitTarget,
    maxDrawdown: p.maxDrawdown,
    accountType: p.accountType,
    activationFeeUsd: p.activationFee / 100,
  }
}

export const PRICING_TIERS: Record<BillingStyle, PricingTier[]> = {
  standard: [
    toTier('STANDARD_25K'),
    toTier('STANDARD_50K'),
    toTier('STANDARD_100K'),
    toTier('STANDARD_150K'),
  ],

  activation: [
    toTier('ACTIVATION_50K'),
    toTier('ACTIVATION_100K'),
    toTier('ACTIVATION_150K'),
  ],
  instant: [
    toTier('INSTANT_FUNDED_25K'),
    toTier('INSTANT_FUNDED_50K'),
    toTier('INSTANT_FUNDED_100K'),
    toTier('INSTANT_FUNDED_150K'),
  ],
}

export const LOWEST_FULL_PRICE_USD = Math.min(
  PRODUCTS.STANDARD_25K.priceMonthly,
  PRODUCTS.STREET_25K.priceMonthly,
  PRODUCTS.INSTANT_FUNDED_25K.priceMonthly,
) / 100

export const BILLING_DESCRIPTIONS: Record<BillingStyle, { strong: string; rest: string }> = {
  standard: {
    strong: 'Standard:',
    rest: ' Complete evaluation, pass profit targets, get funded automatically.',
  },
  activation: {
    strong: 'Activation Fee:',
    rest: ' Lower upfront price — pay $129 activation fee only after passing evaluation to access your funded account.',
  },
  instant: {
    strong: 'Instant Funded:',
    rest: ' Skip evaluation entirely. Get funded immediately and start trading with the same payout rules.',
  },
}

export interface EvalRulesColumn {
  size: PricingTier['size']
  label: string
  profitTarget: number
  trailingDrawdown: number
}

export const EVAL_RULES_COLUMNS: EvalRulesColumn[] = PRICING_TIERS.standard
  .filter((t) => t.accountType === 'evaluation')
  .map((t) => ({
    size: t.size,
    label: t.label,
    profitTarget: t.profitTarget,
    trailingDrawdown: t.maxDrawdown,
  }))
  .sort((a, b) => a.profitTarget - b.profitTarget)

export const EVAL_RULES_STATIC_ROWS = [
  { rule: 'Min Trading Days', value: 'None' },
  { rule: 'Consistency Rule', value: 'None' },
] as const

export const EVAL_RULES_FOOTNOTE =
  'Trailing drawdown never resets down — the floor ratchets up as you profit and the size stays fixed at your account’s starting amount. It follows your highest live account equity — open positions included — on both DeepCharts and WealthCharts.'

export const EVAL_RULES_NOTE =
  'No daily loss limit · Flat by session close · 25-day evaluation period'

export interface ProcessStep {
  num: number
  time: string
  title: string
  body: string
}

export const PROCESS_STEPS: ProcessStep[] = [
  {
    num: 1,
    time: '~ 30 seconds',
    title: 'Pick your account and platform',
    body: 'Choose a size and your trading platform at checkout, then pay once. Card, crypto, or ACH. Your simulated account is created instantly.',
  },
  {
    num: 2,
    time: '~ 30 seconds',
    title: 'Log in and trade',
    body: 'On DeepCharts (included free) your credentials hit your inbox immediately — accept the dxFeed agreement and you’re trading. On WealthCharts, WealthCharts emails your sign-in directly, then you log in there.',
  },
  {
    num: 3,
    time: 'When you’re ready',
    title: 'Hit target. Get paid.',
    body: 'Pass the evaluation, get funded. After 8 trading days with 6 profitable days ≥$130, request payouts of $500 to $2,500 per cycle depending on account size. 90% yours.',
  },
]

export interface PlatformCard {
  name: string
  logo: string
  tag: string
  tagColor: string
  description: string
}

export const PLATFORMS: PlatformCard[] = [
  {
    name: 'DeepCharts Web',
    logo: '/platforms/deepcharts.png',
    tag: 'Included free',
    tagColor: 'bg-[#10B981]/10 text-[#10B981]',
    description: 'In-browser charts and order entry. Login credentials arrive in your provisioning email.',
  },
  {
    name: 'WealthCharts',
    logo: '/platforms/wealthcharts.png',
    tag: 'Available',
    tagColor: 'bg-[#10B981]/10 text-[#10B981]',
    description: 'Pro charting, scanning, and market research across stocks, options, and futures. Now available — choose WealthCharts as your platform at checkout.',
  },
]

export const TRADESEA_PLATFORM: PlatformCard = {
  name: 'Tradesea',
  logo: '/tradesea-logo.webp',
  tag: 'Coming Soon',
  tagColor: 'bg-[#F0B35B]/10 text-[#F0B35B]',

  description:
    'A planned Rithmic-backed account experience in the Tradesea web app. Coming soon with the same published evaluation rules and 90/10 split.',
}

export const PLATFORMS_SUBHEADING =
  'DeepCharts is included free with every account on our CME-licensed dxFeed data. WealthCharts — pro charting, scanning, and market research across stocks, options, and futures — is now available as a platform option at checkout.'

export const TRADESEA_SUBHEADING_SUFFIX =
  ' Tradesea, our Rithmic-backed execution platform, is coming soon.'

export interface InstrumentItem {
  symbol: string
  name: string
}

export interface InstrumentCategory {
  category: string
  accent: string
  items: InstrumentItem[]
}

export const INSTRUMENT_CATEGORIES: InstrumentCategory[] = [
  {
    category: 'Equity Index',
    accent: '#DC143C',
    items: [
      { symbol: 'ES', name: 'E-mini S&P 500' },
      { symbol: 'MES', name: 'Micro E-mini S&P 500' },
      { symbol: 'NQ', name: 'E-mini Nasdaq-100' },
      { symbol: 'MNQ', name: 'Micro E-mini Nasdaq-100' },
      { symbol: 'RTY', name: 'E-mini Russell 2000' },
      { symbol: 'M2K', name: 'Micro E-mini Russell 2000' },
      { symbol: 'YM', name: 'E-mini Dow' },
      { symbol: 'MYM', name: 'Micro E-mini Dow' },
    ],
  },
  {
    category: 'Energy',
    accent: '#F59E0B',
    items: [
      { symbol: 'CL', name: 'Crude Oil' },
      { symbol: 'MCL', name: 'Micro Crude Oil' },
      { symbol: 'QM', name: 'E-mini Crude Oil' },
      { symbol: 'NG', name: 'Natural Gas' },
      { symbol: 'QG', name: 'E-mini Natural Gas' },
      { symbol: 'RB', name: 'RBOB Gasoline' },
      { symbol: 'HO', name: 'Heating Oil' },
    ],
  },
  {
    category: 'Metals',
    accent: '#EAB308',
    items: [
      { symbol: 'GC', name: 'Gold' },
      { symbol: 'MGC', name: 'Micro Gold' },
      { symbol: 'SI', name: 'Silver' },
      { symbol: 'SIL', name: 'Micro Silver' },
      { symbol: 'HG', name: 'Copper' },
      { symbol: 'MHG', name: 'Micro Copper' },
      { symbol: 'PL', name: 'Platinum' },
      { symbol: 'PA', name: 'Palladium' },
    ],
  },
  {
    category: 'Interest Rates',
    accent: '#10B981',
    items: [
      { symbol: 'ZN', name: '10-Year T-Note' },
      { symbol: 'TN', name: 'Ultra 10-Year T-Note' },
      { symbol: 'ZB', name: '30-Year T-Bond' },
      { symbol: 'UB', name: 'Ultra T-Bond' },
      { symbol: 'ZF', name: '5-Year T-Note' },
      { symbol: 'ZT', name: '2-Year T-Note' },
    ],
  },
]

export const INSTRUMENTS_SUBHEADING =
  'CME futures, full and micro contracts. Real-time data via dxFeed. Up to 5 mini or 50 micro contracts per side on evaluations; funded limits vary by style and size (Electric and Diesel 25K and 50K funded are 3 mini or 30 micro).'

export const INSTRUMENTS_FOOTNOTE =
  'Trade any combination from this list. Position cap is per-side across the account — 5 mini OR 50 micro contracts at any given moment. Real CME prices, simulated execution.'

export interface LegitimacyCallout {
  icon: string
  title: string
  body: string
}

export const LEGITIMACY_CALLOUTS: LegitimacyCallout[] = [
  {
    icon: '🏦',
    title: 'Real money payouts',
    body: 'Review the payment options enabled by the operator before requesting a payout.',
  },
  {
    icon: '📊',
    title: 'Simulated trades',
    body: 'Orders go to a CME-licensed dxFeed simulator. You never risk your own capital.',
  },
  {
    icon: '⚡',
    title: 'Instant payouts',
    body: 'Settlement timing depends on account review and the selected payment method.',
  },
  {
    icon: '🔒',
    title: 'Active community',
    body: 'Contact support with questions about your account or program rules.',
  },
]

export type MatrixCell = boolean | string

export interface MatrixRow {
  label: string
  pilot: MatrixCell
  topstep: MatrixCell
  apex: MatrixCell
  fundednext: MatrixCell
}

const competitor = (slug: string) => COMPETITORS.find((c) => c.slug === slug)

const compCell = (slug: string, rowLabel: string): string => {
  const c = competitor(slug)
  const row = c?.rows.find((r) => r.label === rowLabel)
  return row ? row.competitor : '—'
}

export const WHY_DIFFERENT_MATRIX: MatrixRow[] = [
  {
    label: 'Instant payouts',
    pilot: true,

    topstep: false,
    apex: false,
    fundednext: false,
  },
  {
    label: 'No daily loss limit',
    pilot: true,
    topstep: false,
    apex: true,
    fundednext: false,
  },
  {
    label: 'Min trading days',
    pilot: 'None',
    topstep: 'Multi-day',
    apex: '7 days',
    fundednext: '5 days',
  },
  {
    label: 'Consistency rule',
    pilot: 'None',
    topstep: 'Yes',
    apex: 'Yes (30%)',
    fundednext: 'Yes',
  },
  {
    label: 'Pricing model',
    pilot: 'One-time',
    topstep: 'Monthly',
    apex: 'Monthly',
    fundednext: 'One-time',
  },
]
void compCell

export const WHY_DIFFERENT_PRICE_ROW = {
  label: 'Starting price',
  topstep: 'Monthly sub',
  apex: '$167+/mo',
  fundednext: '$549.99 / $100K',
} as const

export const WHY_DIFFERENT_SUBHEADING =
  'Instant payouts. No daily loss limits. No consistency rules. No surprises.'

export const DISCORD_INVITE_URL = BRAND.community

export interface FaqItem {
  q: string
  a: string
}

export const FAQS: FaqItem[] = [
  {
    q: 'Is this real money trading or simulated?',
    a: `All trading on ${BRAND.name} is SIMULATED — your evaluation and funded accounts are simulated capital on a CME-licensed dxFeed market-data feed. Orders go to a simulator, not to a live exchange or broker. Payouts are paid by ${BRAND.name} from real money, based on your performance in the simulator, per the 90/10 split (legacy accounts funded before June 7, 2026 at 6:00 PM Pacific use the prior 80/20). ${BRAND.name} is NOT a broker-dealer; you are NOT placing trades with your own capital and have no claim on real-market positions.`,
  },
  {
    q: 'What is a prop trading evaluation?',
    a: 'A prop trading evaluation is a simulated trading challenge where you demonstrate your trading skills. Pass by hitting your profit target ($1,375 for $25K, $2,750 for $50K, $5,500 for $100K, or $8,250 for $150K) while staying above your trailing drawdown (size fixed at $1,000 / $2,000 / $3,500 / $5,000; the floor ratchets up and never resets — it follows your highest live account equity, open positions included, on both DeepCharts and WealthCharts). No gambling or hedging allowed.',
  },
  {
    q: 'What are the evaluation rules?',
    a: 'Reach your profit target while staying above the trailing drawdown at all times. No daily loss limit — only the trailing drawdown applies. No overnight or weekend holds — all positions must be flat by the daily session close. No minimum trading days to pass. No gambling, no hedging between accounts, no reckless trading.',
  },
  {
    q: 'Is there a time limit on the evaluation?',
    a: 'Yes — evaluation accounts have a 25-day lifespan. An evaluation deactivates 25 days after purchase if it has not been passed. A paid reset restarts the clock: you get a fresh 25 days from the moment of the reset. Pass your evaluation and get funded within those 25 days and the clock stops — funded accounts have no time limit. Instant Funded accounts skip the evaluation and are not time-limited.',
  },
  {
    q: 'Can I hold positions overnight or over the weekend?',
    a: 'No — all positions must be flat by the daily futures session close. Holding a position overnight, or over the weekend, is a rule violation and the payout for that cycle will be denied. The trailing / end-of-day drawdown also applies the entire time a position is open.',
  },
  {
    q: 'Is there a daily loss limit?',
    a: 'No. There is no daily loss limit on any account size or account type. The only loss-limit rule on your account is the trailing drawdown ($1,000 for 25K, $2,000 for 50K, $3,500 for 100K, or $5,000 for 150K).',
  },
  {
    q: 'What are the funded account rules?',
    a: 'Same risk rules as evaluation: trailing drawdown is the only loss-limit rule (no daily loss limit), no overnight or weekend holds (flat by session close). For payouts you need 8 trading days with 6 profitable days of $130+ each. Profit split: 90% you, 10% us. The per-cycle payout cap scales with account size: $1,000 (25K), $1,500 (50K), $2,000 (100K), or $2,500 (150K) gross, and you can request up to 50% of your accumulated profit per cycle.',
  },
  {
    q: 'How do payouts work?',
    a: `After meeting the requirements (8 trading days with 6 profitable days of $130+), request a payout each cycle up to a cap that scales with account size: $1,000 (25K), $1,500 (50K), $2,000 (100K), or $2,500 (150K) gross. Payouts are typically fast and process in up to 14 business days after approval, via ACH (US), domestic wire (US), or Wise (international). You can trade for any number of days — just need those minimums met. 90% of the requested amount goes to you; ${BRAND.name} retains 10% per the trader agreement. You can request up to 50% of your accumulated profit per cycle. A payment dispute or chargeback opened while a payout is processing will deny that payout.`,
  },
  {
    q: 'How long do payouts take to process?',
    a: 'Once approved, payouts are processed in up to 14 business days. That window is a maximum, not a guarantee of a specific pay date, and it runs from approval, after your identity verification (KYC), AML screening, and rule-compliance checks are complete. Most approved payouts are processed sooner.',
  },
  {
    q: 'Do you pay traders outside the US?',
    a: 'Yes. International payouts go out via Wise, which converts to your local currency and deposits to your bank. You provide your Wise login email; funds settle in 1-3 business days. Same per-cycle cap by account size ($1,000 / $1,500 / $2,000 / $2,500 gross for 25K / 50K / 100K / 150K) and 90/10 split as US payouts (legacy accounts, evaluation purchased before June 7, 2026 at 6:00 PM Pacific: same per-size caps, 80/20).',
  },
  {
    q: 'What platforms can I use?',
    a: 'You can trade on DeepCharts (included free, in your browser) or WealthCharts (optional pro charting and execution) - pick your platform at checkout. Note: on WealthCharts your drawdown follows live account equity including open positions. For Level 2 / Depth-of-Market, the L2 data upgrade is $50/mo from your dashboard.',
  },
  {
    q: 'I see "API: 500" right after signing the Volumetrica code — is something broken?',
    a: 'No — that "API: 500" message is NOT an error and you can ignore it. Look to the LEFT side of your screen: DeepCharts Web has already loaded and is ready to trade. The 500 banner is a harmless quirk of the post-signature redirect, not a real failure. Click into DeepCharts on the left panel and start trading as normal.',
  },
  {
    q: 'Professional vs Non-Professional — which one should I pick on the market-data agreement?',
    a: 'Pick NON-PROFESSIONAL unless you genuinely qualify as a professional under CME’s definition. Having taken a few prop-firm payouts does NOT make you a professional trader. CME considers you Professional only if you are: (1) registered with the SEC, CFTC, or a comparable foreign regulator, (2) employed by a bank, broker-dealer, hedge fund, or financial firm in a trading capacity, or (3) trading on behalf of a corporate entity. If none of that applies, you are Non-Professional — period. Picking Professional by mistake triggers much higher CME market-data fees on your account and the change is a slow, manual reversal. When in doubt: Non-Professional.',
  },
  {
    q: 'Can I use a copy trader?',
    a: `You can copy trades between your own ${BRAND.name} accounts using Volumetrica’s built-in copy trading or third-party tools like TradeSyncer. However, following or copying another person’s trades — via signal services, trade rooms, or copy trading software connected to external sources — is strictly prohibited and will result in payout denial.`,
  },
  {
    q: 'How many funded accounts can I have at once?',
    a: 'A maximum of 5 active funded accounts per trader at any one time. Evaluation accounts in progress are not counted toward this cap — only funded accounts. All accounts must be under the same verified identity. No hedging between your own accounts.',
  },
  {
    q: 'What happens if I do not trade?',
    a: `You must place at least one trade every 14 consecutive days to keep your account active. Activity means a placed trade; simply logging in or loading a chart does not count. This applies to both evaluation and funded accounts: an account with no trade placed for 14 consecutive days is subject to forfeiture (closed and access removed) at ${BRAND.name}\'s discretion. Place a trade within any 14-day window to keep the account in good standing.`,
  },
]
