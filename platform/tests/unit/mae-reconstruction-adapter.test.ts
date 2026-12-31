import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { positionsFromTradesea, positionsFromWealthcharts, positionWindow } from '@/lib/mae-reconstruction-adapter'
import { toDatabentoRawSymbol } from '@/lib/mae-bars-adapter'
import { normalizeTradeseaFillsWithCoverage } from '@/lib/tradesea-trade-normalize'
import { normalizeTradeRow } from '@/lib/volumetrica'

const T = Date.parse('2026-07-14T14:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

function mv(o: Partial<any> = {}): any {
  return {
    providerTradeId: 'uuid-1',
    movementType: 'EnterLong',
    movementQuantity: 5,
    executionTimeVerified: true,
    fillTime: iso(T),
    symbol: 'CM.MNQU6',
    price: 29455,
    netPnl: 0,
    commission: 0,
    ...o,
  }
}

describe('toDatabentoRawSymbol — dated contracts only', () => {
  it.each([
    ['CM.MNQU6', 'MNQU6'],
    ['MNQU6', 'MNQU6'],
    ['MNQU26', 'MNQU6'],
    ['MNQ 09-2026', 'MNQU6'],
    ['MES 12-2026', 'MESZ6'],
  ])('%s → %s', (input, expected) => {
    expect(toDatabentoRawSymbol(input)).toBe(expected)
  })

  it('refuses an UNDATED root — a continuous series would apply the calendar spread to every mark', () => {
    expect(toDatabentoRawSymbol('MNQ')).toBeNull()
    expect(toDatabentoRawSymbol('')).toBeNull()
    expect(toDatabentoRawSymbol(null)).toBeNull()
  })
})

describe('positionsFromWealthcharts', () => {
  it('builds a scale-in position with true per-leg prices and gross = net + commission', () => {
    const rows = [
      mv({ movementType: 'EnterLong', price: 29448.75, movementQuantity: 5, fillTime: iso(T), netPnl: 0, commission: 0 }),
      mv({ movementType: 'EnterLong', price: 29461.5, movementQuantity: 5, fillTime: iso(T + 60_000), netPnl: 0, commission: 0 }),
      mv({ movementType: 'ExitLong', price: 29475.5, movementQuantity: 10, fillTime: iso(T + 300_000), netPnl: 383.5, commission: 16.5, isClosing: true }),
    ]
    const { positions, skipped } = positionsFromWealthcharts(rows)
    expect(skipped).toEqual([])
    expect(positions).toHaveLength(1)
    const p = positions[0]
    expect(p.symbol).toBe('MNQU6')
    expect(p.side).toBe('LONG')
    expect(p.entries.map(e => e.price)).toEqual([29448.75, 29461.5])
    expect(p.exits).toHaveLength(1)

    expect(p.realizedGrossPnl).toBe(400)
  })

  it('SKIPS a group when ANY movement lacks a verified execution time', () => {
    const rows = [
      mv({ movementType: 'EnterLong', movementQuantity: 5 }),
      mv({ movementType: 'ExitLong', movementQuantity: 5, fillTime: iso(T + 60_000), executionTimeVerified: false }),
    ]
    const { positions, skipped } = positionsFromWealthcharts(rows)
    expect(positions).toEqual([])
    expect(skipped[0].reason).toBe('execution_time_unverified')
  })

  it('SKIPS when a commission is missing rather than letting net masquerade as gross', () => {
    const rows = [
      mv({ movementType: 'EnterLong', movementQuantity: 5 }),
      mv({ movementType: 'ExitLong', movementQuantity: 5, fillTime: iso(T + 60_000), netPnl: 100, commission: null }),
    ]
    const { positions, skipped } = positionsFromWealthcharts(rows)
    expect(positions).toEqual([])
    expect(skipped[0].reason).toBe('realized_gross_unavailable')
  })

  it('SKIPS an undated symbol rather than guessing a contract month', () => {
    const rows = [
      mv({ movementType: 'EnterLong', movementQuantity: 5, symbol: 'MNQ' }),
      mv({ movementType: 'ExitLong', movementQuantity: 5, symbol: 'MNQ', fillTime: iso(T + 60_000) }),
    ]
    expect(positionsFromWealthcharts(rows).skipped[0].reason).toBe('unmapped_or_undated_symbol')
  })

  it.each([
    ['unbalanced_quantities', [{ movementType: 'EnterLong', movementQuantity: 5 }, { movementType: 'ExitLong', movementQuantity: 3, fillTime: iso(T + 1000) }]],
    ['incomplete_lifecycle', [{ movementType: 'EnterLong', movementQuantity: 5 }]],
    ['mixed_direction', [{ movementType: 'EnterLong', movementQuantity: 5 }, { movementType: 'ExitShort', movementQuantity: 5, fillTime: iso(T + 1000) }]],
  ])('SKIPS with reason %s', (reason, movements) => {
    const rows = (movements as any[]).map(m => mv(m))
    expect(positionsFromWealthcharts(rows).skipped[0].reason).toBe(reason)
  })

  it('separates distinct provider-trade UUIDs into distinct positions', () => {
    const rows = [
      mv({ providerTradeId: 'a', movementType: 'EnterLong', movementQuantity: 5 }),
      mv({ providerTradeId: 'a', movementType: 'ExitLong', movementQuantity: 5, fillTime: iso(T + 1000), netPnl: 10, commission: 1 }),
      mv({ providerTradeId: 'b', movementType: 'EnterShort', movementQuantity: 2, fillTime: iso(T + 2000) }),
      mv({ providerTradeId: 'b', movementType: 'ExitShort', movementQuantity: 2, fillTime: iso(T + 3000), netPnl: -5, commission: 1 }),
    ]
    const { positions } = positionsFromWealthcharts(rows)
    expect(positions.map(p => p.positionId).sort()).toEqual(['a', 'b'])
    expect(positions.find(p => p.positionId === 'b')!.side).toBe('SHORT')
  })
})

describe('positionsFromTradesea', () => {
  it('retains exact scale legs and the stable conduct-position identity', () => {
    const normalized = normalizeTradeseaFillsWithCoverage([
      {
        externalAccountId: 'RED1001',
        fillId: 'entry-1',
        fillTime: iso(T),
        symbol: 'MNQU6',
        side: 'BUY',
        quantity: 2,
        price: 29_400,
        grossPnl: 0,
        netPnl: 0,
        commission: 0,
        isClosing: false,
        sourceFilename: 'fills.csv',
      },
      {
        externalAccountId: 'RED1001',
        fillId: 'scale-1',
        fillTime: iso(T + 60_000),
        symbol: 'MNQU6',
        side: 'BUY',
        quantity: 1,
        price: 29_410,
        grossPnl: 0,
        netPnl: 0,
        commission: 0,
        isClosing: false,
        sourceFilename: 'fills.csv',
      },
      {
        externalAccountId: 'RED1001',
        fillId: 'exit-3',
        fillTime: iso(T + 120_000),
        symbol: 'MNQU6',
        side: 'SELL',
        quantity: 3,
        price: 29_420,
        grossPnl: 100,
        netPnl: 95,
        commission: 5,
        isClosing: true,
        sourceFilename: 'fills.csv',
      },
    ])
    const built = positionsFromTradesea(normalized.trades)
    expect(built.skipped).toEqual([])
    expect(built.positions).toHaveLength(1)
    expect(built.positions[0]).toMatchObject({
      positionId: normalized.trades[0].providerPositionId,
      symbol: 'MNQU6',
      side: 'LONG',
      realizedGrossPnl: 100,
    })
    expect(built.positions[0].entries.map(leg => leg.quantity)).toEqual([2, 1])
    expect(built.positions[0].exits.map(leg => leg.quantity)).toEqual([3])
    expect(
      normalizeTradeRow(normalized.trades[0], new Map()).providerPositionId,
    ).toBe(built.positions[0].positionId)
  })

  it('refuses bars proof when exact gross P&L is absent', () => {
    const normalized = normalizeTradeseaFillsWithCoverage([
      {
        externalAccountId: 'RED1001',
        fillId: 'entry',
        fillTime: iso(T),
        symbol: 'MNQU6',
        side: 'BUY',
        quantity: 1,
        price: 29_400,
        grossPnl: null,
        netPnl: 0,
        commission: 0,
        isClosing: false,
        sourceFilename: 'fills.csv',
      },
      {
        externalAccountId: 'RED1001',
        fillId: 'exit',
        fillTime: iso(T + 60_000),
        symbol: 'MNQU6',
        side: 'SELL',
        quantity: 1,
        price: 29_410,
        grossPnl: null,
        netPnl: 18,
        commission: 2,
        isClosing: true,
        sourceFilename: 'fills.csv',
      },
    ])
    expect(positionsFromTradesea(normalized.trades)).toMatchObject({
      positions: [],
      skipped: [{ reason: 'realized_gross_unavailable' }],
    })
  })
})

describe('positionWindow', () => {
  it('pads both sides so the containment check has a bar at each leg instant', () => {
    const w = positionWindow(
      { positionId: 'p', symbol: 'MNQU6', side: 'LONG', realizedGrossPnl: 0,
        entries: [{ timeIso: iso(T), price: 1, quantity: 1 }],
        exits: [{ timeIso: iso(T + 60_000), price: 1, quantity: 1 }] },
      120,
    )
    expect(Date.parse(w.startIso)).toBe(T - 120_000)
    expect(Date.parse(w.endIso)).toBe(T + 60_000 + 120_000)
  })
})

describe('conformance — auto/manual parity and fail-closed doctrine', () => {
  const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')

  it('the bars budget lives IN the route helper, not the caller (auto == manual)', () => {
    const run = read('src/lib/mae-reconstruction-run.ts')
    expect(run).toContain('DEFAULT_MAE_BARS_BUDGET_MS')

    expect(run).toMatch(/auto and manual paths should be no different/i)
    const route = read('src/app/api/admin/payouts/evaluate/[payoutId]/route.ts')

    expect((route.match(/runMaeReconstruction\(/g) ?? []).length).toBe(2)

    const wcStart = route.indexOf('Bars-based MAE reconstruction')
    const wcEnd = route.indexOf('Purchased-powerup conduct exemptions', wcStart)
    expect(wcStart).toBeGreaterThan(-1)
    expect(route.slice(wcStart, wcEnd)).not.toContain('isCronCall')

    const dcStart = route.indexOf('Bars-reconstruction FILL-IN for residual DeepCharts')
    const dcEnd = route.indexOf('const refreshedRisk', dcStart)
    expect(dcStart).toBeGreaterThan(-1)
    expect(route.slice(dcStart, dcEnd)).not.toContain('isCronCall')
  })

  it('DeepCharts fill-in never overrides provider-exact MAE', () => {
    const route = read('src/app/api/admin/payouts/evaluate/[payoutId]/route.ts')
    const start = route.indexOf('Bars-reconstruction FILL-IN for residual DeepCharts')
    const block = route.slice(start, route.indexOf('const refreshedRisk', start))

    expect((block.match(/if \(p\.maeAvailable\) continue/g) ?? []).length).toBe(2)
  })

  it('the Vol adapter refuses scaled groups (group-average prices are not per-leg)', () => {
    const adapter = read('src/lib/mae-reconstruction-adapter.ts')
    expect(adapter).toContain('group_average_prices_only')
    expect(adapter).toContain('getBulkFillList')
  })

  it('the T+1 licensing guard is unconditional in the bars adapter', () => {
    const bars = read('src/lib/mae-bars-adapter.ts')
    expect(bars).toContain('t_plus_one_guard')
    expect(bars).toContain("stype_in: 'raw_symbol'")
  })

  it('ships ENFORCING — re-enabled by owner sign-off after the round-4 fixes landed', () => {

    const yaml = read('config/bot/bot-policy.yaml')
    expect(yaml).toMatch(/^mae_reconstruction_mode: enforcing$/m)
  })

  it('the mode gate still exists, so shadow/off genuinely cannot mutate conduct', () => {

    const route = read('src/app/api/admin/payouts/evaluate/[payoutId]/route.ts')
    expect(route).toMatch(/maeReconstructionMode === 'enforcing'/)
    expect(route).toMatch(/deepchartsMaeReconstructionMode === 'enforcing'/)
    const helper = read('src/lib/mae-apply-to-conduct.ts')
    expect(helper).toMatch(/mode !== 'enforcing'/)
  })

  it('an INOPERABLE engine is reported, not silently treated as "no findings"', () => {

    const run = read('src/lib/mae-reconstruction-run.ts')
    expect(run).toContain('maeReconstructionOperable')
    const route = read('src/app/api/admin/payouts/evaluate/[payoutId]/route.ts')
    expect(route).toMatch(/INOPERABLE/)
  })
})
