import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  GrantError: class MockTradeseaGrantError extends Error {
    constructor(
      message: string,
      public readonly stage:
        | 'precondition'
        | 'compose'
        | 'sftp'
        | 'db'
        | 'concurrent'
        | 'authority',
      public readonly dispatchOutcome:
        | 'not_dispatched'
        | 'submitted'
        | 'unknown_outcome' = 'not_dispatched',
      public readonly conflictingBatch: unknown = null,
    ) {
      super(message)
      this.name = 'TradeseaGrantError'
    }
  },
  acquireProvisioningLock: vi.fn(),
  releaseProvisioningLock: vi.fn(),
  getAccountById: vi.fn(),
  getUserById: vi.fn(),
  listAccountsByFundedEvalAccountIdStrict: vi.fn(),
  listRithmicGrantBatchesForEval: vi.fn(),
  listActiveRithmicGrantBatchesForUser: vi.fn(),
  updateAccount: vi.fn(),
  logWebhook: vi.fn(),
  recordLifecycleEvent: vi.fn(),
  sqlQuery: vi.fn(),
  sendEvaluationPassedEmail: vi.fn(),
  grantTradeseaAccount: vi.fn(),
  getCaseVendorAuthoritySnapshot: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({
  sql: { query: mocks.sqlQuery },
}))

vi.mock('@/lib/db', () => ({
  acquireProvisioningLock: mocks.acquireProvisioningLock,
  releaseProvisioningLock: mocks.releaseProvisioningLock,
  acquireUserProvisioningLock: vi.fn(),
  releaseUserProvisioningLock: vi.fn(),
  getAccountById: mocks.getAccountById,
  getAccountsByUserId: vi.fn(),
  getUserById: mocks.getUserById,
  listAccountsByFundedEvalAccountIdStrict:
    mocks.listAccountsByFundedEvalAccountIdStrict,
  listRithmicGrantBatchesForEval:
    mocks.listRithmicGrantBatchesForEval,
  listActiveRithmicGrantBatchesForUser:
    mocks.listActiveRithmicGrantBatchesForUser,
  updateAccount: mocks.updateAccount,
  createAccount: vi.fn(),
  logWebhook: mocks.logWebhook,
  getActivationInvoiceByEvalAccount: vi.fn(),
  updateActivationInvoice: vi.fn(),
  setAccountFailedWithResetWindow: vi.fn(),
  getLatestAccountAgreement: vi.fn(),
  recordLifecycleEvent: mocks.recordLifecycleEvent,
}))

vi.mock('@/lib/volumetrica', () => ({}))

vi.mock('@/lib/email', () => ({
  sendEvaluationPassedEmail: mocks.sendEvaluationPassedEmail,
  sendFundedAccountActivatedEmail: vi.fn(),
  sendEvaluationFailedEmail: vi.fn(),
}))

vi.mock('@/lib/discord', () => ({
  syncDiscordRoleForUser: vi.fn(),
  isDiscordConfigured: vi.fn(() => false),
}))

vi.mock('@/lib/tradesea-release-policy', () => ({
  getTradeseaReleaseDecision: vi.fn((capability: string) => ({
    allowed: true,
    capability,
    ceiling: 'internal_canary',
    reason: 'allowed_customer_release',
  })),
}))

vi.mock('@/lib/rithmic/grant', () => ({
  grantTradeseaAccount: mocks.grantTradeseaAccount,
  TradeseaGrantError: mocks.GrantError,
}))

vi.mock('@/lib/case-vendor-hold-ledger', () => ({
  getCaseVendorAuthoritySnapshot:
    mocks.getCaseVendorAuthoritySnapshot,
}))

import { handleEvaluationPassed } from '@/lib/auto-activate'

const owner = {
  id: 'user-1',
  email: 'trader@example.test',
  name: 'TradeSea Test',
  rithmicUserId: 'PFMTradeSeaTest',
  rithmicPassword: 'rithmic-password',
  caseFrozenAt: null,
}

const evalAccount = {
  id: 'eval-tradesea-1',
  userId: owner.id,
  provider: 'tradesea',
  externalAccountId: 'red0000001',
  externalUserId: owner.rithmicUserId,
  volumetricaAccountId: 'tradesea:red0000001',
  accountType: 'evaluation',
  accountSize: 50_000,
  accountStyle: 'track',
  billingStyle: 'standard',
  status: 'active',
  splitBasisAt: '2026-07-01T00:00:00.000Z',
  createdAt: '2026-07-01T00:00:00.000Z',
}

