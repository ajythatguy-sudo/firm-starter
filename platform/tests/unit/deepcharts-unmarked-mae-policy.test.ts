import { describe, expect, it } from 'vitest'

import {
  mapDeepchartsMaeToLogicalPositions,
  scanDeepchartsTradeHistoryMae,
} from '@/lib/deepcharts-mae-scanner'
import { buildDeepchartsEvaluationCoverage } from '@/lib/payout-provider-eval-policy'
import { resolvePayoutRulesVerdict } from '@/lib/payout-rules-verdict'
import { deepchartsMaeBreachApplies } from '@/lib/payout-provider-evidence'

describe('DeepCharts unmarked finite-MAE policy boundary', () => {
  it.each([
    ['below the threshold', -80],
    ['above the threshold', -150],
  ])('keeps an unmarked finite MAE %s unknown and in data review', (_label, maxDrawdown) => {
    const scan = scanDeepchartsTradeHistoryMae({
      trades: [{ tradeId: 'unmarked-trade', maxDrawdown }],
      thresholdDollars: 100,
    })

    expect(scan).toMatchObject({
      conclusion: 'unknown',
      complete: false,
      conclusiveThresholdBreach: false,
      canConcludeClean: false,
      maxExactMaeDollars: null,
      breachingTradeIds: [],
    })
    expect(scan.trades[0]).toMatchObject({
      kind: 'legacy_unverifiable',
      isCloseTrade: null,
      completed: false,
      exact: false,
      providerMaeField: null,
      maeDollars: null,
      thresholdBreached: false,
    })

    const mapping = mapDeepchartsMaeToLogicalPositions({
      scan,
      logicalPositions: [{ sourceTradeIds: ['unmarked-trade'] }],
    })
    expect(mapping).toMatchObject({
      complete: false,
      positionsMissingMae: 1,
      unmatchedRecordCount: 0,
    })

    expect(deepchartsMaeBreachApplies({
      exactCycleBoundaryValid: true,
      conclusiveThresholdBreach: scan.conclusiveThresholdBreach,
      breachingTradeIds: scan.breachingTradeIds,
      completelyMappedTradeIds: mapping.positions
        .filter(position => position.complete)
        .flatMap(position => position.exactFinalTradeIds),
      conductSeverity: 'deny',
    })).toBe(false)

    const coverage = buildDeepchartsEvaluationCoverage({
      externalAccountIdPresent: true,
      cycleAnchorPresent: true,
      dayCountDataComplete: true,
      openPositionDataComplete: true,
  profitShareVerifiable: true,
      tradeHistoryStartBoundaryVerified: true,
      tradeHistoryFetchSucceeded: true,
      tradeHistoryTruncated: false,
      tradeRecordCount: 1,
      invalidTradeTimestampCount: 0,
      inexactTradeTimestampCount: 0,
      invalidTradeRecordCount: 0,
      invalidTradeSymbolCount: 0,
      invalidTradeSideCount: 0,
      invalidTradeQuantityCount: 0,
      invalidTradePriceCount: 0,
      invalidTradePnlCount: 0,
      maeDataComplete: mapping.complete,
      positionsMissingMae: mapping.positionsMissingMae,
      crossAccountHedgingComplete: true,
    })

    expect(coverage).toEqual({
      complete: false,
      conductComplete: true,
      missing: ['mae_unavailable_for_1_logical_positions'],
    })

    const result = resolvePayoutRulesVerdict({
      outcomes: [{ id: 'mae_limit', passed: true, verifiable: false }],
    })
    expect(result).toMatchObject({ verdict: 'APPROVE', notEvaluated: ['mae_limit'] })
  })
})

describe('DeepCharts partial MAE mapping (one bad row must not zero the cycle)', () => {
  const scan = scanDeepchartsTradeHistoryMae({
    trades: [
      { tradeId: 'breach-trade', isCloseTrade: true, maxDrawdown: -150 },
      { tradeId: 'clean-trade', isCloseTrade: true, maxDrawdown: -20 },

      { tradeId: 'unmarked-trade', maxDrawdown: -80 },
    ],
    thresholdDollars: 100,
  })
  const mapping = mapDeepchartsMaeToLogicalPositions({
    scan,
    logicalPositions: [
      { sourceTradeIds: ['breach-trade'] },
      { sourceTradeIds: ['clean-trade'] },
      { sourceTradeIds: ['unmarked-trade'] },
    ],
  })
  const completelyMappedTradeIds = mapping.positions
    .filter(position => position.complete)
    .flatMap(position => position.exactFinalTradeIds)

  it('restores per-position MAE for every resolved position only', () => {
    expect(scan.conclusiveThresholdBreach).toBe(true)
    expect(scan.breachingTradeIds).toEqual(['breach-trade'])
    expect(mapping).toMatchObject({
      complete: false,
      positionsMissingMae: 1,
      unmatchedRecordCount: 0,
    })
    expect(mapping.positions[0]).toMatchObject({ complete: true, maeDollars: 150 })
    expect(mapping.positions[1]).toMatchObject({ complete: true, maeDollars: 20 })
    expect(mapping.positions[2]).toMatchObject({ complete: false, maeDollars: null })
  })

  it('lets a validly-mapped breach deny despite the unrelated unmapped row', () => {
    expect(deepchartsMaeBreachApplies({
      exactCycleBoundaryValid: true,
      conclusiveThresholdBreach: scan.conclusiveThresholdBreach,
      breachingTradeIds: scan.breachingTradeIds,
      completelyMappedTradeIds,
      conductSeverity: 'deny',
    })).toBe(true)
  })

  it('annotates the residual mae token: a clean partial cycle releases, a mapped breach still denies', () => {
    const coverage = buildDeepchartsEvaluationCoverage({
      externalAccountIdPresent: true,
      cycleAnchorPresent: true,
      dayCountDataComplete: true,
      openPositionDataComplete: true,
  profitShareVerifiable: true,
      tradeHistoryStartBoundaryVerified: true,
      tradeHistoryFetchSucceeded: true,
      tradeHistoryTruncated: false,
      tradeRecordCount: 3,
      invalidTradeTimestampCount: 0,
      inexactTradeTimestampCount: 0,
      invalidTradeRecordCount: 0,
      invalidTradeSymbolCount: 0,
      invalidTradeSideCount: 0,
      invalidTradeQuantityCount: 0,
      invalidTradePriceCount: 0,
      invalidTradePnlCount: 0,
      maeDataComplete: mapping.complete,
      positionsMissingMae: mapping.positionsMissingMae,
      crossAccountHedgingComplete: true,
    })
    expect(coverage.missing).toEqual(['mae_unavailable_for_1_logical_positions'])

    expect(resolvePayoutRulesVerdict({
      outcomes: [{ id: 'mae_limit', passed: true, verifiable: true }],
    })).toMatchObject({ verdict: 'APPROVE', failedRules: [] })

    expect(resolvePayoutRulesVerdict({
      outcomes: [{
        id: 'mae_limit',
        passed: false,
        verifiable: true,
        detail: 'exact provider maxDrawdown at/above the MAE limit',
      }],
    })).toMatchObject({ verdict: 'DENY', failedRules: ['mae_limit'] })
  })
})
