import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getFreshVerifiedWealthchartsStreamCursor: vi.fn(),
  reactivateWealthchartsSeatIfActive: vi.fn(),
  refreshUserBillingState: vi.fn(),
  wealthchartsBlowupLatched: vi.fn(),
  completeSupportAccountActionAttestationStrict: vi.fn(),
  getPending: vi.fn(),
  getEvidenceDelta: vi.fn(),
  readAttestation: vi.fn(),
  readState: vi.fn(),
  reactivateExact: vi.fn(),
  supportWcExposureAttestation: vi.fn(),
  compareCursors: vi.fn(),
  continuity: vi.fn(),
  getWcAccount: vi.fn(),
  modifyWcAccount: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  getFreshVerifiedWealthchartsStreamCursor: mocks.getFreshVerifiedWealthchartsStreamCursor,
  reactivateWealthchartsSeatIfActive: mocks.reactivateWealthchartsSeatIfActive,
  refreshUserBillingState: mocks.refreshUserBillingState,
  wealthchartsBlowupLatched: mocks.wealthchartsBlowupLatched,
}))
vi.mock('@/lib/support-audit', () => ({
  completeSupportAccountActionAttestationStrict:
    mocks.completeSupportAccountActionAttestationStrict,
}))
vi.mock('@/lib/support-wc-reactivation', () => ({
  getSupportWealthchartsPendingReactivationIntentForAccount: mocks.getPending,
  getSupportWealthchartsReactivationEvidenceDelta: mocks.getEvidenceDelta,
  readSupportWealthchartsReactivationAttestationStateExact: mocks.readAttestation,
  readSupportWealthchartsReactivationStateExact: mocks.readState,
  reactivateSupportWealthchartsAccountExact: mocks.reactivateExact,
  supportWcExposureAttestation: mocks.supportWcExposureAttestation,
}))
vi.mock('@/lib/wealthcharts-evidence-window', () => ({
  compareWealthchartsEvidenceCursors: mocks.compareCursors,
  wealthchartsContinuityProvesWindow: mocks.continuity,
}))
vi.mock('@/lib/wealthcharts', () => ({
  getWcAccount: mocks.getWcAccount,
  modifyWcAccount: mocks.modifyWcAccount,
  modifyWcAccountWithLeaseHeld: mocks.modifyWcAccount,
}))

import { reconcileSupportWealthchartsReactivationIntentUnderLease } from '@/lib/support-wc-reactivation-reconcile'

const END_CURSOR = '1786000001000-0'
const ATTESTATION =
  'I VERIFIED WC-100 HAS NO OPEN POSITIONS, NO PENDING ORDERS, AND NO DRAWDOWN BREACH'
const INTENT_TOKEN =
  'wc_reactivation_enable_intent:v1:evaluation:active:5010000:5010000:4900000'
const candidate = {
  id: 'saa-recover-1',
  actorUserId: 'support-1',
  actorEmail: 'support@pilot.test',
  userId: 'trader-1',
  accountId: 'account-wc-1',
  externalAccountId: 'WC-100',
  externalUserId: 'pf-trader-1',
  evidenceCursor: END_CURSOR,
  attestationText: ATTESTATION,
  intentToken: INTENT_TOKEN,
  intent: {
    accountType: 'evaluation' as const,
    reactivationStatus: 'active' as const,
    balanceCents: 5_010_000,
    equityCents: 5_010_000,
    liquidationFloorCents: 4_900_000,
  },
  createdAt: '2026-08-13T20:00:00.000Z',
}

function wcRead(status: string, balance = 50_100) {
  return {
    success: true,
    status: 200,
    data: { account_id: candidate.externalAccountId, status, current_balance: balance },
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getPending.mockResolvedValue(candidate)
  mocks.getEvidenceDelta.mockResolvedValue({
    snapshotCount: 0,
    fillCount: 0,
    quarantineGapCount: 0,
  })
  mocks.readState.mockResolvedValue({ kind: 'matching', status: 'disabled' })
  mocks.readAttestation.mockResolvedValue('claimed')
  mocks.getWcAccount.mockResolvedValue(wcRead('enabled'))
  mocks.getFreshVerifiedWealthchartsStreamCursor.mockResolvedValue({
    cursor: END_CURSOR,
    verifiedAt: new Date().toISOString(),
  })
  mocks.wealthchartsBlowupLatched.mockResolvedValue(false)
  mocks.compareCursors.mockImplementation((left: string, right: string) =>
    left === right ? 0 : left < right ? -1 : 1)
  mocks.continuity.mockReturnValue({ proven: true })
  mocks.supportWcExposureAttestation.mockReturnValue(ATTESTATION)
  mocks.reactivateExact.mockResolvedValue(true)
  mocks.completeSupportAccountActionAttestationStrict.mockResolvedValue(undefined)
  mocks.modifyWcAccount.mockResolvedValue({ success: true, status: 200 })
  mocks.reactivateWealthchartsSeatIfActive.mockResolvedValue(true)
  mocks.refreshUserBillingState.mockResolvedValue({ status: 'active' })
})

