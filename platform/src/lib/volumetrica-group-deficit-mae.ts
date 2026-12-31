import { isExpectedBarGap, type ReconstructionBar } from './mae-reconstruction'
import type { VolTradeRow } from './mae-reconstruction-adapter'
import { VOL_MDD_HONESTY_TOLERANCE_USD } from './volumetrica-mdd-honesty'

export type VolGroupDeficitMaeStatus =
  | 'clean_proven'
  | 'breach_candidate'
  | 'indeterminate'
  | 'refused'

export interface VolGroupDeficitMaeInput {

  rows: VolTradeRow[]

  bars: (startMs: number, endMs: number) => ReconstructionBar[] | null
  pointValue: number
  tickSize: number

  barResolutionSeconds?: number
}

export interface VolGroupDeficitMaeResult {
  status: VolGroupDeficitMaeStatus
  reason: string | null

  maeLowerBoundUsd: number | null

  maeUpperBoundUsd: number | null
}

const CLUSTER_TOL_MS = 1000

const BOX_TOL_TICKS = 4

const PIN_TOL_TICKS = 0.5
const BARS_WINDOW_PAD_MS = 120_000
const PROPAGATION_ROUNDS = 6
const EPS = 1e-9

interface ParsedRow {
  idx: number
  entryMs: number
  exitMs: number
  qty: number

  avgBasisAtExit: number
  exitPrice: number
  grossPl: number
  isCloser: boolean
  maxQuantity: number | null
}

interface Span {
  startMs: number
  endMs: number
  openQty: number

  coeffs: number[]

  realizedBefore: number
  stretchId: number
}

