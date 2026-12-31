import { describe, expect, it } from 'vitest'

import {
  assessDeepchartsDrawdownStatus,
  boundProviderRecordsToCycle,
  compareRedisStreamIds,
  deepchartsMaeBreachApplies,
  inspectWealthchartsThresholdFrame,
  maxRedisStreamId,
  parseRedisStreamId,
  providerContractedHoldEvidenceComplete,
  resolveDeepchartsHistoryWindow,
  resolveProviderOpenPositionEvidence,
  summarizeProviderFillDays,
  summarizeProviderCyclePnl,
  scanVerifiedFillOpenPositions,
  validateDeepchartsConductRows,
} from '@/lib/payout-provider-evidence'

describe('resolveDeepchartsHistoryWindow', () => {
  it('requests the real cycle boundary even when the cycle is older than 90 days', () => {
    expect(resolveDeepchartsHistoryWindow({
      cycleAnchorIso: '2026-01-01T13:14:15.000Z',
      requestTimeIso: '2026-07-20T18:00:00.000Z',
    })).toEqual({
      startIso: '2026-01-01T13:14:15.000Z',
      boundaryVerified: true,
    })
  })

  it('marks its 90-day fallback as unverified when the cycle anchor is unusable', () => {
    expect(resolveDeepchartsHistoryWindow({
      cycleAnchorIso: null,
      requestTimeIso: '2026-07-20T18:00:00.000Z',
    })).toEqual({
      startIso: '2026-04-21T18:00:00.000Z',
      boundaryVerified: false,
    })
  })
})

describe('providerContractedHoldEvidenceComplete', () => {
  it('allows a complete WealthCharts ledger to prove holds without session pairing', () => {
    expect(providerContractedHoldEvidenceComplete({
      provider: 'wealthcharts',
      wealthchartsFillLedgerVerified: true,
      pairingComplete: false,
    })).toBe(true)
  })

  it('still requires pairing for Tradesea hold evidence', () => {
    expect(providerContractedHoldEvidenceComplete({
      provider: 'tradesea',
      tradeseaFillLedgerVerified: true,
      fillFetchSucceeded: true,
      fillsTruncated: false,
      fillQualityComplete: true,
      pairingComplete: false,
    })).toBe(false)
  })

  it('requires the clean TradeSea boundary watermark even when rows pair', () => {
    const base = {
      provider: 'tradesea' as const,
      fillFetchSucceeded: true,
      fillsTruncated: false,
      fillQualityComplete: true,
      pairingComplete: true,
    }
    expect(providerContractedHoldEvidenceComplete(base)).toBe(false)
    expect(providerContractedHoldEvidenceComplete({
      ...base,
      tradeseaFillLedgerVerified: true,
    })).toBe(true)
  })

  it('requires DeepCharts rows from a verified cycle boundary with valid timestamps', () => {
    const base = {
      provider: 'volumetrica' as const,
      deepchartsTradeHistoryFetchSucceeded: true,
      deepchartsTradeHistoryTruncated: false,
      deepchartsTradeHistoryStartBoundaryVerified: true,
      deepchartsInvalidTradeTimestampCount: 0,
      deepchartsCycleTradeRecordCount: 2,
    }
    expect(providerContractedHoldEvidenceComplete(base)).toBe(true)
    expect(providerContractedHoldEvidenceComplete({
      ...base,
      deepchartsInvalidTradeTimestampCount: 1,
    })).toBe(false)
    expect(providerContractedHoldEvidenceComplete({
      ...base,
      deepchartsInexactTradeTimestampCount: 1,
    })).toBe(false)
    expect(providerContractedHoldEvidenceComplete({
      ...base,
      deepchartsInvalidTradeRecordCount: 1,
    })).toBe(false)
  })
})

