import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Account } from '@/lib/db'
import { VOL_STATUS } from '@/lib/accountRules'

const mocks = vi.hoisted(() => ({
  claimVisit: vi.fn(),
  claimFailure: vi.fn(),
  rearmVisit: vi.fn(),
  getOwner: vi.fn(),
  refreshBilling: vi.fn(),
  volGetAccount: vi.fn(),
  sendFailureEmail: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  claimLinkedVolReconcileVisitStrict: mocks.claimVisit,
  claimExactLinkedVolFailureTransitionStrict: mocks.claimFailure,
  rearmExactLinkedVolReconcileVisitStrict: mocks.rearmVisit,
  getUserByIdStrict: mocks.getOwner,
  refreshExactVolumetricaBillingStateStrict: mocks.refreshBilling,
}))

vi.mock('@/lib/volumetrica', () => ({
  ACCOUNT_CONFIGS: {
    '25k': {
      size: 25_000,
      evalRuleId: 'eval-rule-25',
      fundedRuleId: 'funded-rule-25',
    },
    '50k': {
      size: 50_000,
      evalRuleId: 'eval-rule-50',
      fundedRuleId: 'funded-rule-50',
    },
  },
  getAccount: mocks.volGetAccount,
}))

vi.mock('@/lib/email', () => ({
  sendEvaluationFailedEmail: mocks.sendFailureEmail,
}))

import {
  freezeVolReconcileAccountIdentity,
  reconcileLinkedAccount,
} from '@/lib/vol-account-reconcile'

const NOW = '2026-07-31T12:00:00.000Z'
const CLAIMED_AT = '2026-07-31T12:01:00.000Z'

