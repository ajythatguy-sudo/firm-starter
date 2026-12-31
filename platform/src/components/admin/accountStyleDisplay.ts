import {
  getAccountRules,
  classifyGeneration,
  maeDenyPct,
  type AccountStyle,
  type AccountSizeRule,
  type Generation,
  type GenerationInput,
} from '@/lib/accountRules'

export type StyleBrand = 'gas' | 'electric' | 'diesel'

export interface StyleClassifyInput {

  accountStyle?: string | null

  billingStyle?: string | null
}

export function normalizeStyle(raw?: string | null): AccountStyle {
  return raw === 'street' ? 'street' : 'track'
}

export function classifyStyleBrand(input: StyleClassifyInput): StyleBrand {
  const billing = (input.billingStyle || '').toLowerCase()
  if (normalizeStyle(input.accountStyle) !== 'street') return 'gas'
  return billing === 'instant' ? 'diesel' : 'electric'
}

export function brandRuleStyle(brand: StyleBrand): AccountStyle {
  return brand === 'gas' ? 'track' : 'street'
}

export const STYLE_BRAND_LABEL: Record<StyleBrand, string> = {
  gas: 'Gas',
  electric: 'Electric',
  diesel: 'Diesel',
}

export const STYLE_BRAND_TAGLINE: Record<StyleBrand, string> = {
  gas: 'Trailing intraday drawdown · no daily loss limit · no consistency rule',
  electric: 'End-of-day drawdown · 30% consistency (funded) · no daily loss limit',
  diesel: 'Instant funded · trailing intraday DD · 30% consistency · no daily loss limit',
}

export const STYLE_BRAND_BADGE_CLASS: Record<StyleBrand, string> = {
  gas: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  electric: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
  diesel: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
}

export function styleBrandLabel(input: StyleClassifyInput): string {
  return STYLE_BRAND_LABEL[classifyStyleBrand(input)]
}

export { classifyGeneration }
export type { Generation, GenerationInput }

export const GENERATION_LABEL: Record<Generation, string> = { 1: 'Gen 1', 2: 'Gen 2', 3: 'Gen 3' }

export const GENERATION_TAGLINE: Record<Generation, string> = {
  1: 'Legacy — Trader Agreement v1.0 (§11 movable). Migrated to Electric 2026-06-22.',
  2: 'Locked cohort — Gas, basis 6/07–6/23/26, strict agreement. 50% MAE, min $2,000 cap. Do not change.',
  3: 'Current lineup — Electric/Diesel + Gas from 6/23/26 (30% MAE Gas). Per-size caps.',
}

export const GENERATION_BADGE_CLASS: Record<Generation, string> = {
  1: 'bg-slate-500/15 text-slate-300 border-slate-500/30',
  2: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  3: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
}

export function brandRulesForSize(brand: StyleBrand, size: number): AccountSizeRule {
  return getAccountRules(size, brandRuleStyle(brand))
}

export interface BreachInput {

  balance?: number | null

  equity?: number | null

  initialBalance?: number | null
  accountSize: number
  brand: StyleBrand

  accountType?: string | null

  generation?: Generation

  createdAt?: string | null
}

export interface BreachLabel {

  key: 'drawdown' | 'daily_loss_limit' | 'consistency' | 'mae'
  label: string

  breached: boolean
  detail?: string
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

export function drawdownBreach(input: BreachInput): BreachLabel | null {
  const rule = brandRulesForSize(input.brand, input.accountSize)
  const init = num(input.initialBalance)
  const bal = num(input.balance)
  if (init == null || bal == null) return null
  const floor = init - rule.maxDrawdown
  const breached = bal <= floor

  const ddKind = input.brand !== 'diesel' && rule.drawdownType === 'eod' ? 'EOD' : 'trailing'
  return {
    key: 'drawdown',
    label: `${ddKind} drawdown`,
    breached,
    detail: breached
      ? `Balance $${bal.toLocaleString()} at/under floor $${floor.toLocaleString()}`
      : `Floor $${floor.toLocaleString()} ($${rule.maxDrawdown.toLocaleString()} ${ddKind} DD)`,
  }
}

export function dailyLossLimitLabel(input: BreachInput, todayPnl?: number | null): BreachLabel | null {
  const rule = brandRulesForSize(input.brand, input.accountSize)
  if (rule.dailyLossLimit == null) return null
  if ((input.accountType || '').toLowerCase() === 'evaluation') return null
  const dll = rule.dailyLossLimit
  const pnl = num(todayPnl)
  const breached = pnl != null && pnl <= -dll
  return {
    key: 'daily_loss_limit',
    label: 'Daily loss limit',
    breached,
    detail: breached
      ? `Today $${pnl!.toLocaleString()} breached -$${dll.toLocaleString()} DLL`
      : `-$${dll.toLocaleString()} per day`,
  }
}

export function consistencyLabel(
  input: BreachInput,
  biggestWinDayPnl?: number | null,
  totalCycleNetPnl?: number | null,
): BreachLabel | null {
  const rule = brandRulesForSize(input.brand, input.accountSize)
  if (rule.fundedConsistencyPct == null) return null
  if ((input.accountType || '').toLowerCase() === 'evaluation') return null
  const pct = rule.fundedConsistencyPct
  const big = num(biggestWinDayPnl)
  const total = num(totalCycleNetPnl)
  let breached = false
  let detail = `Single best day must be ≤ ${pct}% of cycle net profit`
  if (big != null && total != null && total > 0) {
    const share = (big / total) * 100
    breached = share > pct
    detail = `Best day $${big.toLocaleString()} = ${share.toFixed(0)}% of $${total.toLocaleString()} cycle (limit ${pct}%)`
  }
  return { key: 'consistency', label: `${pct}% consistency`, breached, detail }
}

export function maeLabel(input: BreachInput, worstTradeMae?: number | null): BreachLabel {
  const rule = brandRulesForSize(input.brand, input.accountSize)

  const denyPct = maeDenyPct(
    input.brand === 'gas' ? 'track' : 'street',
    input.generation,
    input.createdAt ?? null,
  )
  const denyDollars = Math.round(rule.maxDrawdown * (denyPct / 100))
  const mae = num(worstTradeMae)
  const breached = mae != null && mae >= denyDollars
  return {
    key: 'mae',
    label: `MAE deny ${denyPct}%`,
    breached,
    detail: breached
      ? `Worst trade MAE $${mae!.toLocaleString()} ≥ $${denyDollars.toLocaleString()} (${denyPct}% of DD)`
      : `Deny at $${denyDollars.toLocaleString()} (${denyPct}% of $${rule.maxDrawdown.toLocaleString()} DD)`,
  }
}
