import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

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
      public readonly dispatchOutcome = 'not_dispatched',
      public readonly conflictingBatch: any = null,
    ) {
      super(message)
      this.name = 'TradeseaGrantError'
    }
  },
  verifyCronAuth: vi.fn(),
  claimProvisioningTasks: vi.fn(),
  completeProvisioningTask: vi.fn(),
  failProvisioningTask: vi.fn(),
  deferProvisioningTask: vi.fn(),
  getUserById: vi.fn(),
  updateUser: vi.fn(),
  updateAccount: vi.fn(),
  createAccount: vi.fn(),
  getAccountById: vi.fn(),
  getAccountsByUserId: vi.fn(),
  listAccountsByFundedEvalAccountIdStrict: vi.fn(),
  listActiveRithmicGrantBatchesForUser: vi.fn(),
  listRithmicGrantBatchesForEval: vi.fn(),
  logWebhook: vi.fn(),
  acquireUserProvisioningLock: vi.fn(),
  releaseUserProvisioningLock: vi.fn(),
  resetStaleProvisioningTasks: vi.fn(),
  reArmFailedProvisioningTasks: vi.fn(),
  refreshUserBillingState: vi.fn(),
  resolveActivationStatusForRow: vi.fn(),
  grantTradeseaAccount: vi.fn(),
  createTradingAccount: vi.fn(),
  createUser: vi.fn(),
  sendAccountCreatedEmail: vi.fn(),
  sendFundedAccountActivatedEmail: vi.fn(),
  sendAdminProvisioningFailureAlert: vi.fn(),
  handleEvaluationPassed: vi.fn(),
  ensureLiveTradingPassword: vi.fn(),
  getCaseVendorAuthoritySnapshot: vi.fn(),
  ensureSchemaStrict: vi.fn(),
  hydrateLegacyActivationTaskEvidence: vi.fn(),
  hydrateLegacyActivationBatchEvidence: vi.fn(),
  bindActivationFinancialLineage: vi.fn(),
  loadTradeseaActivationContract: vi.fn(),
  getTradeseaReleaseDecision: vi.fn(),
}))

vi.mock('@/lib/cron-auth', () => ({ verifyCronAuth: mocks.verifyCronAuth }))
vi.mock('@/lib/db', () => ({
  ensureSchemaStrict: mocks.ensureSchemaStrict,
  claimProvisioningTasks: mocks.claimProvisioningTasks,
  completeProvisioningTask: mocks.completeProvisioningTask,
  failProvisioningTask: mocks.failProvisioningTask,
  deferProvisioningTask: mocks.deferProvisioningTask,
  getUserById: mocks.getUserById,
  updateUser: mocks.updateUser,
  updateAccount: mocks.updateAccount,
  createAccount: mocks.createAccount,
  getAccountById: mocks.getAccountById,
  getAccountsByUserId: mocks.getAccountsByUserId,
  listAccountsByFundedEvalAccountIdStrict:
    mocks.listAccountsByFundedEvalAccountIdStrict,
  listActiveRithmicGrantBatchesForUser:
    mocks.listActiveRithmicGrantBatchesForUser,
  listRithmicGrantBatchesForEval: mocks.listRithmicGrantBatchesForEval,
  logWebhook: mocks.logWebhook,
  acquireUserProvisioningLock: mocks.acquireUserProvisioningLock,
  releaseUserProvisioningLock: mocks.releaseUserProvisioningLock,
  resetStaleProvisioningTasks: mocks.resetStaleProvisioningTasks,
  reArmFailedProvisioningTasks: mocks.reArmFailedProvisioningTasks,
  refreshUserBillingState: mocks.refreshUserBillingState,
  resolveActivationStatusForRow: mocks.resolveActivationStatusForRow,
  hydrateLegacyTradeseaActivationTaskEvidenceStrict:
    mocks.hydrateLegacyActivationTaskEvidence,
  hydrateLegacyTradeseaActivationBatchEvidenceStrict:
    mocks.hydrateLegacyActivationBatchEvidence,
  bindTradeseaActivationFinancialLineageStrict:
    mocks.bindActivationFinancialLineage,
}))
vi.mock('@/lib/volumetrica', () => ({
  normalizeAccountStyle: () => 'track',
  createTradingAccount: mocks.createTradingAccount,
  createUser: mocks.createUser,
}))
vi.mock('@/lib/email', () => ({
  sendAccountCreatedEmail: mocks.sendAccountCreatedEmail,
  sendFundedAccountActivatedEmail: mocks.sendFundedAccountActivatedEmail,
  sendAdminProvisioningFailureAlert: mocks.sendAdminProvisioningFailureAlert,
}))
vi.mock('@/lib/auto-activate', () => ({
  handleEvaluationPassed: mocks.handleEvaluationPassed,
}))
vi.mock('@/lib/deepcharts-login', () => ({
  ensureLiveTradingPassword: mocks.ensureLiveTradingPassword,
}))
vi.mock('@/lib/rithmic/grant', () => ({
  grantTradeseaAccount: mocks.grantTradeseaAccount,
  TradeseaGrantError: mocks.GrantError,
}))
vi.mock('@/lib/case-vendor-hold-ledger', () => ({
  getCaseVendorAuthoritySnapshot:
    mocks.getCaseVendorAuthoritySnapshot,
}))
vi.mock('@/lib/tradesea-activation-contract', () => ({
  classifyTradeseaActivationEvidence: (
    payload: Record<string, unknown> | null,
  ) => {
    const values = [
      payload?.activationInvoiceId,
      payload?.activationOrderId,
      payload?.activationPaymentId,
    ]
    if (values.every(value => value == null)) return { kind: 'absent' }
    const canonical = values.map(value =>
      typeof value === 'string' ? value.trim() : '',
    )
    return canonical.every(Boolean)
      ? {
          kind: 'complete',
          evidence: {
            invoiceId: canonical[0],
            orderId: canonical[1],
            paymentId: canonical[2],
          },
        }
      : { kind: 'partial' }
  },
  loadTradeseaActivationContract:
    mocks.loadTradeseaActivationContract,
}))
vi.mock('@/lib/tradesea-release-policy', () => ({
  getTradeseaReleaseDecision: mocks.getTradeseaReleaseDecision,
}))