export function reconstructVolumetricaGroupDeficitMae(
  input: VolGroupDeficitMaeInput,
): VolGroupDeficitMaeResult {
  const refuse = (reason: string): VolGroupDeficitMaeResult => ({
    status: 'refused', reason, maeLowerBoundUsd: null, maeUpperBoundUsd: null,
  })

  const M = input.pointValue
  const tick = input.tickSize
  if (!Number.isFinite(M) || M <= 0 || !Number.isFinite(tick) || tick <= 0) {
    return refuse('invalid_contract_inputs')
  }
  const raw = input.rows ?? []
  if (raw.length === 0) return refuse('empty_cluster')

  const rows: ParsedRow[] = []
  const contractIds = new Set<string>()
  for (let i = 0; i < raw.length; i++) {
    const r: any = raw[i]
    if (r == null) return refuse('invalid_row')

    if (r.grossPl == null || r.grossPl === '' || !Number.isFinite(Number(r.grossPl))) {
      return refuse('gross_pl_unavailable')
    }
    const entryMs = Number(r.entryDate)
    const exitMs = Number(r.exitDate)
    if (!Number.isFinite(entryMs) || !Number.isFinite(exitMs) || exitMs < entryMs) {
      return refuse('invalid_timestamps')
    }
    const qty = Number(r.quantity)
    if (!Number.isFinite(qty) || qty <= 0) return refuse('invalid_quantity')
    const avgBasisAtExit = Number(r.entryPrice)
    const exitPrice = Number(r.exitPrice)
    if (!Number.isFinite(avgBasisAtExit) || avgBasisAtExit <= 0
      || !Number.isFinite(exitPrice) || exitPrice <= 0) {
      return refuse('invalid_prices')
    }
    if (r.contractId != null && r.contractId !== '') contractIds.add(String(r.contractId))
    const maxQtyRaw = r.maxQuantity
    rows.push({
      idx: i, entryMs, exitMs, qty, avgBasisAtExit, exitPrice,
      grossPl: Number(r.grossPl),
      isCloser: r.isCloseTrade === true,
      maxQuantity: maxQtyRaw == null || maxQtyRaw === '' ? null
        : Number.isFinite(Number(maxQtyRaw)) ? Number(maxQtyRaw) : null,
    })
  }

  if (contractIds.size > 1) return refuse('mixed_contract_cluster')

  const closers = rows.filter(r => r.isCloser)
  if (closers.length !== 1) return refuse('ambiguous_closer_count')
  const closer = closers[0]

  if (rows.some(r => r.exitMs > closer.exitMs + CLUSTER_TOL_MS)) {
    return refuse('member_outlives_closer')
  }

  let dir = 0
  for (const r of rows) {
    const move = r.exitPrice - r.avgBasisAtExit
    if (Math.abs(move) < EPS || Math.abs(r.grossPl) < EPS) continue
    const d = (r.grossPl > 0) === (move > 0) ? 1 : -1
    if (dir === 0) dir = d
    else if (dir !== d) return refuse('direction_inconsistent')
  }
  if (dir === 0) return refuse('direction_ambiguous')

  for (const r of rows) {
    const recomputed = dir * r.qty * (r.exitPrice - r.avgBasisAtExit) * M
    const tol = Math.max(2, Math.abs(r.grossPl) * 0.005)
    if (Math.abs(recomputed - r.grossPl) > tol) return refuse('row_reconciliation_failed')
  }

  const byInstant = new Map<number, { entries: ParsedRow[]; exits: ParsedRow[] }>()
  const slot = (t: number) => {
    let e = byInstant.get(t)
    if (!e) { e = { entries: [], exits: [] }; byInstant.set(t, e) }
    return e
  }
  for (const r of rows) {
    slot(r.entryMs).entries.push(r)
    slot(r.exitMs).exits.push(r)
  }
  const times = Array.from(byInstant.keys()).sort((a, b) => a - b)

  for (const t of times) {
    const ev = byInstant.get(t)!
    if (ev.entries.length > 0 && ev.exits.length > 0) {
      const involved = new Set<number>([...ev.entries, ...ev.exits].map(r => r.idx))
      if (involved.size > 1) return refuse('same_instant_entry_and_exit_order_unprovable')
    }
  }

  const n = rows.length
  const w = new Array<number>(n).fill(0)
  let openQty = 0
  let realized = 0
  let peak = 0
  let stretchId = 0
  const spans: Span[] = []
  const pins: Array<{ stretchId: number; coeffs: number[]; value: number }> = []
  const exitMarkExcursions: number[] = []

  for (let k = 0; k < times.length; k++) {
    const t = times[k]
    const ev = byInstant.get(t)!
    if (ev.entries.length > 0) {
      for (const r of ev.entries) { w[r.idx] += r.qty; openQty += r.qty }
      stretchId++
      peak = Math.max(peak, openQty)
    }
    if (ev.exits.length > 0) {
      if (openQty <= EPS) return refuse('exit_exceeds_open_quantity')

      const coeffsNow = w.map(x => x / openQty)
      for (const r of ev.exits) {

        exitMarkExcursions.push(Math.max(0,
          -(realized + dir * (r.exitPrice - r.avgBasisAtExit) * openQty * M)))
        pins.push({ stretchId, coeffs: coeffsNow, value: r.avgBasisAtExit })
      }
      for (const r of ev.exits) {
        if (r.qty > openQty + EPS) return refuse('exit_exceeds_open_quantity')
        const remaining = openQty - r.qty
        if (remaining <= EPS) { w.fill(0); openQty = 0 }
        else {
          const f = remaining / openQty
          for (let i = 0; i < n; i++) w[i] *= f
          openQty = remaining
        }
        realized += r.grossPl
      }
    }
    const isLast = k === times.length - 1

    if (openQty <= EPS && !isLast) return refuse('multiple_lifecycles_in_cluster')
    if (!isLast && openQty > EPS) {
      spans.push({
        startMs: t, endMs: times[k + 1], openQty,
        coeffs: w.map(x => x / openQty),
        realizedBefore: realized, stretchId,
      })
    }
  }
  if (openQty > 1e-6) return refuse('lifecycle_not_flat_at_end')

  if (closer.maxQuantity == null || !Number.isFinite(closer.maxQuantity)) {
    return refuse('closer_max_quantity_missing')
  }
  if (Math.abs(closer.maxQuantity - peak) > EPS) return refuse('peak_quantity_mismatch')

  const pinTol = tick * PIN_TOL_TICKS
  const pinByStretch = new Map<number, number>()
  for (const p of pins) {
    const prev = pinByStretch.get(p.stretchId)
    if (prev == null) pinByStretch.set(p.stretchId, p.value)
    else if (Math.abs(prev - p.value) > pinTol) return refuse('pin_constraints_infeasible')
  }

  const winStartMs = Math.min(...rows.map(r => r.entryMs))
  const winEndMs = Math.max(...rows.map(r => r.exitMs))
  let rawBars: ReconstructionBar[] | null = null
  try {
    rawBars = input.bars(winStartMs - BARS_WINDOW_PAD_MS, winEndMs + BARS_WINDOW_PAD_MS)
  } catch { rawBars = null }
  const barsAvailable = Array.isArray(rawBars)
  const sortedBars = (rawBars ?? [])
    .map(b => ({ t: Date.parse(b?.timeIso as string), b }))
    .filter(x => Number.isFinite(x.t))
    .sort((a, b) => a.t - b.t)
    .filter((x, i, arr) => i === 0 || x.t !== arr[i - 1].t)

  let resMs: number | null = null
  if (Number.isFinite(input.barResolutionSeconds as number) && (input.barResolutionSeconds as number) > 0) {
    resMs = Math.max(1, Math.trunc(input.barResolutionSeconds as number)) * 1000
  } else {

    for (let i = 1; i < sortedBars.length; i++) {
      const d = sortedBars[i].t - sortedBars[i - 1].t
      if (d > 0 && (resMs == null || d < resMs)) resMs = d
    }
  }

  const barOhlcValid = (b: ReconstructionBar): boolean =>
    [b.open, b.high, b.low, b.close].every(v => typeof v === 'number' && Number.isFinite(v))
    && b.low <= b.high

  const coveringBar = (ms: number): ReconstructionBar | null => {
    if (resMs == null) return null
    const hit = sortedBars.find(x => x.t <= ms && ms < x.t + (resMs as number))
    return hit && barOhlcValid(hit.b) ? hit.b : null
  }

  const boxTol = tick * BOX_TOL_TICKS
  const lo = new Array<number>(n).fill(0)
  const hi = new Array<number>(n).fill(Number.POSITIVE_INFINITY)
  let entryUncovered = false
  if (barsAvailable && resMs != null) {
    for (const r of rows) {
      const bar = coveringBar(r.entryMs)
      if (!bar) { entryUncovered = true; continue }
      lo[r.idx] = Math.max(0, bar.low - boxTol)
      hi[r.idx] = bar.high + boxTol
    }

    for (let round = 0; round < PROPAGATION_ROUNDS; round++) {
      for (const p of pins) {
        let sumLo = 0
        let sumHi = 0
        for (let i = 0; i < n; i++) {
          const c = p.coeffs[i]
          if (c <= EPS) continue
          sumLo += c * lo[i]
          sumHi += c * hi[i]
        }
        if (p.value < sumLo - pinTol || p.value > sumHi + pinTol) {
          return refuse('pin_constraints_infeasible')
        }
        for (let i = 0; i < n; i++) {
          const c = p.coeffs[i]
          if (c <= EPS) continue
          const othersHi = sumHi - c * hi[i]
          const othersLo = sumLo - c * lo[i]
          if (Number.isFinite(othersHi)) {
            lo[i] = Math.max(lo[i], (p.value - pinTol - othersHi) / c)
          }
          if (Number.isFinite(othersLo)) {
            hi[i] = Math.min(hi[i], (p.value + pinTol - othersLo) / c)
          }
          if (lo[i] > hi[i] + 1e-6) return refuse('pin_constraints_infeasible')
        }
      }
    }
  }

  const basisInterval = (span: Span): [number, number] => {
    const pinned = pinByStretch.get(span.stretchId)
    if (pinned != null) return [pinned, pinned]
    let bLo = 0
    let bHi = 0
    for (let i = 0; i < n; i++) {
      const c = span.coeffs[i]
      if (c <= EPS) continue
      bLo += c * lo[i]
      bHi += c * hi[i]
    }
    return [bLo, bHi]
  }

  const excursionUsd = (price: number, basis: number, span: Span): number =>
    Math.max(0, -(span.realizedBefore + dir * (price - basis) * span.openQty * M))

  const lastEntryMs = Math.max(...rows.map(r => r.entryMs))
  const singleExitInstant = new Set(rows.map(r => r.exitMs)).size === 1
  const lowerAdmissible = (span: Span): boolean => {
    const openRows = rows.filter(r => r.entryMs <= span.startMs && r.exitMs > span.startMs)
    const allQtyOne = openRows.length > 0 && openRows.every(r => Math.abs(r.qty - 1) <= EPS)
    return allQtyOne || (singleExitInstant && span.startMs >= lastEntryMs)
  }

  let barLower = 0
  let barUpper = 0
  let barsUsed = 0
  let upperBlocked = false
  let sawEmptySegment = false
  if (barsAvailable && resMs != null) {
    for (const span of spans) {
      if (span.endMs <= span.startMs) continue
      const [bLo, bHi] = basisInterval(span)
      const overlapping = sortedBars.filter(x =>
        x.t + (resMs as number) > span.startMs && x.t < span.endMs)
      if (overlapping.length === 0) { sawEmptySegment = true; continue }
      const admissible = lowerAdmissible(span)
      for (const x of overlapping) {
        if (!barOhlcValid(x.b)) { upperBlocked = true; continue }
        barsUsed++
        const worst = dir > 0 ? x.b.low : x.b.high

        const bMost = dir > 0 ? bHi : bLo
        if (!Number.isFinite(bMost)) upperBlocked = true
        else barUpper = Math.max(barUpper, excursionUsd(worst, bMost, span))

        const contained = x.t >= span.startMs && x.t + (resMs as number) <= span.endMs
        if (contained && admissible) {
          const bLeast = dir > 0 ? bLo : bHi
          if (Number.isFinite(bLeast)) {
            barLower = Math.max(barLower, excursionUsd(worst, bLeast, span))
          }
        }
      }
    }
  }

  let coverageComplete = true
  if (barsAvailable && resMs != null && sortedBars.length > 0) {
    const iso = (ms: number) => new Date(ms).toISOString()
    const overlappingWin = sortedBars.filter(x =>
      x.t + (resMs as number) > winStartMs && x.t < winEndMs)
    if (overlappingWin.length === 0) coverageComplete = false
    let coveredUntil = winStartMs
    for (const x of overlappingWin) {
      if (x.t > coveredUntil && !isExpectedBarGap(iso(coveredUntil), iso(x.t))) {
        coverageComplete = false
      }
      coveredUntil = Math.max(coveredUntil, x.t + (resMs as number))
    }
    if (coveredUntil < winEndMs && !isExpectedBarGap(iso(coveredUntil), iso(winEndMs))) {
      coverageComplete = false
    }
  }

  const sumGross = rows.reduce((a, r) => a + r.grossPl, 0)

  const floorUsd = sumGross < -VOL_MDD_HONESTY_TOLERANCE_USD ? Math.abs(sumGross) : 0
  const lower = Math.max(0, barLower, floorUsd, ...exitMarkExcursions)

  let blockReason: string | null = null
  if (!barsAvailable) blockReason = 'bars_unavailable'
  else if (sortedBars.length === 0) blockReason = 'bars_incomplete'
  else if (resMs == null) blockReason = 'bar_resolution_unknown'
  else if (entryUncovered) blockReason = 'entry_without_covering_bar'
  else if (sawEmptySegment || !coverageComplete || barsUsed === 0) blockReason = 'bars_incomplete'
  else if (upperBlocked) blockReason = 'basis_unbounded'

  const lowerRounded = Number(lower.toFixed(2))
  if (blockReason == null) {

    const upper = Math.max(barUpper, floorUsd, lower, ...exitMarkExcursions)
    return {
      status: 'clean_proven',
      reason: null,
      maeLowerBoundUsd: lowerRounded,
      maeUpperBoundUsd: Number(upper.toFixed(2)),
    }
  }
  return {
    status: lowerRounded > 0 ? 'breach_candidate' : 'indeterminate',
    reason: blockReason,
    maeLowerBoundUsd: lowerRounded,
    maeUpperBoundUsd: null,
  }
}
