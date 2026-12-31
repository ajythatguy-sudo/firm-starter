export const WC_LEDGER_COMPLETENESS_TOLERANCE_USD = 0.01

export const WC_LEDGER_MIN_FRAMES = 3

export const WC_LEDGER_MAX_TIE_GROUP = 8

export const WC_NET_PNL_ROUNDING_EPSILON_USD = 0.005

export const WC_LEDGER_MAX_ROUNDING_ALLOWANCE_USD = 0.25

export const WC_LEDGER_PRE_ANCHOR_MAX_ALLOWANCE_USD = 0.05

export interface WcLedgerCompletenessResult {
  proven: boolean
  reason: string | null
  framesUsed: number
  movementsConsumed: number
  worstDivergenceUsd: number | null

  vendorDeclaredDeltaUsd: number

  declaredMutationsApplied: number

  tieGroupsResolved: number

  roundingDriftAbsorbedUsd: number

  preAnchorMovements: number

  anchorMode: 'explicit' | 'pristine' | 'explained' | 'derived' | null
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

export function proveWealthchartsLedgerCompleteness(input: {

  anchorBalance?: number | null

  frames: Array<{ observedAt: string; balance: number | null; providerPayloadPresent: boolean }>

  movements: Array<{ fillTime: string; movementType: string | null; netPnl: number | null }>

  dismissedQuarantineCount: number | null

  unresolvedQuarantineCount: number | null

  declaredMutations?: Array<{ observedAt: string; event: string }>

  knownStartingBalance?: number | null
}): WcLedgerCompletenessResult {
  const base: WcLedgerCompletenessResult = {
    proven: false, reason: null, framesUsed: 0,
    movementsConsumed: 0, worstDivergenceUsd: null,
    vendorDeclaredDeltaUsd: 0, declaredMutationsApplied: 0, tieGroupsResolved: 0,
    roundingDriftAbsorbedUsd: 0, preAnchorMovements: 0, anchorMode: null,
  }
  const refuse = (reason: string) => ({ ...base, reason })

  if (input.unresolvedQuarantineCount == null) return refuse('quarantine_state_unreadable')
  if (input.unresolvedQuarantineCount !== 0) return refuse('quarantine_gap_in_window')
  if (input.dismissedQuarantineCount == null) return refuse('quarantine_state_unreadable')
  if (input.dismissedQuarantineCount !== 0) return refuse('quarantine_dismissed_in_window')

  const frames = input.frames
    .filter(f => f.providerPayloadPresent === true && finite(f.balance))
    .map(f => ({ tMs: Date.parse(f.observedAt), balance: f.balance as number }))
    .filter(f => Number.isFinite(f.tMs))
    .sort((a, b) => a.tMs - b.tMs)
  if (frames.length < WC_LEDGER_MIN_FRAMES) return refuse('insufficient_provider_frames')

  const anchorBalance = finite(input.anchorBalance) ? input.anchorBalance : frames[0].balance
  const anchorMs = finite(input.anchorBalance) ? -Infinity : frames[0].tMs
  let anchorMode: WcLedgerCompletenessResult['anchorMode'] =
    finite(input.anchorBalance) ? 'explicit' : 'derived'

  const movements = [...input.movements]
    .map(m => ({ ...m, tMs: Date.parse(m.fillTime) }))
    .sort((a, b) => a.tMs - b.tMs)
  for (const m of movements) {
    if (!Number.isFinite(m.tMs)) return refuse('movement_time_unavailable')

    if (/^EXIT/i.test(String(m.movementType ?? '')) && !finite(m.netPnl)) {
      return refuse('movement_pnl_unavailable')
    }
  }

  const anchorIsPristine =
    finite(input.knownStartingBalance)
    && Math.abs(anchorBalance - input.knownStartingBalance) <= WC_LEDGER_COMPLETENESS_TOLERANCE_USD
  if (anchorMode !== 'explicit' && anchorIsPristine) anchorMode = 'pristine'

  let preAnchorMovements = 0
  if (!anchorIsPristine) {
    const pre = movements.filter(m => m.tMs <= anchorMs)
    const preSum = pre.reduce((a, m) => a + (finite(m.netPnl) ? m.netPnl : 0), 0)

    const preTol = Math.min(
      WC_LEDGER_COMPLETENESS_TOLERANCE_USD + WC_NET_PNL_ROUNDING_EPSILON_USD * pre.length,
      WC_LEDGER_PRE_ANCHOR_MAX_ALLOWANCE_USD,
    )
    const anchorExplained =
      finite(input.knownStartingBalance)
      && pre.length > 0
      && Math.abs(input.knownStartingBalance + preSum - anchorBalance) <= preTol + 1e-9
    if (anchorExplained) {

      preAnchorMovements = pre.length
      movements.splice(0, pre.length)
      anchorMode = 'explained'
    } else {
      for (const m of movements) {
        if (m.tMs < anchorMs - 1000 && finite(m.netPnl) && Math.abs(m.netPnl) > 1e-9) {
          return refuse('realized_pnl_before_anchor')
        }
      }
    }
  }

  const deltas = movements.map(m => (finite(m.netPnl) ? m.netPnl : 0))
  const prefix: number[] = [0]
  for (const d of deltas) prefix.push(prefix[prefix.length - 1] + d)

  const EPS = 1e-9
  const mutations = (input.declaredMutations ?? [])
    .map(m => ({ tMs: Date.parse(m.observedAt), event: m.event }))
    .filter(m => Number.isFinite(m.tMs))
    .sort((a, b) => a.tMs - b.tMs)

  const groupEndAt = (k: number) => {
    let e = k
    while (e < movements.length && movements[e].tMs === movements[k].tMs) e++
    return e
  }
  const rebuildPrefixFrom = (from: number) => {
    for (let i = from; i < deltas.length; i++) prefix[i + 1] = prefix[i] + deltas[i]
  }

  let j = 0
  let worst = 0
  let tieGroupsResolved = 0
  let driftAbsorbed = 0

  let offset = 0
  let prevFrameMs = anchorMs === -Infinity ? Number.NEGATIVE_INFINITY : anchorMs

  for (const f of frames) {
    let matched = -1
    let bestErr = Number.POSITIVE_INFINITY

    const tolFor = (n: number) => Math.min(
      WC_LEDGER_COMPLETENESS_TOLERANCE_USD + WC_NET_PNL_ROUNDING_EPSILON_USD * n,
      WC_LEDGER_MAX_ROUNDING_ALLOWANCE_USD,
    )
    for (let k = j; k <= deltas.length; k++) {
      const err = Math.abs(anchorBalance + prefix[k] + offset - f.balance)
      if (err < bestErr) bestErr = err
      if (err <= tolFor(k - j) + EPS) { matched = k; break }

      if (k >= deltas.length) continue
      const ge = groupEndAt(k)
      const g = ge - k
      if (g < 2 || g > WC_LEDGER_MAX_TIE_GROUP) continue
      const target = f.balance - (anchorBalance + prefix[k] + offset)
      let hit = -1
      for (let mask = 1; mask < (1 << g) - 1; mask++) {
        let s = 0
        let n = 0
        for (let b = 0; b < g; b++) if (mask & (1 << b)) { s += deltas[k + b]; n++ }
        if (Math.abs(s - target) <= tolFor(k - j + n) + EPS) { hit = mask; break }
      }
      if (hit < 0) continue

      const applied: typeof movements = []
      const pending: typeof movements = []
      for (let b = 0; b < g; b++) (hit & (1 << b) ? applied : pending).push(movements[k + b])
      const reordered = [...applied, ...pending]
      for (let b = 0; b < g; b++) {
        movements[k + b] = reordered[b]
        deltas[k + b] = finite(reordered[b].netPnl) ? (reordered[b].netPnl as number) : 0
      }
      rebuildPrefixFrom(k)
      tieGroupsResolved++
      matched = k + applied.length
      break
    }

    if (matched < 0) {

      const inInterval = mutations.filter(m => m.tMs > prevFrameMs && m.tMs <= f.tMs)
      if (inInterval.length > 0) {
        const step = f.balance - (anchorBalance + prefix[j] + offset)
        return {
          ...refuse('vendor_declared_balance_mutation'),
          framesUsed: frames.length,
          movementsConsumed: j,
          worstDivergenceUsd: bestErr,
          vendorDeclaredDeltaUsd: Number(step.toFixed(4)),
          declaredMutationsApplied: inInterval.length,
          tieGroupsResolved,
          roundingDriftAbsorbedUsd: Number(driftAbsorbed.toFixed(4)),
        }
      }
      return {
        ...refuse('balance_ledger_divergence'),
        framesUsed: frames.length,
        preAnchorMovements,
        anchorMode,
        worstDivergenceUsd: bestErr,
        vendorDeclaredDeltaUsd: 0,
        declaredMutationsApplied: 0,
        tieGroupsResolved,
        roundingDriftAbsorbedUsd: Number(driftAbsorbed.toFixed(4)),
      }
    }
    j = matched
    prevFrameMs = f.tMs

    const residual = f.balance - (anchorBalance + prefix[j] + offset)
    offset += residual
    driftAbsorbed += Math.abs(residual)
    worst = Math.max(worst, Math.abs(residual))
  }

  for (let k = j; k < deltas.length; k++) {
    if (Math.abs(deltas[k]) > EPS) {
      return {
        ...refuse('unconfirmed_movements'),
        framesUsed: frames.length,
        preAnchorMovements,
        anchorMode,
        movementsConsumed: j,
        vendorDeclaredDeltaUsd: 0,
        declaredMutationsApplied: 0,
        tieGroupsResolved,
        roundingDriftAbsorbedUsd: Number(driftAbsorbed.toFixed(4)),
      }
    }
  }

  return {
    proven: true,
    reason: null,
    framesUsed: frames.length,
    movementsConsumed: j,
    worstDivergenceUsd: Number(worst.toFixed(4)),
    vendorDeclaredDeltaUsd: 0,
    declaredMutationsApplied: 0,
    tieGroupsResolved,
    roundingDriftAbsorbedUsd: Number(driftAbsorbed.toFixed(4)),
    preAnchorMovements,
    anchorMode,
  }
}
