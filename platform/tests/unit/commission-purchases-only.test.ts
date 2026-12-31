import { describe, it, expect } from 'vitest'
import { isCommissionableProductType } from '@/lib/db'

describe('isCommissionableProductType — commission on account purchases only', () => {
  const PURCHASES = [
    'standard_25k', 'standard_50k', 'standard_100k', 'standard_150k',
    'instant_funded_25k', 'instant_funded_50k', 'instant_funded_100k', 'instant_funded_150k',
    'STANDARD_50K',
  ]
  const NON_PURCHASES = [
    'eval_reset', 'account_reset',
    'activation_fee', 'activation_50k', 'activation_100k', 'activation_150k',
    'powerup_balance_boost', 'powerup_doubling', 'powerup_over_trading',
    'powerup_session_boost_ny', 'powerup_session_boost_asia', 'powerup_mae',
    'evaluation_renewal', 'backfill_recovery', 'l2_subscription',
    '', 'unknown', null, undefined,
  ]

  it('commissions every account-purchase product type', () => {
    for (const pt of PURCHASES) expect(isCommissionableProductType(pt), pt).toBe(true)
  })

  it('never commissions resets, activations, power-ups, renewals, or subscriptions', () => {
    for (const pt of NON_PURCHASES) expect(isCommissionableProductType(pt as any), String(pt)).toBe(false)
  })
})