import { GET } from '@/app/api/cron/process-provisioning/route'

const TASK = {
  id: 'task-1',
  accountId: 'eval-1',
  userId: 'user-1',
  taskType: 'activation_funded',
  payload: {
    evalAccountId: 'eval-1',
    accountStyle: 'track',
    accountSize: 50_000,
    userEmail: 'trader@example.com',
    userName: 'Test',
    activationInvoiceId: 'invoice-1',
    activationOrderId: 'order-1',
    activationPaymentId: 'payment-1',

  },
  status: 'processing',
  attempts: 0,
  maxAttempts: 5,
  nextAttemptAt: new Date().toISOString(),
  lastError: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
}

const OWNER = {
  id: TASK.userId,
  email: 'trader@example.com',
  name: 'Test',
  surname: 'Trader',
  rithmicUserId: 'PFMTestTrader',
  rithmicPassword: 'test-rithmic-password',
}

function exactEvalAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: TASK.accountId,
    userId: TASK.userId,
    provider: 'tradesea',
    volumetricaAccountId: 'tradesea:red0001',
    externalAccountId: 'red0001',
    externalUserId: OWNER.rithmicUserId,
    accountType: 'evaluation',
    accountSize: 50_000,
    billingStyle: 'activation',
    accountStyle: 'track',
    status: 'awaiting_activation',
    provisioningStatus: 'completed',
    ...overrides,
  }
}

function exactFundedAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: 'funded-existing',
    userId: TASK.userId,
    provider: 'tradesea',
    volumetricaAccountId: 'tradesea:red0002',
    externalAccountId: 'red0002',
    externalUserId: OWNER.rithmicUserId,
    accountType: 'funded',
    accountSize: 50_000,
    billingStyle: 'activation',
    accountStyle: 'track',
    fundedEvalAccountId: TASK.accountId,
    status: 'active',
    provisioningStatus: 'completed',
    ...overrides,
  }
}

