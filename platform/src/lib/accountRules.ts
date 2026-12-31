export const ACCOUNT_STATUS = {
  ACTIVE: 'active',
  PASSED: 'passed',
  AWAITING_ACTIVATION: 'awaiting_activation',
  PENDING_ACTIVATION: 'pending_activation',
  PROVISIONING: 'provisioning',
  AWAITING_AGREEMENT: 'awaiting_agreement',

  WAITING_SLOT: 'waiting_slot',
  UPGRADED: 'upgraded',
  CANCELLED: 'cancelled',
  FAILED: 'failed',
  DISABLED: 'disabled',
  PROVISIONING_FAILED: 'provisioning_failed',
} as const
export type AccountStatus = typeof ACCOUNT_STATUS[keyof typeof ACCOUNT_STATUS]

export const VOL_STATUS = {
  INITIALIZED: 0,
  ACTIVE: 1,
  CHALLENGE_SUCCESS: 2,
  ENABLED: 3,
  CHALLENGE_FAILED: 4,
  ON_HOLD: 5,
  UPGRADE: 6,
  EXPIRED: 7,
  DISABLED: 8,
} as const
export type VolStatus = typeof VOL_STATUS[keyof typeof VOL_STATUS]

export interface AccountSizeRule {
  profitTarget: number
  maxDrawdown: number
  minWinningDayPnl: number
  evalContracts: number
  fundedContracts: number

  drawdownType: 'trailing' | 'eod'

  dailyLossLimit: number | null

  evalConsistencyPct: number | null

  fundedConsistencyPct: number | null
}

export type AccountStyle = 'track' | 'street'

export const ACCOUNT_RULES = {
  25000:  { profitTarget: 1375, maxDrawdown: 1000, minWinningDayPnl: 130, evalContracts: 5, fundedContracts: 5, drawdownType: 'trailing', dailyLossLimit: null, evalConsistencyPct: null, fundedConsistencyPct: null },
  50000:  { profitTarget: 2750, maxDrawdown: 2000, minWinningDayPnl: 130, evalContracts: 5, fundedContracts: 5, drawdownType: 'trailing', dailyLossLimit: null, evalConsistencyPct: null, fundedConsistencyPct: null },
  100000: { profitTarget: 5500, maxDrawdown: 3500, minWinningDayPnl: 130, evalContracts: 5, fundedContracts: 5, drawdownType: 'trailing', dailyLossLimit: null, evalConsistencyPct: null, fundedConsistencyPct: null },
  150000: { profitTarget: 8250, maxDrawdown: 5000, minWinningDayPnl: 130, evalContracts: 5, fundedContracts: 5, drawdownType: 'trailing', dailyLossLimit: null, evalConsistencyPct: null, fundedConsistencyPct: null },
} as const satisfies Record<number, AccountSizeRule>

export const STREET_RULES = {
  25000:  { profitTarget: 1375, maxDrawdown: 1000, minWinningDayPnl: 130, evalContracts: 5, fundedContracts: 3, drawdownType: 'eod', dailyLossLimit: null, evalConsistencyPct: null, fundedConsistencyPct: 30 },
  50000:  { profitTarget: 2750, maxDrawdown: 2000, minWinningDayPnl: 130, evalContracts: 5, fundedContracts: 3, drawdownType: 'eod', dailyLossLimit: null, evalConsistencyPct: null, fundedConsistencyPct: 30 },
  100000: { profitTarget: 5500, maxDrawdown: 3500, minWinningDayPnl: 130, evalContracts: 5, fundedContracts: 5, drawdownType: 'eod', dailyLossLimit: null, evalConsistencyPct: null, fundedConsistencyPct: 30 },
  150000: { profitTarget: 8250, maxDrawdown: 5000, minWinningDayPnl: 130, evalContracts: 5, fundedContracts: 5, drawdownType: 'eod', dailyLossLimit: null, evalConsistencyPct: null, fundedConsistencyPct: 30 },
} as const satisfies Record<number, AccountSizeRule>

export const ACCOUNT_SIZES = [25000, 50000, 100000, 150000] as const
export type AccountSize = typeof ACCOUNT_SIZES[number]

export const ACCOUNT_RULES_BY_STYLE: Record<AccountStyle, Record<AccountSize, AccountSizeRule>> = {
  track: ACCOUNT_RULES,
  street: STREET_RULES,
}

export function getAccountRules(size: number, style: AccountStyle = 'track'): AccountSizeRule {
  const table = ACCOUNT_RULES_BY_STYLE[style] ?? ACCOUNT_RULES_BY_STYLE.track
  return table[size as AccountSize] ?? table[50000]
}

export function formatContractLimit(contracts: number): string {
  return `${contracts} minis / ${contracts * 10} micros`
}