describe('deepchartsMaeBreachApplies', () => {
  it('never auto-denies from an exact MAE row found only in a fallback window', () => {
    expect(deepchartsMaeBreachApplies({
      exactCycleBoundaryValid: false,
      conclusiveThresholdBreach: true,
      breachingTradeIds: ['t-1'],
      completelyMappedTradeIds: ['t-1'],
      conductSeverity: 'deny',
    })).toBe(false)
  })

  it('preserves a proven in-cycle breach despite unrelated incomplete history', () => {
    expect(deepchartsMaeBreachApplies({
      exactCycleBoundaryValid: true,
      conclusiveThresholdBreach: true,
      breachingTradeIds: ['t-1'],
      completelyMappedTradeIds: ['t-1'],
      conductSeverity: 'deny',
    })).toBe(true)
  })

  it('preserves the breach when only UNRELATED rows failed to map', () => {

    expect(deepchartsMaeBreachApplies({
      exactCycleBoundaryValid: true,
      conclusiveThresholdBreach: true,
      breachingTradeIds: ['t-1'],
      completelyMappedTradeIds: ['t-1', 't-2'],
      conductSeverity: 'deny',
    })).toBe(true)
  })

  it('never auto-denies when a BREACHING row itself failed to map', () => {
    expect(deepchartsMaeBreachApplies({
      exactCycleBoundaryValid: true,
      conclusiveThresholdBreach: true,
      breachingTradeIds: ['t-1', 't-9'],
      completelyMappedTradeIds: ['t-1'],
      conductSeverity: 'deny',
    })).toBe(false)
  })

  it('never auto-denies without at least one scanner-proved breaching trade id', () => {
    expect(deepchartsMaeBreachApplies({
      exactCycleBoundaryValid: true,
      conclusiveThresholdBreach: true,
      breachingTradeIds: [],
      completelyMappedTradeIds: ['t-1'],
      conductSeverity: 'deny',
    })).toBe(false)
  })

  it('never auto-denies when refreshed conduct severity did not reach deny', () => {
    expect(deepchartsMaeBreachApplies({
      exactCycleBoundaryValid: true,
      conclusiveThresholdBreach: true,
      breachingTradeIds: ['t-1'],
      completelyMappedTradeIds: ['t-1'],
      conductSeverity: 'warn',
    })).toBe(false)
  })
})

describe('boundProviderRecordsToCycle', () => {
  it('keeps only close events inside the exact cycle and reports every exclusion', () => {
    const result = boundProviderRecordsToCycle({
      records: [
        { id: 'before', closedAt: '2026-07-01T11:59:59.999Z' },
        { id: 'start', closedAt: '2026-07-01T12:00:00.000Z' },
        { id: 'end', closedAt: '2026-07-20T18:00:00.000Z' },
        { id: 'after', closedAt: '2026-07-20T18:00:00.001Z' },
        { id: 'bad', closedAt: null },
      ],
      cycleStartIso: '2026-07-01T12:00:00.000Z',
      cycleEndIso: '2026-07-20T18:00:00.000Z',
      closedAt: row => row.closedAt,
    })

    expect(result.records.map(row => row.id)).toEqual(['start', 'end'])
    expect(result).toMatchObject({
      boundaryValid: true,
      invalidTimestampCount: 1,
      beforeCycleCount: 1,
      afterCycleCount: 1,
    })
  })

  it('never treats an invalid cycle boundary as an empty clean history', () => {
    expect(boundProviderRecordsToCycle({
      records: [{ closedAt: '2026-07-10T00:00:00Z' }],
      cycleStartIso: null,
      cycleEndIso: '2026-07-20T00:00:00Z',
      closedAt: row => row.closedAt,
    })).toMatchObject({
      records: [],
      boundaryValid: false,
      invalidTimestampCount: 1,
    })
  })

  it('excludes parseable session dates from an exact payout-cycle bound', () => {
    const result = boundProviderRecordsToCycle({
      records: [
        { id: 'exact', closedAt: '2026-07-20T14:00:00.000Z', exact: true },
        { id: 'session', closedAt: '2026-07-20T00:00:00.000Z', exact: false },
      ],
      cycleStartIso: '2026-07-20T00:00:00.000Z',
      cycleEndIso: '2026-07-20T18:00:00.000Z',
      closedAt: row => row.closedAt,
      timestampExact: row => row.exact,
    })

    expect(result.records.map(row => row.id)).toEqual(['exact'])
    expect(result.inexactTimestampCount).toBe(1)
  })
})

