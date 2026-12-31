import { describe, expect, it } from 'vitest'
import { computeDirectCommissionCents, backfillCommissionCents } from '@/lib/commission-math'
import { DEFAULT_COMMISSION_RATE } from '@/lib/accountRules'

const AMOUNT = 10_000

function direct(rate: unknown) {
  return computeDirectCommissionCents({
    amountCents: AMOUNT,
    items: [],
    normalRate: rate as number,
  })
}

describe('a NUMERIC rate arriving as a string is honoured, not discarded', () => {
  it('pays the stored 10%, not the 15% default', () => {
    const asString = direct('0.1000')
    const asNumber = direct(0.1)
    expect(asString.cents).toBe(asNumber.cents)
    expect(asString.cents).toBe(1000)

    expect(asString.alerts.join(' ')).not.toContain('invalid normalRate')
  })

  it('pays the stored 18%, not the 15% default (the real-world underpayment)', () => {

    expect(direct('0.1800').cents).toBe(direct(0.18).cents)
    expect(direct('0.1800').cents).toBe(1800)
  })

  it('agrees with the numeric form across every rate the table actually holds', () => {
    for (const r of ['0.1000', '0.1500', '0.1600', '0.1750', '0.1800', '0.2000']) {
      expect(direct(r).cents, `rate ${r}`).toBe(direct(Number(r)).cents)
    }
  })

  it('backfillCommissionCents honours a string rate too', () => {
    expect(backfillCommissionCents(AMOUNT, 'standard', '0.1800' as unknown as number))
      .toBe(backfillCommissionCents(AMOUNT, 'standard', 0.18))
  })
})

describe('genuinely invalid rates still fail to the default', () => {

  for (const bad of [null, undefined, '', 'abc', NaN, 0, -0.1, 1.5, '2']) {
    it(`${JSON.stringify(bad)} falls back to DEFAULT_COMMISSION_RATE`, () => {
      const out = direct(bad)
      expect(out.cents).toBe(Math.floor(AMOUNT * DEFAULT_COMMISSION_RATE))
      expect(out.alerts.join(' ')).toContain('invalid normalRate')
    })
  }
})
