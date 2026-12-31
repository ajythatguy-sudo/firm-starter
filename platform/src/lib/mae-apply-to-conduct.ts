import { mergeReconstructedMaeEvidence } from './mae-evidence-merge'

export const RECONSTRUCTED_BREACH_ACTION: 'deny' | 'review' = 'deny'

export interface MaeApplicablePosition {
  providerTradeId?: string | null
  positionId?: string | null
  id?: string | null
  mae?: number | null
  maeAvailable?: boolean
  [k: string]: any
}

export interface MaeApplicableResult {
  positionId: string
  status: 'breach_proven' | 'clean_proven' | 'unresolved'
  maeLowerBoundUsd: number | null
  maeUpperBoundUsd: number | null
  [k: string]: any
}

export function conductPositionKey(pos: MaeApplicablePosition): string {
  return String(pos.providerTradeId ?? pos.positionId ?? pos.id ?? '')
}

export function conductPositionKeys(pos: MaeApplicablePosition): string[] {
  const keys: string[] = []
  for (const k of [pos.providerTradeId, pos.positionId, pos.id]) {
    const s = String(k ?? '').trim()
    if (s && !keys.includes(s)) keys.push(s)
  }
  return keys
}

export function applyReconstructedMae(
  positions: MaeApplicablePosition[],
  results: MaeApplicableResult[],
): number {
  const byId = new Map<string, MaeApplicableResult>(
    (results ?? []).map(r => [String(r.positionId ?? '').trim(), r] as const))
  let applied = 0
  for (const pos of positions ?? []) {
    let r: MaeApplicableResult | undefined
    for (const key of conductPositionKeys(pos)) {
      r = byId.get(key)
      if (r) break
    }
    if (!r) continue
    if (r.status === 'breach_proven' && r.maeLowerBoundUsd != null) {
      if (RECONSTRUCTED_BREACH_ACTION === 'deny') {
        pos.mae = -Math.abs(r.maeLowerBoundUsd)
        pos.maeAvailable = true

        pos.maeSource = 'reconstructed'
        applied++
      } else {

        pos.reconstructedBreachUsd = Math.abs(r.maeLowerBoundUsd)
        pos.reconstructedBreachNeedsReview = true
      }
    } else if (r.status === 'clean_proven' && r.maeUpperBoundUsd != null) {
      pos.mae = -Math.abs(r.maeUpperBoundUsd)
      pos.maeAvailable = true
      pos.maeSource = 'reconstructed'
      applied++
    }

  }
  return applied
}

export function applyMaeReconstructionToConduct(input: {
  conduct: { positions: MaeApplicablePosition[]; flags: Record<string, any> }
  results: MaeApplicableResult[]

  mode: 'off' | 'shadow' | 'enforcing'
  rebuildRisk: (positions: MaeApplicablePosition[]) => any
  rebuildScheduledEvent: (positions: MaeApplicablePosition[]) => any
  recomputeRollup: (flags: Record<string, any>) => void
}): { applied: number; rebuilt: boolean } {
  const { conduct, results, mode } = input

  if (mode !== 'enforcing') return { applied: 0, rebuilt: false }

  const applied = applyReconstructedMae(conduct.positions, results)
  if (applied === 0) return { applied: 0, rebuilt: false }

  conduct.flags.excessive_single_trade_risk = mergeReconstructedMaeEvidence(
    conduct.flags.excessive_single_trade_risk,
    input.rebuildRisk(conduct.positions),
  )

  conduct.flags.scheduled_event_pre_positioning =
    input.rebuildScheduledEvent(conduct.positions)
  input.recomputeRollup(conduct.flags)
  return { applied, rebuilt: true }
}
