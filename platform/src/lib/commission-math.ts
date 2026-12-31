import { DEFAULT_COMMISSION_RATE, DIESEL_COMMISSION_RATE } from '@/lib/accountRules'

export type CommissionSizeKey = '25k' | '50k' | '100k' | '150k'

export interface CommissionCartLine {
  accountSize?: number | string | null
  billingStyle?: string | null
  accountStyle?: string | null

  paidUsd?: number | null
}

export type CommissionPricer = (
  sizeKey: string,
  billingStyle: 'standard' | 'activation' | 'instant',
  hasAffiliate: boolean,
  customDiscountRate: number | null,
  accountStyle: 'track' | 'street',
) => number

const BOUNDS_EPS_CENTS = 100

export function parseAccountSizeKey(v: unknown): CommissionSizeKey | null {
  let n: number
  if (typeof v === 'number') {
    n = v
  } else if (typeof v === 'string') {
    const s = v.trim().toLowerCase()
    if (!s) return null
    const km = s.match(/^(\d+(?:\.\d+)?)\s*k$/)
    n = km ? Number(km[1]) * 1000 : Number(s)
  } else {
    return null
  }
  if (!Number.isFinite(n) || n <= 0) return null
  return n >= 150_000 ? '150k' : n >= 100_000 ? '100k' : n >= 50_000 ? '50k' : '25k'
}

export interface DirectCommissionResult {
  cents: number

  alerts: string[]
}

export function computeDirectCommissionCents(params: {
  items: CommissionCartLine[]
  amountCents: number
  normalRate: number
  customDiscountRate?: number | null
  pricer?: CommissionPricer
}): DirectCommissionResult {
  const alerts: string[] = []
  const A = Math.max(0, Math.round(params.amountCents))

  let r = typeof params.normalRate === 'number' ? params.normalRate : Number(params.normalRate)
  if (!Number.isFinite(r) || r <= 0 || r > 1) {
    alerts.push(`invalid normalRate ${String(params.normalRate)} — using DEFAULT_COMMISSION_RATE`)
    r = DEFAULT_COMMISSION_RATE
  }

  const items = Array.isArray(params.items) ? params.items : []
  if (items.length === 0) {
    alerts.push('empty items — flat normal rate on the whole charge (no Diesel split possible)')
    return { cents: Math.floor(A * r), alerts }
  }

  const customDiscountRate = params.customDiscountRate ?? null

  let dieselCommissionCents = 0
  let dieselBaseCents = 0
  let normalBaseCents = 0
  let anyDieselUnpriceable = false
  let allLinesPaid = true
  let paidSumCents = 0

  for (const it of items) {
    const style = it.billingStyle ?? null
    const isDiesel = style === 'instant'
    if (style !== 'standard' && style !== 'activation' && style !== 'instant') {
      alerts.push(`line has missing/unknown billingStyle '${String(style)}' — treated non-Diesel`)
    }

    let baseCents: number | null = null
    if (typeof it.paidUsd === 'number' && Number.isFinite(it.paidUsd) && it.paidUsd >= 0) {
      baseCents = Math.round(it.paidUsd * 100)
      paidSumCents += baseCents
    } else {
      allLinesPaid = false
      if (params.pricer) {
        const sizeKey = parseAccountSizeKey(it.accountSize)
        if (sizeKey) {
          const priceUsd = params.pricer(
            sizeKey,
            (isDiesel ? 'instant' : style === 'activation' ? 'activation' : 'standard'),
            true,
            customDiscountRate,
            it.accountStyle === 'street' ? 'street' : 'track',
          )
          baseCents = Math.round(priceUsd * 100)
        } else {
          alerts.push(`unparseable accountSize '${String(it.accountSize)}' — line cannot be catalog-priced`)
        }
      }
    }

    if (baseCents === null) {
      if (isDiesel) anyDieselUnpriceable = true

      continue
    }

    if (isDiesel) {
      dieselBaseCents += baseCents
      dieselCommissionCents += Math.floor(baseCents * DIESEL_COMMISSION_RATE)
    } else {
      normalBaseCents += baseCents
    }
  }

  if (anyDieselUnpriceable) {

    alerts.push('unpriceable Diesel line — paid never-overpay floor min(rate, 10%) x charge; review for manual top-up')
    return { cents: Math.floor(A * Math.min(r, DIESEL_COMMISSION_RATE)), alerts }
  }

  if (allLinesPaid && paidSumCents - A > BOUNDS_EPS_CENTS) {
    alerts.push(`per-line paidUsd total ${paidSumCents}c exceeds charged amount ${A}c`)
  }
  if (dieselBaseCents > A + BOUNDS_EPS_CENTS) {
    alerts.push(`diesel base ${dieselBaseCents}c exceeds charged amount ${A}c`)
  }

  const remainderCents = Math.max(0, A - dieselBaseCents - normalBaseCents)
  const payableNormalBase = Math.min(
    normalBaseCents + remainderCents,
    Math.max(0, A - Math.min(dieselBaseCents, A)),
  )

  let cents = dieselCommissionCents + Math.floor(payableNormalBase * r)

  const cappedDiesel = Math.min(dieselBaseCents, A)
  const upper = Math.min(
    Math.floor(cappedDiesel * DIESEL_COMMISSION_RATE) + Math.floor((A - cappedDiesel) * r) + BOUNDS_EPS_CENTS,
    Math.floor(A * Math.max(r, DIESEL_COMMISSION_RATE)) + BOUNDS_EPS_CENTS,
  )
  const lower = Math.max(0, Math.floor(A * Math.min(r, DIESEL_COMMISSION_RATE)) - BOUNDS_EPS_CENTS)
  if (cents > upper) {
    alerts.push(`OVERPAY clamped: computed ${cents}c > upper bound ${upper}c (amount ${A}c, dieselBase ${dieselBaseCents}c, rate ${r})`)
    cents = upper
  } else if (cents < lower) {
    alerts.push(`computed ${cents}c below lower bound ${lower}c (amount ${A}c, dieselBase ${dieselBaseCents}c, rate ${r}) — kept (never inflate); review for manual top-up`)
  }

  return { cents: Math.max(0, cents), alerts }
}

export function backfillCommissionCents(
  amountCents: number,
  paymentType: string | null | undefined,
  normalRate: number,
): number {
  const A = Math.max(0, Math.round(amountCents))

  const rNum = typeof normalRate === 'number' ? normalRate : Number(normalRate)
  const r = Number.isFinite(rNum) && rNum > 0 && rNum <= 1 ? rNum : DEFAULT_COMMISSION_RATE
  const isDiesel = typeof paymentType === 'string' && /^instant_funded_/i.test(paymentType)
  return Math.floor(A * (isDiesel ? DIESEL_COMMISSION_RATE : r))
}
