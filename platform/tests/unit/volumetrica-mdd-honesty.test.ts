import { readFileSync } from 'fs'
import { describe, expect, it } from 'vitest'

import {
  applyVolumetricaMddHonestyGate,
  volumetricaCloserByMemberTradeId,
  VOL_MDD_HONESTY_TOLERANCE_USD,
} from '@/lib/volumetrica-mdd-honesty'
import { volumetricaGroupMaeByTradeId } from '@/lib/mae-reconstruction-adapter'

const T0 = 1_750_000_000_000

const closerLateCluster = [
  { tradeId: 'leg1', contractId: 294569, entryDate: T0, exitDate: T0 + 7_100_000,
    quantity: 4, grossPl: -400, isCloseTrade: false, maxDrawdown: null },
  { tradeId: 'closer1', contractId: 294569, entryDate: T0 + 3_900_000, exitDate: T0 + 7_100_000,
    quantity: 2, maxQuantity: 6, grossPl: -202, isCloseTrade: true, maxDrawdown: -585 },
]

describe('the honesty gate', () => {
  it('refuses a dishonest closer: |mdd| < |Σ grossPl| on a losing cluster', () => {
    const r = applyVolumetricaMddHonestyGate(closerLateCluster as any)
    expect(r.refusedCloserTradeIds.has('closer1')).toBe(true)

    const closer: any = r.rows.find(x => String(x.tradeId) === 'closer1')
    expect(closer.maxDrawdown).toBeNull()
    expect(closer.maxAdverseExcursion).toBeNull()

    expect(r.floorByCloserTradeId.get('closer1')).toBe(602)
  })

  it('never mutates the caller’s rows', () => {
    const rows = closerLateCluster.map(r => ({ ...r }))
    applyVolumetricaMddHonestyGate(rows as any)
    expect(rows.find(x => x.tradeId === 'closer1')!.maxDrawdown).toBe(-585)
  })

  it('an honest closer passes untouched: |mdd| >= |Σ grossPl|', () => {
    const rows = [
      { ...closerLateCluster[0] },
      { ...closerLateCluster[1], maxDrawdown: -650 },
    ]
    const r = applyVolumetricaMddHonestyGate(rows as any)
    expect(r.refusedCloserTradeIds.size).toBe(0)
    expect((r.rows[1] as any).maxDrawdown).toBe(-650)
  })

  it('a WINNING cluster is never gated — no arithmetic bound exists', () => {
    const rows = [
      { ...closerLateCluster[0], grossPl: 400 },
      { ...closerLateCluster[1], grossPl: 202, maxDrawdown: -5 },
    ]
    const r = applyVolumetricaMddHonestyGate(rows as any)
    expect(r.refusedCloserTradeIds.size).toBe(0)
  })

  it('REFUSES to audit a merged cluster with two closers (floor inflation guard)', () => {
    const rows = [
      ...closerLateCluster,

      { tradeId: 'closer2', contractId: 294569, entryDate: T0 + 7_100_500, exitDate: T0 + 9_000_000,
        quantity: 1, grossPl: -300, isCloseTrade: true, maxDrawdown: -10 },
    ]
    const r = applyVolumetricaMddHonestyGate(rows as any)
    expect(r.refusedCloserTradeIds.size).toBe(0)
    expect(r.floorByCloserTradeId.size).toBe(0)
    expect(r.ambiguousClusters).toBe(1)
    expect((r.rows[1] as any).maxDrawdown).toBe(-585)
  })

  it('REFUSES to audit a cluster with a null grossPl — Number(null) must not book as $0', () => {
    const rows = [
      { ...closerLateCluster[0], grossPl: null },
      { ...closerLateCluster[1] },
    ]
    const r = applyVolumetricaMddHonestyGate(rows as any)
    expect(r.refusedCloserTradeIds.size).toBe(0)
  })

  it('skips clusters whose earliest entry precedes the window start (clipped legs)', () => {
    const r = applyVolumetricaMddHonestyGate(closerLateCluster as any, {
      windowStartMs: T0 + 1,
    })
    expect(r.refusedCloserTradeIds.size).toBe(0)

    const r2 = applyVolumetricaMddHonestyGate(closerLateCluster as any, {
      windowStartMs: T0 - 1,
    })
    expect(r2.refusedCloserTradeIds.has('closer1')).toBe(true)
  })

  it('tolerance: an exact-boundary value is honest, a $1 shortfall is not', () => {
    const exact = [
      { ...closerLateCluster[0] },
      { ...closerLateCluster[1], maxDrawdown: -602 },
    ]
    expect(applyVolumetricaMddHonestyGate(exact as any).refusedCloserTradeIds.size).toBe(0)
    const short = [
      { ...closerLateCluster[0] },
      { ...closerLateCluster[1], maxDrawdown: -601 },
    ]
    expect(applyVolumetricaMddHonestyGate(short as any).refusedCloserTradeIds.has('closer1')).toBe(true)

    const dust = [
      { ...closerLateCluster[0] },
      { ...closerLateCluster[1], maxDrawdown: -601.9999999999 },
    ]
    expect(applyVolumetricaMddHonestyGate(dust as any).refusedCloserTradeIds.size).toBe(0)
    expect(VOL_MDD_HONESTY_TOLERANCE_USD).toBe(0.01)
  })

  it('SYNTHETIC floor-fires case: understated mdd on a group whose floor clears the deny line', () => {

    const rows = [
      { ...closerLateCluster[0], grossPl: -448 },
      { ...closerLateCluster[1], grossPl: -202, maxDrawdown: -585 },
    ]
    const r = applyVolumetricaMddHonestyGate(rows as any)
    expect(r.refusedCloserTradeIds.has('closer1')).toBe(true)
    const floor = r.floorByCloserTradeId.get('closer1')!
    expect(floor).toBe(650)
    expect(floor >= 600).toBe(true)
  })

  it('poison semantics survive into group attribution: a refused carrier stamps nothing', () => {

    const rows = [
      { tradeId: 'c', contractId: 7, entryDate: T0, exitDate: T0 + 100_000,
        quantity: 2, maxQuantity: 6, grossPl: -202, isCloseTrade: true, maxDrawdown: -300 },
      { tradeId: 'leg', contractId: 7, entryDate: T0 + 1_000, exitDate: T0 + 50_000,
        quantity: 4, grossPl: -400, isCloseTrade: false, maxDrawdown: null },
    ]
    const ungated = volumetricaGroupMaeByTradeId(rows as any)
    expect(ungated.get('leg')).toBe(300)
    const gated = applyVolumetricaMddHonestyGate(rows as any)
    expect(gated.refusedCloserTradeIds.has('c')).toBe(true)
    const attributed = volumetricaGroupMaeByTradeId(gated.rows as any)
    expect(attributed.has('leg')).toBe(false)
  })
})