describe('validateDeepchartsConductRows', () => {
  const valid = {
    tradeId: 'trade-1',
    symbol: 'MESU6',
    side: 'BUY' as const,
    quantity: 2,
    entryPrice: 6000,
    exitPrice: 6001,
    grossPnl: 10,
    netPnl: 8.5,
    openedAt: '2026-07-20T14:00:00.000Z',
    closedAt: '2026-07-20T14:01:00.000Z',
    openedAtPrecision: 'exact' as const,
    closedAtPrecision: 'exact' as const,
  }

  it('accepts only canonical finite rows with exact provider instants', () => {
    expect(validateDeepchartsConductRows([valid])).toMatchObject({
      complete: true,
      invalidRowCount: 0,
      validRows: [valid],
    })
  })

  it('counts every required malformed field without coercing null P&L/prices to zero', () => {
    const result = validateDeepchartsConductRows([
      { ...valid, symbol: '', side: null, quantity: 0 },
      { ...valid, entryPrice: null, exitPrice: Number.NaN, grossPnl: null, netPnl: 'bad' as any },
      { ...valid, openedAtPrecision: 'session_date' as const },
    ])

    expect(result.validRows).toEqual([])
    expect(result).toMatchObject({
      complete: false,
      invalidRowCount: 3,
      invalidSymbolCount: 1,
      invalidSideCount: 1,
      invalidQuantityCount: 1,
      invalidPriceCount: 1,
      invalidPnlCount: 1,
      inexactTimestampCount: 1,
    })
  })
})

describe('assessDeepchartsDrawdownStatus', () => {
  it('accepts only direct ENABLED/FAILED risk-engine states as complete', () => {
    expect(assessDeepchartsDrawdownStatus({
      accountFetchSucceeded: true,
      providerStatus: 1,
    })).toEqual({
      complete: true,
      breached: false,
      providerStatus: 1,
      source: 'provider_risk_status',
    })
    expect(assessDeepchartsDrawdownStatus({
      accountFetchSucceeded: true,
      providerStatus: 4,
    })).toMatchObject({ complete: true, breached: true, source: 'provider_risk_status' })
  })

  it.each([0, 2, 8, null, 'bad'])('keeps provider status %s unverifiable', status => {
    expect(assessDeepchartsDrawdownStatus({
      accountFetchSucceeded: true,
      providerStatus: status,
    })).toMatchObject({ complete: false, breached: false, source: 'unavailable' })
  })

  it('does not trust a status value without a successful request-time provider read', () => {
    expect(assessDeepchartsDrawdownStatus({
      accountFetchSucceeded: false,
      providerStatus: 1,
    })).toMatchObject({ complete: false, breached: false })
  })
})

describe('resolveProviderOpenPositionEvidence', () => {
  it('uses a verified complete fill ledger as authoritative position state', () => {
    expect(resolveProviderOpenPositionEvidence({
      snapshotVerified: false,
      snapshotCount: null,
      reconstructedResidualCount: 2,
      fillLedgerVerified: true,
    })).toEqual({
      count: 2,
      verifiable: true,
      residualContradictsVerifiedFlat: false,
    })

    expect(resolveProviderOpenPositionEvidence({
      snapshotVerified: false,
      snapshotCount: null,
      reconstructedResidualCount: 0,
      fillLedgerVerified: true,
    })).toEqual({
      count: 0,
      verifiable: true,
      residualContradictsVerifiedFlat: false,
    })
  })

  it('keeps residual-only evidence unverifiable', () => {
    expect(resolveProviderOpenPositionEvidence({
      snapshotVerified: false,
      snapshotCount: null,
      reconstructedResidualCount: 2,
    })).toEqual({
      count: 0,
      verifiable: false,
      residualContradictsVerifiedFlat: false,
    })
  })

})

describe('scanVerifiedFillOpenPositions', () => {
  it('nets executions by exact contract and reports remaining exposure', () => {
    expect(scanVerifiedFillOpenPositions([
      { symbol: 'CM.MESU6', side: 'BUY', quantity: 2, fillTime: '2026-07-20T15:00:00Z' },
      { symbol: 'CM.MESU6', side: 'SELL', quantity: 1, fillTime: '2026-07-20T15:01:00Z' },
      { symbol: 'CM.NQU6', side: 'SELL', quantity: 1, fillTime: '2026-07-20T15:02:00Z' },
      { symbol: 'CM.NQU6', side: 'BUY', quantity: 1, fillTime: '2026-07-20T15:03:00Z' },
    ])).toEqual({
      complete: true,
      openPositionCount: 1,
      openPositions: [{ symbol: 'CM.MESU6', netQuantity: 1 }],
      invalidFillCount: 0,
    })
  })

  it('keeps malformed execution evidence unknown instead of assuming flat', () => {
    expect(scanVerifiedFillOpenPositions([
      { symbol: 'CM.MESU6', side: null, quantity: 1, fillTime: '2026-07-20T15:00:00Z' },
    ])).toEqual({
      complete: false,
      openPositionCount: null,
      openPositions: [],
      invalidFillCount: 1,
    })
  })
})

