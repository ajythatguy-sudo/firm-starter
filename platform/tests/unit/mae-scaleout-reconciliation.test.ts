import { describe, expect, it } from 'vitest'

import { positionsFromVolumetricaFills } from '@/lib/mae-reconstruction-adapter'
import { reconstructPositionMae } from '@/lib/mae-reconstruction'

const T = Date.parse('2026-07-14T14:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

const fill = (offsetMs: number, price: number, quantity: number) => ({
  contractId: '4242',
  executeDtUtc: iso(T + offsetMs),
  price,
  quantity,
})

const partialRow = {
  tradeId: 'grp-partial',
  symbolName: 'MES 09-2026',
  contractId: 4242,
  entryDate: T,
  exitDate: T + 180_000,
  entryPrice: 5001,
  exitPrice: 5004,
  quantity: 1,
  maxQuantity: 2,
  grossPl: 15,
  isCloseTrade: false,
}
const closeRow = {
  tradeId: 'grp-close',
  symbolName: 'MES 09-2026',
  contractId: 4242,
  entryDate: T,
  exitDate: T + 300_000,
  entryPrice: 5001,
  exitPrice: 5006,
  quantity: 1,
  maxQuantity: 2,
  grossPl: 25,
  isCloseTrade: true,
}
const FILLS = [
  fill(0, 5000, 1),
  fill(60_000, 5002, 1),
  fill(180_000, 5004, -1),
  fill(300_000, 5006, -1),
]

describe('THE REGRESSION: a scale-out reconciles and reconstructs', () => {
  it('sums sibling rows, so realizedGrossPnl is the group total', () => {
    const { positions, skipped } = positionsFromVolumetricaFills(
      [partialRow, closeRow] as any, FILLS)
    expect(skipped).toEqual([])
    expect(positions).toHaveLength(1)
    expect(positions[0].realizedGrossPnl).toBe(40)
  })

  it('passes the reconciliation gate end to end and yields a verdict', () => {
    const { positions } = positionsFromVolumetricaFills([partialRow, closeRow] as any, FILLS)
    const bars = Array.from({ length: 6 }, (_, i) => ({
      timeIso: iso(T + i * 60_000), open: 5000, high: 5007, low: 4999, close: 5006,
    }))
    const r = reconstructPositionMae({
      position: positions[0], bars, barResolutionSeconds: 60, denyLineUsd: 500,
    })

    expect(r.reason).not.toBe('unit_mismatch')
    expect(r.status).toBe('clean_proven')
  })

  it('a sibling with unusable grossPl poisons the sum — no partial totals', () => {

    const { positions, skipped } = positionsFromVolumetricaFills(
      [{ ...partialRow, grossPl: null }, closeRow] as any, FILLS)
    expect(positions).toHaveLength(0)
    expect(skipped.map(s => s.reason)).toContain('realized_gross_unavailable')
  })

  it('an out-of-window same-contract row is NOT pulled into the sum', () => {

    const earlier = {
      ...partialRow,
      tradeId: 'other-lifecycle',
      entryDate: T - 7_200_000,
      exitDate: T - 3_600_000,
      grossPl: 999,
    }
    const { positions } = positionsFromVolumetricaFills(
      [earlier, partialRow, closeRow] as any, FILLS)
    expect(positions).toHaveLength(1)
    expect(positions[0].realizedGrossPnl).toBe(40)
  })

  it('single-row groups are unchanged — the sum degenerates to the close row', () => {
    const single = {
      ...closeRow, tradeId: 'grp-single', entryDate: T, exitDate: T + 300_000,
      entryPrice: 5000, exitPrice: 5006, quantity: 1, maxQuantity: 1, grossPl: 30,
    }
    const { positions } = positionsFromVolumetricaFills(
      [single] as any,
      [fill(0, 5000, 1), fill(300_000, 5006, -1)],
    )
    expect(positions).toHaveLength(1)
    expect(positions[0].realizedGrossPnl).toBe(30)
  })
})

describe('single-lot fallback when no execution ledger exists (2026-07-28)', () => {
  it('builds exact positions from 1-lot frozen trade rows alone', async () => {
    const { positionsFromVolumetricaSingleLotTrades } = await import('@/lib/mae-reconstruction-adapter')
    const { positions, skipped } = positionsFromVolumetricaSingleLotTrades([
      { tradeId: 's1', symbolName: 'MES 09-2026', entryDate: T, exitDate: T + 60_000,
        entryPrice: 5000, exitPrice: 5002, quantity: 1, maxQuantity: 1, grossPl: 10,
        isCloseTrade: true },
    ] as any)
    expect(skipped).toEqual([])
    expect(positions).toHaveLength(1)
    expect(positions[0].entries[0]).toEqual({ timeIso: iso(T), price: 5000, quantity: 1 })
  })

  it('REFUSES multi-lot rows — the group-average trap is real there', async () => {

    const { positionsFromVolumetricaSingleLotTrades } = await import('@/lib/mae-reconstruction-adapter')
    const { positions, skipped } = positionsFromVolumetricaSingleLotTrades([
      { tradeId: 's2', symbolName: 'MES 09-2026', entryDate: T, exitDate: T + 60_000,
        entryPrice: 5001, exitPrice: 5004, quantity: 2, maxQuantity: 2, grossPl: 30,
        isCloseTrade: true },
    ] as any)
    expect(positions).toEqual([])
    expect(skipped[0].reason).toBe('not_single_lot')
  })

  it('THE ADVERSARIAL FIX: a NON-closing 1-lot leg of a scaled group is refused', async () => {

    const { positionsFromVolumetricaSingleLotTrades } = await import('@/lib/mae-reconstruction-adapter')
    const scaleLeg = { tradeId: 's3', symbolName: 'MES 09-2026', entryDate: T,
      exitDate: T + 60_000, entryPrice: 5001, exitPrice: 5004, quantity: 1,
      maxQuantity: null, grossPl: 15, isCloseTrade: false }
    const { positions, skipped } = positionsFromVolumetricaSingleLotTrades([scaleLeg] as any)
    expect(positions).toEqual([])
    expect(skipped[0].reason).toBe('not_close_row')

    const nullMax = positionsFromVolumetricaSingleLotTrades(
      [{ ...scaleLeg, tradeId: 's4', isCloseTrade: true }] as any)
    expect(nullMax.positions).toEqual([])
    expect(nullMax.skipped[0].reason).toBe('max_quantity_unavailable')
  })

  it('the evaluator falls back to it when the ledger source is none', async () => {
    const { readFileSync } = await import('fs')
    const src = readFileSync(
      new URL('../../src/app/api/admin/payouts/evaluate/[payoutId]/route.ts', import.meta.url), 'utf8')
    expect(src).toContain('positionsFromVolumetricaSingleLotTrades(sourceRows, residualTradeIds)')
  })
})
