import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getAccountsByUserId: vi.fn(),
  getWealthchartsAccountEvidenceCheckpoint: vi.fn(),
  getWealthchartsAccountIngestLowerBound: vi.fn(),
  getWealthchartsFillsInWindow: vi.fn(),
  getWealthchartsUnresolvedQuarantineGapCount: vi.fn(),
  getTradeseaFillsInWindow: vi.fn(),
  getLatestTradeseaFillsIngestWatermark: vi.fn(),
  getVolAccount: vi.fn(),
  getVolHistoricalTrades: vi.fn(),
  normalizeVolTradeRow: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  getAccountsByUserId: mocks.getAccountsByUserId,
  getWealthchartsAccountEvidenceCheckpoint: mocks.getWealthchartsAccountEvidenceCheckpoint,
  getWealthchartsAccountIngestLowerBound: mocks.getWealthchartsAccountIngestLowerBound,
  getWealthchartsFillsInWindow: mocks.getWealthchartsFillsInWindow,
  getWealthchartsUnresolvedQuarantineGapCount: mocks.getWealthchartsUnresolvedQuarantineGapCount,
  getTradeseaFillsInWindow: mocks.getTradeseaFillsInWindow,
  getLatestTradeseaFillsIngestWatermark: mocks.getLatestTradeseaFillsIngestWatermark,
}))

vi.mock('@/lib/volumetrica', () => ({
  getSymbolMap: vi.fn(async () => new Map()),
  getAccount: mocks.getVolAccount,
  getHistoricalTrades: mocks.getVolHistoricalTrades,
  normalizeTradeRow: mocks.normalizeVolTradeRow,
}))

import {
  assembleSiblingPositionIntervals,
  captureDeepchartsSiblingRequestEvidence,
  deepchartsSiblingCaptureDrifted,
  resolveFrozenWcSiblingBoundary,
  resolveEvalTimeWcSiblingBoundary,
  rotateSiblingCandidatesForGeneration,
  WC_FILL_WINDOW_READER_LIMIT,
} from '@/lib/cross-account-positions'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const input = {
  userId: 'user-1',
  excludeAccountId: 'evaluated-account',
  windowStartIso: '2026-07-01T00:00:00.000Z',
  windowEndIso: '2026-07-20T00:00:00.000Z',
  expectedSiblingAccountIds: [] as string[],
  expectedSiblingAccounts: [] as Array<{
    accountId: string
    provider: string | null
    volumetricaAccountId: string | null
    externalAccountId: string | null
    status: string | null
    createdAt: string | null
    updatedAt: string | null
  }>,
}