export function contractLimitSummary(
  size: number,
  style: AccountStyle = 'track',
  fundedOnly = false,
): string {
  const r = getAccountRules(size, style)
  if (fundedOnly) return formatContractLimit(r.fundedContracts)
  if (r.evalContracts === r.fundedContracts) return formatContractLimit(r.evalContracts)
  return `${r.evalContracts} eval / ${r.fundedContracts} funded`
}

export const DEFAULT_COMMISSION_RATE = 0.15

export const DIESEL_TRAILING_EFFECTIVE_ISO = '2026-07-11T00:00:00-07:00'

export function streetAccountUsesEodDrawdown(
  style: AccountStyle,
  opts?: { billingStyle?: string | null; createdAt?: string | Date | null },
): boolean {
  if (style !== 'street') return false
  if ((opts?.billingStyle ?? '') !== 'instant') return true

  const raw = opts?.createdAt
  const ms = raw instanceof Date ? raw.getTime() : raw ? new Date(raw).getTime() : NaN
  if (!Number.isFinite(ms)) return true
  return ms < new Date(DIESEL_TRAILING_EFFECTIVE_ISO).getTime()
}

export const DIESEL_COMMISSION_RATE = 0.10

export const SIGNUP_DEFAULT_COMMISSION_RATE = 0.10

export const OVERRIDE_COMMISSION_RATE = 0.01

export const COMMISSION_CREDIT_MIN_AGE_DAYS = 30

export function isInstasettleAccount(account: { stripePaymentId?: string }): boolean {
  return !!account.stripePaymentId && account.stripePaymentId.startsWith('is_')
}

export function isActivationBilling(billingStyle: string | null | undefined): boolean {
  return billingStyle === 'activation' || billingStyle === 'activation_fee'
}

export const DEAD_FUNDED_STATUSES: ReadonlySet<string> = new Set([
  'cancelled',
  'failed',
  'provisioning_failed',
  'disabled',
])

export function isDeadFundedAccount(account: { status: string }): boolean {
  return DEAD_FUNDED_STATUSES.has(account.status)
}

export function isLiveFundedAccount(account: { status: string }): boolean {
  return !DEAD_FUNDED_STATUSES.has(account.status)
}

export const PARKED_STATUSES: readonly string[] = [
  ACCOUNT_STATUS.DISABLED,
  ACCOUNT_STATUS.PROVISIONING_FAILED,
  ACCOUNT_STATUS.WAITING_SLOT,
  ACCOUNT_STATUS.PENDING_ACTIVATION,
  ACCOUNT_STATUS.AWAITING_ACTIVATION,
  ACCOUNT_STATUS.PROVISIONING,
]

export function isParkedStatus(s?: string | null): boolean {
  if (typeof s !== 'string') return false
  const normalized = s.trim().toLowerCase()
  return PARKED_STATUSES.includes(normalized)
}

export const PAYOUT_RULES = {

  MAX_PAYOUT: 2500,
  MIN_PAYOUT: 500,

  PAYOUT_PROCESSING_MAX_BUSINESS_DAYS: 14,

  INACTIVITY_FORFEIT_DAYS_EVAL: 25,
  INACTIVITY_FORFEIT_DAYS_FUNDED: 14,

  INACTIVITY_FORFEIT_DAYS: 14,
  MIN_TRADING_DAYS: 8,
  MIN_WINNING_DAYS: 6,
  MIN_WINNING_DAY_PNL: 130,

  PROFIT_SPLIT: { trader: 80, platform: 20 },
} as const

export function payoutSlaDueAt(reviewedAtIso: string | Date | null | undefined): string | null {
  if (reviewedAtIso == null) return null
  const start = reviewedAtIso instanceof Date ? new Date(reviewedAtIso.getTime()) : new Date(reviewedAtIso)
  if (!Number.isFinite(start.getTime())) return null

  let remaining = PAYOUT_RULES.PAYOUT_PROCESSING_MAX_BUSINESS_DAYS
  const due = new Date(start.getTime())
  while (remaining > 0) {
    due.setUTCDate(due.getUTCDate() + 1)
    const dow = due.getUTCDay()
    if (dow !== 0 && dow !== 6) remaining--
  }
  return due.toISOString()
}

export const PROFIT_REQUEST_RULE = {
  ACTIVATION_ISO: '2026-06-07T18:00:00-07:00',
  PCT: 0.5,
} as const

export function accountGetsHalfProfitRule(accountCreatedAt: string | null | undefined): boolean {
  if (!accountCreatedAt) return false
  const createdMs = new Date(accountCreatedAt).getTime()
  if (!Number.isFinite(createdMs)) return false
  return createdMs >= new Date(PROFIT_REQUEST_RULE.ACTIVATION_ISO).getTime()
}

export interface TierBasisAccount {
  splitBasisAt?: string | null
  createdAt?: string | null
}

export function accountTierBasis(account: TierBasisAccount): string | null | undefined {
  return account.splitBasisAt ?? account.createdAt
}

