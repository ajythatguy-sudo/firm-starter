export interface PowerupDef {

  type: string

  label: string

  description: string

  usd?: number

  ruleKey: string | null

  consumable?: boolean

  scope: 'funded'

  pricePer100Usd?: number

  balanceUpdateAction?: number

  bonusPct?: number

  sessionVariant?: 'ny' | 'asia' | 'london'
}

export const POWERUP_CATALOG: Record<string, PowerupDef> = {
  mae: {
    type: 'mae',
    label: 'Max Adverse Excursion Waiver',
    description: 'Waives the excessive single-trade-risk conduct flag on your next payout (single use - spent after one payout).',
    usd: 300,
    ruleKey: 'excessive_single_trade_risk',
    scope: 'funded',
    consumable: true,
  },
  bot: {
    type: 'bot',
    label: 'Automation Waiver',
    description: 'Waives the bot-like-execution conduct flag on your next payout (single use - spent after one payout).',
    usd: 1000,
    ruleKey: 'bot_like_execution',
    scope: 'funded',
    consumable: true,
  },
  doubling: {
    type: 'doubling',
    label: 'Doubling-Down Waiver',
    description: 'Waives the doubling-down conduct flag on your next payout (single use - spent after one payout).',
    usd: 300,
    ruleKey: 'doubling_down',
    scope: 'funded',
    consumable: true,
  },
  over_trading: {
    type: 'over_trading',
    label: 'Over-Trading Waiver',
    description: 'Waives the over-trading conduct flag on your next payout (single use - spent after one payout).',
    usd: 300,
    ruleKey: 'over_trading',
    scope: 'funded',
    consumable: true,
  },
  scheduled_event: {
    type: 'scheduled_event',
    label: 'Scheduled-Event Waiver',
    description: 'Waives the scheduled-event pre-positioning conduct flag on your next payout (single use - spent after one payout).',
    usd: 400,
    ruleKey: 'scheduled_event_pre_positioning',
    scope: 'funded',
    consumable: true,
  },
  profit_concentration: {
    type: 'profit_concentration',
    label: 'Profit-Concentration Waiver',
    description: 'Waives the profit-concentration conduct flag on your next payout (single use - spent after one payout).',
    usd: 400,
    ruleKey: 'profit_concentration',
    scope: 'funded',
    consumable: true,
  },
  balance_boost: {
    type: 'balance_boost',
    label: 'Balance Boost',
    description:
      'While your account is in drawdown, add real funds to your Volumetrica balance to climb back toward your starting balance.',

    pricePer100Usd: 10,

    balanceUpdateAction: 0,
    ruleKey: null,
    scope: 'funded',
  },

  session_boost_ny: {
    type: 'session_boost_ny',
    label: 'Session Profit Boost - New York',
    description:
      'A 10% boost for one New York session (08:00-17:00 ET). Every closed trade during that session earns +10% in your favor - winners get +10% on top, losers get 10% of the loss handed back.',
    usd: 30,
    sessionVariant: 'ny',
    ruleKey: null,
    scope: 'funded',
  },
  session_boost_asia: {
    type: 'session_boost_asia',
    label: 'Session Profit Boost - Asia',
    description:
      'A 10% boost for one Asia session (18:00-03:00 ET). Every closed trade during that session earns +10% in your favor - winners get +10% on top, losers get 10% of the loss handed back.',
    usd: 20,
    sessionVariant: 'asia',
    ruleKey: null,
    scope: 'funded',
  },
  session_boost_london: {
    type: 'session_boost_london',
    label: 'Session Profit Boost - London',
    description:
      'A 10% boost for one London session (03:00-08:00 ET). Every closed trade during that session earns +10% in your favor - winners get +10% on top, losers get 10% of the loss handed back.',
    usd: 20,
    sessionVariant: 'london',
    ruleKey: null,
    scope: 'funded',
  },
}

export const POWERUP_TYPES: string[] = Object.keys(POWERUP_CATALOG)

export function getPowerup(type: string): PowerupDef | null {
  if (!type || typeof type !== 'string') return null
  return POWERUP_CATALOG[type] ?? null
}

export function computeBalanceBoostPriceUsd(amountUsd: number): number | null {
  const rate = POWERUP_CATALOG.balance_boost?.pricePer100Usd
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return null
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) return null
  return Math.round((amountUsd / 100) * rate)
}

export type PowerupEntry = {
  purchasedAt?: string
  orderRef?: string

  expiresAt?: string

  consumedByPayoutId?: string
  consumedAt?: string
  [k: string]: unknown
} | null | undefined

export function isPowerupConsumed(entry: unknown): boolean {
  const e = entry as any
  return !!(e && typeof e === 'object' && e.consumedByPayoutId)
}

export function isPowerupHeld(type: string, entry: unknown): boolean {
  if (!entry) return false
  const def = getPowerup(type)
  if (def?.consumable === true && isPowerupConsumed(entry)) return false
  return true
}

export function isWaiverActiveForPayout(
  type: string,
  entry: unknown,
  payoutId: string,
): boolean {
  const def = getPowerup(type)
  if (!def?.ruleKey) return false
  if (def.consumable !== true) return true
  const e = entry as any
  const consumedBy = e && typeof e === 'object' ? e.consumedByPayoutId : null
  return !consumedBy || consumedBy === payoutId
}

export function activePowerupsForPayout(
  powerups: Record<string, any> | null | undefined,
  payoutId: string,
): Record<string, any> {
  const out: Record<string, any> = {}
  for (const [type, entry] of Object.entries(powerups ?? {})) {
    const def = getPowerup(type)
    if (!def?.ruleKey || isWaiverActiveForPayout(type, entry, payoutId)) {
      out[type] = entry
    }
  }
  return out
}

export function consumableWaiverTypes(): string[] {
  return Object.values(POWERUP_CATALOG)
    .filter(d => d.consumable === true && !!d.ruleKey)
    .map(d => d.type)
}
