import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getCycleAnchorIso: vi.fn(),
  getCycleTradesStrict: vi.fn(),
  getTradeseaFillsInWindow: vi.fn(),
  getWealthchartsFillsInWindow: vi.fn(),
  ensureFreshTrades: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  getCycleAnchorIso: mocks.getCycleAnchorIso,
  getCycleTradesStrict: mocks.getCycleTradesStrict,
  getTradeseaFillsInWindow: mocks.getTradeseaFillsInWindow,
  getWealthchartsFillsInWindow: mocks.getWealthchartsFillsInWindow,
}))
vi.mock('@/lib/trade-freshness', () => ({ ensureFreshTrades: mocks.ensureFreshTrades }))

import { computeAccountRuleCheck } from '@/lib/account-rule-check'
import { FILL_WINDOW_READER_LIMIT } from '@/lib/cross-account-positions'
import {
  CONSISTENCY_PCT,
  PROFIT_CONCENTRATION_TOP1_PCT,
  PROFIT_CONCENTRATION_TOP2_PCT,
} from '@/lib/payout-conduct-checks'

const CYCLE_START = '2026-06-01T00:00:00.000Z'

const EFFECTIVE = '2026-05-01T00:00:00.000Z'

function trade(id: string, closedAt: string, netPnl: number, symbol = 'ES') {
  return {
    id,
    symbol,
    side: 'BUY',
    quantity: 1,
    entryPrice: 100,

    exitPrice: 100 + Number(id.replace(/\D/g, '') || 0),
    pnl: netPnl,
    netPnl,
    commission: 0,
    openedAt: closedAt,
    closedAt,
    durationSeconds: 60,
    maxAdverseExcursion: 0,
    maxFavorableExcursion: netPnl,
  }
}

function account(over: Record<string, any> = {}) {
  return {
    id: 'acct-1',
    userId: 'user-1',
    volumetricaAccountId: 'VOL-1',
    accountType: 'funded',
    accountSize: 50000,
    accountStyle: 'street',
    billingStyle: 'standard',
    provider: 'volumetrica',
    status: 'active',
    createdAt: EFFECTIVE,
    streetRulesEffectiveAt: EFFECTIVE,
    powerups: {},
    ...over,
  } as any
}

const LOPSIDED_DAYS = [
  trade('t1', '2026-06-10T15:00:00.000Z', 1000),
  trade('t2', '2026-06-11T15:00:00.000Z', 100, 'NQ'),
  trade('t3', '2026-06-12T15:00:00.000Z', 100, 'CL'),
]

const BALANCED = [
  trade('t1', '2026-06-10T15:00:00.000Z', 250),
  trade('t2', '2026-06-11T15:00:00.000Z', 250, 'NQ'),
  trade('t3', '2026-06-12T15:00:00.000Z', 250, 'CL'),
  trade('t4', '2026-06-13T15:00:00.000Z', 250, 'GC'),
]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getCycleAnchorIso.mockResolvedValue(CYCLE_START)
  mocks.getCycleTradesStrict.mockResolvedValue([])
  mocks.ensureFreshTrades.mockResolvedValue({ refreshed: false, reason: 'no-vol-id' })
})

describe('consistency scope — must equal analyzeConduct (funded && street)', () => {
  it('funded Electric/Diesel (street) is in scope and in force', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue(LOPSIDED_DAYS)
    const r = await computeAccountRuleCheck(account())
    expect(r.consistency.inScope).toBe(true)
    expect(r.consistency.inForce).toBe(true)
    expect(r.consistency.breach).toBe(true)
    expect(r.consistency.topDayPct).toBeGreaterThan(CONSISTENCY_PCT)
  })

  it('funded GAS (track) is NOT in scope — no consistency rule, no breach', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue(LOPSIDED_DAYS)
    const r = await computeAccountRuleCheck(account({ accountStyle: 'track' }))
    expect(r.consistency.inScope).toBe(false)
    expect(r.consistency.inForce).toBe(false)
    expect(r.consistency.breach).toBe(false)
  })

  it('INSTANT-billed Gas is still exempt — style is the sole authority', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue(LOPSIDED_DAYS)
    const r = await computeAccountRuleCheck(
      account({ accountStyle: 'track', billingStyle: 'instant' }),
    )
    expect(r.consistency.inScope).toBe(false)
    expect(r.consistency.breach).toBe(false)
  })

  it('a street EVALUATION is not in scope — evals carry no consistency rule', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue(LOPSIDED_DAYS)
    const r = await computeAccountRuleCheck(account({ accountType: 'evaluation' }))
    expect(r.consistency.inScope).toBe(false)
    expect(r.consistency.breach).toBe(false)
  })

  it('an account with no persisted style defaults to exempt, never to restricted', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue(LOPSIDED_DAYS)
    const r = await computeAccountRuleCheck(account({ accountStyle: undefined }))
    expect(r.consistency.inScope).toBe(false)
  })
})

