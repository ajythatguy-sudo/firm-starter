import { describe, expect, it } from 'vitest'

import { collapseSplitFills } from '@/lib/payout-conduct-checks'
import { volumetricaGroupMaeByTradeId } from '@/lib/mae-reconstruction-adapter'

const base = {
  symbol: 'MNQ',
  side: 'BUY',
  quantity: 1,
  entryPrice: 20_000,
  exitPrice: 19_990,
  openedAt: '2026-07-20T14:00:00.000Z',
  closedAt: '2026-07-20T14:01:00.000Z',
  grossPnl: -20,
  netPnl: -21,
}

describe('DeepCharts final-close excursion coverage', () => {
  it('uses the authoritative final-close MAE without treating a partial row as missing data', () => {
    const [position] = collapseSplitFills([
      {
        ...base,
        tradeId: 'partial',
        isCloseTrade: false,
        maxAdverseExcursion: null,
        maxFavorableExcursion: null,
      },
      {
        ...base,
        tradeId: 'final',
        closedAt: '2026-07-20T14:01:01.000Z',
        isCloseTrade: true,
        maxAdverseExcursion: -175,
        maxFavorableExcursion: 80,
      },
    ])

    expect(position).toMatchObject({
      mae: -175,
      maeAvailable: true,
      mfe: 80,
      mfeAvailable: true,
      sourceTradeIds: ['partial', 'final'],
    })
  })

  it('does not use a partial-row metric to hide a missing final-close metric', () => {
    const [position] = collapseSplitFills([
      {
        ...base,
        tradeId: 'partial',
        isCloseTrade: false,
        maxAdverseExcursion: -50,
      },
      {
        ...base,
        tradeId: 'final',
        closedAt: '2026-07-20T14:01:01.000Z',
        isCloseTrade: true,
        maxAdverseExcursion: null,
      },
    ])

    expect(position.maeAvailable).toBe(false)
    expect(position.mae).toBe(0)
  })
})

describe('group-MAE attribution keys on WINDOW CONTAINMENT, not exitDate (2026-07-28)', () => {

  const closer = (o: Record<string, any> = {}) => ({
    tradeId: 'c1', contractId: 77, isCloseTrade: true,
    entryDate: 1_000_000, exitDate: 1_900_000, maxDrawdown: -250, ...o,
  })
  const leg = (o: Record<string, any> = {}) => ({
    tradeId: 'l1', contractId: 77, isCloseTrade: false,
    entryDate: 1_000_000, exitDate: 1_400_000, maxDrawdown: null, ...o,
  })

  it('THE REGRESSION: a partial exit inside the closer window is attributed', () => {
    const m = volumetricaGroupMaeByTradeId([closer(), leg()] as any)
    expect(m.get('l1')).toBe(250)
  })

  it('a leg on a DIFFERENT contract is never attributed', () => {
    const m = volumetricaGroupMaeByTradeId([closer(), leg({ contractId: 99 })] as any)
    expect(m.size).toBe(0)
  })

  it('a leg OUTSIDE the closer window is never attributed', () => {
    const m = volumetricaGroupMaeByTradeId(
      [closer(), leg({ entryDate: 5_000_000, exitDate: 5_400_000 })] as any)
    expect(m.size).toBe(0)
  })

  it('TWO closers containing the same leg is ambiguous — no attribution', () => {
    const m = volumetricaGroupMaeByTradeId([
      closer(),
      closer({ tradeId: 'c2', entryDate: 900_000, exitDate: 2_000_000, maxDrawdown: -400 }),
      leg(),
    ] as any)
    expect(m.size).toBe(0)
  })

  it('a containing closer whose OWN maxDrawdown is unusable poisons the leg', () => {

    const m = volumetricaGroupMaeByTradeId([closer({ maxDrawdown: null }), leg()] as any)
    expect(m.size).toBe(0)
  })

  it('a leg that already carries its own MAE is left alone', () => {
    const m = volumetricaGroupMaeByTradeId([closer(), leg({ maxDrawdown: -10 })] as any)
    expect(m.size).toBe(0)
  })
})
