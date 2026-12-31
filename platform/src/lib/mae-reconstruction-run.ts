import {
  MAE_VERDICT_SAFETY_FACTOR,
  reconstructPositionMae,
  reconstructPositionMaeConsideringOrder,
  summarizeCycleMaeReconstruction,
  type CycleMaeReconstructionSummary,
  type PositionMaeReconstruction,
  type ReconstructablePosition,
} from './mae-reconstruction'
import { BarsBudget, getBars, SCHEMA_SECONDS, type BarSchema } from './mae-bars-adapter'
import { positionWindow } from './mae-reconstruction-adapter'

export const DEFAULT_MAE_BARS_BUDGET_MS = 120_000

export const PIPELINE_ABORT_MS = 250_000

export const LLM_RESERVE_MS = 200_000

const FINE_PASS_BUDGET_RESERVE = 0.4

const MAX_FINE_WINDOW_MS = 2 * 60 * 60 * 1000

export const POST_RECONSTRUCTION_RESERVE_MS = 20_000

export const FINALIZATION_RESERVE_MS = 10_000

export function barsBudgetForRequest(requestStartedAtMs: number): BarsBudget {
  const elapsed = Math.max(0, Date.now() - requestStartedAtMs)
  const untilAbort = PIPELINE_ABORT_MS - elapsed - LLM_RESERVE_MS - POST_RECONSTRUCTION_RESERVE_MS
  return new BarsBudget(Math.max(0, Math.min(DEFAULT_MAE_BARS_BUDGET_MS, untilAbort)))
}

export function deterministicMaeBarsBudgetForRequest(
  requestStartedAtMs: number,
): BarsBudget {
  const elapsed = Math.max(0, Date.now() - requestStartedAtMs)
  const untilAbort = PIPELINE_ABORT_MS - elapsed - POST_RECONSTRUCTION_RESERVE_MS
  return new BarsBudget(Math.max(
    0,
    Math.min(DEFAULT_MAE_BARS_BUDGET_MS, untilAbort),
  ))
}

export function optionalLlmCanRunForRequest(requestStartedAtMs: number): boolean {
  const elapsed = Math.max(0, Date.now() - requestStartedAtMs)
  return elapsed + LLM_RESERVE_MS + FINALIZATION_RESERVE_MS < PIPELINE_ABORT_MS
}

const WINDOW_PAD_SECONDS = 120

export interface MaeReconstructionRunResult extends CycleMaeReconstructionSummary {

  elapsedMs: number

  resolvedOnMinutePass: number

  budgetExhausted: boolean

  barsSource: Record<string, number>

  barsFailureReasons: Record<string, number>

  finePassAttemptedPositionIds: string[]

  resolvedOnQuotePass: number

  quoteRecordCount: number

  quoteFailureReasons: Record<string, number>
}

export function maeReconstructionOperable(): { operable: boolean; reason?: string } {
  const k = process.env.DATABENTO_API_KEY
  if (!k || !k.trim()) return { operable: false, reason: 'DATABENTO_API_KEY is not set' }
  return { operable: true }
}

export function mergeIndependentMaeResolutionResults(
  coarse: PositionMaeReconstruction,
  fine: PositionMaeReconstruction,
): PositionMaeReconstruction {
  const finiteLowers = [coarse.maeLowerBoundUsd, fine.maeLowerBoundUsd]
    .filter((value): value is number => value != null && Number.isFinite(value))
  const finiteUppers = [coarse.maeUpperBoundUsd, fine.maeUpperBoundUsd]
    .filter((value): value is number => value != null && Number.isFinite(value))
  const lower = finiteLowers.length > 0
    ? Number(Math.max(...finiteLowers).toFixed(2))
    : null
  const upper = finiteUppers.length > 0
    ? Number(Math.min(...finiteUppers).toFixed(2))
    : null
  const merged: PositionMaeReconstruction = {
    positionId: coarse.positionId,
    status: 'unresolved',
    reason: null,
    maeLowerBoundUsd: lower,
    maeUpperBoundUsd: upper,
    denyLineUsd: coarse.denyLineUsd,
    barsUsed: coarse.barsUsed + fine.barsUsed,
  }

  if (lower != null && upper != null && lower > upper) {
    return { ...merged, reason: 'resolution_bounds_conflict' }
  }
  if (lower != null
    && lower >= merged.denyLineUsd * MAE_VERDICT_SAFETY_FACTOR) {
    return { ...merged, status: 'breach_proven', reason: null }
  }
  if (upper != null
    && upper * MAE_VERDICT_SAFETY_FACTOR < merged.denyLineUsd) {
    return { ...merged, status: 'clean_proven', reason: null }
  }
  if (upper != null) {
    return { ...merged, reason: 'indeterminate_between_bounds' }
  }
  return {
    ...merged,
    reason: fine.reason ?? coarse.reason ?? 'bars_incomplete',
  }
}

