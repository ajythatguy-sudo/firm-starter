import { describe, it, expect } from 'vitest'
import { analyzeConduct } from '@/lib/payout-conduct-checks'

function trade(tradeId: string, symbol: string, closedAt: string, netPnl: number) {
  return {
    tradeId, symbol, side: 'long', quantity: 1, entryPrice: 100, exitPrice: 110,
    grossPnl: netPnl, netPnl, commission: 0, openedAt: closedAt, closedAt,
    durationSeconds: 60, maxAdverseExcursion: 0, maxFavorableExcursion: netPnl,
  }
}

const trades = [
  trade('t1', 'ES', '2026-06-23T15:00:00Z', 1000),
  trade('t2', 'NQ', '2026-06-24T15:00:00Z', 100),
  trade('t3', 'CL', '2026-06-25T15:00:00Z', 100),
]
const EFF = '2026-06-22T23:00:00Z'
const FUNDED_AFTER = '2026-06-23T00:00:00Z'
const FUNDED_LEGACY = '2026-05-01T00:00:00Z'

describe('30% consistency gate (contracted account style)', () => {
  it('instant-funded Gas funded after the old cutoff remains exempt', () => {
    const c = analyzeConduct(trades, 2000, { isFunded: true, style: 'track', billingStyle: 'instant', accountCreatedAt: FUNDED_AFTER, streetRulesEffectiveAt: EFF })
    expect(c.flags.consistency.severity).toBe('none')
  })

  it('LEGACY instant-funded GAS (funded BEFORE the cutoff) → EXEMPT', () => {
    const c = analyzeConduct(trades, 2000, { isFunded: true, style: 'track', billingStyle: 'instant', accountCreatedAt: FUNDED_LEGACY, streetRulesEffectiveAt: EFF })
    expect(c.flags.consistency.severity).toBe('none')
  })

  it('non-instant GAS → EXEMPT (regardless of funding date)', () => {
    const c = analyzeConduct(trades, 2000, { isFunded: true, style: 'track', billingStyle: 'standard', accountCreatedAt: FUNDED_AFTER, streetRulesEffectiveAt: EFF })
    expect(c.flags.consistency.severity).toBe('none')
  })

  it('Electric (street) → DENY regardless of funding date (gets it via style)', () => {
    const c = analyzeConduct(trades, 2000, { isFunded: true, style: 'street', accountCreatedAt: FUNDED_LEGACY, streetRulesEffectiveAt: EFF })
    expect(c.flags.consistency.severity).toBe('deny')
  })

  it('Gas remains exempt when its cycle straddles the old cutoff', () => {
    const straddle = [trade('t0', 'GC', '2026-06-20T15:00:00Z', 50), ...trades]
    const c = analyzeConduct(straddle, 2000, { isFunded: true, style: 'track', billingStyle: 'instant', accountCreatedAt: FUNDED_AFTER, streetRulesEffectiveAt: EFF })
    expect(c.flags.consistency.severity).toBe('none')
  })
})