function fundedGrantPayload(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    externalUserId: owner.rithmicUserId,
    externalAccountId: 'red0000002',
    filename: 'rithmic_batch_same_eval.csv',
    sizeKey: '50k',
    accountSize: 50_000,
    accountType: 'funded',
    billingStyle: 'standard',
    releaseCapability: 'funded_auto_grant',
    accountStyle: 'track',
    evalAccountId: evalAccount.id,
    ...overrides,
  }
}

function fundedAccount(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 'funded-tradesea-1',
    userId: owner.id,
    provider: 'tradesea',
    externalAccountId: 'red0000002',
    externalUserId: owner.rithmicUserId,
    volumetricaAccountId: 'tradesea:red0000002',
    accountType: 'funded',
    fundedEvalAccountId: evalAccount.id,
    accountSize: 50_000,
    accountStyle: 'track',
    billingStyle: 'standard',
    status: 'active',
    provisioningStatus: 'completed',
    createdAt: '2026-07-02T00:00:00.000Z',
    ...overrides,
  }
}

function grantBatch(
  status:
    | 'pending'
    | 'submitted'
    | 'completing'
    | 'completed'
    | 'failed'
    | 'unknown_outcome'
    | 'needs_review',
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: `batch-${status}`,
    opType: 'grant_account',
    accountId: null,
    userId: owner.id,
    payloadJson: fundedGrantPayload(),
    status,
    createdAt: '2026-07-02T00:00:00.000Z',
    submittedAt: null,
    submittedFilename: null,
    completedAt: null,
    failedAt: null,
    unknownAt: null,
    reviewRequiredAt: null,
    archiveObservedAt: null,
    archiveObservedFilename: null,
    archiveObservedMtimeMs: null,
    archiveObservedSizeBytes: null,
    surveillancePolledAt: null,
    lastError: null,
    attempts: 0,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.acquireProvisioningLock.mockResolvedValue(true)
  mocks.releaseProvisioningLock.mockResolvedValue(undefined)
  mocks.getAccountById.mockResolvedValue(evalAccount)
  mocks.getUserById.mockResolvedValue(owner)
  mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([])
  mocks.listRithmicGrantBatchesForEval.mockResolvedValue([])
  mocks.listActiveRithmicGrantBatchesForUser.mockResolvedValue([])
  mocks.getCaseVendorAuthoritySnapshot.mockResolvedValue({
    userId: owner.id,
    caseFrozenAt: null,
    caseFreezeReason: null,
    generation: 0,
    unfreezeToken: null,
    vendorPending: false,
    vendorPendingGeneration: null,
  })
  mocks.sqlQuery.mockResolvedValue({ rows: [] })
  mocks.logWebhook.mockResolvedValue(undefined)
  mocks.updateAccount.mockImplementation(
    async (_id: string, patch: Record<string, unknown>) => ({
      ...evalAccount,
      ...patch,
    }),
  )
  mocks.recordLifecycleEvent.mockResolvedValue({ fired: true })
  mocks.sendEvaluationPassedEmail.mockResolvedValue(undefined)
  mocks.grantTradeseaAccount.mockResolvedValue({
    batchId: 'batch-1',
    externalAccountId: 'red0000002',
  })
})