export async function runMaeReconstruction(opts: {
  positions: ReconstructablePosition[]
  denyLineUsd: number

  budget?: BarsBudget
  budgetMs?: number
}): Promise<MaeReconstructionRunResult> {
  const startedAt = Date.now()
  const budget = opts.budget
    ?? new BarsBudget(opts.budgetMs ?? DEFAULT_MAE_BARS_BUDGET_MS)
  const barsSource: Record<string, number> = {}
  const barsFailureReasons: Record<string, number> = {}
  const finePassAttemptedPositionIds = new Set<string>()
  const results = []
  let resolvedOnMinutePass = 0

  const dayKey = (p: ReconstructablePosition) => {
    const win = positionWindow(p, WINDOW_PAD_SECONDS)
    return `${p.symbol}|${win.startIso.slice(0, 10)}`
  }
  const batches = new Map<string, ReconstructablePosition[]>()
  for (const p of opts.positions) {
    const k = dayKey(p)
    const list = batches.get(k)
    if (list) list.push(p); else batches.set(k, [p])
  }

  const fetchWindow = async (
    rawSymbol: string, loMs: number, hiMs: number, schema: BarSchema,

    budgetOverride?: BarsBudget,
  ) => {
    const got = await getBars({
      rawSymbol,
      startIso: new Date(loMs).toISOString(),
      endIso: new Date(hiMs).toISOString(),
      schema,
    }, budgetOverride ?? budget)
    barsSource[got.source] = (barsSource[got.source] ?? 0) + 1
    if (got.reason) {
      barsFailureReasons[got.reason] = (barsFailureReasons[got.reason] ?? 0) + 1

      if (/^vendor_http_|^no_api_key|^vendor_error|^vendor_partial_response/.test(got.reason)
        && barsFailureReasons[got.reason] === 1) {
        console.error("[mae-run] ⚠️ BARS VENDOR FAILURE ' [lib/mae-reconstruction-run.ts:166]")
      }
    }
    return got
  }

  const fetchBatch = async (
    group: ReconstructablePosition[],
    schema: BarSchema,

    budgetOverride?: BarsBudget,
  ) => {
    let lo = Number.POSITIVE_INFINITY
    let hi = Number.NEGATIVE_INFINITY
    for (const p of group) {
      const w = positionWindow(p, WINDOW_PAD_SECONDS)
      lo = Math.min(lo, Date.parse(w.startIso))
      hi = Math.max(hi, Date.parse(w.endIso))
    }
    return fetchWindow(group[0].symbol, lo, hi, schema, budgetOverride)
  }

  const unattempted = (p: ReconstructablePosition) => ({
    positionId: p.positionId,
    status: 'unresolved' as const,
    reason: 'budget_exhausted',
    maeLowerBoundUsd: null,
    maeUpperBoundUsd: null,
    denyLineUsd: opts.denyLineUsd,
    barsUsed: 0,
  })

  const CONCURRENCY = 12
  const groups = Array.from(batches.values())
  const prefetched = new Map<number, Awaited<ReturnType<typeof fetchBatch>>>()

  const escalationReserveMs = budget.remainingMs() * FINE_PASS_BUDGET_RESERVE
  const prefetchBudget = new BarsBudget(Math.max(0, budget.remainingMs() - escalationReserveMs))
  for (let i = 0; i < groups.length; i += CONCURRENCY) {
    if (budget.expired() || prefetchBudget.expired()) {
      if (prefetchBudget.expired() && !budget.expired()) {
        console.warn(`[mae-run] minute prefetch stopped at group ${i}/${groups.length} — reserve held back for the 1s pass`)
      }
      break
    }
    const slice = groups.slice(i, i + CONCURRENCY)
    const got = await Promise.all(slice.map(g => fetchBatch(g, 'ohlcv-1m', prefetchBudget).catch(() => null)))
    got.forEach((g, j) => { if (g) prefetched.set(i + j, g) })
  }

  for (let gi = 0; gi < groups.length; gi++) {
    const group = groups[gi]
    const pre = prefetched.get(gi)
    if (!pre && budget.expired()) { for (const p of group) results.push(unattempted(p)); continue }

    const minuteBars = pre ?? await fetchBatch(group, 'ohlcv-1m', prefetchBudget).catch(() => null)
    if (!minuteBars) { for (const p of group) results.push(unattempted(p)); continue }
    const straddlers: ReconstructablePosition[] = []
    const minuteResults = new Map<string, ReturnType<typeof reconstructPositionMae>>()
    for (const p of group) {
      const r = reconstructPositionMaeConsideringOrder({
        position: p, bars: minuteBars.bars,
        barResolutionSeconds: SCHEMA_SECONDS['ohlcv-1m'],
        denyLineUsd: opts.denyLineUsd,
      })
      minuteResults.set(p.positionId, r)
      if (r.status === 'clean_proven' || r.status === 'breach_proven') resolvedOnMinutePass++
      else if (r.reason !== 'same_instant_multi_leg_order_unprovable'
          && r.reason !== 'same_instant_entry_and_exit_order_unprovable') {

        straddlers.push(p)
      }
    }

    if (straddlers.length > 0 && !budget.expired()) {
      const hourly = new Map<string, ReconstructablePosition[]>()
      for (const p of straddlers) {
        const w = positionWindow(p, WINDOW_PAD_SECONDS)

        if (Date.parse(w.endIso) - Date.parse(w.startIso) > MAX_FINE_WINDOW_MS) continue
        const k = w.startIso.slice(0, 13)
        const list = hourly.get(k)
        if (list) list.push(p); else hourly.set(k, [p])
      }

      const buckets = Array.from(hourly.values()).filter(group => {
        let lo = Number.POSITIVE_INFINITY, hi = Number.NEGATIVE_INFINITY
        for (const p of group) {
          const w = positionWindow(p, WINDOW_PAD_SECONDS)
          lo = Math.min(lo, Date.parse(w.startIso))
          hi = Math.max(hi, Date.parse(w.endIso))
        }
        return hi - lo <= MAX_FINE_WINDOW_MS
      })
      const fineBars = new Map<number, Awaited<ReturnType<typeof fetchBatch>>>()
      for (let i = 0; i < buckets.length; i += CONCURRENCY) {
        if (budget.expired()) break
        const slice = buckets.slice(i, i + CONCURRENCY)
        const got = await Promise.all(slice.map(b => fetchBatch(b, 'ohlcv-1s').catch(() => null)))
        got.forEach((g, j) => { if (g) fineBars.set(i + j, g) })
      }
      for (let bi = 0; bi < buckets.length; bi++) {
        const bucket = buckets[bi]
        const secondBars = fineBars.get(bi)
        if (!secondBars) continue
        for (const p of bucket) {
          finePassAttemptedPositionIds.add(p.positionId)
          const fine = reconstructPositionMaeConsideringOrder({
            position: p, bars: secondBars.bars,
            barResolutionSeconds: SCHEMA_SECONDS['ohlcv-1s'],
            denyLineUsd: opts.denyLineUsd,
          })
          const coarse = minuteResults.get(p.positionId)

          minuteResults.set(
            p.positionId,
            coarse ? mergeIndependentMaeResolutionResults(coarse, fine) : fine,
          )
        }
      }
    }
    for (const p of group) results.push(minuteResults.get(p.positionId) ?? unattempted(p))
  }

  let resolvedOnQuotePass = 0
  let quoteRecordCount = 0
  const quoteFailureReasons: Record<string, number> = {}
  const positionById = new Map(opts.positions.map(position => [position.positionId, position] as const))
  const recoverableReasons = new Set([
    'bars_incomplete',
    'leg_without_covering_bar',
    'indeterminate_between_bounds',
    'same_instant_multi_leg_order_unprovable',
    'same_instant_entry_and_exit_order_unprovable',
  ])
  const quoteIndexes = results
    .map((result, index) => ({ result, index }))
    .filter(({ result }) => result.status === 'unresolved' && recoverableReasons.has(String(result.reason)))
  if (quoteIndexes.length > 0 && !budget.expired()) {
    const { reconstructPositionMaeFromQuotes } = await import('./mae-quote-reconstruction')
    let cursor = 0
    const workers = Array.from({ length: Math.min(12, quoteIndexes.length) }, async () => {
      while (cursor < quoteIndexes.length && !budget.expired()) {
        const item = quoteIndexes[cursor++]
        const position = positionById.get(item.result.positionId)
        if (!position) continue
        const quote = await reconstructPositionMaeFromQuotes({
          position,
          denyLineUsd: opts.denyLineUsd,
          budget,
        })
        quoteRecordCount += quote.quoteRecordCount
        if (quote.status === 'clean_proven') {
          results[item.index] = quote
          resolvedOnQuotePass++
        } else {
          const reason = quote.reason ?? 'quote_unresolved'
          quoteFailureReasons[reason] = (quoteFailureReasons[reason] ?? 0) + 1
        }
      }
    })
    await Promise.all(workers)
  }

  return {
    ...summarizeCycleMaeReconstruction(results),
    elapsedMs: Date.now() - startedAt,
    resolvedOnMinutePass,
    budgetExhausted: budget.expired(),
    barsSource,
    barsFailureReasons,
    finePassAttemptedPositionIds: Array.from(finePassAttemptedPositionIds).sort(),
    resolvedOnQuotePass,
    quoteRecordCount,
    quoteFailureReasons,
  }
}

export async function barsVendorHealthy(probeBudgetMs = 20_000): Promise<boolean> {
  try {
    const { getBars, BarsBudget } = await import('./mae-bars-adapter')

    const end = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000)
    end.setUTCHours(15, 30, 0, 0)
    const start = new Date(end.getTime() - 10 * 60_000)
    const r = await getBars({
      rawSymbol: 'MESU6',
      startIso: start.toISOString(),
      endIso: end.toISOString(),
      schema: 'ohlcv-1m',
    }, new BarsBudget(probeBudgetMs))

    return r.bars.length > 0
  } catch {
    return false
  }
}
