import { describe, it, expect } from 'vitest'
import { wealthchartsFillsToTradeRows } from '../../src/lib/wealthcharts-trade-normalize'
import type { WcFillRow } from '../../src/lib/db'

const T0 = '2026-07-01T14:00:00.000Z'
const T1 = '2026-07-01T14:05:00.000Z'

function fill(partial: Partial<WcFillRow>): WcFillRow {
  return {
    externalAccountId: 'rlwc-test',
    fillTime: T0,
    symbol: 'MNQ',
    side: 'BUY',
    quantity: 1,
    price: 0,
    grossPnl: 0,
    netPnl: 0,
    commission: 0,
    isClosing: false,
    ...partial,
  } as WcFillRow
}

describe('wealthchartsFillsToTradeRows — canonical BUY/SELL', () => {
  it('pairs a long round-trip into ONE closed trade with a distinct exit price', () => {
    const rows = wealthchartsFillsToTradeRows([
      fill({ fillId: '1', fillTime: T0, side: 'BUY', quantity: 2, price: 100, netPnl: 0, grossPnl: 0, commission: 5, isClosing: false }),
      fill({ fillId: '2', fillTime: T1, side: 'SELL', quantity: 2, price: 110, netPnl: 200, grossPnl: 210, commission: 5, isClosing: true }),
    ])
    expect(rows).toHaveLength(1)
    const t = rows[0]
    expect(t.side).toBe('BUY')
    expect(t.quantity).toBe(2)
    expect(t.entryPrice).toBe(100)
    expect(t.exitPrice).toBe(110)
    expect(t.netPnl).toBe(200)
    expect(t.pnl).toBe(210)
    expect(t.durationSeconds).toBe(300)
  })

  it('splits TWO long round-trips in one session into TWO distinct trades', () => {
    const rows = wealthchartsFillsToTradeRows([
      fill({ fillId: '10', fillTime: T0, side: 'BUY', quantity: 2, price: 100, isClosing: false }),
      fill({ fillId: '11', fillTime: T0, side: 'SELL', quantity: 2, price: 105, netPnl: 100, isClosing: true }),
      fill({ fillId: '12', fillTime: T1, side: 'BUY', quantity: 1, price: 108, isClosing: false }),
      fill({ fillId: '13', fillTime: T1, side: 'SELL', quantity: 1, price: 112, netPnl: 40, isClosing: true }),
    ])
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => r.netPnl)).toEqual([100, 40])
  })
})

describe('wealthchartsFillsToTradeRows — raw WC mov_type is normalized before pairing', () => {
  it('maps EnterLong/ExitLong so a long round-trip still pairs correctly', () => {
    const rows = wealthchartsFillsToTradeRows([
      fill({ fillId: '20', fillTime: T0, side: 'EnterLong', quantity: 2, price: 100, isClosing: false }),
      fill({ fillId: '21', fillTime: T1, side: 'ExitLong', quantity: 2, price: 110, netPnl: 200, isClosing: true }),
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0].side).toBe('BUY')
    expect(rows[0].entryPrice).toBe(100)
    expect(rows[0].exitPrice).toBe(110)
    expect(rows[0].netPnl).toBe(200)
  })

  it('maps EnterShort/ExitShort so a short round-trip pairs correctly', () => {
    const rows = wealthchartsFillsToTradeRows([
      fill({ fillId: '30', fillTime: T0, side: 'EnterShort', quantity: 1, price: 200, isClosing: false }),
      fill({ fillId: '31', fillTime: T1, side: 'ExitShort', quantity: 1, price: 195, netPnl: 50, isClosing: true }),
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0].side).toBe('SELL')
    expect(rows[0].entryPrice).toBe(200)
    expect(rows[0].exitPrice).toBe(195)
    expect(rows[0].netPnl).toBe(50)
  })

  it('strips the exchange prefix from prod symbols (CM.MESU6 -> MESU6) so micro-detection works', () => {
    const rows = wealthchartsFillsToTradeRows([
      fill({ fillId: '50', fillTime: T0, symbol: 'CM.MESU6', side: 'EnterLong', quantity: 1, price: 100, isClosing: false }),
      fill({ fillId: '51', fillTime: T1, symbol: 'CM.MESU6', side: 'ExitLong', quantity: 1, price: 101, netPnl: 5, isClosing: true }),
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0].symbol).toBe('MESU6')
  })

  it('passes a bare futures code through unchanged', () => {
    const rows = wealthchartsFillsToTradeRows([
      fill({ fillId: '60', fillTime: T0, symbol: 'MNQ', side: 'EnterLong', quantity: 1, price: 100, isClosing: false }),
      fill({ fillId: '61', fillTime: T1, symbol: 'MNQ', side: 'ExitLong', quantity: 1, price: 101, netPnl: 5, isClosing: true }),
    ])
    expect(rows[0].symbol).toBe('MNQ')
  })

  it('does NOT collapse two raw-enum round-trips into one position', () => {
    const rows = wealthchartsFillsToTradeRows([
      fill({ fillId: '40', fillTime: T0, side: 'EnterLong', quantity: 2, price: 100, isClosing: false }),
      fill({ fillId: '41', fillTime: T0, side: 'ExitLong', quantity: 2, price: 105, netPnl: 100, isClosing: true }),
      fill({ fillId: '42', fillTime: T1, side: 'EnterLong', quantity: 1, price: 108, isClosing: false }),
      fill({ fillId: '43', fillTime: T1, side: 'ExitLong', quantity: 1, price: 112, netPnl: 40, isClosing: true }),
    ])
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => r.netPnl)).toEqual([100, 40])
  })
})