function account(overrides: Partial<Account> = {}): Account {
  return {
    id: 'acc-linked-vol',
    userId: 'user-vol',
    volumetricaAccountId: 'vol-account-123',
    accountType: 'evaluation',
    accountSize: 50_000,
    status: 'active',
    billingStyle: 'standard',
    accountStyle: 'track',
    fundedEvalAccountId: undefined,
    provider: 'volumetrica',
    externalAccountId: null,
    externalUserId: null,
    splitBasisAt: NOW,
    volAccountReconcileAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

function owner(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-vol',
    email: 'vol-owner@example.test',
    name: 'Vol',
    surname: 'Owner',
    passwordHash: 'x',
    volumetricaUserId: 'vol-user-123',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

function volAccount(overrides: Record<string, unknown> = {}) {
  return {
    success: true,
    data: {
      accountId: 'vol-account-123',
      userId: 'vol-user-123',
      header: 'RED00123',
      description: '',
      status: VOL_STATUS.ACTIVE,
      initialBalance: 50_000,
      balance: 50_000,
      equity: 50_000,
      currency: 1,
      tradingRuleId: 'eval-rule-50',
      createdAt: NOW,
      ...overrides,
    },
  }
}

function admit(candidate: Account): Account {
  const admitted = {
    ...candidate,
    volAccountReconcileAt: CLAIMED_AT,
  }
  mocks.claimVisit.mockResolvedValue(admitted)
  return admitted
}

function expectNoVendorOrDownstreamEffects() {
  expect(mocks.volGetAccount).not.toHaveBeenCalled()
  expect(mocks.claimFailure).not.toHaveBeenCalled()
  expect(mocks.refreshBilling).not.toHaveBeenCalled()
  expect(mocks.sendFailureEmail).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.clearAllMocks()
  const candidate = account()
  admit(candidate)
  mocks.getOwner.mockResolvedValue(owner())
  mocks.volGetAccount.mockResolvedValue(volAccount())
  mocks.claimFailure.mockResolvedValue(null)
  mocks.rearmVisit.mockResolvedValue(false)
  mocks.refreshBilling.mockResolvedValue({
    status: 'active',
    expiresAt: new Date('2026-08-31T12:00:00.000Z'),
    reactivated: false,
    deactivated: false,
  })
  mocks.sendFailureEmail.mockResolvedValue(undefined)
})

describe('linked Vol reconcile provider admission', () => {
  it.each([
    ['explicit TradeSea', {
      provider: 'tradesea',
      volumetricaAccountId: 'normal-looking-id',
      externalAccountId: 'TS-1',
      externalUserId: 'TS-U1',
    }],
    ['legacy TradeSea sentinel', {
      provider: null,
      volumetricaAccountId: 'tradesea: TS-1',
      externalAccountId: 'TS-1',
    }],
    ['legacy mixed-case TradeSea sentinel', {
      provider: null,
      volumetricaAccountId: '  TradeSea : TS-1  ',
      externalAccountId: 'TS-1',
    }],
    ['explicit WealthCharts', {
      provider: 'wealthcharts',
      volumetricaAccountId: 'normal-looking-id',
      externalAccountId: 'WC-1',
      externalUserId: 'WC-U1',
    }],
    ['legacy WealthCharts sentinel', {
      provider: null,
      volumetricaAccountId: 'WealthCharts : WC-1',
      externalAccountId: 'WC-1',
    }],
    ['blank provider', {
      provider: '   ',
    }],
    ['unknown provider', {
      provider: 'future-provider',
    }],
    ['explicit Vol with TradeSea sentinel', {
      provider: 'volumetrica',
      volumetricaAccountId: 'tradesea:TS-1',
    }],
    ['explicit TradeSea with WealthCharts sentinel', {
      provider: 'tradesea',
      volumetricaAccountId: 'wealthcharts:WC-1',
      externalAccountId: 'WC-1',
    }],
    ['missing provider with an external account ID', {
      provider: null,
      externalAccountId: 'FOREIGN-1',
    }],
    ['explicit Vol with an external account ID', {
      provider: 'volumetrica',
      externalAccountId: 'FOREIGN-1',
    }],
    ['explicit Vol with an external user ID', {
      provider: 'volumetrica',
      externalUserId: 'FOREIGN-U1',
    }],
    ['legacy Vol with an external user ID', {
      provider: null,
      externalUserId: 'FOREIGN-U1',
    }],
    ['empty provider sentinel', {
      provider: null,
      volumetricaAccountId: 'tradesea:',
    }],
    ['sentinel/external mismatch', {
      provider: null,
      volumetricaAccountId: 'tradesea:TS-1',
      externalAccountId: 'TS-2',
    }],
  ])('rejects %s before visit/vendor work', async (_label, overrides) => {
    const result = await reconcileLinkedAccount(account(overrides))

    expect(['skipped_provider', 'skipped_identity']).toContain(result.outcome)
    expect(mocks.claimVisit).not.toHaveBeenCalled()
    expectNoVendorOrDownstreamEffects()
  })

  it.each([
    ['missing', null],
    ['blank', ''],
    ['whitespace', '   '],
    ['untrimmed', ' vol-account-123 '],
    ['pending', 'pending'],
    ['pending prefix', 'pending_deduped_acc-1'],
  ])('rejects a %s vendor ID before visit/vendor work', async (_label, id) => {
    const result = await reconcileLinkedAccount(account({
      volumetricaAccountId: id as string,
    }))

    expect(result.outcome).toBe('skipped_identity')
    expect(mocks.claimVisit).not.toHaveBeenCalled()
    expectNoVendorOrDownstreamEffects()
  })

  it('preserves the raw explicit provider in the frozen visit CAS', async () => {
    const candidate = account({ provider: 'volumetrica' })
    admit(candidate)

    const result = await reconcileLinkedAccount(candidate)

    expect(result.outcome).toBe('in_sync')
    expect(mocks.claimVisit).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedProvider: 'volumetrica',
        expectedExternalAccountId: null,
        expectedExternalUserId: null,
        expectedCursorAt: null,
      }),
    )
    expect(mocks.volGetAccount).toHaveBeenCalledWith(
      'vol-account-123',
      { retries: 0 },
    )
  })

  it('preserves a legacy NULL provider instead of canonicalizing the CAS', async () => {
    const candidate = account({ provider: null })
    admit(candidate)

    const result = await reconcileLinkedAccount(candidate)

    expect(result.outcome).toBe('in_sync')
    expect(mocks.claimVisit).toHaveBeenCalledWith(
      expect.objectContaining({ expectedProvider: null }),
    )
  })

  it('freezes every identity and decision field', () => {
    const frozen = freezeVolReconcileAccountIdentity(account({
      fundedEvalAccountId: 'eval-parent',
      provider: null,
      externalAccountId: undefined,
      externalUserId: undefined,
      volAccountReconcileAt: CLAIMED_AT,
    }))

    expect(frozen).toEqual({
      accountId: 'acc-linked-vol',
      expectedUserId: 'user-vol',
      expectedType: 'evaluation',
      expectedSize: 50_000,
      expectedStatus: 'active',
      expectedProvider: null,
      expectedVolumetricaAccountId: 'vol-account-123',
      expectedExternalAccountId: null,
      expectedExternalUserId: null,
      expectedFundedEvalAccountId: 'eval-parent',
      expectedBillingStyle: 'standard',
      expectedAccountStyle: 'track',
      expectedSplitBasisAt: NOW,
      expectedCursorAt: CLAIMED_AT,
    })
  })
})

