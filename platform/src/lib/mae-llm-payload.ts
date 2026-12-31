import type { MaeReconstructionRunResult } from './mae-reconstruction-run'
import type { PositionMaeReconstruction } from './mae-reconstruction'

export type MaeReconstructionMode = 'off' | 'shadow' | 'enforcing'

export interface MaeReconstructionPayloadInputs {
  wcResult: MaeReconstructionRunResult | null
  wcMode: MaeReconstructionMode
  wcSkips: Array<{ providerTradeId: string; reason: string }>
  dcResult: MaeReconstructionRunResult | null
  dcMode: MaeReconstructionMode
  dcSkips: Array<{ providerTradeId: string; reason: string }>
}

export function maeReconstructionLlmPayload(input: MaeReconstructionPayloadInputs): object | undefined {
  const wcEnforced = !!input.wcResult && input.wcMode === 'enforcing'
  const dcEnforced = !!input.dcResult && input.dcMode === 'enforcing'
  if (!wcEnforced && !dcEnforced) return undefined
  const R = (wcEnforced ? input.wcResult : input.dcResult)!
  const skips = wcEnforced ? input.wcSkips : input.dcSkips
  return {
    provider: wcEnforced ? 'wealthcharts' : 'deepcharts',
    mode: 'enforcing',
    applied_to_conduct: true,
    complete: R.complete,
    clean_count: R.cleanCount,
    unresolved_count: R.unresolvedCount,
    breached_position_ids: R.breachedPositionIds,
    resolved_on_minute_pass: R.resolvedOnMinutePass,
    budget_exhausted: R.budgetExhausted,
    elapsed_ms: R.elapsedMs,
    bars_source: R.barsSource,
    skipped_positions: skips.slice(0, 25),
    positions: R.positions.slice(0, 100).map((p: PositionMaeReconstruction) => ({
      position_id: p.positionId,
      status: p.status,
      reason: p.reason,
      mae_lower_bound_dollars: p.maeLowerBoundUsd,
      mae_upper_bound_dollars: p.maeUpperBoundUsd,
      bars_used: p.barsUsed,
    })),
  }
}
