import { describe, expect, it } from 'vitest'
import {
  mapDeepchartsMaeToLogicalPositions,
  scanDeepchartsTradeHistoryMae,
} from '../../src/lib/deepcharts-mae-scanner'

function scan(trades: unknown[], thresholdDollars = 100) {
  return scanDeepchartsTradeHistoryMae({ trades, thresholdDollars })
}

describe('scanDeepchartsTradeHistoryMae — authoritative final-close MAE', () => {
  it('accepts lower-camel provider aliases and proves a threshold breach', () => {
    const result = scan([
      { tradeId: 'trade-1', isCloseTrade: true, maxDrawdown: -125.25 },
    ])

    expect(result).toMatchObject({
      thresholdDollars: 100,
      conclusion: 'threshold_breached',
      conclusiveThresholdBreach: true,
      canConcludeClean: false,
      complete: true,
      maxExactMaeDollars: 125.25,
      breachingTradeIds: ['trade-1'],
    })
    expect(result.trades[0]).toMatchObject({
      kind: 'final_close',
      isCloseTrade: true,
      completed: true,
      exact: true,
      source: 'provider_max_drawdown',
      providerMaeField: 'maxDrawdown',
      maeDollars: 125.25,
      thresholdBreached: true,
    })
  })

  it('accepts PascalCase provider aliases and positive MAE magnitudes', () => {
    const result = scan([
      { TradeId: 42, IsCloseTrade: true, MaxDrawdown: 75 },
    ])

    expect(result.trades[0]).toMatchObject({
      tradeId: '42',
      isCloseTrade: true,
      providerMaeField: 'MaxDrawdown',
      maeDollars: 75,
      exact: true,
    })
    expect(result.complete).toBe(true)
    expect(result.canConcludeClean).toBe(true)
    expect(result.conclusion).toBe('clean')
  })

  it('accepts an explicitly reported finite zero without imputing it', () => {
    const result = scan([
      { tradeId: 'break-even', isCloseTrade: true, maxDrawdown: 0 },
    ])

    expect(result.trades[0]).toMatchObject({
      exact: true,
      maeDollars: 0,
      source: 'provider_max_drawdown',
    })
    expect(result.maxExactMaeDollars).toBe(0)
    expect(result.complete).toBe(true)
    expect(result.conclusion).toBe('clean')
  })

  it('does not convert missing final-close MAE into zero', () => {
    const result = scan([
      { tradeId: 'missing', isCloseTrade: true, maxDrawdown: null },
    ])

    expect(result.trades[0]).toMatchObject({
      kind: 'final_close',
      completed: true,
      exact: false,
      source: 'unavailable',
      providerMaeField: null,
      maeDollars: null,
      thresholdBreached: false,
    })
    expect(result.maxExactMaeDollars).toBeNull()
    expect(result.complete).toBe(false)
    expect(result.canConcludeClean).toBe(false)
    expect(result.conclusion).toBe('unknown')
    expect(result.issues.map(issue => issue.code)).toContain('missing_final_close_mae')
    expect(result.coverage).toMatchObject({
      missingMaeRecordCount: 1,
      invalidMaeRecordCount: 0,
    })
  })

  it.each([
    Number.NaN,
    Number.POSITIVE_INFINITY,
    'not-a-number',
    '',
  ])('fails closed for invalid final-close MAE %p', (invalidMae) => {
    const result = scan([
      { tradeId: 'invalid', isCloseTrade: true, maxDrawdown: invalidMae },
    ])

    expect(result.trades[0].maeDollars).toBeNull()
    expect(result.trades[0].exact).toBe(false)
    expect(result.maxExactMaeDollars).toBeNull()
    expect(result.conclusiveThresholdBreach).toBe(false)
    expect(result.canConcludeClean).toBe(false)
    expect(result.issues.map(issue => issue.code)).toContain('invalid_provider_mae')
    expect(result.coverage).toMatchObject({
      missingMaeRecordCount: 0,
      invalidMaeRecordCount: 1,
    })
  })
})