export function isLegacyAccount(account: TierBasisAccount): boolean
export function isLegacyAccount(splitBasisTs: string | null | undefined): boolean
export function isLegacyAccount(arg: TierBasisAccount | string | null | undefined): boolean {
  const ts = typeof arg === 'object' && arg !== null ? accountTierBasis(arg) : arg
  return !accountGetsHalfProfitRule(ts)
}

export const LEGACY_MIGRATION_BONUS_ORDER_REF = 'legacy-migration-bonus'

export type Generation = 1 | 2 | 3

export interface GenerationInput {

  accountStyle?: string | null

  splitBasisAt?: string | null

  legacyMigrationBonus?: boolean
}

export function classifyGeneration(input: GenerationInput): Generation {
  if (input.accountStyle === 'street') return 3
  if (input.legacyMigrationBonus) return 1
  if (isLegacyAccount(input.splitBasisAt ?? null)) return 1

  return isGen2LockedCohort(input.splitBasisAt ?? null) ? 2 : 3
}

export interface GenerationAccount {
  accountStyle?: string | null
  splitBasisAt?: string | null
  createdAt?: string | null
  powerups?: { profit_bonus?: { orderRef?: string } } | null
}

export function classifyAccountGeneration(account: GenerationAccount): Generation {
  return classifyGeneration({
    accountStyle: account.accountStyle,
    splitBasisAt: account.splitBasisAt ?? account.createdAt,
    legacyMigrationBonus: account.powerups?.profit_bonus?.orderRef === LEGACY_MIGRATION_BONUS_ORDER_REF,
  })
}

export const GAS_MAE_30_EFFECTIVE_ISO = '2026-06-23T00:00:00-07:00'

export function maeDenyPct(
  style: string | null | undefined,
  generation: Generation | undefined,
  fundedCreatedAtIso: string | null | undefined,
): number {
  if (style === 'street') return 50
  if (generation === 1) return 30
  if (generation === 3) return style === 'track' ? 30 : 50
  if (generation === 2) {
    const t = fundedCreatedAtIso ? new Date(fundedCreatedAtIso).getTime() : NaN
    return Number.isFinite(t) && t >= new Date(GAS_MAE_30_EFFECTIVE_ISO).getTime() ? 30 : 50
  }

  return style === 'street' ? 50 : 30
}

export function accountTraderSharePct(accountCreatedAt: string | null | undefined): number {
  return accountGetsHalfProfitRule(accountCreatedAt) ? 0.9 : 0.8
}

export const MAX_PAYOUT_GROSS_BY_SIZE: Record<AccountSize, number> = {
  25000: 1000,
  50000: 1500,
  100000: 2000,
  150000: 2500,
}

const UNKNOWN_SIZE_MAX_PAYOUT_GROSS = MAX_PAYOUT_GROSS_BY_SIZE[25000]

export const GEN2_FLAT_CAP_USD = 2000

function isGen2LockedCohort(splitBasisTs?: string | null): boolean {
  if (!splitBasisTs) return false
  const t = new Date(splitBasisTs).getTime()
  return Number.isFinite(t) && t < new Date(GAS_MAE_30_EFFECTIVE_ISO).getTime()
}

export function accountMaxPayoutGross(
  accountSize: number | null | undefined,
  splitBasisTs?: string | null,
  generation?: Generation,
): number {
  const size = Number(accountSize)
  const perSize = Number.isFinite(size)
    ? MAX_PAYOUT_GROSS_BY_SIZE[size as AccountSize] ?? UNKNOWN_SIZE_MAX_PAYOUT_GROSS
    : UNKNOWN_SIZE_MAX_PAYOUT_GROSS
  if (generation === 2 && isGen2LockedCohort(splitBasisTs)) {
    return Math.max(perSize, GEN2_FLAT_CAP_USD)
  }
  return perSize
}

export function accountMaxPayoutNet(
  accountSize: number | null | undefined,
  splitBasisTs: string | null | undefined,
  generation?: Generation,
): number {
  return Math.round(accountMaxPayoutGross(accountSize, splitBasisTs, generation) * accountTraderSharePct(splitBasisTs))
}

export function accountRequestPct(_splitBasisTs: string | null | undefined): number {
  return PROFIT_REQUEST_RULE.PCT
}

export function resolveCreatedAccountStatus(
  intendedStatus: string,
  opts: { requiresAgreement: boolean; splitBasisAt?: string | null; createdAt?: string | null },
): string {
  if (!opts.requiresAgreement) return intendedStatus
  if (intendedStatus !== ACCOUNT_STATUS.ACTIVE) return intendedStatus
  const basis = opts.splitBasisAt ?? opts.createdAt ?? null

  if (!accountGetsHalfProfitRule(basis)) return intendedStatus
  return ACCOUNT_STATUS.AWAITING_AGREEMENT
}

export const MAX_PAYABLE_FUNDED_ACCOUNTS = 5

export const MAX_RESETS_PER_ACCOUNT = 10