describe('non-retroactive bright line', () => {
  it('a cycle straddling the effective date is grandfathered → inForce false', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue([
      trade('t0', '2026-04-01T15:00:00.000Z', 50, 'GC'),
      ...LOPSIDED_DAYS,
    ])
    const r = await computeAccountRuleCheck(account())
    expect(r.consistency.inScope).toBe(true)
    expect(r.consistency.inForce).toBe(false)
    expect(r.consistency.measurable).toBe(false)
    expect(r.consistency.breach).toBe(false)
  })

  it('a missing effective date fails SAFE (never newly restricts)', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue(LOPSIDED_DAYS)
    const r = await computeAccountRuleCheck(
      account({ streetRulesEffectiveAt: null, createdAt: null }),
    )
    expect(r.consistency.inForce).toBe(false)
    expect(r.consistency.breach).toBe(false)
  })
})

describe('consistency is only measurable on a net-profitable cycle', () => {
  it('a losing cycle reports no ratio and no breach', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue([
      trade('t1', '2026-06-10T15:00:00.000Z', 400),
      trade('t2', '2026-06-11T15:00:00.000Z', -900, 'NQ'),
    ])
    const r = await computeAccountRuleCheck(account())
    expect(r.consistency.measurable).toBe(false)
    expect(r.consistency.breach).toBe(false)
    expect(r.consistency.topDayPct).toBe(0)
  })
})

describe('profit concentration', () => {
  it('applies to GAS too — it carries no style gate', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue(LOPSIDED_DAYS)
    const r = await computeAccountRuleCheck(account({ accountStyle: 'track' }))
    expect(r.concentration.inScope).toBe(true)

    expect(r.concentration.breach).toBe(true)
    expect(r.concentration.top1Pct).toBeGreaterThanOrEqual(PROFIT_CONCENTRATION_TOP1_PCT)
  })

  it('the denominator is GROSS winnings, not net cycle P&L — ratio stays ≤ 100', async () => {

    mocks.getCycleTradesStrict.mockResolvedValue([
      ...LOPSIDED_DAYS,
      trade('t9', '2026-06-13T15:00:00.000Z', -900, 'GC'),
    ])
    const r = await computeAccountRuleCheck(account())
    expect(r.concentration.grossWinnings).toBe(1200)
    expect(r.concentration.top1Pct).toBeLessThanOrEqual(100)
    expect(r.concentration.top1Pct).toBeCloseTo(83.3, 1)
  })

  it('a well-spread cycle passes both rules', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue(BALANCED)
    const r = await computeAccountRuleCheck(account())
    expect(r.consistency.breach).toBe(false)
    expect(r.concentration.breach).toBe(false)
    expect(r.concentration.measurable).toBe(true)
  })

  it('marks a ratio over the ceiling that the engine does not deny as INDETERMINATE', async () => {

    mocks.getCycleTradesStrict.mockResolvedValue([
      trade('t1', '2026-06-10T15:00:00.000Z', 1000),
      trade('t2', '2026-06-11T15:00:00.000Z', 10, 'NQ'),
    ])
    const r = await computeAccountRuleCheck(account({ accountStyle: 'track' }))
    expect(r.concentration.breach).toBe(false)
    expect(r.concentration.indeterminate).toBe(true)
  })

  it('reports a held, unspent waiver', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue(BALANCED)
    const r = await computeAccountRuleCheck(
      account({ powerups: { profit_concentration: { purchasedAt: EFFECTIVE, orderRef: 'o1' } } }),
    )
    expect(r.concentration.waived).toBe(true)
  })

  it('a SPENT single-use waiver no longer counts as held', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue(BALANCED)
    const r = await computeAccountRuleCheck(
      account({
        powerups: {
          profit_concentration: { purchasedAt: EFFECTIVE, orderRef: 'o1', consumedByPayoutId: 'p1' },
        },
      }),
    )
    expect(r.concentration.waived).toBe(false)
  })
})

describe('failure honesty', () => {
  it('a trade-read failure reports dataAvailable:false, not a clean zero', async () => {

    mocks.getCycleTradesStrict.mockRejectedValue(new Error('db down'))
    const r = await computeAccountRuleCheck(account())
    expect(r.dataAvailable).toBe(false)
    expect(r.consistency.breach).toBe(false)
    expect(r.concentration.breach).toBe(false)
  })

  it('a fill-provider account with no external id degrades instead of throwing', async () => {
    const r = await computeAccountRuleCheck(
      account({ provider: 'wealthcharts', externalAccountId: null }),
    )
    expect(r.dataAvailable).toBe(false)
  })

  it('an empty cycle is available but not measurable', async () => {
    const r = await computeAccountRuleCheck(account())
    expect(r.dataAvailable).toBe(true)
    expect(r.positionsAnalyzed).toBe(0)
    expect(r.concentration.measurable).toBe(false)
    expect(r.consistency.measurable).toBe(false)
  })
})

