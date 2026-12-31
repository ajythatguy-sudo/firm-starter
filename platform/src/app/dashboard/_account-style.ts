import {
  ACCOUNT_RULES,
  STREET_RULES,
  getAccountRules,
  classifyGeneration,
  maeDenyPct,
  type AccountStyle,
  type AccountSizeRule,
  type Generation,
} from '@/lib/accountRules'

export interface StyleableAccount {

  accountStyle?: string | null

  billingStyle?: string | null

  createdAt?: string | null
}

export function resolveAccountStyle(account: StyleableAccount | null | undefined): AccountStyle {
  const raw = (account?.accountStyle || '').toLowerCase()
  if (raw === 'street') return 'street'
  if (raw === 'track') return 'track'

  return 'track'
}

export function isInstantFunded(account: StyleableAccount | null | undefined): boolean {
  return (account?.billingStyle || '').toLowerCase() === 'instant'
}

export function accountStyleLabel(account: StyleableAccount | null | undefined): 'Gas' | 'Electric' | 'Diesel' {

  if (resolveAccountStyle(account) !== 'street') return 'Gas'
  return isInstantFunded(account) ? 'Diesel' : 'Electric'
}

export function accountStyleTagline(account: StyleableAccount | null | undefined): string {
  const label = accountStyleLabel(account)
  if (label === 'Diesel') return 'Instant funded · trailing drawdown · 30% consistency'
  if (label === 'Electric') return 'End-of-day drawdown · 30% consistency · no daily loss limit'
  return 'Trailing drawdown · no daily loss limit · no consistency'
}

export function rulesForAccount(
  account: (StyleableAccount & { accountSize?: number | null }) | null | undefined,
): AccountSizeRule {
  return getAccountRules(account?.accountSize ?? 50000, resolveAccountStyle(account))
}

export interface FundedRuleSummary {
  drawdownLabel: string
  dailyLossLimit: number | null
  consistencyPct: number | null
  maePct: number
  contracts: number
}

export function fundedRuleSummary(
  account: (StyleableAccount & { accountSize?: number | null }) | null | undefined,

  generation?: Generation,
): FundedRuleSummary {
  const style = resolveAccountStyle(account)
  const rule = rulesForAccount(account)
  return {

    drawdownLabel: style === 'street' && !isInstantFunded(account) ? 'End-of-day trailing' : 'Trailing (24/7)',
    dailyLossLimit: rule.dailyLossLimit,
    consistencyPct: rule.fundedConsistencyPct,
    maePct: maeDenyPct(style, generation, account?.createdAt ?? null),
    contracts: rule.fundedContracts,
  }
}

export { ACCOUNT_RULES, STREET_RULES }
export type { AccountStyle, AccountSizeRule }