describe('linked Vol reconcile exact read and identity evidence', () => {
  it('does not read Vol when the exact visit claim loses', async () => {
    mocks.claimVisit.mockResolvedValue(null)

    const result = await reconcileLinkedAccount(account())

    expect(result.outcome).toBe('skipped_race')
    expectNoVendorOrDownstreamEffects()
  })

  it('distinguishes visit database failure from a clean race', async () => {
    mocks.claimVisit.mockRejectedValue(new Error('database unavailable'))

    const result = await reconcileLinkedAccount(account())

    expect(result).toMatchObject({
      outcome: 'skipped_error',
      message: expect.stringContaining('database unavailable'),
    })
    expectNoVendorOrDownstreamEffects()
  })

  it.each([
    ['missing owner', null],
    ['blank owner vendor ID', owner({ volumetricaUserId: '' })],
    ['untrimmed owner vendor ID', owner({
      volumetricaUserId: ' vol-user-123 ',
    })],
    ['pending owner vendor ID', owner({
      volumetricaUserId: 'pending_vol-user-123',
    })],
    ['TradeSea owner sentinel', owner({
      volumetricaUserId: 'tradesea:TS-U1',
    })],
  ])('refuses %s before the Vol read', async (_label, ownerResult) => {
    mocks.getOwner.mockResolvedValue(ownerResult)

    const result = await reconcileLinkedAccount(account())

    expect(result.outcome).toBe('skipped_identity')
    expectNoVendorOrDownstreamEffects()
  })

  it('distinguishes strict owner DB failure', async () => {
    mocks.getOwner.mockRejectedValue(new Error('owner inventory unreadable'))

    const result = await reconcileLinkedAccount(account())

    expect(result).toMatchObject({
      outcome: 'skipped_error',
      message: expect.stringContaining('owner inventory unreadable'),
    })
    expectNoVendorOrDownstreamEffects()
  })

  it.each([
    ['vendor account mismatch', { accountId: 'vol-account-other' }],
    ['vendor owner mismatch', { userId: 'vol-user-other' }],
    ['missing starting balance', { initialBalance: undefined }],
    ['wrong starting balance', { initialBalance: 25_000 }],
  ])('quarantines %s without a mutation or email', async (_label, override) => {
    mocks.volGetAccount.mockResolvedValue(volAccount(override))

    const result = await reconcileLinkedAccount(account())

    expect(result.outcome).toBe('skipped_identity')
    expect(mocks.claimFailure).not.toHaveBeenCalled()
    expect(mocks.sendFailureEmail).not.toHaveBeenCalled()
  })

  it('treats a thrown Vol read as an error without mutations', async () => {
    mocks.volGetAccount.mockRejectedValue(new Error('Vol timeout'))

    const result = await reconcileLinkedAccount(account())

    expect(result).toMatchObject({
      outcome: 'skipped_error',
      message: expect.stringContaining('Vol timeout'),
    })
    expect(mocks.claimFailure).not.toHaveBeenCalled()
  })

  it.each([
    { success: false, message: 'not found' },
    { success: true, data: null, message: 'empty' },
  ])('refuses a non-authoritative vendor result %#', async (response) => {
    mocks.volGetAccount.mockResolvedValue(response)

    const result = await reconcileLinkedAccount(account())

    expect(result.outcome).toBe('skipped_error')
    expect(mocks.claimFailure).not.toHaveBeenCalled()
  })
})