describe('sibling account enumeration coverage', () => {
  beforeEach(() => {
    vi.useRealTimers()
    for (const mock of Object.values(mocks)) mock.mockReset()
    mocks.getWealthchartsFillsInWindow.mockResolvedValue([])
    mocks.getWealthchartsUnresolvedQuarantineGapCount.mockResolvedValue(0)
    mocks.getWealthchartsAccountEvidenceCheckpoint.mockResolvedValue(null)
    mocks.getTradeseaFillsInWindow.mockResolvedValue([])
    mocks.getLatestTradeseaFillsIngestWatermark.mockResolvedValue(null)
    mocks.getVolAccount.mockResolvedValue({
      success: true,
      data: { positionsFieldPresent: true, positions: [] },
    })
    mocks.getVolHistoricalTrades.mockResolvedValue({
      success: true,
      data: [],
    })
    mocks.normalizeVolTradeRow.mockImplementation(row => row)
  })

  it('scans DeepCharts from account creation instead of assuming a three-day pre-window limit', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-15T00:00:00.000Z'))
    mocks.getAccountsByUserId.mockResolvedValue([
      {
        id: 'evaluated-account',
        createdAt: '2026-06-01T00:00:00.000Z',
        provider: 'wealthcharts',
      },
      {
        id: 'deepcharts-sibling',
        createdAt: '2026-05-01T00:00:00.000Z',
        cycleStartedAt: '2026-05-01T00:00:00.000Z',
        provider: 'volumetrica',
        volumetricaAccountId: 'vol-sibling-1',
      },
    ])
    mocks.getVolHistoricalTrades.mockResolvedValue({
      success: true,
      data: [{
        symbol: 'ES',
        side: 'SELL',
        quantity: 1,
        openedAt: '2026-06-20T14:00:00.000Z',
        closedAt: '2026-07-05T14:00:00.000Z',
        openedAtPrecision: 'exact',
        closedAtPrecision: 'exact',
      }],
    })

    const result = await assembleSiblingPositionIntervals({
      ...input,
      expectedSiblingAccountIds: ['deepcharts-sibling'],
      expectedSiblingAccounts: [{
        accountId: 'deepcharts-sibling',
        provider: 'volumetrica',
        volumetricaAccountId: 'vol-sibling-1',
        externalAccountId: null,
        status: 'active',
        createdAt: '2026-05-01T00:00:00.000Z',
        updatedAt: input.windowEndIso,
        cycleStartedAt: '2026-05-01T00:00:00.000Z',
      }],
    })

    expect(mocks.getVolHistoricalTrades).toHaveBeenCalledWith(
      'vol-sibling-1',
      '2026-05-01T00:00:00.000Z',
      '2026-08-15T00:00:00.000Z',
    )
    expect(result).toMatchObject({
      complete: true,
      intervals: [{
        accountId: 'deepcharts-sibling',
        symbol: 'ES',
        side: 'SELL',
        openedAt: '2026-06-20T14:00:00.000Z',
        closedAt: '2026-07-05T14:00:00.000Z',
      }],
    })
  })

  it('does not lose a request-open DeepCharts position that closes more than seven days later', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-15T00:00:00.000Z'))
    mocks.getAccountsByUserId.mockResolvedValue([
      { id: 'evaluated-account', provider: 'wealthcharts' },
      {
        id: 'deepcharts-sibling',
        createdAt: '2026-06-01T00:00:00.000Z',
        cycleStartedAt: '2026-06-01T00:00:00.000Z',
        provider: 'volumetrica',
        volumetricaAccountId: 'vol-sibling-2',
      },
    ])
    mocks.getVolHistoricalTrades.mockResolvedValue({
      success: true,
      data: [{
        symbol: 'NQ',
        side: 'BUY',
        quantity: 2,
        openedAt: '2026-07-19T12:00:00.000Z',
        closedAt: '2026-08-05T12:00:00.000Z',
        openedAtPrecision: 'exact',
        closedAtPrecision: 'exact',
      }],
    })

    const result = await assembleSiblingPositionIntervals({
      ...input,
      expectedSiblingAccountIds: ['deepcharts-sibling'],
      expectedSiblingAccounts: [{
        accountId: 'deepcharts-sibling',
        provider: 'volumetrica',
        volumetricaAccountId: 'vol-sibling-2',
        externalAccountId: null,
        status: 'active',
        createdAt: '2026-06-01T00:00:00.000Z',
        updatedAt: input.windowEndIso,
        cycleStartedAt: '2026-06-01T00:00:00.000Z',
      }],
    })

    expect(mocks.getVolHistoricalTrades.mock.calls[0]?.[2])
      .toBe('2026-08-15T00:00:00.000Z')
    expect(result.complete).toBe(true)
    expect(result.intervals).toEqual([
      expect.objectContaining({
        accountId: 'deepcharts-sibling',
        symbol: 'NQ',
        openedAt: '2026-07-19T12:00:00.000Z',
        closedAt: '2026-08-05T12:00:00.000Z',
      }),
    ])
  })

  it('never calls an empty post-request DeepCharts reset history clean', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      { id: 'evaluated-account', provider: 'wealthcharts' },
      {
        id: 'deepcharts-sibling',
        createdAt: '2026-06-01T00:00:00.000Z',
        cycleStartedAt: '2026-07-25T00:00:00.000Z',
        provider: 'volumetrica',
        volumetricaAccountId: 'vol-reset-after-request',
      },
    ])

    const result = await assembleSiblingPositionIntervals({
      ...input,
      expectedSiblingAccountIds: ['deepcharts-sibling'],
      expectedSiblingAccounts: [{
        accountId: 'deepcharts-sibling',
        provider: 'volumetrica',
        volumetricaAccountId: 'vol-reset-after-request',
        externalAccountId: null,
        status: 'active',
        createdAt: '2026-06-01T00:00:00.000Z',
        updatedAt: '2026-07-25T00:00:00.000Z',
        cycleStartedAt: '2026-07-25T00:00:00.000Z',
      }],
    })

    expect(result.complete).toBe(false)
    expect(result.blockingFailures).toContainEqual({
      accountId: 'deepcharts-sibling',
      reason: 'vol_paid_cycle_history_reset_after_request',
    })
  })

  it('records an exact legacy DeepCharts empty-history gap instead of treating a missing reset clock as flat', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      { id: 'evaluated-account', provider: 'wealthcharts' },
      {
        id: 'deepcharts-sibling',
        createdAt: '2026-06-01T00:00:00.000Z',
        cycleStartedAt: null,
        provider: 'volumetrica',
        volumetricaAccountId: 'vol-missing-reset-clock',
      },
    ])

    const result = await assembleSiblingPositionIntervals({
      ...input,
      payoutId: 'payout-legacy-dc-gap',
      payoutCreatedAt: input.windowEndIso,
      evalGeneration: 2,
      expectedSiblingAccountIds: ['deepcharts-sibling'],
      expectedSiblingAccounts: [{
        accountId: 'deepcharts-sibling',
        provider: 'volumetrica',
        volumetricaAccountId: 'vol-missing-reset-clock',
        externalAccountId: null,
        status: 'active',
        createdAt: '2026-06-01T00:00:00.000Z',
        updatedAt: input.windowEndIso,
        cycleStartedAt: null,
      }],
    })

    expect(result.complete).toBe(false)
    expect(result.intervals).toEqual([])
    expect(result.blockingFailures).toEqual([{
      accountId: 'deepcharts-sibling',
      reason: 'vol_request_boundary_reset_state_unverified',
    }])
    expect(
      result.evidenceReceipt?.legacyDeepchartsHistoryGapProofs,
    ).toEqual([
      expect.objectContaining({
        accountId: 'deepcharts-sibling',
        proofGeneration: 2,
        cycleAnchorState: 'missing',
        frozenRequestEvidencePresent: false,
        accountPositionsFieldPresent: true,
        requestTimeOpenPositionCount: 0,
        historicalTradesFetchSucceeded: true,
        invalidHistoricalTradeCount: 0,
        retainedRequestWindowIntervalCount: 0,
      }),
    ])
  })

  it('retains positive DeepCharts sibling intervals when the legacy reset clock is missing', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      { id: 'evaluated-account', provider: 'wealthcharts' },
      {
        id: 'deepcharts-sibling',
        createdAt: '2026-06-01T00:00:00.000Z',
        cycleStartedAt: null,
        provider: 'volumetrica',
        volumetricaAccountId: 'vol-positive-without-clock',
      },
    ])
    mocks.getVolHistoricalTrades.mockResolvedValue({
      success: true,
      data: [{
        symbol: 'ES',
        side: 'SELL',
        quantity: 1,
        openedAt: '2026-07-10T14:00:00.000Z',
        closedAt: '2026-07-10T14:05:00.000Z',
        openedAtPrecision: 'exact',
        closedAtPrecision: 'exact',
      }],
    })

    const result = await assembleSiblingPositionIntervals({
      ...input,
      payoutId: 'payout-legacy-dc-positive',
      payoutCreatedAt: input.windowEndIso,
      evalGeneration: 2,
      expectedSiblingAccountIds: ['deepcharts-sibling'],
      expectedSiblingAccounts: [{
        accountId: 'deepcharts-sibling',
        provider: 'volumetrica',
        volumetricaAccountId: 'vol-positive-without-clock',
        externalAccountId: null,
        status: 'active',
        createdAt: '2026-06-01T00:00:00.000Z',
        updatedAt: input.windowEndIso,
        cycleStartedAt: null,
      }],
    })

    expect(result.complete).toBe(false)
    expect(result.intervals).toEqual([
      expect.objectContaining({
        accountId: 'deepcharts-sibling',
        symbol: 'ES',
        side: 'SELL',
      }),
    ])
    expect(
      result.evidenceReceipt?.observedPositiveIntervals,
    ).toEqual(result.intervals)
    expect(
      result.evidenceReceipt?.legacyDeepchartsHistoryGapProofs,
    ).toEqual([])
  })

  it('uses an exact frozen DeepCharts sibling ledger after a later reset', async () => {
    const frozenInterval = {
      accountId: 'deepcharts-sibling',
      symbol: 'MNQ',
      side: 'SELL' as const,
      quantity: 1,
      openedAt: '2026-07-10T14:00:00.000Z',
      closedAt: input.windowEndIso,
    }
    mocks.getAccountsByUserId.mockResolvedValue([
      { id: 'evaluated-account', provider: 'wealthcharts' },
      {
        id: 'deepcharts-sibling',
        createdAt: '2026-06-01T00:00:00.000Z',
        cycleStartedAt: '2026-07-25T00:00:00.000Z',
        provider: 'volumetrica',
        volumetricaAccountId: 'vol-frozen',
      },
    ])

    const result = await assembleSiblingPositionIntervals({
      ...input,
      expectedSiblingAccountIds: ['deepcharts-sibling'],
      expectedSiblingAccounts: [{
        accountId: 'deepcharts-sibling',
        provider: 'volumetrica',
        volumetricaAccountId: 'vol-frozen',
        externalAccountId: null,
        status: 'active',
        createdAt: '2026-06-01T00:00:00.000Z',
        updatedAt: '2026-07-25T00:00:00.000Z',
        cycleStartedAt: '2026-07-25T00:00:00.000Z',
        deepchartsRequestEvidence: {
          v: 1,
          source: 'payout_submit_deepcharts_sibling_capture',
          binding: {
            evaluatedAccountId: 'evaluated-account',
            siblingAccountId: 'deepcharts-sibling',
            volumetricaAccountId: 'vol-frozen',
            siblingCreatedAt: '2026-06-01T00:00:00.000Z',
            windowStartIso: input.windowStartIso,
            coveredThroughIso: input.windowEndIso,
          },
          capture: {
            accountPositionsFieldPresent: true,
            historicalTradesFetchSucceeded: true,
            historicalTradeCount: 1,
            invalidHistoricalTradeCount: 0,
            stateFingerprint: 'a'.repeat(64),
            capturedAt: '2026-07-20T00:00:30.000Z',
          },
          intervals: [frozenInterval],
        },
      }],
    })

    expect(result.complete).toBe(true)
    expect(result.intervals).toEqual([frozenInterval])
    expect(mocks.getVolAccount).not.toHaveBeenCalled()
    expect(mocks.getVolHistoricalTrades).not.toHaveBeenCalled()
  })

  it('captures a frozen DeepCharts sibling proof from account creation through the request boundary', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-20T00:00:00.000Z'))
    mocks.getVolAccount.mockResolvedValue({
      success: true,
      data: {
        positionsFieldPresent: true,
        positions: [{
          symbolName: 'MES',
          quantity: -1,
          entryDateUtc: '2026-07-19T23:00:00.000Z',
        }],
      },
    })

    const captured = await captureDeepchartsSiblingRequestEvidence({
      evaluatedAccountId: 'evaluated-account',
      windowStartIso: input.windowStartIso,
      accounts: [{
        accountId: 'deepcharts-sibling',
        provider: 'volumetrica',
        volumetricaAccountId: 'vol-capture',
        status: 'active',
        createdAt: '2026-05-01T00:00:00.000Z',
        updatedAt: input.windowEndIso,
      }],
    })

    expect(captured.failures).toEqual([])
    expect(mocks.getVolHistoricalTrades).toHaveBeenCalledWith(
      'vol-capture',
      '2026-05-01T00:00:00.000Z',
      '2026-07-20T00:00:00.000Z',
      { retries: 0 },
    )
    expect(captured.proofs).toEqual([
      expect.objectContaining({
        binding: expect.objectContaining({
          siblingAccountId: 'deepcharts-sibling',
          coveredThroughIso: '2026-07-20T00:00:00.000Z',
        }),
        intervals: [{
          accountId: 'deepcharts-sibling',
          symbol: 'MES',
          side: 'SELL',
          quantity: 1,
          openedAt: '2026-07-19T23:00:00.000Z',
          closedAt: '2026-07-20T00:00:00.000Z',
        }],
      }),
    ])
  })

  it('rejects DeepCharts sibling activity after the preallocated payout boundary', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-20T00:00:05.000Z'))
    mocks.getVolHistoricalTrades.mockResolvedValue({
      success: true,
      data: [{
        symbol: 'MES',
        side: 'BUY',
        quantity: 1,
        openedAt: '2026-07-20T00:00:01.000Z',
        closedAt: '2026-07-20T00:00:02.000Z',
        openedAtPrecision: 'exact',
        closedAtPrecision: 'exact',
      }],
    })

    const captured = await captureDeepchartsSiblingRequestEvidence({
      evaluatedAccountId: 'evaluated-account',
      windowStartIso: input.windowStartIso,
      requestBoundaryIso: input.windowEndIso,
      accounts: [{
        accountId: 'deepcharts-sibling',
        provider: 'volumetrica',
        volumetricaAccountId: 'vol-raced',
        status: 'active',
        createdAt: '2026-05-01T00:00:00.000Z',
        updatedAt: input.windowEndIso,
      }],
    })

    expect(captured.proofs).toEqual([])
    expect(captured.failures).toEqual([{
      accountId: 'deepcharts-sibling',
      reason: 'vol_activity_after_request_boundary',
    }])
  })

  it('refuses to insert a DeepCharts proof captured too far after its request boundary', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-20T00:05:00.001Z'))

    const captured = await captureDeepchartsSiblingRequestEvidence({
      evaluatedAccountId: 'evaluated-account',
      windowStartIso: input.windowStartIso,
      requestBoundaryIso: input.windowEndIso,
      accounts: [{
        accountId: 'deepcharts-sibling',
        provider: 'volumetrica',
        volumetricaAccountId: 'vol-late-proof',
        status: 'active',
        createdAt: '2026-05-01T00:00:00.000Z',
        updatedAt: input.windowEndIso,
      }],
    })

    expect(captured.proofs).toEqual([])
    expect(captured.failures).toEqual([{
      accountId: 'deepcharts-sibling',
      reason: 'vol_request_capture_latency_exceeded',
    }])
  })

  it('detects a sibling-only state change between the initial and final captures', () => {
    const proof = {
      v: 1 as const,
      source: 'payout_submit_deepcharts_sibling_capture' as const,
      binding: {
        evaluatedAccountId: 'evaluated-account',
        siblingAccountId: 'deepcharts-sibling',
        volumetricaAccountId: 'vol-race',
        siblingCreatedAt: '2026-05-01T00:00:00.000Z',
        windowStartIso: input.windowStartIso,
        coveredThroughIso: input.windowEndIso,
      },
      capture: {
        accountPositionsFieldPresent: true as const,
        historicalTradesFetchSucceeded: true as const,
        historicalTradeCount: 0,
        invalidHistoricalTradeCount: 0 as const,
        stateFingerprint: 'a'.repeat(64),
        capturedAt: input.windowEndIso,
      },
      intervals: [],
    }
    expect(deepchartsSiblingCaptureDrifted(
      [proof],
      [{
        ...proof,
        capture: {
          ...proof.capture,
          stateFingerprint: 'b'.repeat(64),
        },
      }],
    )).toBe(true)
    expect(deepchartsSiblingCaptureDrifted([proof], [proof])).toBe(false)
  })

  it('uses a frozen WC sibling cursor only for its exact payout boundary', () => {
    const frozen = {
      requestBoundaryCreatedAt: input.windowEndIso,
      endCursor: '300-0',
      retainedFirstCursorAtProof: '100-0',
      continuousSinceCursorAtProof: '50-0',
      ingestPrefixVerified: true,
      verifiedAt: '2026-07-20T00:00:01.000Z',
    }
    expect(resolveFrozenWcSiblingBoundary(
      frozen,
      input.windowEndIso,
    )).toEqual({
      endCursor: '300-0',
      retainedFirstCursor: '50-0',
      source: 'frozen_sibling_request_cursor',
    })
    expect(resolveFrozenWcSiblingBoundary(
      frozen,
      '2026-07-20T00:00:00.001Z',
    )).toBeNull()
    expect(resolveFrozenWcSiblingBoundary(
      { ...frozen, ingestPrefixVerified: false },
      input.windowEndIso,
    )).toBeNull()
    expect(resolveFrozenWcSiblingBoundary(
      {
        ...frozen,
        verifiedAt: '2026-07-19T23:59:59.999Z',
      },
      input.windowEndIso,
    )).toBeNull()
    expect(resolveFrozenWcSiblingBoundary(
      {
        ...frozen,
        verifiedAt: '2026-07-20T00:05:00.001Z',
      },
      input.windowEndIso,
    )).toBeNull()
    expect(resolveFrozenWcSiblingBoundary(
      {
        ...frozen,
        continuousSinceCursorAtProof: '301-0',
      },
      input.windowEndIso,
    )).toBeNull()
  })

  it('does not interpret the DB helper fail-soft empty list as a proven clean scan', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([])

    const result = await assembleSiblingPositionIntervals(input)

    expect(result.complete).toBe(false)
    expect(result.accountsScanned).toBe(0)
    expect(result.skipped).toContainEqual({
      accountId: 'evaluated-account',
      reason: 'account_enumeration_unverified',
    })
  })

  it('keeps a legacy payout pending when no frozen sibling universe exists', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([{
      id: 'evaluated-account',
      createdAt: '2026-06-01T00:00:00.000Z',
      provider: 'wealthcharts',
    }])

    const result = await assembleSiblingPositionIntervals({
      userId: input.userId,
      excludeAccountId: input.excludeAccountId,
      windowStartIso: input.windowStartIso,
      windowEndIso: input.windowEndIso,
    })

    expect(result.complete).toBe(false)
    expect(result.blockingFailures).toContainEqual({
      accountId: '*',
      reason: 'legacy_sibling_universe_unfrozen',
    })
  })

  it('can prove there are no siblings only when the evaluated account is enumerated', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([{
      id: 'evaluated-account',
      createdAt: '2026-06-01T00:00:00.000Z',
      provider: 'wealthcharts',
    }])

    const result = await assembleSiblingPositionIntervals(input)

    expect(result).toMatchObject({
      complete: true,
      accountsScanned: 0,
      accountsWithPositions: 0,
      intervals: [],
      skipped: [],
    })
  })

  it('does not let a sibling frozen at submit disappear from a later live enumeration', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([{
      id: 'evaluated-account',
      createdAt: '2026-06-01T00:00:00.000Z',
      provider: 'wealthcharts',
    }])

    const result = await assembleSiblingPositionIntervals({
      ...input,
      expectedSiblingAccountIds: ['sibling-present-at-submit'],
    })

    expect(result).toMatchObject({
      complete: false,
      accountsConsidered: 1,
      accountsAttempted: 0,
      accountsScanned: 0,
      blockingFailures: [{
        accountId: 'sibling-present-at-submit',
        reason: 'frozen_sibling_missing_from_current_universe',
      }],
    })
  })

  it('scans a de-linked sibling from its frozen provider identity', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([{
      id: 'evaluated-account',
      createdAt: '2026-06-01T00:00:00.000Z',
      provider: 'wealthcharts',
    }])
    mocks.getLatestTradeseaFillsIngestWatermark.mockResolvedValue({
      id: 1,
      sourceFilename: 'fills_20260720.csv',
      dumpMtime: input.windowEndIso,
      fillRowCount: 0,
      ingestedAt: input.windowEndIso,
    })

    const result = await assembleSiblingPositionIntervals({
      ...input,
      expectedSiblingAccountIds: ['sibling-present-at-submit'],
      expectedSiblingAccounts: [{
        accountId: 'sibling-present-at-submit',
        provider: 'tradesea',
        volumetricaAccountId: 'tradesea:red-frozen',
        externalAccountId: 'red-frozen',
        status: 'active',
        createdAt: '2026-06-02T00:00:00.000Z',
        updatedAt: '2026-07-19T00:00:00.000Z',
      }],
    })

    expect(result).toMatchObject({
      complete: true,
      accountsConsidered: 1,
      accountsAttempted: 1,
      accountsScanned: 1,
      blockingFailures: [],
    })
    expect(mocks.getTradeseaFillsInWindow).toHaveBeenCalledWith(
      'red-frozen',
      expect.any(String),
      input.windowEndIso,
    )
  })

  it('uses the frozen request-time provider identity after a live account relink', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      {
        id: 'evaluated-account',
        createdAt: '2026-06-01T00:00:00.000Z',
        provider: 'wealthcharts',
      },
      {
        id: 'sibling-relinked',
        createdAt: '2026-06-02T00:00:00.000Z',
        provider: 'tradesea',
        externalAccountId: 'red-current-identity',
      },
    ])
    mocks.getLatestTradeseaFillsIngestWatermark.mockResolvedValue({
      id: 1,
      sourceFilename: 'fills_20260720.csv',
      dumpMtime: input.windowEndIso,
      fillRowCount: 0,
      ingestedAt: input.windowEndIso,
    })

    const result = await assembleSiblingPositionIntervals({
      ...input,
      expectedSiblingAccountIds: ['sibling-relinked'],
      expectedSiblingAccounts: [{
        accountId: 'sibling-relinked',
        provider: 'tradesea',
        volumetricaAccountId: 'tradesea:red-frozen-identity',
        externalAccountId: 'red-frozen-identity',
        status: 'active',
        createdAt: '2026-06-02T00:00:00.000Z',
        updatedAt: '2026-07-20T00:00:00.000Z',
      }],
    })

    expect(result.complete).toBe(true)
    expect(mocks.getTradeseaFillsInWindow).toHaveBeenCalledWith(
      'red-frozen-identity',
      expect.any(String),
      input.windowEndIso,
    )
    expect(mocks.getTradeseaFillsInWindow).not.toHaveBeenCalledWith(
      'red-current-identity',
      expect.any(String),
      input.windowEndIso,
    )
  })

  it('scans the union of the frozen and current sibling universes', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      {
        id: 'evaluated-account',
        createdAt: '2026-06-01T00:00:00.000Z',
        provider: 'wealthcharts',
      },
      {
        id: 'frozen-sibling',
        createdAt: '2026-06-02T00:00:00.000Z',
        provider: 'tradesea',
        externalAccountId: 'red-frozen',
      },
      {
        id: 'current-sibling',
        createdAt: '2026-06-03T00:00:00.000Z',
        provider: 'tradesea',
        externalAccountId: 'red-current',
      },
    ])
    mocks.getLatestTradeseaFillsIngestWatermark.mockResolvedValue({
      id: 1,
      sourceFilename: 'fills_20260720.csv',
      dumpMtime: input.windowEndIso,
      fillRowCount: 0,
      ingestedAt: input.windowEndIso,
    })

    const result = await assembleSiblingPositionIntervals({
      ...input,
      expectedSiblingAccountIds: ['frozen-sibling'],
    })

    expect(result).toMatchObject({
      complete: true,
      accountsConsidered: 2,
      accountsAttempted: 2,
      accountsScanned: 2,
      blockingFailures: [],
    })
    expect(mocks.getTradeseaFillsInWindow).toHaveBeenCalledTimes(2)
  })

  it('persists complete account proofs and reuses them while a later retry resolves the blocked tail', async () => {
    const siblingAccounts = [
      {
        id: 'evaluated-account',
        createdAt: '2026-06-01T00:00:00.000Z',
        provider: 'wealthcharts',
      },
      {
        id: 'sibling-ts',
        createdAt: '2026-06-02T00:00:00.000Z',
        provider: 'tradesea',
        externalAccountId: 'red-ts',
      },
      {
        id: 'sibling-wc',
        createdAt: '2026-06-03T00:00:00.000Z',
        provider: 'wealthcharts',
        externalAccountId: 'red-wc',
      },
    ]
    mocks.getAccountsByUserId.mockResolvedValue(siblingAccounts)
    mocks.getLatestTradeseaFillsIngestWatermark.mockResolvedValue({
      id: 1,
      sourceFilename: 'fills_20260720.csv',
      dumpMtime: input.windowEndIso,
      fillRowCount: 0,
      ingestedAt: input.windowEndIso,
    })
    const frozenAccounts = siblingAccounts.slice(1).map(account => ({
      accountId: account.id,
      provider: account.provider,
      volumetricaAccountId: null,
      externalAccountId: account.externalAccountId,
      status: 'active',
      createdAt: account.createdAt,
      updatedAt: input.windowEndIso,
    }))
    const boundInput = {
      ...input,
      payoutId: 'payout-progress',
      payoutCreatedAt: input.windowEndIso,
      expectedSiblingAccountIds: ['sibling-ts', 'sibling-wc'],
      expectedSiblingAccounts: frozenAccounts,
    }

    const first = await assembleSiblingPositionIntervals({
      ...boundInput,
      evalGeneration: 1,
    })
    expect(first.complete).toBe(false)
    expect(first.evidenceReceipt?.completeAccountProofs.map(
      proof => proof.accountId,
    )).toEqual(['sibling-ts'])
    expect(first.blockingFailures).toContainEqual({
      accountId: 'sibling-wc',
      reason: 'wc_request_boundary_unverified',
    })

    mocks.getWealthchartsAccountIngestLowerBound.mockResolvedValue({
      cursor: '100-0',
      observedAt: '2026-06-03T00:00:00.000Z',
      source: 'provider_account_added_event',
    })
    const second = await assembleSiblingPositionIntervals({
      ...boundInput,
      evalGeneration: 2,
      priorScanReceipt: first.evidenceReceipt,
      wealthchartsEvidenceEndCursor: '300-0',
      wealthchartsIngestPrefixVerified: true,
      wealthchartsRetainedFirstCursorAtProof: '50-0',
    })

    expect(second).toMatchObject({
      complete: true,
      accountsConsidered: 2,
      accountsAttempted: 1,
      accountsReused: 1,
      accountsScanned: 2,
      blockingFailures: [],
    })
    expect(second.evidenceReceipt).toMatchObject({
      complete: true,
      reusedAccountIds: ['sibling-ts'],
      scannedAccountIds: ['sibling-wc'],
    })
    expect(mocks.getTradeseaFillsInWindow).toHaveBeenCalledTimes(1)
  })

  it('preserves a retained legacy sibling identity when the live row is later deleted', async () => {
    const legacyBoundInput = {
      userId: input.userId,
      excludeAccountId: input.excludeAccountId,
      windowStartIso: input.windowStartIso,
      windowEndIso: input.windowEndIso,
      payoutId: 'payout-legacy-progress',
      payoutCreatedAt: input.windowEndIso,
    }
    mocks.getAccountsByUserId.mockResolvedValue([
      {
        id: 'evaluated-account',
        createdAt: '2026-06-01T00:00:00.000Z',
        provider: 'wealthcharts',
      },
      {
        id: 'legacy-sibling',
        createdAt: '2026-06-02T00:00:00.000Z',
        provider: 'tradesea',
        externalAccountId: 'red-legacy',
      },
    ])
    mocks.getLatestTradeseaFillsIngestWatermark.mockResolvedValue({
      id: 1,
      sourceFilename: 'fills_20260720.csv',
      dumpMtime: input.windowEndIso,
      fillRowCount: 0,
      ingestedAt: input.windowEndIso,
    })

    const first = await assembleSiblingPositionIntervals({
      ...legacyBoundInput,
      evalGeneration: 1,
    })
    expect(first.blockingFailures).toEqual([{
      accountId: '*',
      reason: 'legacy_sibling_universe_unfrozen',
    }])
    expect(first.evidenceReceipt?.completeAccountProofs).toEqual([
      expect.objectContaining({ accountId: 'legacy-sibling', intervals: [] }),
    ])

    mocks.getAccountsByUserId.mockResolvedValue([{
      id: 'evaluated-account',
      createdAt: '2026-06-01T00:00:00.000Z',
      provider: 'wealthcharts',
    }])
    const second = await assembleSiblingPositionIntervals({
      ...legacyBoundInput,
      evalGeneration: 2,
      priorScanReceipt: first.evidenceReceipt,
    })

    expect(second).toMatchObject({
      complete: false,
      accountsConsidered: 1,
      accountsAttempted: 0,
      accountsReused: 1,
      accountsScanned: 1,
      blockingFailures: [{
        accountId: '*',
        reason: 'legacy_sibling_universe_unfrozen',
      }],
    })
    expect(second.evidenceReceipt?.expectedAccounts).toEqual([
      expect.objectContaining({ accountId: 'legacy-sibling' }),
    ])
    expect(second.evidenceReceipt?.completeAccountProofs).toEqual([
      expect.objectContaining({ accountId: 'legacy-sibling', intervals: [] }),
    ])
  })

  it('rotates the first unresolved account by evaluator generation', () => {
    const accounts = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    expect(rotateSiblingCandidatesForGeneration(accounts, 1).map(a => a.id))
      .toEqual(['a', 'b', 'c'])
    expect(rotateSiblingCandidatesForGeneration(accounts, 2).map(a => a.id))
      .toEqual(['b', 'c', 'a'])
    expect(rotateSiblingCandidatesForGeneration(accounts, 3).map(a => a.id))
      .toEqual(['c', 'a', 'b'])

    const largeStable = Array.from(
      { length: 30 },
      (_, index) => ({ id: `account-${index}` }),
    )
    const firstAttemptAcrossRetries = new Set(
      Array.from(
        { length: largeStable.length },
        (_, index) =>
          rotateSiblingCandidatesForGeneration(
            largeStable,
            index + 1,
          )[0].id,
      ),
    )
    expect(firstAttemptAcrossRetries.size).toBe(30)
  })

  it('reports accounts created after the window as benign exclusions, not failures', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      {
        id: 'evaluated-account',
        createdAt: '2026-06-01T00:00:00.000Z',
        provider: 'wealthcharts',
      },
      {
        id: 'future-sibling',
        createdAt: '2026-07-21T00:00:00.000Z',
        provider: 'wealthcharts',
        externalAccountId: 'wc-future',
      },
    ])

    const result = await assembleSiblingPositionIntervals(input)

    expect(result).toMatchObject({
      complete: true,
      accountsConsidered: 0,
      accountsAttempted: 0,
      accountsScanned: 0,
      blockingFailures: [],
      skipped: [],
      excluded: [{
        accountId: 'future-sibling',
        reason: 'created_after_window',
      }],
    })
    expect(mocks.getWealthchartsFillsInWindow).not.toHaveBeenCalled()
  })

  it('retains positive WealthCharts intervals even when its pre-contract start boundary is unavailable', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      { id: 'evaluated-account', provider: 'volumetrica' },
      {
        id: 'old-wc-sibling',
        provider: 'wealthcharts',
        externalAccountId: 'wc-old',
        createdAt: '2026-06-01T00:00:00.000Z',
      },
    ])
    mocks.getWealthchartsAccountIngestLowerBound.mockResolvedValue(null)
    mocks.getWealthchartsFillsInWindow.mockResolvedValue([
      {
        providerTradeId: 'positive-uuid',
        movementType: 'EnterShort',
        movementQuantity: 1,
        orderQuantity: 1,
        fillTime: '2026-07-10T14:00:00.000Z',
        executionTimeVerified: true,
        symbol: 'CM.ESU6',
        redisMessageId: '200-0',
      },
      {
        providerTradeId: 'positive-uuid',
        movementType: 'ExitShort',
        movementQuantity: 1,
        orderQuantity: 1,
        fillTime: '2026-07-10T14:05:00.000Z',
        executionTimeVerified: true,
        symbol: 'CM.ESU6',
        redisMessageId: '201-0',
      },
    ])

    const result = await assembleSiblingPositionIntervals({
      ...input,
      payoutId: 'payout-positive-retention',
      payoutCreatedAt: input.windowEndIso,
      evalGeneration: 1,
      expectedSiblingAccountIds: ['old-wc-sibling'],
      expectedSiblingAccounts: [{
        accountId: 'old-wc-sibling',
        provider: 'wealthcharts',
        volumetricaAccountId: 'wealthcharts:wc-old',
        externalAccountId: 'wc-old',
        status: 'active',
        createdAt: '2026-06-01T00:00:00.000Z',
        updatedAt: input.windowEndIso,
      }],
      wealthchartsEvidenceEndCursor: '300-0',
      wealthchartsIngestPrefixVerified: true,
      wealthchartsRetainedFirstCursorAtProof: '100-0',
    })

    expect(result.complete).toBe(false)
    expect(result.blockingFailures).toContainEqual({
      accountId: 'old-wc-sibling',
      reason: 'wc_account_added_boundary_unverified',
    })
    expect(result.intervals).toEqual([
      expect.objectContaining({
        accountId: 'old-wc-sibling',
        side: 'SELL',
        openedAt: '2026-07-10T14:00:00.000Z',
        closedAt: '2026-07-10T14:05:00.000Z',
      }),
    ])
    expect(result.evidenceReceipt?.observedPositiveIntervals)
      .toEqual(result.intervals)
  })

  it('proves a WealthCharts sibling from its account-added cursor through the frozen request cutoff', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      {
        id: 'evaluated-account',
        createdAt: '2026-06-01T00:00:00.000Z',
        provider: 'wealthcharts',
      },
      {
        id: 'sibling-account',
        createdAt: '2026-06-02T00:00:00.000Z',
        provider: 'wealthcharts',
        externalAccountId: 'wc-sibling',
      },
    ])
    mocks.getWealthchartsAccountIngestLowerBound.mockResolvedValue({
      cursor: '100-0',
      observedAt: '2026-06-02T00:00:00.000Z',
      source: 'provider_account_added_event',
    })
    mocks.getWealthchartsFillsInWindow.mockResolvedValue([{
      providerTradeId: 'open-uuid',
      movementType: 'EnterShort',
      movementQuantity: 2,
      orderQuantity: 2,
      fillTime: '2026-07-10T15:00:00.000Z',
      executionTimeVerified: true,
      symbol: 'CM.ESU6',
      redisMessageId: '200-0',
    }])

    const result = await assembleSiblingPositionIntervals({
      ...input,
      wealthchartsEvidenceEndCursor: '300-0',
      wealthchartsIngestPrefixVerified: true,
      wealthchartsRetainedFirstCursorAtProof: '100-0',
    })

    expect(mocks.getWealthchartsUnresolvedQuarantineGapCount).toHaveBeenCalledWith(
      'wc-sibling',
      '100-0',
      '300-0',
    )
    expect(mocks.getWealthchartsFillsInWindow).toHaveBeenCalledWith(
      'wc-sibling',
      '1970-01-01T00:00:00.000Z',
      input.windowEndIso,
      { startExclusiveCursor: '100-0', endInclusiveCursor: '300-0' },
    )
    expect(result).toMatchObject({
      complete: true,
      accountsScanned: 1,
      accountsWithPositions: 1,
      skipped: [],
      intervals: [{
        accountId: 'sibling-account',
        symbol: 'ESU6',
        side: 'SELL',
        quantity: 2,
        openedAt: '2026-07-10T15:00:00.000Z',
        closedAt: input.windowEndIso,
      }],
    })
  })

  it('fails closed when the verified request cutoff was not supplied', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      { id: 'evaluated-account', provider: 'wealthcharts' },
      { id: 'sibling-account', provider: 'wealthcharts', externalAccountId: 'wc-sibling' },
    ])

    const result = await assembleSiblingPositionIntervals(input)

    expect(result.complete).toBe(false)
    expect(result.skipped).toContainEqual({
      accountId: 'sibling-account',
      reason: 'wc_request_boundary_unverified',
    })
    expect(mocks.getWealthchartsAccountIngestLowerBound).not.toHaveBeenCalled()
    expect(mocks.getWealthchartsFillsInWindow).not.toHaveBeenCalled()
  })

  it('fails closed when the account-added proof is missing or not before the request cursor', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      { id: 'evaluated-account', provider: 'wealthcharts' },
      { id: 'sibling-account', provider: 'wealthcharts', externalAccountId: 'wc-sibling' },
    ])
    mocks.getWealthchartsAccountIngestLowerBound.mockResolvedValue({
      cursor: '400-0',
      observedAt: '2026-07-21T00:00:00.000Z',
      source: 'provider_account_added_event',
    })

    const result = await assembleSiblingPositionIntervals({
      ...input,
      wealthchartsEvidenceEndCursor: '300-0',
      wealthchartsIngestPrefixVerified: true,
      wealthchartsRetainedFirstCursorAtProof: '100-0',
    })

    expect(result.complete).toBe(false)
    expect(result.skipped).toContainEqual({
      accountId: 'sibling-account',
      reason: 'wc_account_added_boundary_unverified',
    })
    expect(mocks.getWealthchartsFillsInWindow).toHaveBeenCalledWith(
      'wc-sibling',
      '1970-01-01T00:00:00.000Z',
      input.windowEndIso,
      { endInclusiveCursor: '300-0' },
    )
  })

  it('fails closed on an unresolved account or unknown-scope quarantine gap', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      { id: 'evaluated-account', provider: 'wealthcharts' },
      { id: 'sibling-account', provider: 'wealthcharts', externalAccountId: 'wc-sibling' },
    ])
    mocks.getWealthchartsAccountIngestLowerBound.mockResolvedValue({
      cursor: '100-0',
      observedAt: '2026-06-02T00:00:00.000Z',
      source: 'provider_account_added_event',
    })
    mocks.getWealthchartsUnresolvedQuarantineGapCount.mockResolvedValue(2)

    const result = await assembleSiblingPositionIntervals({
      ...input,
      wealthchartsEvidenceEndCursor: '300-0',
      wealthchartsIngestPrefixVerified: true,
      wealthchartsRetainedFirstCursorAtProof: '100-0',
    })

    expect(result.complete).toBe(false)
    expect(result.skipped).toContainEqual({
      accountId: 'sibling-account',
      reason: 'wc_unresolved_stream_gaps:2',
    })
    expect(mocks.getWealthchartsFillsInWindow).not.toHaveBeenCalled()
  })

  it('does not certify a truncated or structurally incomplete WealthCharts sibling ledger', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      { id: 'evaluated-account', provider: 'wealthcharts' },
      { id: 'sibling-account', provider: 'wealthcharts', externalAccountId: 'wc-sibling' },
    ])
    mocks.getWealthchartsAccountIngestLowerBound.mockResolvedValue({
      cursor: '100-0',
      observedAt: '2026-06-02T00:00:00.000Z',
      source: 'provider_account_added_event',
    })

    mocks.getWealthchartsFillsInWindow.mockResolvedValue(Array.from(
      { length: WC_FILL_WINDOW_READER_LIMIT },
      (_, index) => ({
        providerTradeId: null,
        movementType: 'EnterLong',
        movementQuantity: 1,
        fillTime: new Date(Date.parse('2026-07-01T00:00:00.000Z') + index).toISOString(),
        executionTimeVerified: true,
        symbol: 'CM.ESU6',
        redisMessageId: `${200 + index}-0`,
      }),
    ))

    const result = await assembleSiblingPositionIntervals({
      ...input,
      wealthchartsEvidenceEndCursor: '999999-0',
      wealthchartsIngestPrefixVerified: true,
      wealthchartsRetainedFirstCursorAtProof: '100-0',
    })

    expect(result.complete).toBe(false)
    expect(result.skipped).toEqual(expect.arrayContaining([
      { accountId: 'sibling-account', reason: 'fill_limit_truncated' },
      { accountId: 'sibling-account', reason: 'wc_provider_trade_groups_incomplete:0' },
    ]))
    expect(result.intervals).toEqual([])
  })

  it('fails closed when Redis had already trimmed past the sibling account boundary', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      { id: 'evaluated-account', provider: 'wealthcharts' },
      { id: 'sibling-account', provider: 'wealthcharts', externalAccountId: 'wc-sibling' },
    ])
    mocks.getWealthchartsAccountIngestLowerBound.mockResolvedValue({
      cursor: '100-0',
      observedAt: '2026-06-02T00:00:00.000Z',
      source: 'provider_account_added_event',
    })

    const result = await assembleSiblingPositionIntervals({
      ...input,
      wealthchartsEvidenceEndCursor: '300-0',
      wealthchartsIngestPrefixVerified: true,
      wealthchartsRetainedFirstCursorAtProof: '200-0',
    })

    expect(result.complete).toBe(false)
    expect(result.skipped).toContainEqual({
      accountId: 'sibling-account',
      reason: 'wc_retained_stream_boundary_unverified',
    })
    expect(mocks.getWealthchartsFillsInWindow).not.toHaveBeenCalled()
  })

  it('uses a per-account checkpoint to prove a flat sibling after live retention has moved', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      { id: 'evaluated-account', provider: 'wealthcharts' },
      { id: 'sibling-account', provider: 'wealthcharts', externalAccountId: 'wc-sibling' },
    ])
    mocks.getWealthchartsAccountIngestLowerBound.mockResolvedValue({
      cursor: '100-0',
      observedAt: '2026-06-02T00:00:00.000Z',
      source: 'provider_account_added_event',
    })
    mocks.getWealthchartsAccountEvidenceCheckpoint.mockResolvedValue({
      verifiedFromCursor: '50-0',
      verifiedThroughCursor: '350-0',
      stampedAt: '2026-07-21T00:00:00.000Z',
    })

    const result = await assembleSiblingPositionIntervals({
      ...input,
      wealthchartsEvidenceEndCursor: '300-0',

      wealthchartsIngestPrefixVerified: false,
      wealthchartsRetainedFirstCursorAtProof: null,
    })

    expect(result).toMatchObject({
      complete: true,
      accountsConsidered: 1,
      accountsAttempted: 1,
      accountsScanned: 1,
      accountsWithPositions: 0,
      blockingFailures: [],
      excluded: [],
      intervals: [],
    })
    expect(mocks.getWealthchartsFillsInWindow).toHaveBeenCalled()
  })

  it('falls back to a sufficient live interval when the checkpoint lookup fails', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      { id: 'evaluated-account', provider: 'wealthcharts' },
      { id: 'sibling-account', provider: 'wealthcharts', externalAccountId: 'wc-sibling' },
    ])
    mocks.getWealthchartsAccountIngestLowerBound.mockResolvedValue({
      cursor: '100-0',
      observedAt: '2026-06-02T00:00:00.000Z',
      source: 'provider_account_added_event',
    })
    mocks.getWealthchartsAccountEvidenceCheckpoint.mockRejectedValue(new Error('checkpoint db down'))

    const result = await assembleSiblingPositionIntervals({
      ...input,
      wealthchartsEvidenceEndCursor: '300-0',
      wealthchartsIngestPrefixVerified: true,
      wealthchartsRetainedFirstCursorAtProof: '50-0',
    })

    expect(result.complete).toBe(true)
    expect(result.accountsScanned).toBe(1)
    expect(result.blockingFailures).toEqual([])
    expect(mocks.getWealthchartsFillsInWindow).toHaveBeenCalled()
  })

  it('never bridges a disjoint checkpoint and live continuity interval', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      { id: 'evaluated-account', provider: 'wealthcharts' },
      { id: 'sibling-account', provider: 'wealthcharts', externalAccountId: 'wc-sibling' },
    ])
    mocks.getWealthchartsAccountIngestLowerBound.mockResolvedValue({
      cursor: '100-0',
      observedAt: '2026-06-02T00:00:00.000Z',
      source: 'provider_account_added_event',
    })
    mocks.getWealthchartsAccountEvidenceCheckpoint.mockResolvedValue({
      verifiedFromCursor: '50-0',
      verifiedThroughCursor: '150-0',
      stampedAt: '2026-07-10T00:00:00.000Z',
    })

    const result = await assembleSiblingPositionIntervals({
      ...input,
      wealthchartsEvidenceEndCursor: '300-0',
      wealthchartsIngestPrefixVerified: true,

      wealthchartsRetainedFirstCursorAtProof: '200-0',
    })

    expect(result.complete).toBe(false)
    expect(result.accountsScanned).toBe(0)
    expect(result.blockingFailures).toContainEqual({
      accountId: 'sibling-account',
      reason: 'wc_retained_stream_boundary_unverified',
    })
    expect(mocks.getWealthchartsFillsInWindow).not.toHaveBeenCalled()
  })
})

