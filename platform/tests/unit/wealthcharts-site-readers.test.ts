import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { wealthchartsFillsToDisplayRows } from '@/lib/wealthcharts-trade-normalize'
import type { WcFillRow } from '@/lib/db'

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

describe('WealthCharts non-evaluator site readers', () => {
  it('keeps provider executions 1:1 instead of manufacturing a long-running trade', () => {
    const fills: WcFillRow[] = [
      {
        externalAccountId: 'wc-test',
        fillId: 'enter',
        fillTime: '2026-07-20T18:13:42.000Z',
        side: 'EnterShort',
        quantity: 2,
        price: 6400,
        netPnl: 0,
        isClosing: false,
      },
      {
        externalAccountId: 'wc-test',
        fillId: 'exit',
        fillTime: '2026-07-20T18:14:22.000Z',
        side: 'ExitShort',
        quantity: 2,
        price: 6399,
        netPnl: 100,
        isClosing: true,
      },
    ]

    const rows = wealthchartsFillsToDisplayRows(fills)

    expect(rows).toHaveLength(2)
    expect(rows.map(row => row.closedAt)).toEqual(fills.map(fill => fill.fillTime))
    expect(rows.every(row => row.openedAt == null)).toBe(true)
    expect(rows.every(row => row.durationSeconds == null)).toBe(true)
  })

  it('repairs the physical fill_time column from explicitly-zoned trade.mov_time', () => {
    const db = source('src/lib/db.ts')
    expect(db).toContain("safeExec('wc_fills canonical execution timestamp backfill'")
    expect(db).toContain('SET fill_time = canonical.fill_time')
    expect(db).toContain('f.fill_time IS DISTINCT FROM canonical.fill_time')
  })

  it('routes calendar and reviewer exports away from legacy account-net pairing', () => {
    for (const path of [
      'src/app/api/calendar/month/route.ts',
      'src/app/api/calendar/note/route.ts',
      'src/app/api/admin/payouts/trades/[payoutId]/route.ts',
    ]) {
      const route = source(path)
      expect(route).toContain('wealthchartsFillsToDisplayRows')
      expect(route).not.toContain('wealthchartsFillsToTradeRows')
    }
  })

  it('uses canonical WealthCharts CME-session days in the complete admin CSV', () => {
    const route = source('src/app/api/admin/accounts/account-trades-csv/route.ts')
    expect(route).toContain('getWealthchartsTradeDays')
    expect(route).toContain('sessionDateOf(closedAt).sessionDate')
  })
})