describe('scanDeepchartsTradeHistoryMae — partial and legacy records', () => {
  it('never uses a partial record as exact evidence, even when it carries a large value', () => {
    const result = scan([
      { tradeId: 'partial', isCloseTrade: false, maxDrawdown: -50_000 },
    ])

    expect(result.trades[0]).toMatchObject({
      kind: 'partial_record',
      isCloseTrade: false,
      completed: false,
      exact: false,
      source: 'unavailable',
      maeDollars: null,
      thresholdBreached: false,
    })
    expect(result.coverage.partialRecordCount).toBe(1)
    expect(result.maxExactMaeDollars).toBeNull()
    expect(result.conclusiveThresholdBreach).toBe(false)
    expect(result.complete).toBe(false)
    expect(result.conclusion).toBe('unknown')
  })

  it('keeps finite-MAE legacy rows unverifiable without final-close provenance', () => {
    const rawLegacy = scan([
      { tradeId: 'legacy-raw', maxDrawdown: '-80.50' },
    ])
    expect(rawLegacy.trades[0]).toMatchObject({
      kind: 'legacy_unverifiable',
      isCloseTrade: null,
      completed: false,
      exact: false,
      providerMaeField: null,
      maeDollars: null,
      thresholdBreached: false,
    })
    expect(rawLegacy.complete).toBe(false)
    expect(rawLegacy.conclusion).toBe('unknown')
    expect(rawLegacy.conclusiveThresholdBreach).toBe(false)

    const normalizedLegacy = scan([
      { id: 'legacy-db', maxAdverseExcursion: -65 },
    ])
    expect(normalizedLegacy.trades[0]).toMatchObject({
      kind: 'legacy_unverifiable',
      completed: false,
      exact: false,
      providerMaeField: null,
      maeDollars: null,
    })
    expect(normalizedLegacy.canConcludeClean).toBe(false)
  })

  it('keeps an unmarked legacy row without finite MAE unverifiable and incomplete', () => {
    const result = scan([
      { tradeId: 'legacy-unknown', closedAt: '2026-07-20T14:00:00Z' },
    ])

    expect(result.trades[0]).toMatchObject({
      kind: 'legacy_unverifiable',
      isCloseTrade: null,
      completed: false,
      exact: false,
      maeDollars: null,
    })
    expect(result.issues.map(issue => issue.code)).toContain('legacy_unverifiable')
    expect(result.complete).toBe(false)
    expect(result.conclusion).toBe('unknown')
  })

  it('treats a null close marker as legacy, not as an explicit partial close', () => {
    const result = scan([
      { tradeId: 'legacy-null', isCloseTrade: null, maxDrawdown: -90 },
    ])

    expect(result.trades[0]).toMatchObject({
      kind: 'legacy_unverifiable',
      isCloseTrade: null,
      completed: false,
      exact: false,
      maeDollars: null,
    })
    expect(result.conclusiveThresholdBreach).toBe(false)
    expect(result.conclusion).toBe('unknown')
  })
})

describe('scanDeepchartsTradeHistoryMae — aliases, conflicts, and completeness', () => {
  it('prefers an attached raw provider maxDrawdown over a stale normalized value', () => {
    const result = scan([
      {
        tradeId: 'raw-wins',
        isCloseTrade: true,
        maxAdverseExcursion: -999,
        webhookPayload: {
          trade: { isCloseTrade: true, maxDrawdown: -45 },
        },
      },
    ])

    expect(result.trades[0]).toMatchObject({
      providerMaeField: 'webhookPayload.trade.maxDrawdown',
      maeDollars: 45,
      exact: true,
      thresholdBreached: false,
    })
    expect(result.conclusion).toBe('clean')
  })

  it('accepts matching lower/Pascal aliases with opposite signs', () => {
    const result = scan([
      {
        tradeId: 'matching-aliases',
        isCloseTrade: true,
        maxDrawdown: -125,
        MaxDrawdown: 125,
      },
    ])

    expect(result.trades[0].maeDollars).toBe(125)
    expect(result.trades[0].exact).toBe(true)
    expect(result.issues).toEqual([])
  })

  it('fails closed when provider MAE aliases conflict', () => {
    const result = scan([
      {
        tradeId: 'conflict',
        isCloseTrade: true,
        maxDrawdown: -125,
        MaxDrawdown: -500,
      },
    ])

    expect(result.trades[0].maeDollars).toBeNull()
    expect(result.trades[0].exact).toBe(false)
    expect(result.issues.map(issue => issue.code)).toContain('conflicting_provider_mae')
    expect(result.conclusiveThresholdBreach).toBe(false)
    expect(result.conclusion).toBe('unknown')
  })

  it('fails closed when duplicate final rows for one provider trade disagree', () => {
    const result = scan([
      { tradeId: 'duplicate-final', isCloseTrade: true, maxDrawdown: -80 },
      { tradeId: 'duplicate-final', isCloseTrade: true, maxDrawdown: -500 },
    ])

    expect(result.trades).toHaveLength(2)
    expect(result.trades.every(trade =>
      trade.issues.includes('conflicting_duplicate_final_mae')
      && trade.exact === false
      && trade.maeDollars == null
      && trade.thresholdBreached === false
    )).toBe(true)
    expect(result.coverage.invalidMaeRecordCount).toBe(2)
    expect(result.conclusiveThresholdBreach).toBe(false)
    expect(result.conclusion).toBe('unknown')
  })

  it('allows partial plus final rows and identical duplicate finals for one trade id', () => {
    const result = scan([
      { tradeId: 'same-trade', isCloseTrade: false, maxDrawdown: -999 },
      { tradeId: 'same-trade', isCloseTrade: true, maxDrawdown: -125 },
      { tradeId: 'same-trade', isCloseTrade: true, maxDrawdown: 125 },
    ])

    expect(result.issues.map(issue => issue.code)).not.toContain('conflicting_duplicate_final_mae')
    expect(result.trades[0]).toMatchObject({ completed: false, exact: false })
    expect(result.trades.slice(1).every(trade => trade.exact && trade.thresholdBreached)).toBe(true)
    expect(result.conclusiveThresholdBreach).toBe(true)
  })

  it('fails closed for invalid or conflicting close markers', () => {
    const invalid = scan([
      { tradeId: 'string-marker', isCloseTrade: 'false', maxDrawdown: -500 },
    ])
    expect(invalid.trades[0]).toMatchObject({
      kind: 'invalid_record',
      completed: false,
      exact: false,
      maeDollars: null,
    })
    expect(invalid.issues.map(issue => issue.code)).toContain('invalid_close_marker')

    const conflicting = scan([
      {
        tradeId: 'marker-conflict',
        isCloseTrade: true,
        IsCloseTrade: false,
        maxDrawdown: -500,
      },
    ])
    expect(conflicting.issues.map(issue => issue.code)).toContain('conflicting_close_markers')
    expect(conflicting.conclusiveThresholdBreach).toBe(false)
  })

  it('reports an exact breach even when another row remains incomplete', () => {
    const result = scan([
      { tradeId: 'breach', isCloseTrade: true, maxDrawdown: -150 },
      { tradeId: 'missing', isCloseTrade: true, maxDrawdown: null },
    ])

    expect(result.complete).toBe(false)
    expect(result.conclusiveThresholdBreach).toBe(true)
    expect(result.canConcludeClean).toBe(false)
    expect(result.conclusion).toBe('threshold_breached')
    expect(result.breachingTradeIds).toEqual(['breach'])
  })

  it('keeps an empty history and invalid threshold unknown', () => {
    const empty = scan([])
    expect(empty.complete).toBe(false)
    expect(empty.maxExactMaeDollars).toBeNull()
    expect(empty.conclusion).toBe('unknown')

    const invalidThreshold = scan([
      { tradeId: 'exact', isCloseTrade: true, maxDrawdown: -500 },
    ], 0)
    expect(invalidThreshold.thresholdDollars).toBeNull()
    expect(invalidThreshold.complete).toBe(true)
    expect(invalidThreshold.conclusiveThresholdBreach).toBe(false)
    expect(invalidThreshold.canConcludeClean).toBe(false)
    expect(invalidThreshold.conclusion).toBe('unknown')
    expect(invalidThreshold.issues.map(issue => issue.code)).toContain('invalid_threshold')
  })
})