describe('tradesea sibling coverage via the B6 fills-ingest watermark', () => {
  const tradeseaSiblings = [
    { id: 'evaluated-account', provider: 'wealthcharts' },
    { id: 'sibling-ts', provider: 'tradesea', externalAccountId: 'red00000147' },
  ]
  const tsFill = (side: string, quantity: number, offsetMs: number, isClosing: boolean) => ({
    fillTime: new Date(Date.parse('2026-07-10T14:00:00.000Z') + offsetMs).toISOString(),
    symbol: 'ESU6',
    side,
    quantity,
    isClosing,
  })
  const freshWatermark = {
    id: 1,
    sourceFilename: 'fills_20260720.csv',
    dumpMtime: '2026-07-20T04:00:00.000Z',
    fillRowCount: 120,
    ingestedAt: '2026-07-20T04:05:00.000Z',
  }
  const staleWatermark = {
    ...freshWatermark,
    dumpMtime: '2026-07-15T04:00:00.000Z',
  }

  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
    mocks.getAccountsByUserId.mockResolvedValue(tradeseaSiblings)
    mocks.getTradeseaFillsInWindow.mockResolvedValue([])
    mocks.getLatestTradeseaFillsIngestWatermark.mockResolvedValue(null)
  })

  it('fails closed with no watermark: empty fills stay never-ingested, not flat', async () => {
    const result = await assembleSiblingPositionIntervals({ ...input })
    expect(result.complete).toBe(false)
    expect(result.skipped).toContainEqual({
      accountId: 'sibling-ts',
      reason: 'tradesea_ingest_unverified',
    })
  })

  it('fails closed with a STALE watermark: non-empty fills stay coverage-unverified', async () => {
    mocks.getLatestTradeseaFillsIngestWatermark.mockResolvedValue(staleWatermark)
    mocks.getTradeseaFillsInWindow.mockResolvedValue([
      tsFill('BUY', 1, 0, false),
      tsFill('SELL', 1, 60_000, true),
    ])
    const result = await assembleSiblingPositionIntervals({ ...input })
    expect(result.complete).toBe(false)
    expect(result.skipped).toContainEqual({
      accountId: 'sibling-ts',
      reason: 'tradesea_ingest_coverage_unverified',
    })

    expect(result.intervals.length).toBeGreaterThan(0)
  })

  it('certifies PROVABLY FLAT: fresh watermark + empty fills = complete clean scan', async () => {
    mocks.getLatestTradeseaFillsIngestWatermark.mockResolvedValue(freshWatermark)
    const result = await assembleSiblingPositionIntervals({ ...input })
    expect(result.skipped).toEqual([])
    expect(result.complete).toBe(true)
    expect(result.intervals).toEqual([])
  })

  it('certifies complete positive evidence: fresh watermark + fills = no coverage skip', async () => {
    mocks.getLatestTradeseaFillsIngestWatermark.mockResolvedValue(freshWatermark)
    mocks.getTradeseaFillsInWindow.mockResolvedValue([
      tsFill('BUY', 1, 0, false),
      tsFill('SELL', 1, 60_000, true),
    ])
    const result = await assembleSiblingPositionIntervals({ ...input })
    expect(result.skipped).toEqual([])
    expect(result.complete).toBe(true)
    expect(result.intervals.length).toBeGreaterThan(0)
  })

  it('treats a watermark lookup failure as no watermark (fail-closed)', async () => {
    mocks.getLatestTradeseaFillsIngestWatermark.mockRejectedValue(new Error('db down'))
    const result = await assembleSiblingPositionIntervals({ ...input })
    expect(result.complete).toBe(false)
    expect(result.skipped).toContainEqual({
      accountId: 'sibling-ts',
      reason: 'tradesea_ingest_unverified',
    })
  })
})

