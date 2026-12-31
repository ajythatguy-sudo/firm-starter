import { describe, expect, it } from 'vitest'

import {
  buildDeepchartsEvaluationCoverage,
  buildTradeseaEvaluationCoverage,
  buildWealthchartsEvaluationCoverage,
  describeMissingEvidenceToken,
  type DeepchartsCoverageInputs,
  type TradeseaCoverageInputs,
  type WealthchartsCoverageInputs,
} from '@/lib/payout-provider-eval-policy'
import { resolvePayoutRulesVerdict } from '@/lib/payout-rules-verdict'

const completeCoverageInputs: WealthchartsCoverageInputs = {
  externalAccountIdPresent: true,
  cycleAnchorPresent: true,
  requestCursorPresent: true,
  ingestPrefixVerified: true,
  ledgerCompletenessProven: false,
  accountStreamGapCount: 0,
  cycleStartBoundaryVerified: true,
  fillFetchSucceeded: true,
  fillsTruncated: false,
  rawFillCount: 24,
  normalizedTradeCount: 12,
  fillQualityComplete: true,
  executionOrderUnambiguous: true,
  pairingComplete: true,
  snapshotFetchSucceeded: true,
  snapshotsTruncated: false,
  riskResetPolicySatisfied: true,
  riskResetVerified: true,
  openPositionVerified: true,
  detectedOpenPositionCount: 0,
  profitShareVerifiable: true,

  maeDataComplete: true,
  positionsMissingMae: 0,
  crossAccountHedgingComplete: true,
}

const completeTradeseaCoverageInputs: TradeseaCoverageInputs = {
  externalAccountIdPresent: true,
  cycleAnchorPresent: true,
  ingestBoundaryVerified: true,
  fillFetchSucceeded: true,
  fillsTruncated: false,
  rawFillCount: 24,
  normalizedTradeCount: 12,
  fillQualityComplete: true,
  pairingComplete: true,
  dayCountDataComplete: true,
  profitShareVerifiable: true,
  maeDataComplete: true,
  positionsMissingMae: 0,
  openPositionVerified: true,
  detectedOpenPositionCount: 0,
  crossAccountHedgingComplete: true,
}

describe('buildTradeseaEvaluationCoverage', () => {
  it('requires a clean ingest watermark through the immutable request boundary', () => {
    expect(buildTradeseaEvaluationCoverage(
      completeTradeseaCoverageInputs,
    )).toEqual({
      complete: true,
      conductComplete: true,
      missing: [],
    })

    const stale = buildTradeseaEvaluationCoverage({
      ...completeTradeseaCoverageInputs,
      ingestBoundaryVerified: false,
    })
    expect(stale).toMatchObject({
      complete: false,
      conductComplete: false,
      missing: ['tradesea_ingest_boundary_unverified'],
    })
  })

  it('reports each unresolved TradeSea proof instead of applying a provider hold', () => {
    const coverage = buildTradeseaEvaluationCoverage({
      ...completeTradeseaCoverageInputs,
      pairingComplete: false,
      maeDataComplete: false,
      positionsMissingMae: 2,
      openPositionVerified: false,
      crossAccountHedgingComplete: false,
    })
    expect(coverage.missing).toEqual(expect.arrayContaining([
      'provider_fill_pairing_incomplete',
      'mae_unavailable_for_2_logical_positions',
      'open_positions_unverifiable',
      'sibling_position_scan_incomplete',
    ]))
  })
})

