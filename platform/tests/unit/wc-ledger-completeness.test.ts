import { describe, expect, it } from 'vitest'

import {
  proveWealthchartsLedgerCompleteness,
  WC_LEDGER_COMPLETENESS_TOLERANCE_USD,
} from '@/lib/wc-ledger-completeness'

const T = Date.parse('2026-07-14T14:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()
const MIN = 60_000

const clean = () => ({
  anchorBalance: 50_000,
  frames: [
    { observedAt: iso(T), balance: 50_000, providerPayloadPresent: true },
    { observedAt: iso(T + 10 * MIN), balance: 50_150, providerPayloadPresent: true },
    { observedAt: iso(T + 20 * MIN), balance: 50_090, providerPayloadPresent: true },
    { observedAt: iso(T + 30 * MIN), balance: 50_090, providerPayloadPresent: true },
  ],
  movements: [
    { fillTime: iso(T + 5 * MIN), movementType: 'EnterLong', netPnl: null },
    { fillTime: iso(T + 8 * MIN), movementType: 'ExitLong', netPnl: 150 },
    { fillTime: iso(T + 15 * MIN), movementType: 'EnterShort', netPnl: null },
    { fillTime: iso(T + 18 * MIN), movementType: 'ExitShort', netPnl: -60 },
  ],
  dismissedQuarantineCount: 0,
  unresolvedQuarantineCount: 0,
})

describe('it PROVES completeness when the ledger reconciles', () => {
  it('a cent-exact cycle is proven', () => {
    const r = proveWealthchartsLedgerCompleteness(clean())
    expect(r.proven).toBe(true)
    expect(r.reason).toBeNull()
    expect(r.framesUsed).toBe(4)
    expect(r.worstDivergenceUsd).toBeLessThanOrEqual(WC_LEDGER_COMPLETENESS_TOLERANCE_USD)
  })
})

describe('THE POINT: a dropped fill is caught', () => {
  it('a missing EXIT with real P&L diverges and refuses', () => {

    const input = clean()
    input.movements = input.movements.filter(m => m.netPnl !== 150)
    const r = proveWealthchartsLedgerCompleteness(input)
    expect(r.proven).toBe(false)
    expect(r.reason).toBe('balance_ledger_divergence')
  })

  it('an out-of-band balance move (admin credit) refuses', () => {
    const input = clean()
    input.frames = input.frames.map((f, i) => i >= 2 ? { ...f, balance: f.balance + 500 } : f)
    expect(proveWealthchartsLedgerCompleteness(input).reason).toBe('balance_ledger_divergence')
  })

  it('a sub-dollar divergence still refuses — the tolerance is CENTS', () => {
    const input = clean()
    input.frames = input.frames.map((f, i) => i >= 2 ? { ...f, balance: f.balance - 0.5 } : f)
    expect(WC_LEDGER_COMPLETENESS_TOLERANCE_USD).toBe(0.01)
    expect(proveWealthchartsLedgerCompleteness(input).reason).toBe('balance_ledger_divergence')
  })

  it('a phantom movement no frame confirms refuses', () => {
    const input = clean()
    input.movements = [...input.movements,
      { fillTime: iso(T + 29 * MIN), movementType: 'ExitLong', netPnl: 75 }]
    expect(proveWealthchartsLedgerCompleteness(input).reason)
      .toMatch(/unconfirmed_movements|balance_ledger_divergence/)
  })
})

describe('quarantine is a KNOWN dropped fill — arithmetic may not paper over it', () => {
  it('an unresolved gap refuses', () => {
    expect(proveWealthchartsLedgerCompleteness({ ...clean(), unresolvedQuarantineCount: 1 }).reason)
      .toBe('quarantine_gap_in_window')
  })
  it('an admin-DISMISSED gap refuses — dismissal is not ingestion', () => {
    expect(proveWealthchartsLedgerCompleteness({ ...clean(), dismissedQuarantineCount: 2 }).reason)
      .toBe('quarantine_dismissed_in_window')
  })
  it('an unreadable quarantine state refuses', () => {
    expect(proveWealthchartsLedgerCompleteness({ ...clean(), unresolvedQuarantineCount: null }).reason)
      .toBe('quarantine_state_unreadable')
    expect(proveWealthchartsLedgerCompleteness({ ...clean(), dismissedQuarantineCount: null }).reason)
      .toBe('quarantine_state_unreadable')
  })
})

describe('it refuses without enough evidence to constrain anything', () => {
  it('too few frames refuses — one checkpoint matches almost any ledger', () => {
    const input = clean()
    input.frames = input.frames.slice(0, 2)
    expect(proveWealthchartsLedgerCompleteness(input).reason).toBe('insufficient_provider_frames')
  })

  it('synthetic (non-provider) frames do not count', () => {
    const input = clean()
    input.frames = input.frames.map(f => ({ ...f, providerPayloadPresent: false }))
    expect(proveWealthchartsLedgerCompleteness(input).reason).toBe('insufficient_provider_frames')
  })

  it('derives its own anchor when none is supplied — the real-world shape', () => {

    const input: any = clean()
    delete input.anchorBalance
    expect(proveWealthchartsLedgerCompleteness(input).proven).toBe(true)
  })

  it('REFUSES when realized P&L precedes the derived anchor', () => {

    const input: any = clean()
    delete input.anchorBalance
    input.movements = [
      { fillTime: iso(T - 5 * MIN), movementType: 'ExitLong', netPnl: 250 },
      ...input.movements,
    ]
    expect(proveWealthchartsLedgerCompleteness(input).reason).toBe('realized_pnl_before_anchor')
  })

  it('an EXIT with null P&L refuses — a $0-booked exit is a silent hole', () => {
    const input = clean()
    input.movements[1] = { ...input.movements[1], netPnl: null }
    expect(proveWealthchartsLedgerCompleteness(input).reason).toBe('movement_pnl_unavailable')
  })
})

describe('policy: it substitutes ONLY for the prefix claim', () => {
  it('clears request_stream_prefix_unverified and nothing else', async () => {
    const { buildWealthchartsEvaluationCoverage } = await import('@/lib/payout-provider-eval-policy')
    const inputs = {
      externalAccountIdPresent: true, cycleAnchorPresent: true, requestCursorPresent: true,
      ingestPrefixVerified: false, ledgerCompletenessProven: true,
      accountStreamGapCount: 0, cycleStartBoundaryVerified: false,
      fillFetchSucceeded: true, fillsTruncated: false, rawFillCount: 10,
      normalizedTradeCount: 10, fillQualityComplete: true, executionOrderUnambiguous: true,
      pairingComplete: true, snapshotFetchSucceeded: true, snapshotsTruncated: false,
      riskResetVerified: false, openPositionVerified: true, detectedOpenPositionCount: 0,
      profitShareVerifiable: true, drawdownVerifiable: false, equityPathProven: false,
      maeDataComplete: true, positionsMissingMae: 0, crossAccountHedgingComplete: true,
    }
    const cov = buildWealthchartsEvaluationCoverage(inputs as any)
    expect(cov.missing).not.toContain('request_stream_prefix_unverified')

    expect(cov.missing).toContain('cycle_start_stream_cursor_missing')
    expect(cov.missing).toContain('provider_cycle_risk_reset_unverified')
  })

  it('without either proof the token still fires', async () => {
    const { buildWealthchartsEvaluationCoverage } = await import('@/lib/payout-provider-eval-policy')
    const cov = buildWealthchartsEvaluationCoverage({
      externalAccountIdPresent: true, cycleAnchorPresent: true, requestCursorPresent: true,
      ingestPrefixVerified: false, ledgerCompletenessProven: false,
      accountStreamGapCount: 0, cycleStartBoundaryVerified: true,
      fillFetchSucceeded: true, fillsTruncated: false, rawFillCount: 10,
      normalizedTradeCount: 10, fillQualityComplete: true, executionOrderUnambiguous: true,
      pairingComplete: true, snapshotFetchSucceeded: true, snapshotsTruncated: false,
      riskResetVerified: true, openPositionVerified: true, detectedOpenPositionCount: 0,
      profitShareVerifiable: true, drawdownVerifiable: true, equityPathProven: false,
      maeDataComplete: true, positionsMissingMae: 0, crossAccountHedgingComplete: true,
    } as any)
    expect(cov.missing).toContain('request_stream_prefix_unverified')
  })
})

describe('the walk consumes MINIMALLY (root cause of the phantom divergences)', () => {

  it('a give-back sequence reconciles instead of reporting a phantom divergence', () => {

    const r = proveWealthchartsLedgerCompleteness({
      frames: [
        { observedAt: iso(T), balance: 50_000, providerPayloadPresent: true },
        { observedAt: iso(T + 10 * MIN), balance: 50_100, providerPayloadPresent: true },
        { observedAt: iso(T + 20 * MIN), balance: 50_000, providerPayloadPresent: true },
        { observedAt: iso(T + 30 * MIN), balance: 50_250, providerPayloadPresent: true },
      ],
      movements: [
        { fillTime: iso(T + 5 * MIN), movementType: 'EnterLong', netPnl: null },
        { fillTime: iso(T + 8 * MIN), movementType: 'ExitLong', netPnl: 100 },
        { fillTime: iso(T + 15 * MIN), movementType: 'EnterLong', netPnl: null },
        { fillTime: iso(T + 18 * MIN), movementType: 'ExitLong', netPnl: -100 },
        { fillTime: iso(T + 25 * MIN), movementType: 'EnterLong', netPnl: null },
        { fillTime: iso(T + 28 * MIN), movementType: 'ExitLong', netPnl: 250 },
      ],
      dismissedQuarantineCount: 0, unresolvedQuarantineCount: 0,
    })
    expect(r.proven).toBe(true)
    expect(r.reason).toBeNull()
  })

  it('STILL catches a real gap in the same give-back shape', () => {

    const r = proveWealthchartsLedgerCompleteness({
      frames: [
        { observedAt: iso(T), balance: 50_000, providerPayloadPresent: true },
        { observedAt: iso(T + 10 * MIN), balance: 50_100, providerPayloadPresent: true },
        { observedAt: iso(T + 20 * MIN), balance: 50_000, providerPayloadPresent: true },
        { observedAt: iso(T + 30 * MIN), balance: 50_250, providerPayloadPresent: true },
      ],
      movements: [
        { fillTime: iso(T + 5 * MIN), movementType: 'EnterLong', netPnl: null },
        { fillTime: iso(T + 8 * MIN), movementType: 'ExitLong', netPnl: 100 },
        { fillTime: iso(T + 15 * MIN), movementType: 'EnterLong', netPnl: null },
        { fillTime: iso(T + 18 * MIN), movementType: 'ExitLong', netPnl: -100 },
      ],
      dismissedQuarantineCount: 0, unresolvedQuarantineCount: 0,
    })
    expect(r.proven).toBe(false)
    expect(r.reason).toBe('balance_ledger_divergence')
  })

  it('a trailing ENTRY (realizes nothing) does not count as unconfirmed', () => {
    const r = proveWealthchartsLedgerCompleteness({
      frames: [
        { observedAt: iso(T), balance: 50_000, providerPayloadPresent: true },
        { observedAt: iso(T + 10 * MIN), balance: 50_100, providerPayloadPresent: true },
        { observedAt: iso(T + 20 * MIN), balance: 50_100, providerPayloadPresent: true },
      ],
      movements: [
        { fillTime: iso(T + 5 * MIN), movementType: 'EnterLong', netPnl: null },
        { fillTime: iso(T + 8 * MIN), movementType: 'ExitLong', netPnl: 100 },
        { fillTime: iso(T + 25 * MIN), movementType: 'EnterLong', netPnl: null },
      ],
      dismissedQuarantineCount: 0, unresolvedQuarantineCount: 0,
    })
    expect(r.proven).toBe(true)
  })
})