function exactActivationGrantBatch(
  payloadOverrides: Record<string, unknown> = {},
) {
  return {
    id: 'batch-existing',
    opType: 'grant_account',
    accountId: null,
    userId: TASK.userId,
    payloadJson: {
      externalUserId: OWNER.rithmicUserId,
      externalAccountId: 'red0002',
      filename: 'rithmic_batch_existing.csv',
      sizeKey: '50k',
      accountSize: 50_000,
      accountType: 'funded',
      billingStyle: 'activation',
      releaseCapability: 'activation_purchase',
      accountStyle: 'track',
      evalAccountId: TASK.accountId,
      activationInvoiceId: TASK.payload.activationInvoiceId,
      activationOrderId: TASK.payload.activationOrderId,
      activationPaymentId: TASK.payload.activationPaymentId,
      ...payloadOverrides,
    },
    status: 'submitted',
    createdAt: new Date().toISOString(),
    submittedAt: new Date().toISOString(),
    submittedFilename: 'rithmic_batch_existing.csv',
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
    attempts: 1,
  }
}

function cronRequest(): NextRequest {
  return new NextRequest('https://pilot.test/api/cron/process-provisioning')
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    if (typeof (mock as any).mockReset === 'function') {
      ;(mock as any).mockReset()
    }
  }

  mocks.verifyCronAuth.mockReturnValue(true)
  mocks.ensureSchemaStrict.mockResolvedValue(undefined)
  mocks.resetStaleProvisioningTasks.mockResolvedValue(0)
  mocks.reArmFailedProvisioningTasks.mockResolvedValue(0)
  mocks.claimProvisioningTasks.mockResolvedValue([TASK])
  mocks.getUserById.mockResolvedValue(OWNER)
  mocks.getCaseVendorAuthoritySnapshot.mockResolvedValue({
    userId: TASK.userId,
    caseFrozenAt: null,
    caseFreezeReason: null,
    generation: 0,
    unfreezeToken: null,
    vendorPending: false,
    vendorPendingGeneration: null,
  })
  mocks.updateAccount.mockResolvedValue({
    id: TASK.accountId,
    status: 'upgraded',
  })
  mocks.getAccountsByUserId.mockResolvedValue([])
  mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([])
  mocks.listActiveRithmicGrantBatchesForUser.mockResolvedValue([])
  mocks.listRithmicGrantBatchesForEval.mockResolvedValue([])
  mocks.logWebhook.mockResolvedValue(undefined)
  mocks.acquireUserProvisioningLock.mockResolvedValue(true)
  mocks.releaseUserProvisioningLock.mockResolvedValue(undefined)
  mocks.grantTradeseaAccount.mockResolvedValue({
    batchId: 'batch-new',
    externalAccountId: 'red0003',
  })
  mocks.getTradeseaReleaseDecision.mockReturnValue({
    allowed: true,
    reason: 'allowed',
    ceiling: 'internal',
  })
  mocks.hydrateLegacyActivationTaskEvidence.mockResolvedValue({
    invoiceId: TASK.payload.activationInvoiceId,
    orderId: TASK.payload.activationOrderId,
    paymentId: TASK.payload.activationPaymentId,
  })
  mocks.hydrateLegacyActivationBatchEvidence.mockResolvedValue({
    invoiceId: TASK.payload.activationInvoiceId,
    orderId: TASK.payload.activationOrderId,
    paymentId: TASK.payload.activationPaymentId,
  })
  mocks.bindActivationFinancialLineage.mockResolvedValue(undefined)
  mocks.loadTradeseaActivationContract.mockImplementation(async () => ({
    evalAccount: exactEvalAccount(),
    owner: OWNER,
    invoice: {
      id: TASK.payload.activationInvoiceId,
      amount: 12_900,
    },
    payment: {
      id: TASK.payload.activationPaymentId,
    },
    evalAccountId: TASK.accountId,
    userId: TASK.userId,
    accountSize: 50_000,
    accountStyle: 'track',
    billingStyle: 'activation',
    externalUserId: OWNER.rithmicUserId,
  }))
})