describe('displayed limits are the ENFORCED constants', () => {
  it('carries CONSISTENCY_PCT and both concentration ceilings on the payload', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue(BALANCED)
    const r = await computeAccountRuleCheck(account())
    expect(r.consistency.limitPct).toBe(CONSISTENCY_PCT)
    expect(r.concentration.top1LimitPct).toBe(PROFIT_CONCENTRATION_TOP1_PCT)
    expect(r.concentration.top2LimitPct).toBe(PROFIT_CONCENTRATION_TOP2_PCT)
  })
})

describe('completeness — a partial cycle must never read as compliant', () => {
  it('a full Volumetrica read is complete', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue(BALANCED)
    const r = await computeAccountRuleCheck(account())
    expect(r.complete).toBe(true)
    expect(r.truncated).toBe(false)
  })

  it('hitting the Volumetrica row cap marks the window truncated AND incomplete', async () => {

    const many = Array.from({ length: 2000 }, (_, i) =>
      trade(`t${i}`, `2026-06-${String((i % 20) + 1).padStart(2, '0')}T15:00:00.000Z`, 10),
    )
    mocks.getCycleTradesStrict.mockResolvedValue(many)
    const r = await computeAccountRuleCheck(account())
    expect(r.truncated).toBe(true)
    expect(r.complete).toBe(false)
  })

  it('a capped TRADESEA fill read is detected on the RAW fill count', async () => {

    const fills: any[] = []
    for (let i = 0; fills.length < FILL_WINDOW_READER_LIMIT; i++) {
      const base = {
        externalAccountId: 'EXT-1',
        symbol: 'ES',
        exchange: 'CME',
        price: 100,
        commission: 0,
        sourceFilename: 'f.csv',
      }
      fills.push({ ...base, fillId: `e${i}`, fillTime: '2026-06-10T15:00:00.000Z', side: 'BUY', quantity: 2, grossPnl: 0, netPnl: 0, isClosing: false })
      fills.push({ ...base, fillId: `x${i}a`, fillTime: '2026-06-10T15:00:01.000Z', side: 'SELL', quantity: 1, grossPnl: 1, netPnl: 1, isClosing: true })
      fills.push({ ...base, fillId: `x${i}b`, fillTime: '2026-06-10T15:00:02.000Z', side: 'SELL', quantity: 1, grossPnl: 1, netPnl: 1, isClosing: true })
    }
    mocks.getTradeseaFillsInWindow.mockResolvedValue(fills.slice(0, FILL_WINDOW_READER_LIMIT))
    const r = await computeAccountRuleCheck(
      account({ provider: 'tradesea', externalAccountId: 'EXT-1' }),
    )
    expect(r.truncated).toBe(true)
    expect(r.complete).toBe(false)

    expect(r.positionsAnalyzed).toBeLessThan(2000)
  })

  it('an under-cap tradesea read with incomplete coverage is still incomplete', async () => {

    mocks.getTradeseaFillsInWindow.mockResolvedValue([
      {
        externalAccountId: 'EXT-1', fillId: 'f1', fillTime: '2026-06-10T15:00:00.000Z',
        symbol: 'ES', exchange: 'CME', side: 'BUY', quantity: 2, price: 100,
        grossPnl: 0, netPnl: 0, commission: 0, isClosing: false, sourceFilename: 'f.csv',
      },
      {
        externalAccountId: 'EXT-1', fillId: 'f2', fillTime: '2026-06-10T16:00:00.000Z',
        symbol: 'ES', exchange: 'CME', side: 'SELL', quantity: 1, price: 110,
        grossPnl: 500, netPnl: 500, commission: 0, isClosing: true, sourceFilename: 'f.csv',
      },
    ])
    const r = await computeAccountRuleCheck(
      account({ provider: 'tradesea', externalAccountId: 'EXT-1' }),
    )
    expect(r.complete).toBe(false)
  })
})

describe('tradesea clip order — must match the evaluator (clip BEFORE normalizing)', () => {
  it('reads from the cycle anchor so pre-cycle legs cannot inflate an in-cycle trade', async () => {
    mocks.getTradeseaFillsInWindow.mockResolvedValue([])
    await computeAccountRuleCheck(
      account({ provider: 'tradesea', externalAccountId: 'EXT-1' }),
    )

    const [, startIso] = mocks.getTradeseaFillsInWindow.mock.calls[0]
    expect(startIso).toBe(CYCLE_START)
  })
})

describe('volumetrica freshness', () => {
  it('heals the local trades table before measuring, like every sibling read', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue(BALANCED)
    await computeAccountRuleCheck(account())
    expect(mocks.ensureFreshTrades).toHaveBeenCalledTimes(1)
  })

  it('a freshness failure never breaks the measurement', async () => {
    mocks.ensureFreshTrades.mockRejectedValue(new Error('vol down'))
    mocks.getCycleTradesStrict.mockResolvedValue(BALANCED)
    const r = await computeAccountRuleCheck(account())
    expect(r.dataAvailable).toBe(true)
    expect(r.complete).toBe(true)
  })
})
