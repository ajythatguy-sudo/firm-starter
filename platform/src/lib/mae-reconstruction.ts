import { contractSpecFor } from './futures-contract-specs'
import { chicagoParts } from './cme-sessions'

export interface ReconstructionBar {

  timeIso: string
  open: number
  high: number
  low: number
  close: number
}

export interface PositionLeg {
  timeIso: string
  price: number
  quantity: number
}

export interface ReconstructablePosition {
  positionId: string
  symbol: string
  side: 'LONG' | 'SHORT'
  entries: PositionLeg[]
  exits: PositionLeg[]

  realizedGrossPnl: number | null

  orderAmbiguousInstantsMs?: number[]
}

export type PositionMaeStatus = 'breach_proven' | 'clean_proven' | 'unresolved'

export interface PositionMaeReconstruction {
  positionId: string
  status: PositionMaeStatus

  reason: string | null
  maeLowerBoundUsd: number | null
  maeUpperBoundUsd: number | null
  denyLineUsd: number
  barsUsed: number
}

export interface CycleMaeReconstructionSummary {
  positions: PositionMaeReconstruction[]
  breachedPositionIds: string[]
  cleanCount: number
  unresolvedCount: number

  complete: boolean
}

function reconciliationToleranceUsd(realized: number): number {
  return Math.max(2, Math.abs(realized) * 0.005)
}

const ms = (iso: string): number => Date.parse(iso)

const LEG_CONTAINMENT_TICKS = 4

const DEFAULT_LEG_CONTAINMENT_REL_TOLERANCE = 0.001

export const MAE_VERDICT_SAFETY_FACTOR = 1.35

function legsValid(legs: PositionLeg[]): boolean {
  return legs.length > 0 && legs.every(l =>
    Number.isFinite(ms(l.timeIso))
    && Number.isFinite(l.price) && l.price > 0
    && Number.isFinite(l.quantity) && l.quantity > 0)
}

export function isExpectedBarGap(gapStartIso: string, gapEndIso: string): boolean {
  const startMs = ms(gapStartIso)
  const endMs = ms(gapEndIso)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return false
  const p = chicagoParts(startMs)
  const e = chicagoParts(endMs)

  const endsByReopen = (parts: { hour: number; minute: number }) =>
    parts.hour < 17
    || (parts.hour === 17 && parts.minute === 0 && endMs % 60_000 === 0)
  const gapMs = endMs - startMs

  if (p.weekday === 'Sat') return false

  if (p.weekday === 'Fri' && p.hour >= 16) {
    if (gapMs > 50 * 3_600_000) return false
    return e.weekday === 'Fri' || e.weekday === 'Sat'
      || (e.weekday === 'Sun' && endsByReopen(e))
  }

  if (p.hour === 16) {
    if (gapMs > 65 * 60_000) return false
    return e.weekday === p.weekday && endsByReopen(e)
  }
  return false
}

interface Segment {
  startMs: number
  endMs: number
  openQty: number
  avgBasis: number
}

