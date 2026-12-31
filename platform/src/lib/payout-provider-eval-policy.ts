export type PayoutEvaluationProvider = 'volumetrica' | 'tradesea' | 'wealthcharts'

export interface ProviderEvaluationCoverage {

  complete: boolean

  conductComplete: boolean

  missing: string[]
}

export interface WealthchartsCoverageInputs {
  externalAccountIdPresent: boolean
  cycleAnchorPresent: boolean

  requestCursorPresent: boolean

  ingestPrefixVerified: boolean

  ledgerCompletenessProven: boolean

  accountStreamGapCount: number | null

  cycleStartBoundaryVerified: boolean
  fillFetchSucceeded: boolean
  fillsTruncated: boolean
  rawFillCount: number
  normalizedTradeCount: number
  fillQualityComplete: boolean

  executionOrderUnambiguous: boolean
  pairingComplete: boolean
  snapshotFetchSucceeded: boolean
  snapshotsTruncated: boolean

  riskResetPolicySatisfied: boolean

  riskResetVerified: boolean
  openPositionVerified: boolean
  detectedOpenPositionCount: number
  profitShareVerifiable: boolean
  maeDataComplete: boolean
  positionsMissingMae: number

  crossAccountHedgingComplete: boolean
}

export interface DeepchartsCoverageInputs {
  externalAccountIdPresent: boolean
  cycleAnchorPresent: boolean

  dayCountDataComplete: boolean

  openPositionDataComplete: boolean

  profitShareVerifiable: boolean
  tradeHistoryStartBoundaryVerified: boolean
  tradeHistoryFetchSucceeded: boolean
  tradeHistoryTruncated: boolean
  tradeRecordCount: number
  invalidTradeTimestampCount: number
  inexactTradeTimestampCount: number
  invalidTradeRecordCount: number
  invalidTradeSymbolCount: number
  invalidTradeSideCount: number
  invalidTradeQuantityCount: number
  invalidTradePriceCount: number
  invalidTradePnlCount: number
  maeDataComplete: boolean
  positionsMissingMae: number

  crossAccountHedgingComplete: boolean
}

export interface TradeseaCoverageInputs {
  externalAccountIdPresent: boolean
  cycleAnchorPresent: boolean
  ingestBoundaryVerified: boolean
  fillFetchSucceeded: boolean
  fillsTruncated: boolean
  rawFillCount: number
  normalizedTradeCount: number
  fillQualityComplete: boolean
  pairingComplete: boolean
  dayCountDataComplete: boolean
  profitShareVerifiable: boolean
  maeDataComplete: boolean
  positionsMissingMae: number
  openPositionVerified: boolean
  detectedOpenPositionCount: number
  crossAccountHedgingComplete: boolean
}

export interface DeepchartsMaeCoverageInputs {

  mappingMissing: number

  mappingComplete: boolean

  groupApplied: number

  reconstructionApplied: number

  issuesAreMaeOnly: boolean

  riskPositionsMissingMae: number
  scheduledPositionsMissingMae: number
  riskDataComplete: boolean | undefined
  scheduledDataComplete: boolean | undefined
}

export function deepchartsMaeCoverage(input: DeepchartsMaeCoverageInputs): {
  resolvedApplied: number
  residual: number
  positionsMissingMae: number
  dataComplete: boolean
} {
  const resolvedApplied = Math.max(0, input.groupApplied) + Math.max(0, input.reconstructionApplied)
  const residual = Math.max(0, input.mappingMissing - resolvedApplied)

  const positionsMissingMae = Math.max(
    input.riskPositionsMissingMae,
    input.scheduledPositionsMissingMae,
    residual,
  )
  const dataComplete =
    (input.mappingComplete === true
      || (residual === 0 && input.issuesAreMaeOnly && resolvedApplied > 0))
    && input.riskDataComplete !== false
    && input.scheduledDataComplete !== false
  return { resolvedApplied, residual, positionsMissingMae, dataComplete }
}