describe('adversarial-review fixes (d7c11a6e review)', () => {
  it('END-side contamination: a member outliving the closer refuses the audit entirely', () => {

    const rows = [
      { tradeId: 'a', contractId: 9, entryDate: T0, exitDate: T0 + 60_000,
        quantity: 2, grossPl: -600, isCloseTrade: true, maxDrawdown: -620 },
      { tradeId: 'b-leg', contractId: 9, entryDate: T0 + 60_500, exitDate: T0 + 120_000,
        quantity: 2, grossPl: -300, isCloseTrade: false, maxDrawdown: null },
    ]
    const r = applyVolumetricaMddHonestyGate(rows as any)
    expect(r.refusedCloserTradeIds.size).toBe(0)
    expect(r.floorByCloserTradeId.size).toBe(0)
    expect((r.rows[0] as any).maxDrawdown).toBe(-620)
  })

  it('deep blanking: an envelope-shaped row cannot resurrect a refused value', () => {
    const rows = [
      { ...closerLateCluster[0] },
      { ...closerLateCluster[1],
        webhookPayload: { trade: { maxDrawdown: -585 } } },
    ]
    const r = applyVolumetricaMddHonestyGate(rows as any)
    expect(r.refusedCloserTradeIds.has('closer1')).toBe(true)
    const closer: any = r.rows.find(x => String(x.tradeId) === 'closer1')
    expect(closer.webhookPayload.trade.maxDrawdown).toBeNull()

    expect((rows[1] as any).webhookPayload.trade.maxDrawdown).toBe(-585)
  })

  it('a value living ONLY inside an envelope is still audited and refused', () => {
    const rows = [
      { ...closerLateCluster[0] },
      { ...closerLateCluster[1], maxDrawdown: null,
        webhookPayload: { trade: { maxDrawdown: -585 } } },
    ]
    const r = applyVolumetricaMddHonestyGate(rows as any)
    expect(r.refusedCloserTradeIds.has('closer1')).toBe(true)
    const closer: any = r.rows.find(x => String(x.tradeId) === 'closer1')
    expect(closer.webhookPayload.trade.maxDrawdown).toBeNull()
  })
})

