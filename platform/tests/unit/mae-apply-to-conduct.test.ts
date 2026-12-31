import { describe, expect, it, vi } from 'vitest'

import {
  RECONSTRUCTED_BREACH_ACTION,
  applyReconstructedMae,
  applyMaeReconstructionToConduct,
  conductPositionKey,
  conductPositionKeys,
} from '@/lib/mae-apply-to-conduct'

const pos = (id: string, over: Record<string, any> = {}) => ({
  providerTradeId: id, symbol: 'MNQU6', mae: null, maeAvailable: false, ...over,
})

const res = (id: string, status: any, lower: number | null, upper: number | null) => ({
  positionId: id, status, maeLowerBoundUsd: lower, maeUpperBoundUsd: upper,
})

const harness = (mode: 'off' | 'shadow' | 'enforcing', positions: any[], results: any[]) => {
  const conduct = { positions, flags: { excessive_single_trade_risk: { severity: 'none', over50: [] } } }
  const calls = { risk: 0, sched: 0, rollup: 0 }
  const out = applyMaeReconstructionToConduct({
    conduct: conduct as any,
    results: results as any,
    mode,
    rebuildRisk: () => { calls.risk++; return { severity: 'none', over50: [] } },
    rebuildScheduledEvent: () => { calls.sched++; return { severity: 'none' } },
    recomputeRollup: () => { calls.rollup++ },
  })
  return { conduct, calls, out }
}

describe('bound selection follows what each bound proves', () => {
  it('breach_proven uses the LOWER bound and DENIES', () => {

    expect(RECONSTRUCTED_BREACH_ACTION).toBe('deny')
    const positions = [pos('a')]
    applyReconstructedMae(positions, [res('a', 'breach_proven', 900, 1500)])
    expect(positions[0].mae).toBe(-900)
    expect(positions[0].maeAvailable).toBe(true)
  })

  it('clean_proven uses the UPPER bound (what it CANNOT have exceeded)', () => {
    const positions = [pos('a')]
    applyReconstructedMae(positions, [res('a', 'clean_proven', 10, 120)])
    expect(positions[0].mae).toBe(-120)
    expect(positions[0].maeAvailable).toBe(true)
  })

  it('unresolved leaves the position completely untouched', () => {

    const positions = [pos('a')]
    applyReconstructedMae(positions, [res('a', 'unresolved', null, null)])
    expect(positions[0].mae).toBeNull()
    expect(positions[0].maeAvailable).toBe(false)
  })

  it('a resolved status with a NULL bound is also left untouched', () => {
    const positions = [pos('a'), pos('b')]
    applyReconstructedMae(positions, [
      res('a', 'breach_proven', null, 500),
      res('b', 'clean_proven', 5, null),
    ])
    expect(positions[0].maeAvailable).toBe(false)
    expect(positions[1].maeAvailable).toBe(false)
  })

  it('always writes mae as a NEGATIVE magnitude regardless of bound sign', () => {
    const positions = [pos('b')]
    applyReconstructedMae(positions, [res('b', 'clean_proven', null, -120)])
    expect(positions[0].mae).toBe(-120)
  })

  it('a position with no matching result is untouched', () => {
    const positions = [pos('a'), pos('unmatched')]
    const applied = applyReconstructedMae(positions, [res('a', 'clean_proven', 1, 2)])
    expect(applied).toBe(1)
    expect(positions[1].maeAvailable).toBe(false)
  })

  it('resolves the position key through the documented fallback chain', () => {
    expect(conductPositionKey({ providerTradeId: 'p' } as any)).toBe('p')
    expect(conductPositionKey({ positionId: 'q' } as any)).toBe('q')
    expect(conductPositionKey({ id: 'r' } as any)).toBe('r')
    expect(conductPositionKey({} as any)).toBe('')
  })
})

describe('shadow mode leaves conduct byte-identical', () => {
  it.each(['off', 'shadow'] as const)('%s mutates nothing and rebuilds nothing', (mode) => {
    const positions = [pos('a')]
    const before = JSON.stringify(positions)
    const { conduct, calls, out } = harness(mode, positions, [res('a', 'breach_proven', 900, 1500)])
    expect(JSON.stringify(conduct.positions)).toBe(before)
    expect(out).toEqual({ applied: 0, rebuilt: false })
    expect(calls).toEqual({ risk: 0, sched: 0, rollup: 0 })
  })

  it('enforcing DOES mutate — proving the shadow assertions above are meaningful', () => {
    const positions = [pos('a')]
    const before = JSON.stringify(positions)
    const { conduct, calls } = harness('enforcing', positions, [res('a', 'clean_proven', 5, 60)])
    expect(JSON.stringify(conduct.positions)).not.toBe(before)
    expect(calls).toEqual({ risk: 1, sched: 1, rollup: 1 })
  })
})

describe('the conduct rebuild', () => {
  it('does NOT run when nothing was applied (no churn on zero evidence)', () => {
    const { calls, out } = harness('enforcing', [pos('a')], [res('a', 'unresolved', null, null)])
    expect(out.applied).toBe(0)
    expect(calls).toEqual({ risk: 0, sched: 0, rollup: 0 })
  })

  it('recomputes the OPPOSITE-POLARITY reader too', () => {

    const { calls } = harness('enforcing', [pos('a')], [res('a', 'clean_proven', 1, 50)])
    expect(calls.sched).toBe(1)
    expect(calls.rollup).toBe(1)
  })
})