export function buildDeepchartsEvaluationCoverage(
  input: DeepchartsCoverageInputs,
): ProviderEvaluationCoverage {
  const missing: string[] = []
  if (!input.externalAccountIdPresent) missing.push('external_account_id_missing')
  if (!input.cycleAnchorPresent) missing.push('cycle_anchor_unavailable')
  if (!input.dayCountDataComplete) missing.push('provider_day_count_unverifiable')
  if (!input.openPositionDataComplete) missing.push('request_open_positions_unverifiable')

  if (!input.profitShareVerifiable) missing.push('profit_share_balance_unverifiable')
  if (!input.tradeHistoryStartBoundaryVerified) missing.push('provider_trade_history_start_unverified')
  if (!input.tradeHistoryFetchSucceeded) missing.push('provider_trade_history_fetch_failed')
  if (input.tradeHistoryTruncated) missing.push('provider_trade_history_truncated')
  if (input.tradeHistoryFetchSucceeded && input.tradeRecordCount === 0) {
    missing.push('no_provider_trade_history')
  }
  if (input.invalidTradeTimestampCount > 0) {
    missing.push(`provider_trade_timestamp_invalid_for_${input.invalidTradeTimestampCount}_records`)
  }
  if (input.inexactTradeTimestampCount > 0) {
    missing.push(`provider_trade_timestamp_inexact_for_${input.inexactTradeTimestampCount}_records`)
  }
  if (input.invalidTradeRecordCount > 0) {
    missing.push(`provider_trade_fields_invalid_for_${input.invalidTradeRecordCount}_records`)
  }
  if (input.invalidTradeSymbolCount > 0) {
    missing.push(`provider_trade_symbol_invalid_for_${input.invalidTradeSymbolCount}_records`)
  }
  if (input.invalidTradeSideCount > 0) {
    missing.push(`provider_trade_side_invalid_for_${input.invalidTradeSideCount}_records`)
  }
  if (input.invalidTradeQuantityCount > 0) {
    missing.push(`provider_trade_quantity_invalid_for_${input.invalidTradeQuantityCount}_records`)
  }
  if (input.invalidTradePriceCount > 0) {
    missing.push(`provider_trade_price_invalid_for_${input.invalidTradePriceCount}_records`)
  }
  if (input.invalidTradePnlCount > 0) {
    missing.push(`provider_trade_pnl_invalid_for_${input.invalidTradePnlCount}_records`)
  }
  if (!input.maeDataComplete) {
    missing.push(`mae_unavailable_for_${Math.max(0, input.positionsMissingMae)}_logical_positions`)
  }
  if (!input.crossAccountHedgingComplete) missing.push('sibling_position_scan_incomplete')
  const conductComplete = input.externalAccountIdPresent
    && input.cycleAnchorPresent
    && input.tradeHistoryStartBoundaryVerified
    && input.tradeHistoryFetchSucceeded
    && !input.tradeHistoryTruncated
    && input.tradeRecordCount > 0
    && input.invalidTradeTimestampCount === 0
    && input.inexactTradeTimestampCount === 0
    && input.invalidTradeRecordCount === 0
    && input.invalidTradeSymbolCount === 0
    && input.invalidTradeSideCount === 0
    && input.invalidTradeQuantityCount === 0
    && input.invalidTradePriceCount === 0
    && input.invalidTradePnlCount === 0
    && input.crossAccountHedgingComplete
  return { complete: missing.length === 0, conductComplete, missing }
}

export function buildTradeseaEvaluationCoverage(
  input: TradeseaCoverageInputs,
): ProviderEvaluationCoverage {
  const missing: string[] = []
  if (!input.externalAccountIdPresent) missing.push('external_account_id_missing')
  if (!input.cycleAnchorPresent) missing.push('cycle_anchor_unavailable')
  if (!input.ingestBoundaryVerified) missing.push('tradesea_ingest_boundary_unverified')
  if (!input.fillFetchSucceeded) missing.push('provider_fill_fetch_failed')
  if (input.fillsTruncated) missing.push('provider_fill_window_truncated')
  if (input.fillFetchSucceeded && input.rawFillCount === 0) {
    missing.push('no_provider_fills')
  }
  if (input.fillFetchSucceeded && input.normalizedTradeCount === 0) {
    missing.push('no_normalized_cycle_trades')
  }
  if (!input.fillQualityComplete) missing.push('provider_fill_quality_incomplete')
  if (!input.pairingComplete) missing.push('provider_fill_pairing_incomplete')
  if (!input.dayCountDataComplete) missing.push('provider_day_count_unverifiable')
  if (!input.profitShareVerifiable) missing.push('profit_share_balance_unverifiable')
  if (!input.maeDataComplete) {
    missing.push(`mae_unavailable_for_${Math.max(0, input.positionsMissingMae)}_logical_positions`)
  }

  if (!input.openPositionVerified && input.detectedOpenPositionCount === 0) {
    missing.push('open_positions_unverifiable')
  }
  if (!input.crossAccountHedgingComplete) missing.push('sibling_position_scan_incomplete')

  const conductComplete = input.externalAccountIdPresent
    && input.cycleAnchorPresent
    && input.ingestBoundaryVerified
    && input.fillFetchSucceeded
    && !input.fillsTruncated
    && input.rawFillCount > 0
    && input.normalizedTradeCount > 0
    && input.fillQualityComplete
    && input.pairingComplete
    && input.dayCountDataComplete
    && input.profitShareVerifiable
    && input.crossAccountHedgingComplete
  return { complete: missing.length === 0, conductComplete, missing }
}