describe('support WealthCharts durable reactivation intent recovery', () => {
  it('finishes the exact local CAS after a successful PUT response was lost', async () => {
    const result = await reconcileSupportWealthchartsReactivationIntentUnderLease(candidate)

    expect(result).toEqual({ kind: 'recovered', status: 'active', bufferUsd: 1_100 })
    expect(mocks.reactivateExact).toHaveBeenCalledWith({
      accountId: candidate.accountId,
      userId: candidate.userId,
      externalAccountId: candidate.externalAccountId,
      externalUserId: candidate.externalUserId,
      accountType: 'evaluation',
      reactivationStatus: 'active',
      actorUserId: candidate.actorUserId,
      actorEmail: candidate.actorEmail,
      attestationId: candidate.id,
      evidenceCursor: END_CURSOR,
      attestationText: ATTESTATION,
      intentToken: INTENT_TOKEN,
    })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()

    expect(mocks.reactivateWealthchartsSeatIfActive).not.toHaveBeenCalled()
  })

  it('recovers across an advanced global prefix when target-account delta is empty', async () => {
    mocks.getFreshVerifiedWealthchartsStreamCursor.mockResolvedValue({
      cursor: '1786000002000-0',
      verifiedAt: new Date().toISOString(),
      retainedFirstCursor: END_CURSOR,
      continuousSinceCursor: END_CURSOR,
    })

    const result = await reconcileSupportWealthchartsReactivationIntentUnderLease(candidate)

    expect(result).toEqual({ kind: 'recovered', status: 'active', bufferUsd: 1_100 })
    expect(mocks.getEvidenceDelta).toHaveBeenCalledWith({
      externalAccountId: candidate.externalAccountId,
      startExclusiveCursor: END_CURSOR,
      endInclusiveCursor: '1786000002000-0',
    })
    expect(mocks.getFreshVerifiedWealthchartsStreamCursor).toHaveBeenCalledTimes(2)
    expect(mocks.getWcAccount).toHaveBeenCalledTimes(2)
  })

  it('refuses recovery when the advanced prefix moves during final revalidation', async () => {
    mocks.getFreshVerifiedWealthchartsStreamCursor
      .mockResolvedValueOnce({
        cursor: '1786000002000-0',
        verifiedAt: new Date().toISOString(),
        retainedFirstCursor: END_CURSOR,
        continuousSinceCursor: END_CURSOR,
      })
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('enabled'))
      .mockResolvedValueOnce(wcRead('enabled'))
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce({
        cursor: '1786000002001-0',
        verifiedAt: new Date().toISOString(),
        retainedFirstCursor: END_CURSOR,
        continuousSinceCursor: END_CURSOR,
      })

    const result = await reconcileSupportWealthchartsReactivationIntentUnderLease(candidate)

    expect(result).toEqual({
      kind: 'contained',
      reason: 'post_put_evidence_changed_vendor_enabled:contained_disabled:local_disabled',
    })
    expect(mocks.reactivateExact).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccount).toHaveBeenCalledWith(
      candidate.externalAccountId,
      { accountStatus: 'disabled' },
    )
  })

  it('refuses recovery when an advanced prefix contains a target-account delta', async () => {
    mocks.getFreshVerifiedWealthchartsStreamCursor.mockResolvedValue({
      cursor: '1786000002000-0',
      verifiedAt: new Date().toISOString(),
      retainedFirstCursor: END_CURSOR,
      continuousSinceCursor: END_CURSOR,
    })
    mocks.getEvidenceDelta.mockResolvedValue({
      snapshotCount: 0,
      fillCount: 1,
      quarantineGapCount: 0,
    })
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('enabled'))
      .mockResolvedValueOnce(wcRead('disabled'))

    const result = await reconcileSupportWealthchartsReactivationIntentUnderLease(candidate)

    expect(result).toEqual({
      kind: 'contained',
      reason: 'post_put_evidence_changed_vendor_enabled:contained_disabled:local_disabled',
    })
    expect(mocks.reactivateExact).not.toHaveBeenCalled()
  })

  it('contains and finalizes when target evidence moved after vendor enable', async () => {
    mocks.getFreshVerifiedWealthchartsStreamCursor.mockResolvedValue({
      cursor: '1786000001001-0',
      verifiedAt: new Date().toISOString(),
    })
    mocks.getEvidenceDelta.mockResolvedValue({
      snapshotCount: 1,
      fillCount: 0,
      quarantineGapCount: 0,
    })
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('enabled'))
      .mockResolvedValueOnce(wcRead('disabled'))

    const result = await reconcileSupportWealthchartsReactivationIntentUnderLease(candidate)

    expect(result).toEqual({
      kind: 'contained',
      reason: 'post_put_evidence_changed_vendor_enabled:contained_disabled:local_disabled',
    })
    expect(mocks.reactivateExact).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccount).toHaveBeenCalledWith(
      candidate.externalAccountId,
      { accountStatus: 'disabled' },
    )
    expect(mocks.completeSupportAccountActionAttestationStrict).toHaveBeenCalledWith({
      id: candidate.id,
      state: 'failed',
      outcome: 'post_put_evidence_changed_vendor_enabled:contained_disabled:local_disabled',
    })
  })

  it('safely contains a newly latched enabled account under the held lease', async () => {
    mocks.wealthchartsBlowupLatched.mockResolvedValue(true)
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('enabled'))
      .mockResolvedValueOnce(wcRead('disabled'))

    const result = await reconcileSupportWealthchartsReactivationIntentUnderLease(candidate)

    expect(result).toEqual({
      kind: 'contained',
      reason: 'post_put_evidence_changed_vendor_enabled:contained_disabled:local_disabled',
    })
    expect(mocks.modifyWcAccount).toHaveBeenCalledWith(
      candidate.externalAccountId,
      { accountStatus: 'disabled' },
    )
  })

  it('does not speculate about a later lifecycle writer when evidence is already unsafe', async () => {
    mocks.wealthchartsBlowupLatched.mockResolvedValue(true)
    mocks.readState
      .mockResolvedValueOnce({ kind: 'matching', status: 'disabled' })
      .mockResolvedValueOnce({ kind: 'matching', status: 'active' })

    const result = await reconcileSupportWealthchartsReactivationIntentUnderLease(candidate)

    expect(result).toEqual({
      kind: 'manual',
      reason: 'post_put_evidence_changed_vendor_enabled:live_active',
    })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
    expect(mocks.completeSupportAccountActionAttestationStrict).not.toHaveBeenCalled()
  })

  it('finalizes a claimed no-op when the durable intent never reached the vendor', async () => {
    mocks.getWcAccount.mockResolvedValue(wcRead('disabled'))

    const result = await reconcileSupportWealthchartsReactivationIntentUnderLease(candidate)

    expect(result).toEqual({ kind: 'contained', reason: 'vendor_enable_not_applied' })
    expect(mocks.reactivateExact).not.toHaveBeenCalled()
    expect(mocks.completeSupportAccountActionAttestationStrict).toHaveBeenCalledWith({
      id: candidate.id,
      state: 'denied',
      outcome: 'vendor_enable_not_applied',
    })
  })

  it('converges on a legitimate concurrent local winner without disabling it', async () => {
    mocks.readState.mockResolvedValue({ kind: 'matching', status: 'awaiting_agreement' })

    const result = await reconcileSupportWealthchartsReactivationIntentUnderLease(candidate)

    expect(result).toMatchObject({ kind: 'recovered', status: 'awaiting_agreement' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
    expect(mocks.completeSupportAccountActionAttestationStrict).toHaveBeenCalledWith({
      id: candidate.id,
      state: 'denied',
      outcome: 'converged_concurrent_winner:awaiting_agreement',
    })
  })

  it('requires a fresh exact enabled balance after observing a live local winner', async () => {
    mocks.readState.mockResolvedValue({ kind: 'matching', status: 'active' })
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('enabled'))
      .mockResolvedValueOnce(wcRead('enabled', 50_099))

    const result = await reconcileSupportWealthchartsReactivationIntentUnderLease(candidate)

    expect(result).toEqual({ kind: 'manual', reason: 'live_local_vendor_mismatch' })
    expect(mocks.completeSupportAccountActionAttestationStrict).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('never mutates the vendor after local identity drift', async () => {
    mocks.readState.mockResolvedValue({ kind: 'identity_changed', status: 'disabled' })

    const result = await reconcileSupportWealthchartsReactivationIntentUnderLease(candidate)

    expect(result).toEqual({ kind: 'manual', reason: 'identity_identity_changed' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
    expect(mocks.completeSupportAccountActionAttestationStrict).not.toHaveBeenCalled()
  })

  it('recognizes a CAS commit whose response was lost through applied authority', async () => {
    mocks.reactivateExact.mockRejectedValue(new Error('connection lost after commit'))
    mocks.readState
      .mockResolvedValueOnce({ kind: 'matching', status: 'disabled' })
      .mockResolvedValueOnce({ kind: 'matching', status: 'active' })
    mocks.readAttestation.mockResolvedValue('applied')

    const result = await reconcileSupportWealthchartsReactivationIntentUnderLease(candidate)

    expect(result).toEqual({ kind: 'recovered', status: 'active', bufferUsd: 1_100 })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })
})
