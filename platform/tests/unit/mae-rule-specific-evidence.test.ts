import { describe, expect, it } from 'vitest'

import { analyzeScheduledEventTrades } from '@/lib/payout-conduct-checks'
import { applyReconstructedMae } from '@/lib/mae-apply-to-conduct'

const candidate = (id: string, over: Record<string, any> = {}) => ({
  positionId: id,
  symbol: 'NQZ6',
  side: 'LONG',
  quantity: 5,
  openedAt: '2026-07-10T13:30:01.000Z',
  closedAt: '2026-07-10T13:30:03.000Z',
  holdSeconds: 2,
  grossPnl: 250,
  netPnl: 240,
  mae: -9.5,
  maeAvailable: true,
  mfe: 260,
  mfeAvailable: true,
  ...over,
})

describe('THE REGRESSION: four reconstructed $9.50 positions cannot TERMINATE', () => {
  it('reconstructed candidates produce zero instances and pin to review instead', () => {
    const positions = ['a', 'b', 'c', 'd'].map(id =>
      candidate(id, { maeSource: 'reconstructed' as const }))
    const out = analyzeScheduledEventTrades(positions as any)
    expect(out.instances).toBe(0)
    expect(out.severity).toBe('none')

    expect(out.positionsMissingMae).toBe(4)
    expect(out.dataComplete).toBe(false)
  })

  it('the same four with PROVIDER-reported MAE still TERMINATE — the rule is intact', () => {
    const out = analyzeScheduledEventTrades(['a', 'b', 'c', 'd'].map(id => candidate(id)) as any)
    expect(out.instances).toBe(4)
    expect(out.severity).toBe('terminate')
    expect(out.dataComplete).toBe(true)
  })

  it('the WealthCharts apply path stamps the source, so its rebuild is covered too', () => {

    const pos: any = candidate('w1', { mae: null, maeAvailable: false })
    const applied = applyReconstructedMae([pos], [{
      positionId: 'w1', status: 'clean_proven', maeLowerBoundUsd: 2, maeUpperBoundUsd: 9.5,
    }] as any)
    expect(applied).toBe(1)
    expect(pos.maeAvailable).toBe(true)
    expect(pos.maeSource).toBe('reconstructed')
    const out = analyzeScheduledEventTrades([pos])
    expect(out.instances).toBe(0)
    expect(out.positionsMissingMae).toBe(1)
  })

  it('a reconstructed BREACH write is stamped as well', () => {
    const pos: any = candidate('w2', { mae: null, maeAvailable: false })
    applyReconstructedMae([pos], [{
      positionId: 'w2', status: 'breach_proven', maeLowerBoundUsd: 400, maeUpperBoundUsd: 460,
    }] as any)
    expect(pos.maeSource).toBe('reconstructed')
  })
})

describe('the pin is scoped to CANDIDATES — the release path stays alive', () => {
  it('a reconstructed position OUTSIDE any event window is not counted missing', () => {
    const out = analyzeScheduledEventTrades([
      candidate('x1', { maeSource: 'reconstructed' as const, openedAt: '2026-07-10T16:45:00.000Z' }),
    ] as any)
    expect(out.instances).toBe(0)
    expect(out.positionsMissingMae).toBe(0)
    expect(out.dataComplete).toBe(true)
  })

  it('a reconstructed candidate that fails the HOLD gate is not counted', () => {
    const out = analyzeScheduledEventTrades([
      candidate('x2', { maeSource: 'reconstructed' as const, holdSeconds: 45 }),
    ] as any)
    expect(out.positionsMissingMae).toBe(0)
  })

  it('a reconstructed candidate that fails the SIZE gate is not counted', () => {
    const out = analyzeScheduledEventTrades([
      candidate('x3', { maeSource: 'reconstructed' as const, quantity: 1 }),
    ] as any)
    expect(out.positionsMissingMae).toBe(0)
  })

  it('genuinely missing MAE still counts exactly once', () => {
    const out = analyzeScheduledEventTrades([
      candidate('x4', { mae: 0, maeAvailable: false }),
    ] as any)
    expect(out.positionsMissingMae).toBe(1)
    expect(out.instances).toBe(0)
  })
})
