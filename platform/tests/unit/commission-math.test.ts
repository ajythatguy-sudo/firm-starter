import { describe, it, expect } from 'vitest'
import {
  parseAccountSizeKey,
  computeDirectCommissionCents,
  backfillCommissionCents,
  type CommissionPricer,
} from '@/lib/commission-math'
import { DIESEL_COMMISSION_RATE } from '@/lib/accountRules'
import { getOneTimePrice } from '@/lib/crypto-payments'

const catalogPricer: CommissionPricer = getOneTimePrice

describe('parseAccountSizeKey — every size shape this codebase has stored', () => {
  it('parses slug strings (the live order/cart format)', () => {
    expect(parseAccountSizeKey('25k')).toBe('25k')
    expect(parseAccountSizeKey('50k')).toBe('50k')
    expect(parseAccountSizeKey('100k')).toBe('100k')
    expect(parseAccountSizeKey('150k')).toBe('150k')
    expect(parseAccountSizeKey('100K')).toBe('100k')
    expect(parseAccountSizeKey(' 100k ')).toBe('100k')
  })

  it('parses numeric strings and numbers (legacy rows: 50000/100000/150000)', () => {
    expect(parseAccountSizeKey('100000')).toBe('100k')
    expect(parseAccountSizeKey(100000)).toBe('100k')
    expect(parseAccountSizeKey('50000')).toBe('50k')
    expect(parseAccountSizeKey(150000)).toBe('150k')
    expect(parseAccountSizeKey(49999)).toBe('25k')
    expect(parseAccountSizeKey(50000)).toBe('50k')
  })

  it('returns null on garbage instead of silently falling through to 25k', () => {

    expect(parseAccountSizeKey('garbage')).toBe(null)
    expect(parseAccountSizeKey('')).toBe(null)
    expect(parseAccountSizeKey(null)).toBe(null)
    expect(parseAccountSizeKey(undefined)).toBe(null)
    expect(parseAccountSizeKey('0')).toBe(null)
    expect(parseAccountSizeKey(-5)).toBe(null)
    expect(parseAccountSizeKey(NaN)).toBe(null)
  })
})

describe('computeDirectCommissionCents — Diesel split on actual charged amounts', () => {
  it('pure Diesel single line with paidUsd pays exactly 10%', () => {
    const r = computeDirectCommissionCents({
      items: [{ accountSize: '100k', billingStyle: 'instant', accountStyle: 'street', paidUsd: 384.3 }],
      amountCents: 38430,
      normalRate: 0.175,
    })
    expect(r.cents).toBe(3843)
    expect(r.alerts).toEqual([])
  })

  it('5x 100K Diesel cart with paidUsd pays exactly 10% of the whole charge', () => {
    const line = { accountSize: '100k', billingStyle: 'instant', accountStyle: 'street', paidUsd: 384.3 }
    const r = computeDirectCommissionCents({
      items: [line, line, line, line, line],
      amountCents: 192150,
      normalRate: 0.15,
    })
    expect(r.cents).toBe(19215)
    expect(r.alerts).toEqual([])
  })

  it('mixed cart: Diesel line at 10%, standard line at the normal rate', () => {
    const r = computeDirectCommissionCents({
      items: [
        { accountSize: '100k', billingStyle: 'instant', paidUsd: 384.3 },
        { accountSize: '50k', billingStyle: 'standard', paidUsd: 261.0 },
      ],
      amountCents: 38430 + 26100,
      normalRate: 0.15,
    })
    expect(r.cents).toBe(Math.floor(38430 * 0.10) + Math.floor(26100 * 0.15))
  })

  it('standard-only invariant: exactly floor(amount x rate) at any rate', () => {
    for (const rate of [0.10, 0.15, 0.175, 0.20]) {
      const r = computeDirectCommissionCents({
        items: [
          { accountSize: '50k', billingStyle: 'standard', paidUsd: 66.5 },
          { accountSize: '50k', billingStyle: 'standard', paidUsd: 66.5 },
        ],
        amountCents: 13300,
        normalRate: rate,
      })
      expect(r.cents).toBe(Math.floor(13300 * rate))
    }
  })

  it('bundle free slot (paidUsd 0) — pays on the CHARGE, not the inflated catalog recompute', () => {

    const r = computeDirectCommissionCents({
      items: [
        { accountSize: '50k', billingStyle: 'standard', paidUsd: 66.5 },
        { accountSize: '50k', billingStyle: 'standard', paidUsd: 66.5 },
        { accountSize: '50k', billingStyle: 'standard', paidUsd: 0 },
      ],
      amountCents: 13300,
      normalRate: 0.15,
    })
    expect(r.cents).toBe(Math.floor(13300 * 0.15))
  })

  it('catalog-fallback clamp: recomputed lines above the actual charge never inflate the base', () => {

    const r = computeDirectCommissionCents({
      items: [{ accountSize: '25k', billingStyle: 'standard' }],
      amountCents: 4740,
      normalRate: 0.15,
      pricer: () => 59.4,
    })
    expect(r.cents).toBe(Math.floor(4740 * 0.15))
  })

  it('power-up drift beyond the account lines pays the normal rate — with NO alert (undershoot is expected)', () => {
    const r = computeDirectCommissionCents({
      items: [{ accountSize: '50k', billingStyle: 'standard', paidUsd: 66.5 }],
      amountCents: 6650 + 30000,
      normalRate: 0.15,
    })
    expect(r.cents).toBe(Math.floor((6650 + 30000) * 0.15))

    expect(r.alerts).toEqual([])
  })

  it('paidUsd OVERSHOOT (slots claim more than charged) does alert', () => {
    const r = computeDirectCommissionCents({
      items: [{ accountSize: '50k', billingStyle: 'standard', paidUsd: 100 }],
      amountCents: 6650,
      normalRate: 0.15,
    })
    expect(r.alerts.some(a => a.includes('exceeds charged amount'))).toBe(true)

    expect(r.cents).toBe(Math.floor(6650 * 0.15))
  })

  it('fallback mode (no paidUsd, real catalog): 100K Diesel recomputes at the pinned 10%-off price', () => {
    const r = computeDirectCommissionCents({
      items: [{ accountSize: '100k', billingStyle: 'instant', accountStyle: 'street' }],
      amountCents: 38430,
      normalRate: 0.175,
      pricer: catalogPricer,
    })
    expect(r.cents).toBe(3843)
    expect(r.alerts).toEqual([])
  })

  it('unparseable Diesel size in fallback mode pays the never-overpay floor + alerts', () => {
    const r = computeDirectCommissionCents({
      items: [{ accountSize: 'garbage', billingStyle: 'instant' }],
      amountCents: 38430,
      normalRate: 0.175,
      pricer: catalogPricer,
    })
    expect(r.cents).toBe(Math.floor(38430 * DIESEL_COMMISSION_RATE))
    expect(r.alerts.length).toBeGreaterThan(0)
  })

  it('missing/unknown billingStyle is treated non-Diesel + alerts (the exact-flat collapse mode)', () => {
    const r = computeDirectCommissionCents({
      items: [{ accountSize: '100k', paidUsd: 384.3 }],
      amountCents: 38430,
      normalRate: 0.15,
    })
    expect(r.cents).toBe(Math.floor(38430 * 0.15))
    expect(r.alerts.some(a => a.includes('billingStyle'))).toBe(true)
  })

  it('empty items array pays flat normal rate + alerts', () => {
    const r = computeDirectCommissionCents({ items: [], amountCents: 10000, normalRate: 0.15 })
    expect(r.cents).toBe(1500)
    expect(r.alerts.length).toBeGreaterThan(0)
  })

  it('guard: a pure-Diesel cart can never pay above ~10% of the charge', () => {

    const r = computeDirectCommissionCents({
      items: [{ accountSize: '100k', billingStyle: 'instant', paidUsd: 384.3 }],
      amountCents: 38430,
      normalRate: 0.99,
    })
    expect(r.cents).toBeLessThanOrEqual(Math.floor(38430 * DIESEL_COMMISSION_RATE) + 100)
  })
})

