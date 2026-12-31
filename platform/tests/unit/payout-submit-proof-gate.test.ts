import { readFileSync } from 'fs'
import { describe, expect, it } from 'vitest'

const route = readFileSync(
  new URL('../../src/app/api/payouts/route.ts', import.meta.url),
  'utf8',
)
const insertAt = route.indexOf('const payout = await createPayoutRequest({')
const frozenSnapshotAt = route.indexOf('const frozenTradeDataSnapshot = {')
const beforeInsert = route.slice(0, insertAt)

describe('payout submission proof gate', () => {
  it('uses the money-path cycle anchor and freezes a real first-cycle WC cursor', () => {
    expect(beforeInsert).toContain('providerCycleAnchor = await getVerifiedCycleAnchorIso(account)')
    expect(beforeInsert).not.toContain('const cycleAnchor = await getCycleAnchorIso(account)')
    expect(beforeInsert).toContain(": String(accountIngestLowerBound?.cursor ?? '').trim() || null")
    expect(beforeInsert).toContain("accountIngestLowerBound?.source === 'provider_account_added_event'")
    expect(beforeInsert).toContain('const frozenCursorOrder = compareRedisStreamIds(')
    expect(beforeInsert).toContain('!wealthchartsStartBoundaryVerified')
  })

  it('freezes sibling provider identities so later de-linking cannot shrink the scan', () => {
    expect(route).toContain('siblingAccountsAtSubmission')
    expect(route).toContain('siblingAccounts: siblingAccountsAtSubmission')
    expect(route).toContain('externalAccountId:')
    expect(route).toContain('volumetricaAccountId:')
    expect(beforeInsert.match(
      /captureDeepchartsSiblingRequestEvidence\(\{/g,
    )?.length).toBe(2)
    expect(beforeInsert).toContain('deepchartsSiblingCaptureDrifted(')
    expect(beforeInsert).toContain(
      'requestBoundaryIso: payoutRequestBoundaryCreatedAt',
    )
    expect(route).toContain(
      'createdAt: payoutRequestBoundaryCreatedAt',
    )
    expect(beforeInsert).toContain('const candidate = {')
    expect(beforeInsert).toMatch(
      /requestBoundaryCreatedAt:\s+payoutRequestBoundaryCreatedAt/,
    )
    expect(beforeInsert).toContain('resolveFrozenWcSiblingBoundary(')
    expect(beforeInsert).toContain(
      'wealthchartsSiblingEvidenceBoundary = frozenBoundary',
    )
    expect(beforeInsert).toContain(
      'wealthchartsCursorAtEndOfInstant(',
    )
    expect(beforeInsert).toContain('activityAfterBoundary')
  })

  it('has no WealthCharts allow-unverified ledger carve-out', () => {
    expect(route).not.toContain('allowUnverifiedWealthchartsCapture')
    expect(beforeInsert).toMatch(
      /const providerLedgerTruncated[\s\S]*?if \(providerLedgerTruncated\) \{[\s\S]*?status: 503/,
    )
    expect(beforeInsert).toContain('if (!providerCycleEvidenceVerified)')
  })

  it('requires the prior WC risk-reset policy to be satisfied instead of merely annotating it', () => {
    const resetGate = beforeInsert.slice(
      beforeInsert.indexOf('let priorPayoutRiskResetConfirmed'),
      beforeInsert.indexOf('const priorEvidenceWindow'),
    )
    expect(resetGate).toContain("priorResetStatus === 'confirmed'")
    expect(resetGate).toContain("priorResetStatus === 'not_applicable_unobservable'")
    expect(resetGate).toContain("priorResetStatus === 'legacy_transport_accepted'")
    expect(resetGate).toContain('if (!priorPayoutRiskResetPolicySatisfied)')
    expect(resetGate).toContain('status: 503')
  })

  it('requires exact request-time flatness; a known open position stays a 400', () => {
    const flatnessGate = beforeInsert.slice(
      beforeInsert.indexOf('const exactPositionLedger'),
      beforeInsert.indexOf('const cyclePnl ='),
    )
    expect(flatnessGate).toContain('if (!exactPositionLedger || exactOpenPositionCount == null)')
    expect(flatnessGate).toContain('status: 503')
    expect(flatnessGate).toContain('if (exactOpenPositionCount > 0)')
    expect(flatnessGate).toContain('status: 400')
    expect(beforeInsert).toContain('positionQuantityMalformed')
    expect(beforeInsert).toContain('const finalOpenPositionCount = finalPositionQuantities')
    expect(beforeInsert).toContain('requestTimePositionProof:')
    expect(beforeInsert).toContain('status: 409')
  })

  it('never skips the P&L, frozen-day, or universal 50% checks on unknown coverage', () => {
    expect(beforeInsert).toContain('if (!cyclePnl.complete || cyclePnl.totalNetPnlCents == null)')
    expect(beforeInsert).toContain('if (!frozenDayCount.complete)')
    expect(beforeInsert).not.toContain(
      'if (providerCycleEvidenceVerified && (!cyclePnl.complete || cyclePnl.totalNetPnlCents == null))',
    )
    expect(beforeInsert).not.toContain(
      'if (providerCycleEvidenceVerified && !frozenDayCount.complete)',
    )
    expect(beforeInsert).toContain('if (amount * 100 > tsAllowedCents)')
    expect(beforeInsert).toContain('if (pnlVerified !== true)')
    expect(beforeInsert).toContain('Number.isFinite(numericVolBalance)')
    expect(beforeInsert).toContain('Number.isFinite(numericInitialBalance)')
    expect(beforeInsert).not.toContain('.getPayoutEligibility(account,')
    expect(beforeInsert).toContain('if (!account.externalAccountId)')
  })

  it('requires complete frozen DeepCharts ledgers and does not use day overrides as proof', () => {
    expect(beforeInsert).toContain('tradesResult.success !== true')
    expect(beforeInsert).toContain('dailySnapshotsResult.success !== true')
    expect(beforeInsert).toContain('executionsResult.complete !== true')
    expect(beforeInsert).toContain('tradeDataSnapshot?.dayCountVerified !== true')
    expect(beforeInsert).not.toContain(
      'serverTradingDays = Math.max(serverTradingDays, account.tradingDaysOverride)',
    )
    expect(beforeInsert).not.toContain(
      'serverWinningDays = Math.max(serverWinningDays, account.winningDaysOverride)',
    )
  })

  it('puts every proof failure and final account-universe read before the first mutation', () => {
    expect(insertAt).toBeGreaterThan(0)
    expect(beforeInsert).toContain('finalAccountUniverse = await getAccountsByUserIdStrict(payload.userId)')
    expect(beforeInsert).toContain('existingPayouts = await getPayoutSubmissionHistoryStrict(payload.userId)')
    expect(beforeInsert).toContain('wcWindow?.riskResetPolicySatisfied !== true')
    expect(beforeInsert).toContain("wcFlatness?.source !== 'verified_provider_trade_uuid_ledger'")
    expect(route.indexOf('await setAccountCycleStartedAt(account.id, payout.createdAt)')).toBeGreaterThan(insertAt)
    expect(route.indexOf('fireFencedVolReset({')).toBeGreaterThan(insertAt)
  })

  it('rejects a mismatched Wise owner email before any payout-cycle mutation', () => {
    const ownershipAt = beforeInsert.indexOf(
      'const wiseEmailOwnership = checkWisePayoutEmailOwnership({',
    )
    expect(ownershipAt).toBeGreaterThan(0)
    expect(beforeInsert).toContain("gate: WISE_EMAIL_MISMATCH_GATE")
    expect(beforeInsert).toContain(
      'Your Wise login email must match your Pilot account email.',
    )
    expect(ownershipAt).toBeLessThan(insertAt)
    expect(route.indexOf('await setAccountCycleStartedAt(account.id, payout.createdAt)'))
      .toBeGreaterThan(ownershipAt)
    expect(route.indexOf('fireFencedVolReset({')).toBeGreaterThan(ownershipAt)
  })

  it('stamps the evidence-contract version and frozen sibling-id universe', () => {
    expect(frozenSnapshotAt).toBeGreaterThan(0)
    const persistence = route.slice(
      frozenSnapshotAt,
      route.indexOf('// Record the first timeline event'),
    )
    expect(persistence).toContain('evidenceContractVersion: PAYOUT_EVIDENCE_SCHEMA_VERSION')
    expect(persistence).toContain('siblingAccountUniverse:')
    expect(persistence).toContain("source: 'user_account_enumeration'")
    expect(persistence).toContain('siblingAccountIds: siblingAccountIdsAtSubmission')
    expect(persistence).toContain(
      'wealthchartsEvidenceBoundary:',
    )
  })

  it('freezes payout id, destination, split, cap, and signed ToS before insert', () => {
    expect(beforeInsert).toContain(
      'const payoutRequestIdentity = createPayoutRequestIdentity()',
    )
    expect(beforeInsert).toContain(
      'const immutablePaymentTerms = buildPayoutPaymentTerms({',
    )
    expect(beforeInsert).toContain('payoutId: payoutRequestIdentity.id')
    expect(beforeInsert).toContain('tradeDataSnapshot: frozenTradeDataSnapshot')
    expect(beforeInsert).toContain('payoutTosSha256: tosSha')
    expect(beforeInsert).toContain('if (!immutablePaymentTerms.ok)')
    const persistence = route.slice(
      frozenSnapshotAt,
      route.indexOf('// Record the first timeline event'),
    )
    expect(persistence).toContain('id: payoutRequestIdentity.id')
    expect(persistence).toContain(
      'payoutPaymentTerms: immutablePaymentTerms.terms',
    )
  })
})