describe('mapDeepchartsMaeToLogicalPositions', () => {
  it('allows explicit partial legs only when the full logical position has one exact final MAE', () => {
    const result = scan([
      { tradeId: 'partial-leg', isCloseTrade: false, maxDrawdown: -999 },
      { tradeId: 'final-leg', isCloseTrade: true, maxDrawdown: -125 },
    ])
    const mapping = mapDeepchartsMaeToLogicalPositions({
      scan: result,
      logicalPositions: [{ sourceTradeIds: ['partial-leg', 'final-leg'] }],
    })

    expect(mapping).toMatchObject({
      complete: true,
      positionsMissingMae: 0,
      unmatchedRecordCount: 0,
    })
    expect(mapping.positions[0]).toMatchObject({ complete: true, maeDollars: 125 })
  })

  it('fails the entire mapping when a good final leg is collapsed with a malformed final leg', () => {
    const result = scan([
      { tradeId: 'good', isCloseTrade: true, maxDrawdown: -150 },
      { tradeId: 'bad', isCloseTrade: true, maxDrawdown: null },
    ])
    const mapping = mapDeepchartsMaeToLogicalPositions({
      scan: result,
      logicalPositions: [{ sourceTradeIds: ['good', 'bad'] }],
    })

    expect(mapping.complete).toBe(false)
    expect(mapping.positions[0].maeDollars).toBeNull()
    expect(mapping.issues.map(issue => issue.code)).toContain(
      'logical_source_trade_has_unverifiable_final',
    )
  })

  it('rejects missing provider ids, unmatched records, and duplicate final rows', () => {
    const missingId = scan([{ isCloseTrade: true, maxDrawdown: -150 }])
    const missingMapping = mapDeepchartsMaeToLogicalPositions({
      scan: missingId,
      logicalPositions: [{ sourceTradeIds: [null] }],
    })
    expect(missingId.coverage.missingTradeIdRecordCount).toBe(1)
    expect(missingMapping.complete).toBe(false)
    expect(missingMapping.unmatchedRecordCount).toBe(1)

    const duplicate = scan([
      { tradeId: 'dup', isCloseTrade: true, maxDrawdown: -150 },
      { tradeId: 'dup', isCloseTrade: true, maxDrawdown: -150 },
    ])
    const duplicateMapping = mapDeepchartsMaeToLogicalPositions({
      scan: duplicate,
      logicalPositions: [{ sourceTradeIds: ['dup'] }],
    })
    expect(duplicate.coverage.duplicateFinalRecordCount).toBe(2)
    expect(duplicateMapping.complete).toBe(false)
    expect(duplicateMapping.issues.map(issue => issue.code)).toContain(
      'logical_source_trade_has_duplicate_finals',
    )
  })
})