describe('linked Vol failure synchronization', () => {
  it('claims an exact evaluation failure and emails as Volumetrica', async () => {
    const candidate = account()
    const admitted = admit(candidate)
    const failed = {
      ...admitted,
      status: 'failed',
      resetEligibleUntil: '2026-08-03T12:01:00.000Z',
    }
    mocks.volGetAccount.mockResolvedValue(volAccount({
      status: VOL_STATUS.CHALLENGE_FAILED,
      reason: 'Maximum drawdown',
    }))
    mocks.claimFailure.mockResolvedValue({
      account: failed,
      inFlightPayoutCount: 0,
    })

    const result = await reconcileLinkedAccount(candidate)

    expect(result).toMatchObject({
      outcome: 'failed_synced',
      newStatus: 'failed',
      inFlightPayoutCount: 0,
      billingStatus: 'active',
    })
    expect(mocks.claimFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: candidate.id,
        expectedProvider: 'volumetrica',
        expectedVolumetricaAccountId: 'vol-account-123',
        expectedCursorAt: CLAIMED_AT,
        expectedOwnerVolumetricaUserId: 'vol-user-123',
      }),
    )
    expect(mocks.refreshBilling).toHaveBeenCalledWith(
      candidate.userId,
      'vol-user-123',
    )
    expect(mocks.sendFailureEmail).toHaveBeenCalledTimes(1)
    expect(mocks.sendFailureEmail.mock.calls[0]?.at(-1)).toBe('volumetrica')
    expect(mocks.sendFailureEmail.mock.calls[0]?.[4]).toEqual(
      expect.objectContaining({
        accountLocalId: candidate.id,
        accountType: 'evaluation',
        resetEligibleUntil: failed.resetEligibleUntil,
      }),
    )
  })

  it('uses the exact claimed funded row and surfaces atomic payout count', async () => {
    const candidate = account({
      accountType: 'funded',
      status: 'awaiting_agreement',
      billingStyle: 'instant',
      fundedEvalAccountId: 'eval-parent',
    })
    const admitted = admit(candidate)
    mocks.volGetAccount.mockResolvedValue(volAccount({
      status: VOL_STATUS.CHALLENGE_FAILED,
      tradingRuleId: 'funded-rule-50',
    }))
    mocks.claimFailure.mockResolvedValue({
      account: {
        ...admitted,
        status: 'failed',
        resetEligibleUntil: '2026-08-03T12:01:00.000Z',
      },
      inFlightPayoutCount: 2,
    })

    const result = await reconcileLinkedAccount(candidate)

    expect(result).toMatchObject({
      outcome: 'failed_synced',
      inFlightPayoutCount: 2,
      billingStatus: 'active',
      message: expect.stringContaining('2 in-flight payout'),
    })
    expect(mocks.sendFailureEmail).toHaveBeenCalledTimes(1)
    expect(mocks.sendFailureEmail.mock.calls[0]?.[4]).toEqual(
      expect.objectContaining({
        accountType: 'funded',
        billingStyle: 'instant',
      }),
    )
    expect(mocks.sendFailureEmail.mock.calls[0]?.at(-1)).toBe('volumetrica')
  })

  it.each([
    ['provider/identity race', null, 'skipped_race'],
    ['database failure', new Error('claim query failed'), 'skipped_error'],
  ])('fires no side effects when the failure claim loses to %s', async (
    _label,
    claimResult,
    outcome,
  ) => {
    mocks.volGetAccount.mockResolvedValue(volAccount({
      status: VOL_STATUS.CHALLENGE_FAILED,
    }))
    if (claimResult instanceof Error) {
      mocks.claimFailure.mockRejectedValue(claimResult)
    } else {
      mocks.claimFailure.mockResolvedValue(claimResult)
    }

    const result = await reconcileLinkedAccount(account())

    expect(result.outcome).toBe(outcome)
    expect(mocks.refreshBilling).not.toHaveBeenCalled()
    expect(mocks.sendFailureEmail).not.toHaveBeenCalled()
  })

  it('rearms an unchanged admitted cursor after owner-lock contention', async () => {
    mocks.volGetAccount.mockResolvedValue(volAccount({
      status: VOL_STATUS.CHALLENGE_FAILED,
    }))
    mocks.claimFailure.mockResolvedValue(null)
    mocks.rearmVisit.mockResolvedValue(true)

    const result = await reconcileLinkedAccount(account())

    expect(result).toMatchObject({
      outcome: 'skipped_race',
      message: expect.stringContaining('retry rearmed'),
    })
    expect(mocks.rearmVisit).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'acc-linked-vol',
        expectedCursorAt: CLAIMED_AT,
        expectedOwnerVolumetricaUserId: 'vol-user-123',
      }),
    )
    expect(mocks.refreshBilling).not.toHaveBeenCalled()
    expect(mocks.sendFailureEmail).not.toHaveBeenCalled()
  })

  it('surfaces a retry-rearm database failure without downstream effects', async () => {
    mocks.volGetAccount.mockResolvedValue(volAccount({
      status: VOL_STATUS.CHALLENGE_FAILED,
    }))
    mocks.claimFailure.mockResolvedValue(null)
    mocks.rearmVisit.mockRejectedValue(new Error('rearm query failed'))

    const result = await reconcileLinkedAccount(account())

    expect(result).toMatchObject({
      outcome: 'skipped_error',
      message: expect.stringContaining('rearm query failed'),
    })
    expect(mocks.refreshBilling).not.toHaveBeenCalled()
    expect(mocks.sendFailureEmail).not.toHaveBeenCalled()
  })

  it('does not undo a won failure claim when email delivery fails', async () => {
    const candidate = account()
    const admitted = admit(candidate)
    mocks.volGetAccount.mockResolvedValue(volAccount({
      status: VOL_STATUS.CHALLENGE_FAILED,
    }))
    mocks.claimFailure.mockResolvedValue({
      account: { ...admitted, status: 'failed' },
      inFlightPayoutCount: 0,
    })
    mocks.sendFailureEmail.mockRejectedValue(new Error('email unavailable'))

    const result = await reconcileLinkedAccount(candidate)

    expect(result.outcome).toBe('failed_synced')
    expect(mocks.refreshBilling).toHaveBeenCalledTimes(1)
    expect(mocks.sendFailureEmail).toHaveBeenCalledTimes(1)
  })

  it('surfaces strict billing failure without undoing the won failure claim', async () => {
    const candidate = account()
    const admitted = admit(candidate)
    mocks.volGetAccount.mockResolvedValue(volAccount({
      status: VOL_STATUS.CHALLENGE_FAILED,
    }))
    mocks.claimFailure.mockResolvedValue({
      account: { ...admitted, status: 'failed' },
      inFlightPayoutCount: 0,
    })
    mocks.refreshBilling.mockRejectedValue(
      new Error('strict inventory unavailable'),
    )

    const result = await reconcileLinkedAccount(candidate)

    expect(result).toMatchObject({
      outcome: 'failed_synced',
      billingStatus: 'error',
      message: expect.stringContaining(
        'strict Vol billing recompute failed',
      ),
    })
    expect(mocks.sendFailureEmail).toHaveBeenCalledTimes(1)
  })

  it('quarantines a known failed rule whose type conflicts locally', async () => {
    mocks.volGetAccount.mockResolvedValue(volAccount({
      status: VOL_STATUS.CHALLENGE_FAILED,
      tradingRuleId: 'funded-rule-50',
    }))

    const result = await reconcileLinkedAccount(account({
      accountType: 'evaluation',
    }))

    expect(result.outcome).toBe('skipped_identity')
    expect(mocks.claimFailure).not.toHaveBeenCalled()
    expect(mocks.sendFailureEmail).not.toHaveBeenCalled()
  })

  it('quarantines a known rule whose size conflicts with the local row', async () => {
    mocks.volGetAccount.mockResolvedValue(volAccount({
      status: VOL_STATUS.CHALLENGE_FAILED,
      tradingRuleId: 'eval-rule-25',
    }))

    const result = await reconcileLinkedAccount(account())

    expect(result.outcome).toBe('skipped_identity')
    expect(mocks.claimFailure).not.toHaveBeenCalled()
  })
})