export function reconstructPositionMae(input: {
  position: ReconstructablePosition
  bars: ReconstructionBar[]
  barResolutionSeconds: number
  denyLineUsd: number
  isExpectedGap?: (gapStartIso: string, gapEndIso: string) => boolean

  legContainmentRelTolerance?: number

  tieBreakExitFirstAtMs?: ReadonlySet<number>
}): PositionMaeReconstruction {
  const { position, bars, denyLineUsd } = input
  const expectedGap = input.isExpectedGap ?? isExpectedBarGap
  const legContainmentRelTolerance = Number.isFinite(input.legContainmentRelTolerance as number)
    ? Math.max(0, input.legContainmentRelTolerance as number)
    : DEFAULT_LEG_CONTAINMENT_REL_TOLERANCE
  const base: PositionMaeReconstruction = {
    positionId: position.positionId,
    status: 'unresolved',
    reason: null,
    maeLowerBoundUsd: null,
    maeUpperBoundUsd: null,
    denyLineUsd,
    barsUsed: 0,
  }
  const fail = (reason: string): PositionMaeReconstruction => ({ ...base, reason })

  const spec = contractSpecFor(position.symbol)
  if (!spec) return fail('unmapped_symbol')
  if (!legsValid(position.entries) || !legsValid(position.exits)) return fail('invalid_leg_values')

  const tickTolerance = input.legContainmentRelTolerance == null
    && Number.isFinite(spec.tickSize) && spec.tickSize > 0
    ? spec.tickSize * LEG_CONTAINMENT_TICKS
    : null

  const entryQty = position.entries.reduce((s, l) => s + l.quantity, 0)
  const exitQty = position.exits.reduce((s, l) => s + l.quantity, 0)
  if (Math.abs(entryQty - exitQty) > 1e-9) return fail('incomplete_legs')

  if (position.realizedGrossPnl == null || !Number.isFinite(position.realizedGrossPnl)) {
    return fail('realized_pnl_unavailable')
  }
  const dir = position.side === 'LONG' ? 1 : -1
  const entryNotional = position.entries.reduce((s, l) => s + l.price * l.quantity, 0)
  const exitNotional = position.exits.reduce((s, l) => s + l.price * l.quantity, 0)
  const recomputedRealized = dir * (exitNotional - entryNotional) * spec.pointValueUsd
  if (Math.abs(recomputedRealized - position.realizedGrossPnl)
      > reconciliationToleranceUsd(position.realizedGrossPnl)) {
    return fail('unit_mismatch')
  }

  const events = [
    ...position.entries.map(l => ({ t: ms(l.timeIso), price: l.price, qty: l.quantity })),
    ...position.exits.map(l => ({ t: ms(l.timeIso), price: l.price, qty: -l.quantity })),
  ].sort((a, b) => a.t - b.t
    || (input.tieBreakExitFirstAtMs?.has(a.t)
      ? a.qty - b.qty
      : b.qty - a.qty))

  const segments: Segment[] = []

  const exactMarks: Array<{ t: number; price: number }> = []
  let openQty = 0
  let openCost = 0
  for (let i = 0; i < events.length; i++) {
    const ev = events[i]
    exactMarks.push({ t: ev.t, price: ev.price })
    if (ev.qty > 0) {
      openQty += ev.qty
      openCost += ev.price * ev.qty
    } else {
      const closing = -ev.qty
      if (closing - openQty > 1e-9) return fail('incomplete_legs')
      const avg = openQty > 0 ? openCost / openQty : 0
      openQty -= closing
      openCost -= avg * closing
    }
    const next = events[i + 1]
    if (openQty > 1e-9) {
      segments.push({
        startMs: ev.t,

        endMs: next?.t === ev.t ? ev.t + 1 : next ? next.t : ev.t,
        openQty,
        avgBasis: openQty > 0 ? openCost / openQty : 0,
      })
    }
  }
  if (openQty > 1e-9) return fail('incomplete_legs')

  const M = spec.pointValueUsd
  const adverseUsd = (price: number, seg: Segment): number =>
    Math.max(0, -(dir * (price - seg.avgBasis)) * seg.openQty * M)

  const resMs = Math.max(1, Math.trunc(input.barResolutionSeconds)) * 1000

  const sortedBars = bars
    .filter(b => Number.isFinite(ms(b.timeIso)))
    .sort((a, b) => ms(a.timeIso) - ms(b.timeIso))
    .filter((b, i, arr) => i === 0 || ms(b.timeIso) !== ms(arr[i - 1].timeIso))

  let legWithoutCoveringBar = false
  let maxLegContainmentMismatch = 0
  if (sortedBars.length > 0) {
    const entryInstants = new Set(position.entries.map(l => ms(l.timeIso)))
    for (const leg of [...position.entries, ...position.exits]) {
      const t = ms(leg.timeIso)

      const isEntryLeg = entryInstants.has(t)
      const bar = sortedBars.find(b => {
        const s = ms(b.timeIso)
        return s <= t && t < s + resMs
      })
      if (!bar) {

        const abuts = !isEntryLeg && sortedBars.some(b => ms(b.timeIso) + resMs === t)
        if (!abuts) legWithoutCoveringBar = true
        continue
      }
      if (!Number.isFinite(bar.low) || !Number.isFinite(bar.high)) {
        legWithoutCoveringBar = true
        continue
      }

      const tol = tickTolerance ?? Math.abs(leg.price) * legContainmentRelTolerance

      if (leg.price < bar.low - tol || leg.price > bar.high + tol) {
        return fail('bars_do_not_contain_fills')
      }

      const mismatch = Math.max(0, bar.low - leg.price, leg.price - bar.high)
      if (mismatch > maxLegContainmentMismatch) maxLegContainmentMismatch = mismatch
    }
  }

  let lowerBound = 0
  let upperBound = 0
  let barsUsed = 0
  let coverageComplete = true

  let sawEmptySegment = false

  for (const seg of segments) {
    if (seg.endMs <= seg.startMs) continue
    const overlapping = sortedBars.filter(b => {
      const bStart = ms(b.timeIso)
      return Number.isFinite(bStart) && bStart + resMs > seg.startMs && bStart < seg.endMs
    })
    if (overlapping.length === 0) {
      sawEmptySegment = true
      coverageComplete = false
    }
    let coveredUntil = seg.startMs
    for (const b of overlapping) {
      const bStart = ms(b.timeIso)
      const bEnd = bStart + resMs
      if (![b.open, b.high, b.low, b.close].every(Number.isFinite)) {
        coverageComplete = false
        continue
      }
      barsUsed++
      const worstPrice = dir > 0 ? b.low : b.high

      const contained = bStart >= seg.startMs && bEnd <= seg.endMs
      upperBound = Math.max(upperBound, adverseUsd(worstPrice, seg))
      if (contained) lowerBound = Math.max(lowerBound, adverseUsd(worstPrice, seg))

      if (bStart > coveredUntil
          && !expectedGap(new Date(coveredUntil).toISOString(), new Date(bStart).toISOString())) {
        coverageComplete = false
      }
      coveredUntil = Math.max(coveredUntil, bEnd)
    }

    if (coveredUntil < seg.endMs
        && !expectedGap(new Date(coveredUntil).toISOString(), new Date(seg.endMs).toISOString())) {
      coverageComplete = false
    }
  }

  for (const mark of exactMarks) {
    const seg = segments.find(s => mark.t >= s.startMs && mark.t <= s.endMs)
    if (seg) {
      const a = adverseUsd(mark.price, seg)
      lowerBound = Math.max(lowerBound, a)
      upperBound = Math.max(upperBound, a)
    }
  }

  const maxOpenQty = segments.reduce((m, seg) => Math.max(m, seg.openQty), 0)
  const containmentUncertaintyUsd = maxLegContainmentMismatch > 0
    ? maxLegContainmentMismatch * maxOpenQty * spec.pointValueUsd
    : 0

  const result: PositionMaeReconstruction = {
    ...base,
    maeLowerBoundUsd: Number(Math.max(0, lowerBound - containmentUncertaintyUsd).toFixed(2)),

    maeUpperBoundUsd: coverageComplete && !legWithoutCoveringBar
      ? Number((upperBound + containmentUncertaintyUsd).toFixed(2))
      : null,
    barsUsed,
  }

  if (result.maeLowerBoundUsd! >= denyLineUsd * MAE_VERDICT_SAFETY_FACTOR) {
    return { ...result, status: 'breach_proven', reason: null }
  }

  if (sawEmptySegment || barsUsed === 0) {
    return { ...result, maeUpperBoundUsd: null, reason: 'bars_incomplete' }
  }
  if (legWithoutCoveringBar) {
    return { ...result, maeUpperBoundUsd: null, reason: 'leg_without_covering_bar' }
  }
  if (!coverageComplete) {
    return { ...result, reason: 'bars_incomplete' }
  }

  const upper = result.maeUpperBoundUsd!
  if (upper * MAE_VERDICT_SAFETY_FACTOR < denyLineUsd) {
    return { ...result, status: 'clean_proven', reason: null }
  }
  return { ...result, reason: 'indeterminate_between_bounds' }
}

