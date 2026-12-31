import { describe, it, expect } from 'vitest'
import { buildPayoutPaymentTerms, payoutTraderNetUsd } from '@/lib/payout-dispatch-terms'
import { buildRequestPayoutCapBasis, toPayoutCapBasisProof } from '@/lib/payout-cap-proof'
import { accountTraderSharePct, PAYOUT_RULES } from '@/lib/accountRules'
import { PAYOUT_TOS_VERSION, renderPayoutTosText, payoutTosSha256, type PayoutTosFacts } from '@/lib/payoutTos'

function submitAttempt(amount: number, accountSize: number) {
  const res = buildRequestPayoutCapBasis({
    capturedAt: new Date(Date.now() - 5000).toISOString(),
    accountId: 'acc_1', requestAmountUsd: amount, accountSize,
    accountStyle: 'track' as any, splitBasisAt: '2026-07-01T00:00:00.000Z',
    legacyMigrationBonus: false,
  })
  const basis = toPayoutCapBasisProof(res)
  if (!res.exact || !basis) return { ok: false as const, reason: `cap_basis:${(res as any).reason}` }
  const share = accountTraderSharePct(basis.splitBasisAt)
  const facts = {
    grossAmount: amount,
    sizeLabel: `$${Number(accountSize).toLocaleString('en-US')}`,
    accountRef: `track ${Math.round(accountSize / 1000)}K`,
    methodLabel: 'Bank transfer (ACH)',
    traderSharePct: share,
    netEstimate: payoutTraderNetUsd(amount, share) ?? 0,
    processingMaxDays: PAYOUT_RULES.PAYOUT_PROCESSING_MAX_BUSINESS_DAYS,
  } as PayoutTosFacts
  const terms = buildPayoutPaymentTerms({
    payoutId: 'p1', accountId: 'acc_1', requestCreatedAt: new Date().toISOString(),
    grossAmountUsd: amount, paymentMethod: 'ach',
    paymentDetails: JSON.stringify({
      type: 'ach', accountHolderName: 'T', routingNumber: '021000021',
      accountNumber: '000123456789', accountType: 'personalChecking',
      address: { address1: '1 Main St', city: 'Austin', state: 'TX', postalCode: '78701' },
    }),
    tradeDataSnapshot: { payoutCapBasis: basis },
    payoutTosVersion: PAYOUT_TOS_VERSION,
    payoutTosSha256: payoutTosSha256(renderPayoutTosText(facts)),
    payoutTosSnapshot: { version: PAYOUT_TOS_VERSION, facts, holder: 'T' },
  })
  return terms.ok
    ? { ok: true as const, netUsd: (terms as any).terms.netAmountCents / 100 }
    : { ok: false as const, reason: (terms as any).reason }
}

describe('the per-size payout cap is untouched by the freeze fix', () => {
  const SIZES: Array<[number, number]> = [
    [25_000, 1_000], [50_000, 1_500], [100_000, 2_000], [150_000, 2_500],
  ]

  it.each(SIZES)('%iK accepts up to its cap and refuses one cent over', (size, cap) => {
    expect(submitAttempt(cap, size).ok, `$${cap} on ${size}`).toBe(true)
    expect(submitAttempt(cap - 0.01, size).ok).toBe(true)
    for (const over of [cap + 0.01, cap + 1, cap + 500]) {
      const r = submitAttempt(over, size)
      expect(r.ok, `$${over} on ${size} must be refused`).toBe(false)
      expect((r as any).reason).toBe('gross amount exceeds the immutable payout cap')
    }
  })

  it('a 25K account cannot reach the 50K cap', () => {
    expect(submitAttempt(1_500, 25_000).ok).toBe(false)
  })
})