describe('B5 — eval-time WC-sibling boundary for non-WC payouts', () => {

  const windowEndMs = Date.parse(input.windowEndIso)

  beforeEach(() => {
    mocks.getWealthchartsAccountEvidenceCheckpoint.mockResolvedValue(null)
  })

  it('resolves only from a verified cursor whose observed time reaches windowEnd', () => {
    expect(resolveEvalTimeWcSiblingBoundary(null, input.windowEndIso)).toBeNull()

    expect(resolveEvalTimeWcSiblingBoundary(
      { cursor: `${windowEndMs - 1}-0`, retainedFirstCursor: '100-0' },
      input.windowEndIso,
    )).toBeNull()

    expect(resolveEvalTimeWcSiblingBoundary(
      { cursor: 'seed:grant', retainedFirstCursor: null },
      input.windowEndIso,
    )).toBeNull()

    expect(resolveEvalTimeWcSiblingBoundary(
      { cursor: `${windowEndMs}-3`, retainedFirstCursor: '100-0' },
      input.windowEndIso,
    )).toEqual({
      endCursor: `${windowEndMs}-3`,
      retainedFirstCursor: '100-0',
      source: 'eval_time_ingest_state',
    })
  })

  it('an eval-time boundary passes the sibling scan gates end to end', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      { id: 'evaluated-vol-account', provider: 'volumetrica' },
      { id: 'sibling-wc', provider: 'wealthcharts', externalAccountId: 'wc-sibling' },
    ])
    mocks.getWealthchartsAccountIngestLowerBound.mockResolvedValue({
      cursor: '100-0',
      observedAt: '2026-06-02T00:00:00.000Z',
      source: 'provider_account_added_event',
    })
    mocks.getWealthchartsFillsInWindow.mockResolvedValue([])
    mocks.getWealthchartsUnresolvedQuarantineGapCount.mockResolvedValue(0)

    const boundary = resolveEvalTimeWcSiblingBoundary(
      { cursor: `${windowEndMs + 60_000}-0`, retainedFirstCursor: '50-0' },
      input.windowEndIso,
    )
    expect(boundary).not.toBeNull()

    const before = await assembleSiblingPositionIntervals({
      ...input,
      excludeAccountId: 'evaluated-vol-account',
      wealthchartsIngestPrefixVerified: true,
    })
    expect(before.skipped).toContainEqual({
      accountId: 'sibling-wc',
      reason: 'wc_request_boundary_unverified',
    })

    const after = await assembleSiblingPositionIntervals({
      ...input,
      excludeAccountId: 'evaluated-vol-account',
      wealthchartsEvidenceEndCursor: boundary!.endCursor,
      wealthchartsIngestPrefixVerified: true,
      wealthchartsRetainedFirstCursorAtProof: boundary!.retainedFirstCursor,
    })
    expect(after.skipped).toEqual([])
    expect(after.complete).toBe(true)
  })

  it('the evaluate route resolves the live boundary for non-WC payouts AND unverified WC payouts, fail-closed', () => {
    const route = readFileSync(
      resolve(process.cwd(), 'src/app/api/admin/payouts/evaluate/[payoutId]/route.ts'),
      'utf8',
    )

    expect(route).toContain('!hasFrozenSiblingWcBoundary')
    expect(route).toContain('resolveFrozenWcSiblingBoundary(')
    expect(route).toContain('resolveEvalTimeWcSiblingBoundary(')
    expect(route).toContain('getFreshVerifiedWealthchartsStreamCursor()')

    expect(route).toContain('wealthchartsEvidenceEndCursor: siblingWealthchartsEndCursor')
    expect(route).toContain('wc_sibling_cursor_source: siblingWealthchartsCursorSource')
  })
})
