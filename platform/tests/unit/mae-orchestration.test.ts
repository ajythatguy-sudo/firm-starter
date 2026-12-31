import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getBars: vi.fn() }))
vi.mock('@/lib/mae-bars-adapter', async (orig) => {
  const actual = await orig<typeof import('@/lib/mae-bars-adapter')>()
  return { ...actual, getBars: mocks.getBars }
})

import {
  runMaeReconstruction,
  barsBudgetForRequest,
  deterministicMaeBarsBudgetForRequest,
  optionalLlmCanRunForRequest,
  DEFAULT_MAE_BARS_BUDGET_MS,
  PIPELINE_ABORT_MS,
  LLM_RESERVE_MS,
  POST_RECONSTRUCTION_RESERVE_MS,
  FINALIZATION_RESERVE_MS,
  mergeIndependentMaeResolutionResults,
} from '@/lib/mae-reconstruction-run'
import { BarsBudget } from '@/lib/mae-bars-adapter'
import { mergeReconstructedMaeEvidence } from '@/lib/mae-evidence-merge'
import { reconstructPositionMae } from '@/lib/mae-reconstruction'

const T = Date.parse('2026-07-14T14:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

const position = (id: string, over: Record<string, any> = {}) => ({
  positionId: id, symbol: 'MNQU6', side: 'LONG' as const,
  entries: [{ timeIso: iso(T), price: 29455, quantity: 5 }],
  exits: [{ timeIso: iso(T + 300_000), price: 29475, quantity: 5 }],
  realizedGrossPnl: 200,
  ...over,
})

const barsBetween = (stepMs: number, low: number, high: number) =>
  Array.from({ length: Math.floor(300_000 / stepMs) + 1 }, (_, i) => ({
    timeIso: iso(T + i * stepMs), open: 29455, high, low, close: 29475,
  }))

const result = (bars: any[], schema: 'ohlcv-1m' | 'ohlcv-1s') => ({
  bars, schema, resolutionSeconds: schema === 'ohlcv-1m' ? 60 : 1, source: 'vendor' as const,
})

describe('runMaeReconstruction — two-pass escalation', () => {
  beforeEach(() => { mocks.getBars.mockReset() })

  it('proves clean on the 1-MINUTE pass alone and never fetches 1-second data', async () => {

    mocks.getBars.mockResolvedValue(result(barsBetween(60_000, 29450, 29480), 'ohlcv-1m'))
    const r = await runMaeReconstruction({ positions: [position('p1')], denyLineUsd: 300 })

    expect(r.positions[0].status).toBe('clean_proven')
    expect(r.resolvedOnMinutePass).toBe(1)
    expect(r.complete).toBe(true)
    const schemas = mocks.getBars.mock.calls.map(c => c[0].schema)
    expect(schemas).not.toContain('ohlcv-1s')
  })

  it('escalates to 1-second ONLY for positions whose 1m bounds straddle the line', async () => {

    const midBar = {
      ...position('p1'),
      entries: [{ timeIso: iso(T + 30_000), price: 29455, quantity: 5 }],
      exits: [{ timeIso: iso(T + 270_000), price: 29475, quantity: 5 }],
    }
    const straddle = [
      { timeIso: iso(T), open: 29455, high: 29480, low: 29420, close: 29475 },
      ...Array.from({ length: 4 }, (_, i) => ({
        timeIso: iso(T + (i + 1) * 60_000), open: 29455, high: 29480, low: 29450, close: 29475,
      })),
    ]
    mocks.getBars.mockImplementation(async (req: any) =>
      req.schema === 'ohlcv-1m'
        ? result(straddle, 'ohlcv-1m')
        : result(barsBetween(1_000, 29450, 29480), 'ohlcv-1s'))

    const r = await runMaeReconstruction({ positions: [midBar], denyLineUsd: 300 })
    expect(mocks.getBars.mock.calls.map(c => c[0].schema)).toContain('ohlcv-1s')
    expect(r.positions[0].status).toBe('clean_proven')
    expect(r.resolvedOnMinutePass).toBe(0)
  })

  it('keeps the finite 1-minute upper when the escalated 1-second exit bar is missing', async () => {

    const minute = barsBetween(60_000, 29380, 29480)
    const fineWithoutExitSecond = barsBetween(1_000, 29380, 29480)
      .filter(bar => bar.timeIso !== iso(T + 300_000))
    mocks.getBars.mockImplementation(async (req: any) =>
      req.schema === 'ohlcv-1m'
        ? result(minute, 'ohlcv-1m')
        : result(fineWithoutExitSecond, 'ohlcv-1s'))

    const r = await runMaeReconstruction({
      positions: [position('p1')],
      denyLineUsd: 1_000,
    })

    expect(mocks.getBars.mock.calls.map(c => c[0].schema)).toContain('ohlcv-1s')
    expect(r.positions[0].maeLowerBoundUsd).toBe(750)
    expect(r.positions[0].maeUpperBoundUsd).toBe(750)
    expect(r.positions[0].status).toBe('unresolved')
    expect(r.positions[0].reason).toBe('indeterminate_between_bounds')
  })

  it('batches many positions in one (symbol, day) into a SINGLE fetch', async () => {
    mocks.getBars.mockResolvedValue(result(barsBetween(60_000, 29450, 29480), 'ohlcv-1m'))
    const many = Array.from({ length: 25 }, (_, i) => position(`p${i}`))
    const r = await runMaeReconstruction({ positions: many, denyLineUsd: 300 })

    expect(mocks.getBars).toHaveBeenCalledTimes(1)
    expect(r.positions).toHaveLength(25)
    expect(r.cleanCount).toBe(25)
  })

  it('an EXHAUSTED budget leaves positions unresolved — never clean', async () => {
    mocks.getBars.mockResolvedValue(result(barsBetween(60_000, 29450, 29480), 'ohlcv-1m'))
    const r = await runMaeReconstruction({
      positions: [position('p1')], denyLineUsd: 300, budgetMs: 0,
    })
    expect(r.positions[0].status).toBe('unresolved')
    expect(r.positions[0].reason).toBe('budget_exhausted')
    expect(r.cleanCount).toBe(0)
    expect(r.complete).toBe(false)
    expect(r.budgetExhausted).toBe(true)
  })

  it('a vendor failure leaves positions unresolved — never clean', async () => {
    mocks.getBars.mockRejectedValue(new Error('vendor down'))
    const r = await runMaeReconstruction({ positions: [position('p1')], denyLineUsd: 300 })
    expect(r.positions[0].status).toBe('unresolved')
    expect(r.cleanCount).toBe(0)
  })

  it('proves a REAL breach rather than reporting it clean', async () => {

    mocks.getBars.mockResolvedValue(result(barsBetween(60_000, 29300, 29480), 'ohlcv-1m'))
    const r = await runMaeReconstruction({ positions: [position('p1')], denyLineUsd: 300 })
    expect(r.positions[0].status).toBe('breach_proven')
    expect(r.breachedPositionIds).toEqual(['p1'])
  })
})

describe('independent-resolution MAE bound intersection', () => {
  const bound = (
    lower: number | null,
    upper: number | null,
    over: Record<string, any> = {},
  ) => ({
    positionId: 'p1',
    status: 'unresolved' as const,
    reason: 'indeterminate_between_bounds',
    maeLowerBoundUsd: lower,
    maeUpperBoundUsd: upper,
    denyLineUsd: 1_000,
    barsUsed: 6,
    ...over,
  })

  it('does not let a sparse 1-second result erase a finite 1-minute upper bound', () => {

    const coarse = bound(700, 750)
    const fine = bound(750, null, {
      reason: 'leg_without_covering_bar',
      barsUsed: 240,
    })

    const merged = mergeIndependentMaeResolutionResults(coarse, fine)

    expect(merged.maeLowerBoundUsd).toBe(750)
    expect(merged.maeUpperBoundUsd).toBe(750)
    expect(merged.status).toBe('unresolved')
    expect(merged.reason).toBe('indeterminate_between_bounds')
  })

  it('takes max lower and min finite upper, then re-runs the clean ladder', () => {
    const coarse = bound(400, 1_100)
    const fine = bound(500, 700, { barsUsed: 300 })

    const merged = mergeIndependentMaeResolutionResults(coarse, fine)

    expect(merged.maeLowerBoundUsd).toBe(500)
    expect(merged.maeUpperBoundUsd).toBe(700)
    expect(merged.status).toBe('clean_proven')
    expect(merged.reason).toBeNull()
  })

  it('takes the strongest lower bound and preserves a proven breach', () => {
    const coarse = bound(800, 1_600)
    const fine = bound(1_400, 1_500, {
      status: 'breach_proven',
      reason: null,
    })

    const merged = mergeIndependentMaeResolutionResults(coarse, fine)

    expect(merged.maeLowerBoundUsd).toBe(1_400)
    expect(merged.maeUpperBoundUsd).toBe(1_500)
    expect(merged.status).toBe('breach_proven')
    expect(merged.reason).toBeNull()
  })

  it('fails closed when independently reported bounds do not overlap', () => {
    const merged = mergeIndependentMaeResolutionResults(
      bound(900, 1_000),
      bound(1_100, 1_200),
    )

    expect(merged.maeLowerBoundUsd).toBe(1_100)
    expect(merged.maeUpperBoundUsd).toBe(1_000)
    expect(merged.status).toBe('unresolved')
    expect(merged.reason).toBe('resolution_bounds_conflict')
  })
})

describe('barsBudgetForRequest — the shared per-request pool', () => {

  const headroom = () => PIPELINE_ABORT_MS - LLM_RESERVE_MS - POST_RECONSTRUCTION_RESERVE_MS

  it('never exceeds the ceiling, and is bounded by the reserves on a fresh request', () => {
    const b = barsBudgetForRequest(Date.now())
    const expected = Math.min(DEFAULT_MAE_BARS_BUDGET_MS, headroom())
    expect(b.remainingMs()).toBeLessThanOrEqual(expected)
    expect(b.remainingMs()).toBeGreaterThan(expected - 2_000)
  })

  it('SHRINKS as the request burns time, so bars can never crowd out the LLM', () => {
    const b = barsBudgetForRequest(Date.now() - 10_000)
    const expected = Math.min(DEFAULT_MAE_BARS_BUDGET_MS, headroom() - 10_000)
    expect(b.remainingMs()).toBeLessThanOrEqual(expected)
    expect(b.remainingMs()).toBeGreaterThan(expected - 2_000)
  })

  it('the post-reconstruction reserve is REAL, not an algebraic no-op', () => {

    const poolWithout = Math.max(0, Math.min(
      DEFAULT_MAE_BARS_BUDGET_MS, PIPELINE_ABORT_MS - LLM_RESERVE_MS))
    const poolWith = Math.max(0, Math.min(
      DEFAULT_MAE_BARS_BUDGET_MS,
      PIPELINE_ABORT_MS - LLM_RESERVE_MS - POST_RECONSTRUCTION_RESERVE_MS))

    expect(poolWith).toBeLessThan(poolWithout)
    const actual = barsBudgetForRequest(Date.now()).remainingMs()
    expect(actual).toBeLessThanOrEqual(poolWith)
    expect(actual).toBeGreaterThan(poolWith - 2_000)
  })

  it('reserves for the deterministic work between reconstruction and the LLM', () => {

    expect(POST_RECONSTRUCTION_RESERVE_MS).toBeGreaterThan(0)
    const b = barsBudgetForRequest(Date.now())
    expect(b.remainingMs()).toBeLessThanOrEqual(
      PIPELINE_ABORT_MS - LLM_RESERVE_MS - POST_RECONSTRUCTION_RESERVE_MS)
  })

  it('floors at zero once the reserve is gone (fail-closed, not negative)', () => {
    const b = barsBudgetForRequest(Date.now() - (PIPELINE_ABORT_MS - LLM_RESERVE_MS + 5_000))
    expect(b.remainingMs()).toBe(0)
    expect(b.expired()).toBe(true)
  })

  it('one pool shared by two providers cannot spend the ceiling TWICE', async () => {
    mocks.getBars.mockReset().mockResolvedValue(result(barsBetween(60_000, 29450, 29480), 'ohlcv-1m'))
    const shared = barsBudgetForRequest(Date.now() - (PIPELINE_ABORT_MS - LLM_RESERVE_MS + 1_000))

    const a = await runMaeReconstruction({ positions: [position('a')], denyLineUsd: 300, budget: shared })

    const b = await runMaeReconstruction({ positions: [position('b')], denyLineUsd: 300, budget: shared })
    expect(a.positions[0].reason).toBe('budget_exhausted')
    expect(b.positions[0].reason).toBe('budget_exhausted')
  })
})

describe('deterministic MAE priority over the optional explanation', () => {
  it('still gives a cold 85-second request the full MAE ceiling', () => {
    const b = deterministicMaeBarsBudgetForRequest(Date.now() - 85_000)
    expect(b.remainingMs()).toBeGreaterThan(DEFAULT_MAE_BARS_BUDGET_MS - 2_000)
    expect(b.remainingMs()).toBeLessThanOrEqual(DEFAULT_MAE_BARS_BUDGET_MS)
  })

  it('still floors at zero close to the pipeline abort', () => {
    const elapsed = PIPELINE_ABORT_MS - POST_RECONSTRUCTION_RESERVE_MS + 1_000
    expect(deterministicMaeBarsBudgetForRequest(Date.now() - elapsed).expired()).toBe(true)
  })

  it('skips the optional LLM unless its full reserve and finalization time remain', () => {
    expect(optionalLlmCanRunForRequest(Date.now())).toBe(true)
    const cutoff = PIPELINE_ABORT_MS - LLM_RESERVE_MS - FINALIZATION_RESERVE_MS
    expect(optionalLlmCanRunForRequest(Date.now() - cutoff - 1_000)).toBe(false)
  })
})

describe('the fine-pass reserve is behaviourally enforced', () => {
  beforeEach(() => { mocks.getBars.mockReset() })

  it('NO minute fetch is ever handed the parent budget — not even the fallback', async () => {

    const T2 = Date.parse('2026-07-14T14:00:00.000Z')
    const isoAt = (ms: number) => new Date(ms).toISOString()
    const parent = new BarsBudget(2_500)

    let minuteGotParent = 0
    let secondGotParent = 0
    mocks.getBars.mockImplementation(async (req: any, budget: any) => {
      if (req.schema === 'ohlcv-1m') {
        if (budget === parent) minuteGotParent++

        await new Promise(r => setTimeout(r, 300))
        return result([
          { timeIso: isoAt(T2), open: 29455, high: 29480, low: 29420, close: 29475 },
          ...Array.from({ length: 4 }, (_, i) => ({
            timeIso: isoAt(T2 + (i + 1) * 60_000), open: 29455, high: 29480, low: 29450, close: 29475,
          })),
        ], 'ohlcv-1m')
      }
      if (budget === parent) secondGotParent++
      return result(barsBetween(1_000, 29450, 29480), 'ohlcv-1s')
    })

    const many = Array.from({ length: 40 }, (_, i) => ({
      ...position(`p${i}`),
      symbol: `MNQ${i}U6`,
      entries: [{ timeIso: isoAt(T2 + 30_000), price: 29455, quantity: 5 }],
      exits: [{ timeIso: isoAt(T2 + 270_000), price: 29475, quantity: 5 }],
    }))
    await runMaeReconstruction({ positions: many as any, denyLineUsd: 300, budget: parent })

    expect(minuteGotParent).toBe(0)

    expect(secondGotParent).toBeGreaterThan(0)
  })
})

describe('mergeReconstructedMaeEvidence — reconstruction may only tighten', () => {
  const breach = (id: string) => ({ positionId: id, maePctDd: 61 })

  it('ESCALATES to terminate when merged breaches reach the 3rd rung', () => {

    const prior = {
      severity: 'deny', maxMaePctDd: 61,
      over50: [breach('observed-1')],
      observed_execution_evidence: { source: 'realized_excursion' },
    }
    const rebuilt = { severity: 'deny', maxMaePctDd: 55, over50: [breach('r-1'), breach('r-2')] }
    const out = mergeReconstructedMaeEvidence(prior, rebuilt)

    expect(out.over50).toHaveLength(3)
    expect(out.severity).toBe('terminate')
    expect(out.maxMaePctDd).toBe(61)
    expect(out.observed_execution_evidence).toEqual(prior.observed_execution_evidence)
  })

  it('PRESERVES a proven deny that reconstruction alone would have erased (the P0)', () => {
    const prior = {
      severity: 'deny', maxMaePctDd: 72,
      over50: [breach('observed-1')],
      observed_execution_evidence: { source: 'realized_excursion' },
    }

    const rebuilt = { severity: 'none', maxMaePctDd: 12, over50: [] }
    const out = mergeReconstructedMaeEvidence(prior, rebuilt)

    expect(out.severity).toBe('deny')
    expect(out.over50).toHaveLength(1)
    expect(out.maxMaePctDd).toBe(72)
  })

  it('de-dupes by POSITION IDENTITY, not by object shape', () => {

    const prior = {
      severity: 'deny', maxMaePctDd: 61,
      over50: [{ positionId: 'same', realizedExcursionUsd: 900 }, breach('other')],
      observed_execution_evidence: { source: 'realized_excursion' },
    }
    const rebuilt = {
      severity: 'deny', maxMaePctDd: 61,
      over50: [{ positionId: 'same', maeLowerBoundUsd: 950 }],
    }
    const out = mergeReconstructedMaeEvidence(prior, rebuilt)
    expect(out.over50).toHaveLength(2)
    expect(out.severity).toBe('deny')
  })

  it('never SOFTENS: a prior terminate survives a clean rebuild', () => {
    const prior = { severity: 'terminate', maxMaePctDd: 90, over50: [1, 2, 3] }
    const out = mergeReconstructedMaeEvidence(prior, { severity: 'none', over50: [] })
    expect(out.severity).toBe('terminate')
  })

  it('does not mutate the rebuilt input', () => {
    const rebuilt = { severity: 'none', maxMaePctDd: 5, over50: [] as any[] }
    mergeReconstructedMaeEvidence(
      { severity: 'deny', over50: [breach('x')], observed_execution_evidence: {} }, rebuilt)
    expect(rebuilt.severity).toBe('none')
    expect(rebuilt.over50).toHaveLength(0)
  })
})

describe('tick-aware leg containment (was: a relative 0.1% tolerance)', () => {
  it('REJECTS a contract-month roll offset that 0.1% would have accepted', () => {

    const rolled = {
      ...position('p1'),
      entries: [{ timeIso: iso(T), price: 29455 + 25, quantity: 5 }],
      exits: [{ timeIso: iso(T + 300_000), price: 29475 + 25, quantity: 5 }],
    }
    const bars = barsBetween(60_000, 29450, 29480)
    const opts = { bars, barResolutionSeconds: 60, denyLineUsd: 300 }

    expect(reconstructPositionMae({ position: rolled, ...opts }).reason)
      .toBe('bars_do_not_contain_fills')

    expect(reconstructPositionMae({
      position: rolled, ...opts, legContainmentRelTolerance: 0.001,
    }).reason).not.toBe('bars_do_not_contain_fills')
  })

  it('still ACCEPTS the live-observed averaged-fill offset (0.5pt on MNQ)', () => {
    const averaged = {
      ...position('p1'),
      entries: [{ timeIso: iso(T), price: 29455.5, quantity: 5 }],
      exits: [{ timeIso: iso(T + 300_000), price: 29475.5, quantity: 5 }],
    }
    const r = reconstructPositionMae({
      position: averaged, bars: barsBetween(60_000, 29456, 29475),
      barResolutionSeconds: 60, denyLineUsd: 300,
    })
    expect(r.reason).not.toBe('bars_do_not_contain_fills')
  })
})

describe('bar-fetch failure reasons are NAMED, never collapsed (2026-07-28)', () => {
  it('a keyless run surfaces no_api_key in barsFailureReasons', async () => {

    mocks.getBars.mockResolvedValue({
      bars: [], schema: 'ohlcv-1m', resolutionSeconds: 60,
      source: 'unavailable', reason: 'no_api_key',
    })
    const out = await runMaeReconstruction({
      positions: [position('p1')],
      denyLineUsd: 500,
      budgetMs: 5_000,
    })
    expect(out.barsFailureReasons.no_api_key ?? 0).toBeGreaterThan(0)
    expect(out.positions[0].status).toBe('unresolved')
  })

  it('a vendor 401 (revoked key) is counted under its own name', async () => {
    mocks.getBars.mockResolvedValue({
      bars: [], schema: 'ohlcv-1m', resolutionSeconds: 60,
      source: 'unavailable', reason: 'vendor_http_401',
    })
    const out = await runMaeReconstruction({
      positions: [position('p1')],
      denyLineUsd: 500,
      budgetMs: 5_000,
    })
    expect(out.barsFailureReasons.vendor_http_401 ?? 0).toBeGreaterThan(0)
  })

  it('a clean run reports an empty failure map', async () => {
    mocks.getBars.mockResolvedValue(result(barsBetween(60_000, 29450, 29480), 'ohlcv-1m'))
    const out = await runMaeReconstruction({
      positions: [position('p1')],
      denyLineUsd: 500,
      budgetMs: 5_000,
    })
    expect(out.barsFailureReasons).toEqual({})
  })
})

describe('prefetch concurrency is budget-critical (2026-07-28)', () => {
  it('stays high enough that a cycle fits in ~one wave — lowering it starves the prefetch', async () => {

    const { readFileSync } = await import('fs')
    const src = readFileSync(
      new URL('../../src/lib/mae-reconstruction-run.ts', import.meta.url), 'utf8')
    expect(src).toMatch(/const CONCURRENCY = (?:6|8|10|12|16)\b/)
  })
})