describe('payout net is cent-exact for every requestable amount', () => {
  it('accepts amounts IEEE-754 made look non-integral', () => {

    expect(Number.isSafeInteger(1.09 * 100)).toBe(false)
    expect(payoutTraderNetUsd(1.09, 0.9)).not.toBeNull()
  })

  it('settles the sub-cent remainder instead of refusing (defect 2)', () => {

    expect(payoutTraderNetUsd(1234.56, 0.9)).toBe(1111.1)
    expect(payoutTraderNetUsd(1234.56, 0.8)).toBe(987.64)
  })

  it('is cent-exact, NOT whole dollars (defect 3)', () => {

    expect(payoutTraderNetUsd(1000.5, 0.9)).toBe(900.45)
    expect(payoutTraderNetUsd(1000.5, 0.9)).not.toBe(900)
  })

  it('accepts EVERY cent amount from $1.00 to $1,500.00 on both tiers', () => {
    for (const share of [0.9, 0.8]) {
      const refused: number[] = []
      for (let cents = 100; cents <= 150_000; cents += 1) {
        if (payoutTraderNetUsd(cents / 100, share) == null) refused.push(cents / 100)
      }
      expect(refused, `share ${share}`).toEqual([])
    }
  })

  it('never pays more than the contractual share', () => {
    for (let cents = 100; cents <= 150_000; cents += 7) {
      const gross = cents / 100
      const net = payoutTraderNetUsd(gross, 0.9)!
      expect(net).toBeLessThanOrEqual(gross * 0.9 + 1e-9)
      expect(gross * 0.9 - net).toBeLessThan(0.01)
    }
  })

  it('still rejects what the guard exists to reject', () => {
    expect(payoutTraderNetUsd(10.005, 0.9)).toBeNull()
    expect(payoutTraderNetUsd(-5, 0.9)).toBeNull()
    expect(payoutTraderNetUsd(0, 0.9)).toBeNull()
    expect(payoutTraderNetUsd('1500' as any, 0.9)).toBeNull()
    expect(payoutTraderNetUsd(NaN, 0.9)).toBeNull()
    expect(payoutTraderNetUsd(1500, 0)).toBeNull()
    expect(payoutTraderNetUsd(1500, 1.5)).toBeNull()
  })
})

describe('terms signed under the old netEstimate formula are still honoured', () => {
  const signedWith = (netEstimate: number, amount = 1446, share = 0.9) => {
    const facts = {
      grossAmount: amount,
      sizeLabel: '$50,000',
      accountRef: 'street 50K',
      methodLabel: 'Bank transfer (ACH)',
      traderSharePct: share,
      netEstimate,
      processingMaxDays: PAYOUT_RULES.PAYOUT_PROCESSING_MAX_BUSINESS_DAYS,
    } as PayoutTosFacts
    const res = buildRequestPayoutCapBasis({
      capturedAt: new Date(Date.now() - 5000).toISOString(),
      accountId: 'acc_1', requestAmountUsd: amount, accountSize: 50000,
      accountStyle: 'street' as any, splitBasisAt: '2026-07-01T00:00:00.000Z',
      legacyMigrationBonus: false,
    })
    const basis = toPayoutCapBasisProof(res)!
    return buildPayoutPaymentTerms({
      payoutId: 'p1', accountId: 'acc_1', requestCreatedAt: new Date().toISOString(),
      grossAmountUsd: amount, paymentMethod: 'ach',
      paymentDetails: JSON.stringify({
        type: 'ach', accountHolderName: 'T', routingNumber: '021000021',
        accountNumber: '000123456789', accountType: 'personalChecking',
        address: { address1: '1 Main St', city: 'Austin', state: 'TX', postalCode: '78701' },
      }),
      tradeDataSnapshot: { payoutCapBasis: basis },
      payoutTosVersion: PAYOUT_TOS_VERSION,
      payoutTosSha256: payoutTosSha256(renderPayoutTosText(facts)),
      payoutTosSnapshot: { version: PAYOUT_TOS_VERSION, facts, holder: 'T' },
    })
  }

  it('accepts the cent-exact net (current formula)', () => {

    expect(signedWith(1301.4).ok).toBe(true)
  })

  it('accepts the legacy whole-dollar net the trader actually signed', () => {

    expect(signedWith(1301).ok).toBe(true)
  })

  it('still rejects a net that is neither — no third form is tolerated', () => {
    const bad = signedWith(1400)
    expect(bad.ok).toBe(false)
    expect((bad as any).reason).toMatch(/signed payout terms/)
  })

  it('what gets PAID stays cent-exact regardless of which form was signed', () => {
    for (const signed of [1301.4, 1301]) {
      const t = signedWith(signed)
      expect(t.ok).toBe(true)
      expect((t as any).terms.netAmountCents).toBe(130140)
    }
  })
})