describe('linked Vol type drift is shadow-only', () => {
  it('reports funded-vs-eval drift without mutating the account', async () => {
    mocks.volGetAccount.mockResolvedValue(volAccount({
      status: VOL_STATUS.ACTIVE,
      tradingRuleId: 'funded-rule-50',
    }))

    const result = await reconcileLinkedAccount(account({
      accountType: 'evaluation',
    }))

    expect(result).toMatchObject({
      outcome: 'drift_reported',
      localType: 'evaluation',
      newType: 'funded',
      message: expect.stringContaining('no lifecycle mutation'),
    })
    expect(mocks.claimFailure).not.toHaveBeenCalled()
    expect(mocks.sendFailureEmail).not.toHaveBeenCalled()
  })

  it('leaves a matching type in sync', async () => {
    const result = await reconcileLinkedAccount(account())

    expect(result.outcome).toBe('in_sync')
    expect(mocks.claimFailure).not.toHaveBeenCalled()
  })

  it('does not type-correct an awaiting-agreement row', async () => {
    const candidate = account({
      accountType: 'funded',
      status: 'awaiting_agreement',
    })
    admit(candidate)
    mocks.volGetAccount.mockResolvedValue(volAccount({
      tradingRuleId: 'eval-rule-50',
    }))

    const result = await reconcileLinkedAccount(candidate)

    expect(result.outcome).toBe('skipped_nonlive')
    expect(mocks.claimFailure).not.toHaveBeenCalled()
  })

  it.each([
    VOL_STATUS.INITIALIZED,
    VOL_STATUS.CHALLENGE_SUCCESS,
    VOL_STATUS.ON_HOLD,
    VOL_STATUS.UPGRADE,
    VOL_STATUS.EXPIRED,
    VOL_STATUS.DISABLED,
  ])('does not type-correct non-live/special Vol status %s', async (status) => {
    mocks.volGetAccount.mockResolvedValue(volAccount({
      status,
      tradingRuleId: 'funded-rule-50',
    }))

    const result = await reconcileLinkedAccount(account())

    expect(result.outcome).toBe('skipped_nonlive')
    expect(mocks.claimFailure).not.toHaveBeenCalled()
  })

  it('reports an unknown rule without a mutation', async () => {
    mocks.volGetAccount.mockResolvedValue(volAccount({
      tradingRuleId: 'internal-or-street-rule',
    }))

    const result = await reconcileLinkedAccount(account())

    expect(result.outcome).toBe('skipped_unknown')
    expect(mocks.claimFailure).not.toHaveBeenCalled()
  })
})