describe('buildWealthchartsEvaluationCoverage', () => {
  it('reports a complete cycle only when every required evidence source is verified', () => {
    expect(buildWealthchartsEvaluationCoverage(completeCoverageInputs)).toEqual({
      complete: true,
      conductComplete: true,
      missing: [],
    })
  })

  it('keeps typed legacy/not-applicable policy satisfied without projecting provider proof', () => {
    const result = buildWealthchartsEvaluationCoverage({
      ...completeCoverageInputs,
      riskResetPolicySatisfied: true,
      riskResetVerified: false,
    })
    expect(result.missing).not.toContain('provider_cycle_risk_reset_unverified')
    expect(result.complete).toBe(true)
  })

  it('names each missing source and never treats missing MAE as measured zero', () => {
    const result = buildWealthchartsEvaluationCoverage({
      ...completeCoverageInputs,
      fillFetchSucceeded: false,
      requestCursorPresent: false,
      ingestPrefixVerified: false,
      accountStreamGapCount: null,
      cycleStartBoundaryVerified: false,
      rawFillCount: 0,
      normalizedTradeCount: 0,
      fillQualityComplete: false,
      executionOrderUnambiguous: false,
      pairingComplete: false,
      snapshotFetchSucceeded: false,
      riskResetPolicySatisfied: false,
      riskResetVerified: false,
      openPositionVerified: false,
      profitShareVerifiable: false,
      maeDataComplete: false,
      positionsMissingMae: 12,
      crossAccountHedgingComplete: false,
    })

    expect(result.complete).toBe(false)
    expect(result.missing).toEqual(expect.arrayContaining([
      'provider_fill_fetch_failed',
      'request_stream_cursor_missing',
      'request_stream_prefix_unverified',
      'provider_stream_quarantine_unverifiable',
      'cycle_start_stream_cursor_missing',
      'provider_fill_quality_incomplete',
      'provider_fill_execution_order_ambiguous',
      'provider_fill_pairing_incomplete',
      'provider_snapshot_fetch_failed',
      'provider_cycle_risk_reset_unverified',
      'open_positions_unverifiable',
      'profit_share_balance_unverifiable',
      'mae_unavailable_for_12_logical_positions',
      'sibling_position_scan_incomplete',
    ]))
    expect(result.missing).not.toContain('no_provider_fills')
  })

  it('accepts a positively detected open position even when a flat-state snapshot is unavailable', () => {
    const result = buildWealthchartsEvaluationCoverage({
      ...completeCoverageInputs,
      openPositionVerified: false,
      detectedOpenPositionCount: 1,
    })

    expect(result.missing).not.toContain('open_positions_unverifiable')
  })

  it('keeps conduct coverage complete when only an unrelated MAE field is missing', () => {
    const result = buildWealthchartsEvaluationCoverage({
      ...completeCoverageInputs,
      maeDataComplete: false,
      positionsMissingMae: 4,
    })

    expect(result.complete).toBe(false)
    expect(result.conductComplete).toBe(true)
  })

  it('keeps legacy MAX-id request cutoffs data-unverifiable without a contiguous-prefix stamp', () => {
    const result = buildWealthchartsEvaluationCoverage({
      ...completeCoverageInputs,
      ingestPrefixVerified: false,
    })

    expect(result.complete).toBe(false)
    expect(result.conductComplete).toBe(false)
    expect(result.missing).toContain('request_stream_prefix_unverified')
  })

  it('marks conduct coverage incomplete when cycle P&L cannot be verified', () => {
    const result = buildWealthchartsEvaluationCoverage({
      ...completeCoverageInputs,
      profitShareVerifiable: false,
    })

    expect(result.conductComplete).toBe(false)
  })

  it('does not let ambiguous execution ordering erase an independently proven conduct denial', () => {
    const coverage = buildWealthchartsEvaluationCoverage({
      ...completeCoverageInputs,
      executionOrderUnambiguous: false,
    })

    expect(coverage.complete).toBe(false)
    expect(coverage.conductComplete).toBe(false)
    expect(coverage.missing).toContain('provider_fill_execution_order_ambiguous')

    expect(resolvePayoutRulesVerdict({
      outcomes: [
        { id: 'doubling_down', passed: false, verifiable: true },
        { id: 'over_trading', passed: true, verifiable: false },
      ],
    })).toMatchObject({ verdict: 'DENY', failedRules: ['doubling_down'] })
  })
})

const completeDeepchartsCoverageInputs: DeepchartsCoverageInputs = {
  externalAccountIdPresent: true,
  cycleAnchorPresent: true,
  dayCountDataComplete: true,
  openPositionDataComplete: true,
  profitShareVerifiable: true,
  tradeHistoryStartBoundaryVerified: true,
  tradeHistoryFetchSucceeded: true,
  tradeHistoryTruncated: false,
  tradeRecordCount: 8,
  invalidTradeTimestampCount: 0,
  inexactTradeTimestampCount: 0,
  invalidTradeRecordCount: 0,
  invalidTradeSymbolCount: 0,
  invalidTradeSideCount: 0,
  invalidTradeQuantityCount: 0,
  invalidTradePriceCount: 0,
  invalidTradePnlCount: 0,
  maeDataComplete: true,
  positionsMissingMae: 0,
  crossAccountHedgingComplete: true,
}