describe('summarizeProviderCyclePnl', () => {
  it('sums a complete cycle in integer cents', () => {
    expect(summarizeProviderCyclePnl([
      { netPnl: 100.12 },
      { netPnl: -20.05 },
      { netPnl: 0 },
    ])).toEqual({
      complete: true,
      fillCount: 3,
      missingNetPnlCount: 0,
      totalNetPnlCents: 8_007,
    })
  })

  it('keeps an empty or partial cycle unknown instead of fabricating zero', () => {
    expect(summarizeProviderCyclePnl([])).toMatchObject({ complete: false, totalNetPnlCents: null })
    expect(summarizeProviderCyclePnl([{ netPnl: 25 }, { netPnl: null }])).toEqual({
      complete: false,
      fillCount: 2,
      missingNetPnlCount: 1,
      totalNetPnlCents: null,
    })
  })
})

describe('summarizeProviderFillDays', () => {
  it('uses the canonical 16:00 CT session boundary and sums fills in cents', () => {
    expect(summarizeProviderFillDays([
      { fillTime: '2026-07-20T20:59:00.000Z', netPnl: 80 },
      { fillTime: '2026-07-20T21:00:00.000Z', netPnl: 100 },
      { fillTime: '2026-07-21T14:00:00.000Z', netPnl: 40 },
    ], 130)).toEqual({
      complete: true,
      tradingDays: 2,
      winningDays: 1,
      invalidFillTimeCount: 0,
      dailyNetPnl: { '2026-07-20': 80, '2026-07-21': 140 },
    })
  })

  it('marks invalid timing evidence incomplete', () => {
    expect(summarizeProviderFillDays([{ fillTime: 'bad', netPnl: 150 }], 130)).toMatchObject({
      complete: false,
      invalidFillTimeCount: 1,
    })
  })
})

describe('inspectWealthchartsThresholdFrame', () => {
  it('ignores a local seed/reset row for vendor completeness', () => {
    expect(inspectWealthchartsThresholdFrame({
      balance: 50_000,
      equity: 50_000,
      liquidationThreshold: null,
      providerPayloadPresent: false,
    })).toEqual({ status: 'synthetic_ignored' })
  })

  it.each([0, -1, null])('rejects non-positive or missing provider threshold %s', threshold => {
    expect(inspectWealthchartsThresholdFrame({
      balance: 50_000,
      equity: 50_000,
      liquidationThreshold: threshold,
      providerPayloadPresent: true,
    })).toEqual({ status: 'missing' })
  })

  it('uses live equity rather than a lower realized balance', () => {
    expect(inspectWealthchartsThresholdFrame({
      balance: 48_999,
      equity: 49_100,
      liquidationThreshold: 49_000,
      providerPayloadPresent: true,
    })).toEqual({
      status: 'checked',
      riskValue: 49_100,
      threshold: 49_000,
      buffer: 100,
      breached: false,
    })
  })

  it('detects a breach when live equity crosses the line', () => {
    expect(inspectWealthchartsThresholdFrame({
      balance: 50_100,
      equity: 48_999,
      liquidationThreshold: 49_000,
      providerPayloadPresent: true,
    })).toMatchObject({ riskValue: 48_999, buffer: -1, breached: true })
  })

  it('falls back to balance only when equity is unavailable', () => {
    expect(inspectWealthchartsThresholdFrame({
      balance: 48_999,
      equity: null,
      liquidationThreshold: 49_000,
      providerPayloadPresent: true,
    })).toMatchObject({ riskValue: 48_999, breached: true })
  })
})

describe('Redis stream id ordering', () => {
  it('parses ids without losing bigint precision', () => {
    expect(parseRedisStreamId('1784572043544-9007199254740993')).toEqual({
      milliseconds: 1784572043544n,
      sequence: 9007199254740993n,
    })
  })

  it('orders the numeric sequence rather than lexically', () => {
    expect(compareRedisStreamIds('100-9', '100-10')).toBe(-1)
    expect(compareRedisStreamIds('101-0', '100-999')).toBe(1)
    expect(compareRedisStreamIds('bad', '100-1')).toBeNull()
    expect(maxRedisStreamId(['100-9', null, 'bad', '100-10', '99-999'])).toBe('100-10')
  })
})