export function summarizeCycleMaeReconstruction(
  positions: PositionMaeReconstruction[],
): CycleMaeReconstructionSummary {
  const breachedPositionIds = positions.filter(p => p.status === 'breach_proven').map(p => p.positionId)
  const cleanCount = positions.filter(p => p.status === 'clean_proven').length
  const unresolvedCount = positions.filter(p => p.status === 'unresolved').length
  return {
    positions,
    breachedPositionIds,
    cleanCount,
    unresolvedCount,
    complete: unresolvedCount === 0,
  }
}

export function reconstructPositionMaeConsideringOrder(input: {
  position: ReconstructablePosition
  bars: ReconstructionBar[]
  barResolutionSeconds: number
  denyLineUsd: number
  isExpectedGap?: (gapStartIso: string, gapEndIso: string) => boolean
  legContainmentRelTolerance?: number
}): PositionMaeReconstruction {
  const position = input.position
  const amb = Array.from(new Set(position.orderAmbiguousInstantsMs ?? []))
    .filter(Number.isFinite)
  if (amb.length === 0) return reconstructPositionMae(input)
  const refuseOrder = (reason: string): PositionMaeReconstruction => ({
    positionId: input.position.positionId,
    status: 'unresolved',
    reason,
    maeLowerBoundUsd: null,
    maeUpperBoundUsd: null,
    denyLineUsd: input.denyLineUsd,
    barsUsed: 0,
  })
  if (amb.length > 3) {

    return refuseOrder('same_instant_entry_and_exit_order_unprovable')
  }

  for (const t of amb) {
    const legsAtInstant = position.entries.filter(l => ms(l.timeIso) === t).length
      + position.exits.filter(l => ms(l.timeIso) === t).length
    if (legsAtInstant > 2) {
      return refuseOrder('same_instant_multi_leg_order_unprovable')
    }
  }

  const variants: PositionMaeReconstruction[] = []
  const n = amb.length
  for (let mask = 0; mask < (1 << n); mask++) {
    const exitFirst = new Set<number>()
    for (let i = 0; i < n; i++) if (mask & (1 << i)) exitFirst.add(amb[i])
    variants.push(reconstructPositionMae({ ...input, tieBreakExitFirstAtMs: exitFirst }))
  }

  const possible = variants.filter(v =>
    !(v.status === 'unresolved' && v.reason === 'incomplete_legs'))
  if (possible.length === 0) return variants[0]

  const lowers = possible.map(v => v.maeLowerBoundUsd)
  const uppers = possible.map(v => v.maeUpperBoundUsd)
  const combinedLower = lowers.every(l => l != null)
    ? Number(Math.min(...(lowers as number[])).toFixed(2))
    : null
  const combinedUpper = uppers.every(u => u != null)
    ? Number(Math.max(...(uppers as number[])).toFixed(2))
    : null
  const barsUsed = Math.max(...possible.map(v => v.barsUsed))
  const base: PositionMaeReconstruction = {
    positionId: input.position.positionId,
    status: 'unresolved',
    reason: null,
    maeLowerBoundUsd: combinedLower,
    maeUpperBoundUsd: combinedUpper,
    denyLineUsd: input.denyLineUsd,
    barsUsed,
  }

  if (combinedLower != null
    && combinedLower >= input.denyLineUsd * MAE_VERDICT_SAFETY_FACTOR) {
    return { ...base, status: 'breach_proven', reason: null }
  }
  if (combinedUpper == null) {
    const dataReason = possible.find(v => v.status === 'unresolved' && v.reason)?.reason
    return { ...base, reason: dataReason ?? 'bars_incomplete' }
  }
  if (combinedUpper * MAE_VERDICT_SAFETY_FACTOR < input.denyLineUsd) {
    return { ...base, status: 'clean_proven', reason: null }
  }
  return { ...base, reason: 'indeterminate_between_bounds' }
}