describe('REGRESSION PINS — the exact prod incident rows (bugged → fixed pennies)', () => {
  it('Partner single 100K Diesel ($384.30 @ 17.5%): $38.43, never the bugged $53.95', () => {
    const r = computeDirectCommissionCents({
      items: [{ accountSize: '100k', billingStyle: 'instant', accountStyle: 'street' }],
      amountCents: 38430,
      normalRate: 0.175,
      pricer: catalogPricer,
    })
    expect(r.cents).toBe(3843)
    expect(r.cents).not.toBe(5395)
  })

  it('Partner 5x 100K Diesel ($1,921.50 @ 15%): $192.15, never the bugged $243.90', () => {
    const line = { accountSize: '100k', billingStyle: 'instant', accountStyle: 'street' }
    const r = computeDirectCommissionCents({
      items: [line, line, line, line, line],
      amountCents: 192150,
      normalRate: 0.15,
      pricer: catalogPricer,
    })
    expect(r.cents).toBe(19215)
    expect(r.cents).not.toBe(24390)
  })

  it('Partner backfill mint (instant_funded_100k $1,921.50 @ 15%): $192.15, never the flat $288.22', () => {
    const cents = backfillCommissionCents(192150, 'instant_funded_100k', 0.15)
    expect(cents).toBe(19215)
    expect(cents).not.toBe(28822)
  })

  it('CEGS218 real 25K Diesel ($177.30 @ 15%): stays $17.73 (coincidentally-correct case must not move)', () => {
    const r = computeDirectCommissionCents({
      items: [{ accountSize: '25k', billingStyle: 'instant', accountStyle: 'street' }],
      amountCents: 17730,
      normalRate: 0.15,
      pricer: catalogPricer,
    })
    expect(r.cents).toBe(1773)
  })
})

describe('backfillCommissionCents — Diesel-aware safety net', () => {
  it('standard payments pay the normal rate', () => {
    expect(backfillCommissionCents(6650, 'standard_50k', 0.15)).toBe(Math.floor(6650 * 0.15))
  })
  it('every instant_funded_* size pays the pinned 10%', () => {
    for (const t of ['instant_funded_25k', 'instant_funded_50k', 'instant_funded_100k', 'instant_funded_150k']) {
      expect(backfillCommissionCents(38430, t, 0.175)).toBe(3843)
    }
  })
  it('null/undefined payment type falls back to the normal rate', () => {
    expect(backfillCommissionCents(10000, null, 0.15)).toBe(1500)
    expect(backfillCommissionCents(10000, undefined, 0.15)).toBe(1500)
  })
  it('bogus rate falls back to DEFAULT_COMMISSION_RATE, not 0 and not >100%', () => {
    expect(backfillCommissionCents(10000, 'standard_50k', NaN)).toBe(1500)
    expect(backfillCommissionCents(10000, 'standard_50k', 15)).toBe(1500)
  })
})