describe('volumetricaCloserByMemberTradeId (group→leg result propagation)', () => {
  it('maps every member of an unambiguous cluster to its single closer', () => {
    const m = volumetricaCloserByMemberTradeId(closerLateCluster as any)
    expect(m.get('leg1')).toBe('closer1')
    expect(m.get('closer1')).toBe('closer1')
  })

  it('maps NOTHING for a two-closer merged cluster', () => {
    const rows = [
      ...closerLateCluster,
      { tradeId: 'closer2', contractId: 294569, entryDate: T0 + 7_100_500, exitDate: T0 + 9_000_000,
        quantity: 1, grossPl: -300, isCloseTrade: true, maxDrawdown: -10 },
    ]
    expect(volumetricaCloserByMemberTradeId(rows as any).size).toBe(0)
  })

  it('maps NOTHING for a contaminated cluster (member outlives the closer)', () => {
    const rows = [
      { tradeId: 'a', contractId: 9, entryDate: T0, exitDate: T0 + 60_000,
        quantity: 2, grossPl: -600, isCloseTrade: true, maxDrawdown: -620 },
      { tradeId: 'b-leg', contractId: 9, entryDate: T0 + 60_500, exitDate: T0 + 120_000,
        quantity: 2, grossPl: -300, isCloseTrade: false, maxDrawdown: null },
    ]
    expect(volumetricaCloserByMemberTradeId(rows as any).size).toBe(0)
  })

  it('separate lifecycles map to their own closers', () => {
    const rows = [
      { tradeId: 'c1', contractId: 5, entryDate: T0, exitDate: T0 + 10_000,
        quantity: 1, grossPl: -10, isCloseTrade: true, maxDrawdown: -20 },
      { tradeId: 'c2', contractId: 5, entryDate: T0 + 20_000, exitDate: T0 + 30_000,
        quantity: 1, grossPl: 5, isCloseTrade: true, maxDrawdown: -3 },
    ]
    const m = volumetricaCloserByMemberTradeId(rows as any)
    expect(m.get('c1')).toBe('c1')
    expect(m.get('c2')).toBe('c2')
  })
})

describe('route wiring (source pins)', () => {
  const src = readFileSync(
    new URL('../../src/app/api/admin/payouts/evaluate/[payoutId]/route.ts', import.meta.url),
    'utf8',
  )

  it('the scanner consumes GATED rows, never the raw cycle rows', () => {
    const scanAt = src.indexOf('deepchartsMaeScan = scanDeepchartsTradeHistoryMae({')
    expect(scanAt).toBeGreaterThan(0)
    const call = src.slice(scanAt, scanAt + 200)
    expect(call).toContain('mddHonesty.rows')
    expect(call).not.toContain('trades: deepchartsCycleMaeRows')
  })

  it('group attribution consumes GATED rows (poison semantics reach the adapter)', () => {
    const at = src.indexOf('const groupMae = volumetricaGroupMaeByTradeId(')
    expect(at).toBeGreaterThan(0)
    expect(src.slice(at, at + 120)).toContain('rawGate.rows')
  })

  it('the floor is admitted only at/above the deny line, tagged reconstructed', () => {
    const at = src.indexOf('mddHonesty.floorByCloserTradeId')
    expect(at).toBeGreaterThan(0)
    const block = src.slice(at, at + 900)
    expect(block).toContain('floorUsd >= thresholdDollars')
    expect(block).toContain("maeSource = 'reconstructed'")
  })

  it('sibling-leg positions resolve through the cluster map, refusing multi-cluster spans', () => {
    const at = src.indexOf('const closerByMember = volumetricaCloserByMemberTradeId(')
    expect(at).toBeGreaterThan(0)
    const block = src.slice(at, at + 3000)
    expect(block).toContain('closerIds.size === 1')
  })
})