export function buildWealthchartsEvaluationCoverage(
  input: WealthchartsCoverageInputs,
): ProviderEvaluationCoverage {
  const missing: string[] = []
  if (!input.externalAccountIdPresent) missing.push('external_account_id_missing')
  if (!input.cycleAnchorPresent) missing.push('cycle_anchor_unavailable')
  if (!input.requestCursorPresent) {
    missing.push('request_stream_cursor_missing')
  }

  if (!input.ingestPrefixVerified && !input.ledgerCompletenessProven) {
    missing.push('request_stream_prefix_unverified')
  }
  if (input.accountStreamGapCount == null) {
    missing.push('provider_stream_quarantine_unverifiable')
  } else if (input.accountStreamGapCount > 0) {
    missing.push(`provider_stream_quarantine_gap_${input.accountStreamGapCount}`)
  }
  if (!input.cycleStartBoundaryVerified) {
    missing.push('cycle_start_stream_cursor_missing')
  }
  if (!input.fillFetchSucceeded) missing.push('provider_fill_fetch_failed')
  if (input.fillsTruncated) missing.push('provider_fill_window_truncated')
  if (input.fillFetchSucceeded && input.rawFillCount === 0) missing.push('no_provider_fills')
  if (input.fillFetchSucceeded && input.normalizedTradeCount === 0) missing.push('no_normalized_cycle_trades')
  if (!input.fillQualityComplete) missing.push('provider_fill_quality_incomplete')
  if (!input.executionOrderUnambiguous) missing.push('provider_fill_execution_order_ambiguous')
  if (!input.pairingComplete) missing.push('provider_fill_pairing_incomplete')
  if (!input.snapshotFetchSucceeded) missing.push('provider_snapshot_fetch_failed')
  if (input.snapshotsTruncated) missing.push('provider_snapshot_window_truncated')
  if (!input.riskResetPolicySatisfied) missing.push('provider_cycle_risk_reset_unverified')

  if (!input.openPositionVerified && input.detectedOpenPositionCount === 0) {
    missing.push('open_positions_unverifiable')
  }
  if (!input.profitShareVerifiable) missing.push('profit_share_balance_unverifiable')

  if (!input.maeDataComplete) {
    missing.push(`mae_unavailable_for_${Math.max(0, input.positionsMissingMae)}_logical_positions`)
  }
  if (!input.crossAccountHedgingComplete) missing.push('sibling_position_scan_incomplete')
  const conductComplete = input.externalAccountIdPresent
    && input.cycleAnchorPresent
    && input.requestCursorPresent
    && input.ingestPrefixVerified
    && input.accountStreamGapCount === 0
    && input.cycleStartBoundaryVerified
    && input.fillFetchSucceeded
    && !input.fillsTruncated
    && input.rawFillCount > 0
    && input.normalizedTradeCount > 0
    && input.fillQualityComplete
    && input.executionOrderUnambiguous
    && input.pairingComplete
    && input.profitShareVerifiable
    && input.crossAccountHedgingComplete
  return { complete: missing.length === 0, conductComplete, missing }
}

const ANNOTATE_ONLY_TOKEN_PREFIXES = ['mae_unavailable_for_'] as const

export function coverageBlockingComplete(missing: readonly string[]): boolean {
  return missing.every(t => ANNOTATE_ONLY_TOKEN_PREFIXES.some(p => t.startsWith(p)))
}

export function describeMissingEvidenceToken(token: string): string {
  if (token.startsWith('mae_unavailable_for_')) {
    return 'Exact worst-case drawdown could not be reconstructed for some positions, because the bar data needed to replay them inside the trade was unavailable. Their risk is reported from fills only.'
  }
  switch (token) {
    case 'request_stream_prefix_unverified':
      return 'We could not confirm the live trade feed had no gaps between the cycle start and this request, so a fill could in principle be missing. Everything received was counted.'
    case 'cycle_start_stream_cursor_missing':
      return 'The marker recording where this payout cycle began was never written, so the cycle boundary is inferred from the request date rather than read directly.'
    case 'provider_cycle_risk_reset_unverified':
      return 'The prior payout-cycle risk policy is not complete: no exact provider floor confirmation or explicit trailing not-applicable record is available. The starting balance is taken from our own records.'
    case 'open_positions_unverifiable':
      return 'The platform did not return a position snapshot at the moment of the request, so we cannot independently confirm the account was flat. No open position was observed.'
    case 'profit_share_balance_unverifiable':
      return 'The platform did not return a cycle profit figure, so the 50% request limit could not be recomputed here. The amount was still checked against the account-size cap.'
    case 'sibling_position_scan_incomplete':
      return 'One or more of the trader\'s other accounts could not be scanned for opposite positions, so cross-account hedging is unconfirmed. No hedge was found in the accounts we did scan.'
    default:
      return 'This evidence could not be retrieved from the platform, so the related check could not be independently confirmed. It was not counted against the trader.'
  }
}