describe('activation-funded provisioning provider fence', () => {
  it('defers a case-frozen owner without burning an attempt', async () => {
    mocks.getCaseVendorAuthoritySnapshot.mockResolvedValue({
      userId: TASK.userId,
      caseFrozenAt: new Date().toISOString(),
      caseFreezeReason: 'review',
      generation: 1,
      unfreezeToken: null,
      vendorPending: true,
      vendorPendingGeneration: 1,
    })

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 0,
    })
    expect(mocks.deferProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      15,
      'deferred — user case-frozen',
    )
    expect(mocks.getAccountById).not.toHaveBeenCalled()
    expect(mocks.failProvisioningTask).not.toHaveBeenCalled()
  })

  it('fails the case gate closed when its authority read is unavailable', async () => {
    mocks.getCaseVendorAuthoritySnapshot.mockRejectedValue(
      new Error('database unavailable'),
    )

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 0,
    })
    expect(mocks.deferProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      15,
      'deferred — case-freeze gate unavailable',
    )
    expect(mocks.getAccountById).not.toHaveBeenCalled()
    expect(mocks.failProvisioningTask).not.toHaveBeenCalled()
  })

  it('hydrates an all-absent legacy task before replaying its paid contract', async () => {
    const {
      activationInvoiceId: _invoiceId,
      activationOrderId: _orderId,
      activationPaymentId: _paymentId,
      ...legacyPayload
    } = TASK.payload
    mocks.claimProvisioningTasks.mockResolvedValue([{
      ...TASK,
      payload: legacyPayload,
    }])
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 0,
    })
    expect(
      mocks.hydrateLegacyActivationTaskEvidence,
    ).toHaveBeenCalledWith({
      taskId: TASK.id,
      evalAccountId: TASK.accountId,
      userId: TASK.userId,
    })
    expect(mocks.loadTradeseaActivationContract).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedInvoiceId: TASK.payload.activationInvoiceId,
        expectedOrderId: TASK.payload.activationOrderId,
        expectedPaymentId: TASK.payload.activationPaymentId,
        phase: 'replay',
      }),
    )
    expect(mocks.grantTradeseaAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        activationEvidence: {
          invoiceId: TASK.payload.activationInvoiceId,
          orderId: TASK.payload.activationOrderId,
          paymentId: TASK.payload.activationPaymentId,
        },
      }),
    )
    expect(mocks.deferProvisioningTask).toHaveBeenCalled()
    expect(mocks.failProvisioningTask).not.toHaveBeenCalled()
  })

  it('fails a partial or blank task triplet without inferring money evidence', async () => {
    mocks.claimProvisioningTasks.mockResolvedValue([{
      ...TASK,
      payload: {
        ...TASK.payload,
        activationOrderId: ' ',
        activationPaymentId: undefined,
      },
    }])
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 1,
    })
    expect(mocks.failProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      expect.stringContaining('partial or blank immutable payment evidence'),
    )
    expect(
      mocks.hydrateLegacyActivationTaskEvidence,
    ).not.toHaveBeenCalled()
    expect(mocks.loadTradeseaActivationContract).not.toHaveBeenCalled()
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
  })

  it('hydrates an unresolved legacy batch before identity replay and never remints it', async () => {
    const legacyBatch = exactActivationGrantBatch()
    delete (legacyBatch.payloadJson as any).activationInvoiceId
    delete (legacyBatch.payloadJson as any).activationOrderId
    delete (legacyBatch.payloadJson as any).activationPaymentId
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())
    mocks.listRithmicGrantBatchesForEval.mockResolvedValue([
      legacyBatch,
    ])

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 0,
    })
    expect(
      mocks.hydrateLegacyActivationBatchEvidence,
    ).toHaveBeenCalledWith({
      batchId: legacyBatch.id,
      evalAccountId: TASK.accountId,
      userId: TASK.userId,
    })
    expect(mocks.deferProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      5,
      expect.stringContaining(
        'submitted; awaiting funded account materialization',
      ),
    )
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
    expect(mocks.completeProvisioningTask).not.toHaveBeenCalled()
  })

  it('fails closed when legacy evidence recovery cannot prove one clean lineage', async () => {
    const {
      activationInvoiceId: _invoiceId,
      activationOrderId: _orderId,
      activationPaymentId: _paymentId,
      ...legacyPayload
    } = TASK.payload
    mocks.claimProvisioningTasks.mockResolvedValue([{
      ...TASK,
      payload: legacyPayload,
    }])
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())
    mocks.hydrateLegacyActivationTaskEvidence.mockRejectedValue(
      new Error('no unique clean activation payment lineage'),
    )

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 1,
    })
    expect(mocks.failProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      expect.stringContaining(
        'no unique clean activation payment lineage',
      ),
    )
    expect(mocks.loadTradeseaActivationContract).not.toHaveBeenCalled()
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
  })

  it('submits a legacy TradeSea sentinel task, then defers until poll materializes it', async () => {
    mocks.getAccountById.mockResolvedValue(
      exactEvalAccount({ provider: null }),
    )

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 0,
    })
    expect(mocks.grantTradeseaAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        releaseCapability: 'activation_purchase',
        user: OWNER,
        accountType: 'funded',
        billingStyle: 'activation',
        accountStyle: 'track',
        evalAccountId: TASK.accountId,
      }),
    )
    expect(mocks.deferProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      5,
      expect.stringContaining('submitted; awaiting funded account materialization'),
    )
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.completeProvisioningTask).not.toHaveBeenCalled()
    expect(mocks.failProvisioningTask).not.toHaveBeenCalled()
    expect(mocks.createUser).not.toHaveBeenCalled()
    expect(mocks.createTradingAccount).not.toHaveBeenCalled()
  })

  it.each([
    'pending',
    'submitted',
    'completing',
    'unknown_outcome',
  ])(
    'defers an exact %s grant without upgrading or completing the paid task',
    async (status) => {
      mocks.getAccountById.mockResolvedValue(exactEvalAccount())
      mocks.listRithmicGrantBatchesForEval.mockResolvedValue([{
        ...exactActivationGrantBatch(),
        status,
      }])

      const response = await GET(cronRequest())

      await expect(response.json()).resolves.toMatchObject({
        processed: 1,
        success: 0,
        failed: 0,
      })
      expect(mocks.deferProvisioningTask).toHaveBeenCalledWith(
        TASK.id,
        5,
        expect.stringContaining(
          `${status}; awaiting funded account materialization`,
        ),
      )
      expect(mocks.updateAccount).not.toHaveBeenCalled()
      expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
      expect(mocks.completeProvisioningTask).not.toHaveBeenCalled()
      expect(mocks.failProvisioningTask).not.toHaveBeenCalled()
    },
  )

  it('does not treat a materialized row as acknowledgement while its exact batch is unresolved', async () => {
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())
    mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([
      exactFundedAccount(),
    ])
    mocks.listRithmicGrantBatchesForEval.mockResolvedValue([{
      ...exactActivationGrantBatch(),
      status: 'completing',
    }])

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 0,
    })
    expect(mocks.deferProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      5,
      expect.stringContaining(
        'completing; awaiting funded account materialization',
      ),
    )
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.completeProvisioningTask).not.toHaveBeenCalled()
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
  })

  it('retries after definitive failed history and keeps the new submission deferred', async () => {
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())
    mocks.listRithmicGrantBatchesForEval.mockResolvedValue([{
      ...exactActivationGrantBatch(),
      status: 'failed',
      submittedAt: null,
      submittedFilename: null,
      failedAt: new Date().toISOString(),
      lastError: 'vendor rejected before account creation',
    }])

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 0,
    })
    expect(mocks.grantTradeseaAccount).toHaveBeenCalledTimes(1)
    expect(mocks.deferProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      5,
      expect.stringContaining(
        'batch-new submitted; awaiting funded account materialization',
      ),
    )
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.completeProvisioningTask).not.toHaveBeenCalled()
    expect(mocks.failProvisioningTask).not.toHaveBeenCalled()
  })

  it('accepts fresh funded materialization observed after completed history', async () => {
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())
    mocks.listAccountsByFundedEvalAccountIdStrict
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([exactFundedAccount()])
    mocks.listRithmicGrantBatchesForEval.mockResolvedValue([{
      ...exactActivationGrantBatch(),
      accountId: 'funded-existing',
      status: 'completed',
      completedAt: new Date().toISOString(),
    }])

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 1,
      failed: 0,
    })
    expect(
      mocks.listAccountsByFundedEvalAccountIdStrict,
    ).toHaveBeenCalledTimes(2)
    expect(mocks.updateAccount).toHaveBeenCalledWith(
      TASK.accountId,
      { status: 'upgraded' },
    )
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
    expect(mocks.completeProvisioningTask).toHaveBeenCalledWith(TASK.id)
    expect(mocks.failProvisioningTask).not.toHaveBeenCalled()
  })

  it('requires a completed batch to bind the exact local funded account id', async () => {
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())
    mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([
      exactFundedAccount(),
    ])
    mocks.listRithmicGrantBatchesForEval.mockResolvedValue([{
      ...exactActivationGrantBatch(),
      accountId: 'different-funded-row',
      status: 'completed',
      completedAt: new Date().toISOString(),
    }])

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 1,
    })
    expect(mocks.failProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      expect.stringContaining('has no exactly bound funded row'),
    )
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.completeProvisioningTask).not.toHaveBeenCalled()
  })

  it('parks a paid task without burning attempts while the release gate is closed', async () => {
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())
    mocks.getTradeseaReleaseDecision.mockReturnValue({
      allowed: false,
      reason: 'checked_in_permit_missing',
      ceiling: 'coming_soon',
    })

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 0,
    })
    expect(mocks.deferProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      15,
      expect.stringContaining('vendor release'),
    )
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
    expect(mocks.failProvisioningTask).not.toHaveBeenCalled()
  })

  it('fails a linked local funded row whose TradeSea identity is wrong', async () => {
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())
    mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([
      exactFundedAccount({
        provider: 'volumetrica',
        volumetricaAccountId: 'vol-funded-1',
        externalAccountId: null,
      }),
    ])

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 1,
    })
    expect(mocks.failProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      expect.stringContaining(
        'does not match TradeSea activation identity',
      ),
    )
    expect(mocks.listRithmicGrantBatchesForEval).not.toHaveBeenCalled()
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
    expect(mocks.completeProvisioningTask).not.toHaveBeenCalled()
  })

  it('blocks an exact terminal funded row rather than minting a replacement', async () => {
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())
    mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([
      exactFundedAccount({ status: 'failed' }),
    ])

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 1,
    })
    expect(mocks.failProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      expect.stringContaining('without completed acknowledgement'),
    )
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
    expect(mocks.completeProvisioningTask).not.toHaveBeenCalled()
  })

  it('fails closed when the strict funded-lineage inventory read fails', async () => {
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())
    mocks.listAccountsByFundedEvalAccountIdStrict.mockRejectedValue(
      new Error('account inventory unavailable'),
    )

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 1,
    })
    expect(mocks.failProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      'account inventory unavailable',
    )
    expect(mocks.listRithmicGrantBatchesForEval).not.toHaveBeenCalled()
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
  })

  it('fails closed when same-eval batch lineage has a different grant shape', async () => {
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())
    mocks.listRithmicGrantBatchesForEval.mockResolvedValue([
      exactActivationGrantBatch({
        sizeKey: '100k',
        accountSize: 100_000,
      }),
    ])

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 1,
    })
    expect(mocks.failProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      expect.stringContaining('identity mismatch'),
    )
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
    expect(mocks.completeProvisioningTask).not.toHaveBeenCalled()
  })

  it('does not remint after an exact completed batch loses its local row', async () => {
    mocks.getAccountById.mockResolvedValue(
      exactEvalAccount({ status: 'upgraded' }),
    )
    mocks.listRithmicGrantBatchesForEval.mockResolvedValue([{
      ...exactActivationGrantBatch(),
      status: 'completed',
      completedAt: new Date().toISOString(),
    }])

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 1,
    })
    expect(mocks.failProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      expect.stringContaining('has no exactly bound funded row'),
    )
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
    expect(mocks.completeProvisioningTask).not.toHaveBeenCalled()
  })

  it('fails a concurrent funded-eval conflict owned by another user', async () => {
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())
    const wrongOwnerBatch = {
      ...exactActivationGrantBatch(),
      id: 'batch-wrong-owner',
      userId: 'user-2',
    }
    mocks.grantTradeseaAccount.mockRejectedValue(
      new mocks.GrantError(
        'funded eval lineage already exists',
        'concurrent',
        'not_dispatched',
        wrongOwnerBatch,
      ),
    )

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 1,
    })
    expect(mocks.failProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      expect.stringContaining('for another user'),
    )
    expect(mocks.deferProvisioningTask).not.toHaveBeenCalled()
    expect(mocks.completeProvisioningTask).not.toHaveBeenCalled()
  })

  it('fails a same-eval conflict that already requires manual review', async () => {
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())
    const reviewBatch = {
      ...exactActivationGrantBatch(),
      id: 'batch-review',
      status: 'needs_review',
      reviewRequiredAt: new Date().toISOString(),
    }
    mocks.grantTradeseaAccount.mockRejectedValue(
      new mocks.GrantError(
        'funded eval lineage already exists',
        'concurrent',
        'not_dispatched',
        reviewBatch,
      ),
    )

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 1,
    })
    expect(mocks.failProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      expect.stringContaining('requires manual reconciliation'),
    )
    expect(mocks.deferProvisioningTask).not.toHaveBeenCalled()
    expect(mocks.completeProvisioningTask).not.toHaveBeenCalled()
  })

  it('fails an unrelated owner-wide needs-review blocker after a concurrent admission loss', async () => {
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())
    mocks.grantTradeseaAccount.mockRejectedValue(
      new mocks.GrantError('another grant is active', 'concurrent'),
    )
    mocks.listActiveRithmicGrantBatchesForUser.mockResolvedValue([{
      ...exactActivationGrantBatch({ evalAccountId: 'eval-other' }),
      id: 'batch-owner-review',
      status: 'needs_review',
      reviewRequiredAt: new Date().toISOString(),
    }])

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 1,
    })
    expect(mocks.listActiveRithmicGrantBatchesForUser).toHaveBeenCalledWith(
      OWNER.id,
    )
    expect(mocks.failProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      expect.stringContaining('requires manual reconciliation'),
    )
    expect(mocks.deferProvisioningTask).not.toHaveBeenCalled()
    expect(mocks.completeProvisioningTask).not.toHaveBeenCalled()
  })

  it('defers an unresolved owner-wide blocker after a concurrent admission loss', async () => {
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())
    mocks.grantTradeseaAccount.mockRejectedValue(
      new mocks.GrantError('another grant is active', 'concurrent'),
    )
    mocks.listActiveRithmicGrantBatchesForUser.mockResolvedValue([{
      ...exactActivationGrantBatch({ evalAccountId: 'eval-other' }),
      id: 'batch-owner-submitted',
      status: 'submitted',
    }])

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 0,
    })
    expect(mocks.deferProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      5,
      'deferred — another TradeSea grant is unresolved',
    )
    expect(mocks.failProvisioningTask).not.toHaveBeenCalled()
    expect(mocks.completeProvisioningTask).not.toHaveBeenCalled()
  })

  it('defers a retryable auto-activation result without consuming attempts', async () => {
    mocks.claimProvisioningTasks.mockResolvedValue([{
      ...TASK,
      id: 'task-auto-activate',
      taskType: 'auto_activate',
    }])
    mocks.handleEvaluationPassed.mockResolvedValue({
      success: false,
      retryable: true,
      error: 'another TradeSea grant remains unresolved',
    })

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 0,
    })
    expect(mocks.deferProvisioningTask).toHaveBeenCalledWith(
      'task-auto-activate',
      5,
      'deferred — another TradeSea grant remains unresolved',
    )
    expect(mocks.failProvisioningTask).not.toHaveBeenCalled()
  })

  it('defers without burning an attempt when atomic grant admission loses to a freeze', async () => {
    mocks.getAccountById.mockResolvedValue(exactEvalAccount())
    mocks.grantTradeseaAccount.mockRejectedValue(
      Object.assign(new Error('case authority advanced'), {
        name: 'TradeseaGrantError',
        stage: 'authority',
      }),
    )

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 0,
    })
    expect(mocks.deferProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      15,
      'deferred — TradeSea grant blocked by case authority',
    )
    expect(mocks.failProvisioningTask).not.toHaveBeenCalled()
    expect(mocks.completeProvisioningTask).not.toHaveBeenCalled()
  })

  it('fails corrupt Volumetrica attribution before lock or either vendor plane', async () => {
    mocks.getAccountById.mockResolvedValue(exactEvalAccount({
      provider: 'volumetrica',
      volumetricaAccountId: 'vol-1',
    }))

    const response = await GET(cronRequest())

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      success: 0,
      failed: 1,
    })
    expect(mocks.failProvisioningTask).toHaveBeenCalledWith(
      TASK.id,
      expect.stringContaining('external_id_on_volumetrica'),
    )
    expect(mocks.acquireUserProvisioningLock).not.toHaveBeenCalled()
    expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
    expect(mocks.createUser).not.toHaveBeenCalled()
    expect(mocks.createTradingAccount).not.toHaveBeenCalled()
  })
})
