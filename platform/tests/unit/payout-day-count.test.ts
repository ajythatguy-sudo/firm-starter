import { describe, it, expect } from 'vitest'
import { countWinningDaysFromTrades } from '@/lib/volumetrica'

const MIN_WIN = 130

describe('countWinningDaysFromTrades — CME session-day bucketing', () => {
  it('rolls to the next CME session exactly at 16:00 CT', () => {
    const trades = [

      { closedAt: '2026-07-01T20:59:59Z', netPnl: 130 },
      { closedAt: '2026-07-01T21:00:00Z', netPnl: 130 },
    ]

    expect(countWinningDaysFromTrades(trades, MIN_WIN)).toEqual({
      tradingDays: 2,
      winningDays: 2,
      dailyTotals: {
        '2026-07-01': 130,
        '2026-07-02': 130,
      },
    })
  })

  it('Aaron: overnight straddle does NOT inflate trading days', () => {

    const trades = [

      { closedAt: '2026-05-19T18:00:00Z', netPnl: 200 },

      { closedAt: '2026-05-20T04:50:00Z', netPnl: 75 },
      { closedAt: '2026-05-20T06:30:00Z', netPnl: 80 },

      { closedAt: '2026-05-21T16:00:00Z', netPnl: 250 },

      { closedAt: '2026-05-22T04:30:00Z', netPnl: 100 },
      { closedAt: '2026-05-22T07:00:00Z', netPnl: 200 },

      { closedAt: '2026-05-23T17:00:00Z', netPnl: 175 },

      { closedAt: '2026-05-24T15:30:00Z', netPnl: 180 },
    ]
    const { tradingDays, winningDays } = countWinningDaysFromTrades(trades, MIN_WIN)
    expect(tradingDays).toBe(6)

    expect(winningDays).toBe(6)
  })

  it('Tree: trade-row aggregation works when snap.dailyPL is null', () => {

    const trades = [
      { closedAt: '2026-05-18T16:00:00Z', netPnl: 200 },
      { closedAt: '2026-05-19T16:00:00Z', netPnl: 145 },
      { closedAt: '2026-05-20T16:00:00Z', netPnl: 175 },
      { closedAt: '2026-05-21T16:00:00Z', netPnl: 220 },
      { closedAt: '2026-05-22T16:00:00Z', netPnl: 165 },
      { closedAt: '2026-05-25T16:00:00Z', netPnl: 195 },
      { closedAt: '2026-05-26T16:00:00Z', netPnl: 140 },
    ]
    const { tradingDays, winningDays } = countWinningDaysFromTrades(trades, MIN_WIN)
    expect(tradingDays).toBe(7)
    expect(winningDays).toBe(7)
  })

  it("Tylee: Thu-morning trades count toward Thu session, not Wed", () => {

    const trades = [
      { closedAt: '2026-05-08T06:00:00Z', netPnl: 200 },
      { closedAt: '2026-05-08T18:00:00Z', netPnl: 175 },
      { closedAt: '2026-05-09T16:00:00Z', netPnl: 150 },
      { closedAt: '2026-05-12T16:00:00Z', netPnl: 165 },
      { closedAt: '2026-05-13T16:00:00Z', netPnl: 145 },
      { closedAt: '2026-05-14T16:00:00Z', netPnl: 200 },
      { closedAt: '2026-05-15T16:00:00Z', netPnl: 180 },
      { closedAt: '2026-05-16T16:00:00Z', netPnl: 155 },
      { closedAt: '2026-05-19T16:00:00Z', netPnl: 195 },
    ]
    const { tradingDays, winningDays } = countWinningDaysFromTrades(trades, MIN_WIN)
    expect(tradingDays).toBe(8)
    expect(winningDays).toBe(8)
  })

  it('Sean: trades before cycle anchor are filtered out', () => {
    const cycleStartDt = '2026-05-15'
    const trades = [

      { closedAt: '2026-05-10T16:00:00Z', netPnl: 200 },
      { closedAt: '2026-05-11T16:00:00Z', netPnl: 150 },
      { closedAt: '2026-05-12T16:00:00Z', netPnl: 175 },
      { closedAt: '2026-05-13T16:00:00Z', netPnl: 165 },

      { closedAt: '2026-05-16T16:00:00Z', netPnl: 145 },
      { closedAt: '2026-05-17T16:00:00Z', netPnl: 200 },
    ]
    const { tradingDays, winningDays } = countWinningDaysFromTrades(trades, MIN_WIN, cycleStartDt)
    expect(tradingDays).toBe(2)
    expect(winningDays).toBe(2)
  })

  it('Tree: trades closed BEFORE cycle anchor timestamp are dropped even on same session date', () => {
    const cycleStartIso = '2026-05-28T06:48:07.374Z'
    const cycleStartDt = '2026-05-28'
    const trades = [

      { closedAt: '2026-05-28T02:30:00Z', netPnl: 294 },

      { closedAt: '2026-05-28T05:00:00Z', netPnl: 150 },
    ]

    const { tradingDays, winningDays } = countWinningDaysFromTrades(
      trades, MIN_WIN, cycleStartDt, cycleStartIso,
    )
    expect(tradingDays).toBe(0)
    expect(winningDays).toBe(0)
  })

  it('strict-timestamp filter keeps trades closed AFTER the anchor on the same session date', () => {
    const cycleStartIso = '2026-05-28T06:48:07.374Z'
    const cycleStartDt = '2026-05-28'
    const trades = [

      { closedAt: '2026-05-28T02:30:00Z', netPnl: 294 },

      { closedAt: '2026-05-28T10:00:00Z', netPnl: 200 },
    ]
    const { tradingDays, winningDays } = countWinningDaysFromTrades(
      trades, MIN_WIN, cycleStartDt, cycleStartIso,
    )
    expect(tradingDays).toBe(1)
    expect(winningDays).toBe(1)
  })

  it('counts a session below $130 as a trading day but not a winning day', () => {
    const trades = [
      { closedAt: '2026-05-19T16:00:00Z', netPnl: 120 },
      { closedAt: '2026-05-20T16:00:00Z', netPnl: 150 },
    ]
    const { tradingDays, winningDays } = countWinningDaysFromTrades(trades, MIN_WIN)
    expect(tradingDays).toBe(2)
    expect(winningDays).toBe(1)
  })

  it('counts a losing day as a trading day with 0 winning days', () => {
    const trades = [
      { closedAt: '2026-05-19T16:00:00Z', netPnl: -200 },
    ]
    const { tradingDays, winningDays } = countWinningDaysFromTrades(trades, MIN_WIN)
    expect(tradingDays).toBe(1)
    expect(winningDays).toBe(0)
  })

  it('aggregates multiple trades in the same session into one net total', () => {
    const trades = [

      { closedAt: '2026-05-19T15:00:00Z', netPnl: 80 },
      { closedAt: '2026-05-19T18:00:00Z', netPnl: 55 },
    ]
    const { tradingDays, winningDays } = countWinningDaysFromTrades(trades, MIN_WIN)
    expect(tradingDays).toBe(1)
    expect(winningDays).toBe(1)
  })

  it('returns 0/0 on empty input', () => {
    expect(countWinningDaysFromTrades([], MIN_WIN)).toEqual({
      tradingDays: 0,
      winningDays: 0,
      dailyTotals: {},
    })
  })

  it('accepts PascalCase field aliases (Vol Swagger ReportTradeViewModel)', () => {
    const trades = [
      { ExitDate: '2026-05-19T16:00:00Z', NetPnl: 200 },
      { ExitDate: '2026-05-20T16:00:00Z', NetPnl: 150 },
    ]
    const { tradingDays, winningDays } = countWinningDaysFromTrades(trades, MIN_WIN)
    expect(tradingDays).toBe(2)
    expect(winningDays).toBe(2)
  })

  it('treats 129.99999998 as a winning day per integer-cents compare', () => {
    const trades = [

      { closedAt: '2026-05-19T16:00:00Z', netPnl: 129.99999998 },
    ]
    const { tradingDays, winningDays } = countWinningDaysFromTrades(trades, MIN_WIN)
    expect(tradingDays).toBe(1)
    expect(winningDays).toBe(1)
  })
})