describe('TradeSea eval-pass persistence boundary', () => {
  it('hands the account lock to the TradeSea handler without an outer double-release', async () => {
    const result = await handleEvaluationPassed(evalAccount.id)

    expect(result).toMatchObject({
      success: true,
      fundedAccountId: 'red0000002',
    })

    expect(mocks.releaseProvisioningLock).toHaveBeenCalledTimes(2)
  })

  it('sends no email or funded grant when the passed status write returns null', async () => {
    mocks.updateAccount.mockResolvedValue(null)

    const result = await handleEvaluationPassed(evalAccount.id)

    expect(result).toMatchObject({
      success: false,
      error: 'Failed to persist TradeSea eval status passed',
    })
    expect(mocks.updateAccount).toHaveBeenCalledWith(
      evalAccount.id,
      { status: 'passed' },
    )
    expect(mocks.sendEvaluationPassedEmail).not.toHaveBeenCalled()
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
  })

  it('does not report success when an exact existing-funded status repair returns null', async () => {
    mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([
      fundedAccount(),
    ])
    mocks.updateAccount.mockResolvedValue(null)

    const result = await handleEvaluationPassed(evalAccount.id)

    expect(result).toMatchObject({
      success: false,
      error: 'Funded account exists but eval status repair could not be persisted',
    })
    expect(mocks.updateAccount).toHaveBeenCalledWith(
      evalAccount.id,
      { status: 'upgraded' },
    )
    expect(mocks.recordLifecycleEvent).not.toHaveBeenCalled()
    expect(mocks.sendEvaluationPassedEmail).not.toHaveBeenCalled()
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
  })

  it.each(['failed', 'cancelled', 'disabled'])(
    'does not remint when an exact linked funded row is terminal (%s)',
    async (status) => {
      mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([
        fundedAccount({ id: `funded-${status}`, status }),
      ])

      const result = await handleEvaluationPassed(evalAccount.id)

      expect(result).toMatchObject({
        success: false,
        error: expect.stringContaining('already has terminal funded'),
      })
      expect(mocks.recordLifecycleEvent).not.toHaveBeenCalled()
      expect(mocks.updateAccount).not.toHaveBeenCalled()
      expect(mocks.sendEvaluationPassedEmail).not.toHaveBeenCalled()
      expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
    },
  )

  it('stops a retry before granting when the recorded-event status repair fails', async () => {
    mocks.recordLifecycleEvent.mockResolvedValue({ fired: false })
    mocks.updateAccount.mockResolvedValue(null)

    const result = await handleEvaluationPassed(evalAccount.id)

    expect(result).toMatchObject({
      success: false,
      error: 'Failed to repair TradeSea eval status passed',
    })
    expect(mocks.sendEvaluationPassedEmail).not.toHaveBeenCalled()
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
  })

  it('parks before any status write or grant when the owner is case-frozen', async () => {
    mocks.getCaseVendorAuthoritySnapshot.mockResolvedValue({
      userId: owner.id,
      caseFrozenAt: '2026-07-29T00:00:00.000Z',
      caseFreezeReason: 'review',
      generation: 4,
      unfreezeToken: null,
      vendorPending: true,
      vendorPendingGeneration: 4,
    })

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: true,
      warning: expect.stringContaining('case-frozen'),
    })

    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.sendEvaluationPassedEmail).not.toHaveBeenCalled()
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
  })

  it('fails closed before provider writes when case authority cannot be read', async () => {
    mocks.getCaseVendorAuthoritySnapshot.mockRejectedValue(
      new Error('database unavailable'),
    )

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining('authority is unavailable'),
    })

    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.sendEvaluationPassedEmail).not.toHaveBeenCalled()
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
  })

  it('fails closed before provider writes when the owner authority is missing', async () => {
    mocks.getCaseVendorAuthoritySnapshot.mockResolvedValue(null)

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining('owner authority was not found'),
    })

    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.sendEvaluationPassedEmail).not.toHaveBeenCalled()
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
  })

  it('accepts a completed grant only after a fresh read finds its exact materialized row', async () => {
    const materialized = fundedAccount()
    mocks.listAccountsByFundedEvalAccountIdStrict
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([materialized])
    mocks.listRithmicGrantBatchesForEval.mockResolvedValue([
      grantBatch('completed'),
    ])

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: true,
      warning: 'Funded already exists',
      fundedAccountId: materialized.id,
    })

    expect(
      mocks.listAccountsByFundedEvalAccountIdStrict,
    ).toHaveBeenCalledTimes(2)
    expect(mocks.updateAccount).toHaveBeenCalledWith(
      evalAccount.id,
      { status: 'upgraded' },
    )
    expect(mocks.recordLifecycleEvent).not.toHaveBeenCalled()
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
  })

  it.each([
    [
      'wrong provider',
      fundedAccount({
        provider: 'wealthcharts',
        volumetricaAccountId: 'wealthcharts:red0000002',
      }),
    ],
    [
      'wrong owner',
      fundedAccount({ userId: 'user-other' }),
    ],
  ])(
    'refuses a linked funded row with the %s',
    async (_label, linked) => {
      mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([
        linked,
      ])

      await expect(
        handleEvaluationPassed(evalAccount.id),
      ).resolves.toMatchObject({
        success: false,
        error: expect.stringContaining(
          'does not match TradeSea conversion identity',
        ),
      })

      expect(mocks.recordLifecycleEvent).not.toHaveBeenCalled()
      expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
    },
  )

  it('defers an exact pending grant history without writing or redispatching', async () => {
    mocks.listRithmicGrantBatchesForEval.mockResolvedValue([
      grantBatch('pending'),
    ])

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: false,
      retryable: true,
      error: expect.stringContaining('pending transport reconciliation'),
    })

    expect(mocks.recordLifecycleEvent).not.toHaveBeenCalled()
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
  })

  it.each(['submitted', 'completing', 'unknown_outcome'] as const)(
    'accepts exact %s grant history as already in flight',
    async (status) => {
      mocks.listRithmicGrantBatchesForEval.mockResolvedValue([
        grantBatch(status),
      ])

      await expect(
        handleEvaluationPassed(evalAccount.id),
      ).resolves.toMatchObject({
        success: true,
        warning: 'Funded grant already in flight for this eval',
      })

      expect(mocks.recordLifecycleEvent).not.toHaveBeenCalled()
      expect(mocks.updateAccount).not.toHaveBeenCalled()
      expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
    },
  )

  it('requires manual reconciliation for completed history without a funded row', async () => {
    mocks.listRithmicGrantBatchesForEval.mockResolvedValue([
      grantBatch('completed'),
    ])

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining('has no funded row'),
    })

    expect(
      mocks.listAccountsByFundedEvalAccountIdStrict,
    ).toHaveBeenCalledTimes(2)
    expect(mocks.recordLifecycleEvent).not.toHaveBeenCalled()
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
  })

  it('requires manual reconciliation for exact needs-review history', async () => {
    mocks.listRithmicGrantBatchesForEval.mockResolvedValue([
      grantBatch('needs_review'),
    ])

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining('requires manual reconciliation'),
    })

    expect(mocks.recordLifecycleEvent).not.toHaveBeenCalled()
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
  })

  it('allows a failed historical grant to retry with a fresh grant', async () => {
    mocks.listRithmicGrantBatchesForEval.mockResolvedValue([
      grantBatch('failed'),
    ])

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: true,
      fundedAccountId: 'red0000002',
    })

    expect(mocks.updateAccount).toHaveBeenCalledWith(
      evalAccount.id,
      { status: 'passed' },
    )
    expect(mocks.grantTradeseaAccount).toHaveBeenCalledTimes(1)
  })

  it('fails closed on mismatched same-eval grant history', async () => {
    mocks.listRithmicGrantBatchesForEval.mockResolvedValue([
      grantBatch('submitted', {
        payloadJson: fundedGrantPayload({
          sizeKey: '100k',
          accountSize: 100_000,
        }),
      }),
    ])

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining('mismatched eval lineage'),
    })

    expect(mocks.recordLifecycleEvent).not.toHaveBeenCalled()
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
  })

  it('requires manual reconciliation for a concurrent lineage owned by another user', async () => {
    const conflictingBatch = grantBatch('completed', {
      id: 'batch-wrong-owner',
      userId: 'user-other',
    })
    mocks.grantTradeseaAccount.mockRejectedValue(
      new mocks.GrantError(
        'funded eval lineage already exists',
        'concurrent',
        'not_dispatched',
        conflictingBatch,
      ),
    )

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining('for another user'),
    })

    expect(
      mocks.listActiveRithmicGrantBatchesForUser,
    ).not.toHaveBeenCalled()
  })

  it('requires manual reconciliation for an exact needs-review concurrent conflict', async () => {
    const conflictingBatch = grantBatch('needs_review', {
      id: 'batch-needs-review-conflict',
    })
    mocks.grantTradeseaAccount.mockRejectedValue(
      new mocks.GrantError(
        'funded eval lineage already exists',
        'concurrent',
        'not_dispatched',
        conflictingBatch,
      ),
    )

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining('requires manual reconciliation'),
    })

    expect(
      mocks.listActiveRithmicGrantBatchesForUser,
    ).not.toHaveBeenCalled()
  })

  it('does not spin on an unrelated owner-wide needs-review blocker', async () => {
    const blocker = grantBatch('needs_review', {
      id: 'batch-unrelated-needs-review',
      payloadJson: fundedGrantPayload({
        evalAccountId: 'eval-tradesea-other',
      }),
    })
    mocks.listActiveRithmicGrantBatchesForUser.mockResolvedValue([
      blocker,
    ])
    mocks.grantTradeseaAccount.mockRejectedValue(
      new mocks.GrantError('another grant is active', 'concurrent'),
    )

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining(
        'requires manual reconciliation before this eval can continue',
      ),
    })

    expect(
      mocks.listRithmicGrantBatchesForEval,
    ).toHaveBeenCalledTimes(2)
    expect(
      mocks.listActiveRithmicGrantBatchesForUser,
    ).toHaveBeenCalledWith(owner.id)
  })
})
