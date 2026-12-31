import { readFileSync } from 'fs'
import { describe, expect, it } from 'vitest'

import { maeReconstructionLlmPayload } from '@/lib/mae-llm-payload'
import { applyMaeReconstructionToConduct } from '@/lib/mae-apply-to-conduct'

const RUN_RESULT = {
  complete: true,
  cleanCount: 3,
  unresolvedCount: 0,
  breachedPositionIds: ['p9'],
  resolvedOnMinutePass: 3,
  budgetExhausted: false,
  elapsedMs: 1200,
  barsSource: { databento_1m: 4 },
  positions: [
    { positionId: 'p9', status: 'breach_proven', reason: null, maeLowerBoundUsd: 400, maeUpperBoundUsd: 460, barsUsed: 4 },
  ],
} as any

const SKIPS = [{ providerTradeId: 't1', reason: 'multi_leg' }]

describe('the LLM payload is enforcing-only', () => {
  const payload = (wcMode: any, dcMode: any, opts: { wc?: boolean; dc?: boolean } = {}) =>
    maeReconstructionLlmPayload({
      wcResult: opts.wc === false ? null : RUN_RESULT,
      wcMode,
      wcSkips: SKIPS,
      dcResult: opts.dc === false ? null : RUN_RESULT,
      dcMode,
      dcSkips: SKIPS,
    })

  it('SHADOW and OFF are byte-identical: both absent', () => {

    expect(JSON.stringify(payload('shadow', 'shadow'))).toBe(JSON.stringify(payload('off', 'off')))
    expect(payload('shadow', 'shadow')).toBeUndefined()
    expect(payload('off', 'off')).toBeUndefined()
  })

  it('enforcing IS surfaced — the gate must not over-block', () => {
    const p: any = payload('enforcing', 'enforcing')
    expect(p).toBeDefined()
    expect(p.applied_to_conduct).toBe(true)
    expect(p.breached_position_ids).toEqual(['p9'])
  })

  it('a shadow result is never surfaced even when the SIBLING provider is enforcing', () => {

    const p: any = payload('shadow', 'enforcing')
    expect(p).toBeDefined()
    expect(p.provider).toBe('deepcharts')
    const q: any = payload('enforcing', 'shadow')
    expect(q.provider).toBe('wealthcharts')

    expect(payload('shadow', 'enforcing', { dc: false })).toBeUndefined()
  })
})

describe('shadow leaves conduct untouched', () => {
  it('does not even attempt a mutation — verified with a frozen object', () => {

    const pos = Object.freeze({ positionId: 'p9', mae: null, maeAvailable: false })
    const conduct = { positions: [pos] as any[], flags: Object.freeze({}) as any }
    const out = applyMaeReconstructionToConduct({
      conduct,
      results: [{ positionId: 'p9', status: 'clean_proven', maeUpperBoundUsd: 9.5, maeLowerBoundUsd: 2 }] as any,
      mode: 'shadow',
      rebuildRisk: () => { throw new Error('rebuild must not run in shadow') },
      rebuildScheduledEvent: () => { throw new Error('rebuild must not run in shadow') },
      recomputeRollup: () => { throw new Error('rollup must not run in shadow') },
    })
    expect(out).toEqual({ applied: 0, rebuilt: false })
    expect(pos.mae).toBeNull()
    expect(pos.maeAvailable).toBe(false)
  })
})

describe('the shipped configuration', () => {
  it('mae_reconstruction_mode is ENFORCING — valid only because the inertness above holds', () => {

    const yaml = readFileSync(new URL('../../config/bot/bot-policy.yaml', import.meta.url), 'utf8')
    expect(yaml).toMatch(/^mae_reconstruction_mode: enforcing$/m)
  })

  it('the route builds the payload through the gated helper, not inline', () => {
    const src = readFileSync(
      new URL('../../src/app/api/admin/payouts/evaluate/[payoutId]/route.ts', import.meta.url), 'utf8')
    expect(src).toContain('mae_reconstruction: maeReconstructionLlmPayload({')

    expect(src).not.toContain("applied_to_conduct: mode === 'enforcing'")
  })
})
