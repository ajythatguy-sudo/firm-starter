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
import { getAccountRules } from '@/lib/accountRules'

const CYCLE_START = '2026-07-05T00:00:00.000Z'

const FUNDED_AT = '2026-07-01T00:00:00.000Z'

const TRACK_DD = getAccountRules(50000, 'track').maxDrawdown
const STREET_DD = getAccountRules(50000, 'street').maxDrawdown

function tradeAtMaePct(id: string, closedAt: string, pctOfDd: number, dd: number, symbol: string) {
  return {
    id,
    symbol,
    side: 'BUY',
    quantity: 1,
    entryPrice: 100,

    exitPrice: 100 + Number(id.replace(/\D/g, '') || 0),
    pnl: 100,
    netPnl: 100,
    commission: 0,
    openedAt: closedAt,
    closedAt,
    durationSeconds: 60,
    maxAdverseExcursion: -(dd * pctOfDd) / 100,
    maxFavorableExcursion: 100,
  }
}

function account(over: Record<string, any> = {}) {
  return {
    id: 'acct-mae-1',
    userId: 'user-1',
    volumetricaAccountId: 'VOL-1',
    accountType: 'funded',
    accountSize: 50000,
    accountStyle: 'track',
    billingStyle: 'standard',
    provider: 'volumetrica',
    status: 'active',
    createdAt: FUNDED_AT,
    streetRulesEffectiveAt: FUNDED_AT,
    powerups: {},
    ...over,
  } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getCycleAnchorIso.mockResolvedValue(CYCLE_START)
  mocks.getCycleTradesStrict.mockResolvedValue([])
  mocks.ensureFreshTrades.mockResolvedValue({ refreshed: false, reason: 'no-vol-id' })
})

describe('positionsOverDenyLine counts ONLY positions at or over the line', () => {
  it('TRACK (30% line): 22% / 25% / 31% → exactly 1, not 3', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue([
      tradeAtMaePct('t1', '2026-07-10T15:00:00.000Z', 22, TRACK_DD, 'ES'),
      tradeAtMaePct('t2', '2026-07-11T15:00:00.000Z', 25, TRACK_DD, 'NQ'),
      tradeAtMaePct('t3', '2026-07-12T15:00:00.000Z', 31, TRACK_DD, 'CL'),
    ])
    const r = await computeAccountRuleCheck(account())

    expect(r.mae.denyPct).toBe(30)
    expect(r.mae.drawdownLimit).toBe(TRACK_DD)
    expect(r.mae.positionsChecked).toBe(3)
    expect(r.mae.dataComplete).toBe(true)
    expect(r.mae.measurable).toBe(true)
    expect(r.mae.maxMaePctDd).toBeCloseTo(31, 1)

    expect(r.mae.positionsOverDenyLine).toBe(1)

    expect(r.mae.breach).toBe(true)
  })

  it('TRACK (30% line): every position under the line → 0 over, no breach', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue([
      tradeAtMaePct('t1', '2026-07-10T15:00:00.000Z', 22, TRACK_DD, 'ES'),
      tradeAtMaePct('t2', '2026-07-11T15:00:00.000Z', 25, TRACK_DD, 'NQ'),
    ])
    const r = await computeAccountRuleCheck(account())

    expect(r.mae.denyPct).toBe(30)

    expect(r.mae.positionsOverDenyLine).toBe(0)
    expect(r.mae.breach).toBe(false)
  })

  it('STREET (50% line): 22% / 25% / 31% are all under → 0 over, no breach', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue([
      tradeAtMaePct('t1', '2026-07-10T15:00:00.000Z', 22, STREET_DD, 'ES'),
      tradeAtMaePct('t2', '2026-07-11T15:00:00.000Z', 25, STREET_DD, 'NQ'),
      tradeAtMaePct('t3', '2026-07-12T15:00:00.000Z', 31, STREET_DD, 'CL'),
    ])
    const r = await computeAccountRuleCheck(account({ accountStyle: 'street' }))

    expect(r.mae.denyPct).toBe(50)
    expect(r.mae.drawdownLimit).toBe(STREET_DD)
    expect(r.mae.positionsOverDenyLine).toBe(0)
    expect(r.mae.breach).toBe(false)
  })

  it('STREET (50% line): a 55% position is counted and breaches', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue([
      tradeAtMaePct('t1', '2026-07-10T15:00:00.000Z', 31, STREET_DD, 'ES'),
      tradeAtMaePct('t2', '2026-07-11T15:00:00.000Z', 55, STREET_DD, 'NQ'),
    ])
    const r = await computeAccountRuleCheck(account({ accountStyle: 'street' }))

    expect(r.mae.positionsOverDenyLine).toBe(1)
    expect(r.mae.breach).toBe(true)
  })
})

describe('missing MAE is never a clean reading', () => {
  it('a position with no MAE leaves dataComplete false', async () => {
    mocks.getCycleTradesStrict.mockResolvedValue([
      { ...tradeAtMaePct('t1', '2026-07-10T15:00:00.000Z', 22, TRACK_DD, 'ES'), maxAdverseExcursion: null },
      tradeAtMaePct('t2', '2026-07-11T15:00:00.000Z', 25, TRACK_DD, 'NQ'),
    ])
    const r = await computeAccountRuleCheck(account())

    expect(r.mae.dataComplete).toBe(false)
    expect(r.mae.positionsMissingMae).toBe(1)
    expect(r.mae.positionsChecked).toBe(1)
    expect(r.mae.positionsOverDenyLine).toBe(0)
  })
})