describe('buildDeepchartsEvaluationCoverage', () => {
  it('requires a successful non-truncated cycle history with complete MAE', () => {
    expect(buildDeepchartsEvaluationCoverage(completeDeepchartsCoverageInputs)).toEqual({
      complete: true,
      conductComplete: true,
      missing: [],
    })
  })

  it('marks a failed or truncated history as incomplete conduct evidence', () => {
    const result = buildDeepchartsEvaluationCoverage({
      ...completeDeepchartsCoverageInputs,
      tradeHistoryFetchSucceeded: false,
      tradeHistoryTruncated: true,
    })

    expect(result.complete).toBe(false)
    expect(result.conductComplete).toBe(false)
    expect(result.missing).toEqual(expect.arrayContaining([
      'provider_trade_history_fetch_failed',
      'provider_trade_history_truncated',
    ]))
  })

  it('never treats missing final-position MAE as measured zero', () => {
    const result = buildDeepchartsEvaluationCoverage({
      ...completeDeepchartsCoverageInputs,
      maeDataComplete: false,
      positionsMissingMae: 3,
    })

    expect(result.complete).toBe(false)
    expect(result.conductComplete).toBe(true)
    expect(result.missing).toContain('mae_unavailable_for_3_logical_positions')
  })

  it('requires at least one request-bounded cycle trade', () => {
    const result = buildDeepchartsEvaluationCoverage({
      ...completeDeepchartsCoverageInputs,
      tradeRecordCount: 0,
    })

    expect(result.complete).toBe(false)
    expect(result.conductComplete).toBe(false)
    expect(result.missing).toContain('no_provider_trade_history')
  })

  it('requires a proven cycle-history start', () => {
    const result = buildDeepchartsEvaluationCoverage({
      ...completeDeepchartsCoverageInputs,
      tradeHistoryStartBoundaryVerified: false,
    })

    expect(result.complete).toBe(false)
    expect(result.conductComplete).toBe(false)
    expect(result.missing).toEqual(expect.arrayContaining([
      'provider_trade_history_start_unverified',
    ]))
  })

  it('routes missing day-count or request-time position evidence to review', () => {
    const result = buildDeepchartsEvaluationCoverage({
      ...completeDeepchartsCoverageInputs,
      dayCountDataComplete: false,
      openPositionDataComplete: false,
      profitShareVerifiable: true,
    })

    expect(result.complete).toBe(false)
    expect(result.missing).toEqual(expect.arrayContaining([
      'provider_day_count_unverifiable',
      'request_open_positions_unverifiable',
    ]))
  })

  it('counts malformed close timestamps as a conduct coverage gap', () => {
    const result = buildDeepchartsEvaluationCoverage({
      ...completeDeepchartsCoverageInputs,
      invalidTradeTimestampCount: 2,
    })

    expect(result.complete).toBe(false)
    expect(result.conductComplete).toBe(false)
    expect(result.missing).toContain('provider_trade_timestamp_invalid_for_2_records')
  })

  it('routes imprecise or malformed canonical trade fields to data review', () => {
    const result = buildDeepchartsEvaluationCoverage({
      ...completeDeepchartsCoverageInputs,
      inexactTradeTimestampCount: 1,
      invalidTradeRecordCount: 2,
      invalidTradeSymbolCount: 1,
      invalidTradeSideCount: 1,
      invalidTradeQuantityCount: 1,
      invalidTradePriceCount: 2,
      invalidTradePnlCount: 2,
    })

    expect(result.complete).toBe(false)
    expect(result.conductComplete).toBe(false)
    expect(result.missing).toEqual(expect.arrayContaining([
      'provider_trade_timestamp_inexact_for_1_records',
      'provider_trade_fields_invalid_for_2_records',
      'provider_trade_symbol_invalid_for_1_records',
      'provider_trade_side_invalid_for_1_records',
      'provider_trade_quantity_invalid_for_1_records',
      'provider_trade_price_invalid_for_2_records',
      'provider_trade_pnl_invalid_for_2_records',
    ]))
  })

  it('annotates an incomplete sibling-position scan without blocking the verdict', () => {
    const coverage = buildDeepchartsEvaluationCoverage({
      ...completeDeepchartsCoverageInputs,
      crossAccountHedgingComplete: false,
    })

    expect(coverage.complete).toBe(false)
    expect(coverage.conductComplete).toBe(false)
    expect(coverage.missing).toContain('sibling_position_scan_incomplete')

    expect(describeMissingEvidenceToken('sibling_position_scan_incomplete'))
      .toContain('cross-account hedging is unconfirmed')
    expect(resolvePayoutRulesVerdict({
      outcomes: [{ id: 'cross_account_hedge', passed: true, verifiable: false }],
    })).toMatchObject({ verdict: 'APPROVE', notEvaluated: ['cross_account_hedge'] })
  })
})