describe('an already-proven observed DENY survives reconstruction', () => {
  it('preserves prior evidence when reconstruction finds nothing on other positions', () => {

    const positions = [pos('a')]
    const conduct = {
      positions,
      flags: {
        excessive_single_trade_risk: {
          severity: 'deny',
          maxMaePctDd: 72,
          over50: [{ positionId: 'observed-1', providerTradeId: 'observed-1' }],
          observed_execution_evidence: { source: 'realized_excursion' },
        },
      },
    }
    applyMaeReconstructionToConduct({
      conduct: conduct as any,
      results: [res('a', 'clean_proven', 1, 50)] as any,
      mode: 'enforcing',
      rebuildRisk: () => ({ severity: 'none', maxMaePctDd: 4, over50: [] }),
      rebuildScheduledEvent: () => ({ severity: 'none' }),
      recomputeRollup: () => {},
    })
    const risk = conduct.flags.excessive_single_trade_risk as any
    expect(risk.severity).toBe('deny')
    expect(risk.over50).toHaveLength(1)
    expect(risk.maxMaePctDd).toBe(72)
    expect(risk.observed_execution_evidence).toEqual({ source: 'realized_excursion' })
  })

  it('ESCALATES when reconstruction adds breaches to an observed one', () => {
    const conduct = {
      positions: [pos('a')],
      flags: {
        excessive_single_trade_risk: {
          severity: 'deny',
          over50: [{ positionId: 'observed-1', providerTradeId: 'observed-1' }],
          observed_execution_evidence: { source: 'realized_excursion' },
        },
      },
    }
    applyMaeReconstructionToConduct({
      conduct: conduct as any,
      results: [res('a', 'clean_proven', 5, 60)] as any,
      mode: 'enforcing',
      rebuildRisk: () => ({
        severity: 'deny',
        over50: [{ positionId: 'r-1' }, { positionId: 'r-2' }],
      }),
      rebuildScheduledEvent: () => ({ severity: 'none' }),
      recomputeRollup: () => {},
    })

    expect((conduct.flags.excessive_single_trade_risk as any).severity).toBe('terminate')
  })
})

describe('mixed results in one cycle', () => {
  it('applies each position by its own status independently', () => {
    const positions = [pos('breach'), pos('clean'), pos('unknown')]
    const applied = applyReconstructedMae(positions, [
      res('breach', 'breach_proven', 800, 1200),
      res('clean', 'clean_proven', 5, 60),
      res('unknown', 'unresolved', null, null),
    ])
    expect(applied).toBe(2)
    expect(positions.map(p => p.mae)).toEqual([-800, -60, null])
    expect(positions.map(p => p.maeAvailable)).toEqual([true, true, false])
  })
})

describe('alias id-matching (2026-08-08 — future-proofing; the route contradiction hold is the operative net)', () => {

  it('matches a result keyed on positionId when providerTradeId differs', () => {

    const positions = [{ providerTradeId: 'wc-uuid-1', positionId: 'adapter-key-1', mae: null, maeAvailable: false }]
    const applied = applyReconstructedMae(positions, [res('adapter-key-1', 'breach_proven', 1485, null)])
    expect(applied).toBe(1)
    expect(positions[0].mae).toBe(-1485)
    expect(positions[0].maeAvailable).toBe(true)
  })

  it('matches on the bare id as the last alias', () => {
    const positions = [{ id: 'raw-id-9', mae: null, maeAvailable: false }]
    const applied = applyReconstructedMae(positions, [res('raw-id-9', 'clean_proven', 5, 60)])
    expect(applied).toBe(1)
    expect(positions[0].mae).toBe(-60)
  })

  it('prefers the providerTradeId alias when more than one alias has a result', () => {

    const positions = [{ providerTradeId: 'a', positionId: 'b', mae: null, maeAvailable: false }]
    const applied = applyReconstructedMae(positions, [
      res('a', 'clean_proven', 5, 60),
      res('b', 'breach_proven', 900, null),
    ])
    expect(applied).toBe(1)
    expect(positions[0].mae).toBe(-60)
  })

  it('a result matching NO alias is still dropped — the route-level contradiction hold is the net for that', () => {
    const positions = [pos('present')]
    const applied = applyReconstructedMae(positions, [
      res('never-normalized-uuid', 'breach_proven', 1485, null),
    ])
    expect(applied).toBe(0)
    expect(positions[0].mae).toBeNull()
  })

  it('conductPositionKeys dedupes aliases and omits empties', () => {
    expect(conductPositionKeys({ providerTradeId: 'x', positionId: 'x', id: '' }))
      .toEqual(['x'])
    expect(conductPositionKeys({ providerTradeId: null, positionId: 'p', id: 'q' }))
      .toEqual(['p', 'q'])
    expect(conductPositionKeys({})).toEqual([])
  })
})
