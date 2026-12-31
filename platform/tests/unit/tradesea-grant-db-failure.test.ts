import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getAccountByExternalAccountIdStrict: vi.fn(),
  getAccountByIdStrict: vi.fn(),
  listAccountsByFundedEvalAccountIdStrict: vi.fn(),
  updateAccount: vi.fn(),
  resolveActivationStatusForRow: vi.fn(),
  createAccount: vi.fn(),
  getUserById: vi.fn(),
  updateUser: vi.fn(),
  markCompleted: vi.fn(),
  scrubPendingSecret: vi.fn(),
  upsertSnapshot: vi.fn(),
  sendAccountCreatedEmail: vi.fn(),
  refreshHeldCaseVendorTargets: vi.fn(),
  freezeUserForCase: vi.fn(),
  bindActivationFinancialLineage: vi.fn(),
  activateFinanciallyBoundAccount: vi.fn(),
  hydrateLegacyActivationBatchEvidence: vi.fn(),
  loadTradeseaActivationContract: vi.fn(),
}))

vi.mock('@/lib/rithmic/sftp', () => ({
  SFTP_FOLDERS: {
    COPERATIONS: 'coperations',
    ARCHIVE: 'archive',
    ERRORS: 'errors',
    UNPROCESSED: 'unprocessed',
    REPORT_ACCOUNTS: 'report_accounts',
  },
  isRithmicConfigured: () => true,
  withSftpSession: vi.fn(),
  requestReport: vi.fn(),
  listDir: vi.fn(),
  getFile: vi.fn(),
  deleteFile: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  listOpenRithmicBatches: vi.fn(),
  markRithmicBatchCompleted: mocks.markCompleted,
  markRithmicBatchFailed: vi.fn(),
  markRithmicBatchNeedsReview: vi.fn(),
  markRithmicBatchArchiveObserved: vi.fn(),
  markRithmicOutgoingAck: vi.fn(),
  touchRithmicOutgoingPolled: vi.fn(),
  claimRithmicBatchForCompletion: vi.fn(),
  quarantineRithmicBatchClaim: vi.fn(),
  scrubRithmicBatchPendingSecret: mocks.scrubPendingSecret,
  createAccount: mocks.createAccount,
  getAccountByExternalAccountIdStrict: mocks.getAccountByExternalAccountIdStrict,
  getAccountByIdStrict: mocks.getAccountByIdStrict,
  listAccountsByFundedEvalAccountIdStrict:
    mocks.listAccountsByFundedEvalAccountIdStrict,
  updateAccount: mocks.updateAccount,
  resolveActivationStatusForRow: mocks.resolveActivationStatusForRow,
  getUserById: mocks.getUserById,
  updateUser: mocks.updateUser,
  upsertTradeseaSnapshot: mocks.upsertSnapshot,
  bindTradeseaActivationFinancialLineageStrict:
    mocks.bindActivationFinancialLineage,
  activateTradeseaFinanciallyBoundAccountStrict:
    mocks.activateFinanciallyBoundAccount,
  hydrateLegacyTradeseaActivationBatchEvidenceStrict:
    mocks.hydrateLegacyActivationBatchEvidence,
}))

vi.mock('@/lib/rithmic/acknowledgement', () => ({
  resolveRithmicAcknowledgementHandler: vi.fn(),
  applyRithmicNonGrantAcknowledgement: vi.fn(),
  applyRithmicReviewProjection: vi.fn(),
  applyRithmicWholeFileFailureProjection: vi.fn(),
}))

vi.mock('@/lib/rithmic-password-crypto', () => ({
  decryptRithmicPassword: vi.fn(() => 'pending-password'),
}))

vi.mock('@/lib/email', () => ({
  sendTradeseaAccountCreatedEmail: mocks.sendAccountCreatedEmail,
}))

vi.mock('@/lib/discord', () => ({
  syncDiscordRoleForUser: vi.fn(),
  isDiscordConfigured: () => false,
}))

vi.mock('@/lib/tradesea-release-policy', () => ({
  getTradeseaReleaseDecision: vi.fn((capability: string) => ({
    allowed: true,
    capability,
    ceiling: 'internal_canary',
    reason: 'allowed_internal_canary',
  })),
  assertTradeseaVendorWriteCapability: vi.fn(),
}))

vi.mock('@/lib/case-vendor-hold-ledger', () => ({
  getCaseVendorHoldOperationByBatchId: vi.fn(),
  observeCaseVendorHoldTransport: vi.fn(),
  refreshHeldCaseVendorTargets: mocks.refreshHeldCaseVendorTargets,
}))
vi.mock('@/lib/case-freeze', () => ({
  freezeUserForCase: mocks.freezeUserForCase,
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

import {
  completeGrant,
  TradeseaGrantAuthorityParkedError,
} from '@/lib/rithmic/poll'

const grantBatch = {
  id: 'rab-grant-db-failure-1',
  opType: 'grant_account',
  accountId: 'account-1',
  userId: 'user-1',
  status: 'completing',
  payloadJson: {
    accountSize: 50_000,
    accountType: 'evaluation',
    accountStyle: 'track',
    billingStyle: 'standard',
    releaseCapability: 'new_eval_purchase',
    externalAccountId: 'red00000147',
    externalUserId: 'PFMuser',
    encryptedPassword: 'encrypted-pending-secret',
  },
} as any

function activationGrantBatch(
  payloadOverrides: Record<string, unknown> = {},
) {
  return {
    ...grantBatch,
    id: 'rab-grant-activation-funded-1',
    accountId: null,
    payloadJson: {
      ...grantBatch.payloadJson,
      accountType: 'funded',
      billingStyle: 'activation',
      releaseCapability: 'activation_purchase',
      evalAccountId: 'eval-activation-1',
      activationInvoiceId: 'invoice-activation-1',
      activationOrderId: 'order-activation-1',
      activationPaymentId: 'payment-activation-1',
      ...payloadOverrides,
    },
  } as any
}

function activationEval(overrides: Record<string, unknown> = {}) {
  return {
    id: 'eval-activation-1',
    userId: 'user-1',
    provider: 'tradesea',
    externalAccountId: 'red00000146',
    externalUserId: 'PFMuser',
    volumetricaAccountId: 'tradesea:red00000146',
    accountSize: 50_000,
    accountType: 'evaluation',
    accountStyle: 'track',
    billingStyle: 'activation',
    status: 'awaiting_activation',
    ...overrides,
  }
}

function activationFunded(overrides: Record<string, unknown> = {}) {
  return {
    id: 'funded-activation-1',
    userId: 'user-1',
    provider: 'tradesea',
    externalAccountId: 'red00000147',
    externalUserId: 'PFMuser',
    volumetricaAccountId: 'tradesea:red00000147',
    accountSize: 50_000,
    accountType: 'funded',
    accountStyle: 'track',
    billingStyle: 'activation',
    status: 'provisioning',
    provisioningStatus: 'pending',
    fundedEvalAccountId: 'eval-activation-1',
    createdAt: '2026-07-31T00:00:00.000Z',
    ...overrides,
  }
}

describe('Tradesea grant completion DB failure containment', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.resolveActivationStatusForRow.mockResolvedValue('active')
    mocks.markCompleted.mockResolvedValue(true)
    mocks.scrubPendingSecret.mockResolvedValue(undefined)
    mocks.refreshHeldCaseVendorTargets.mockResolvedValue(null)
    mocks.freezeUserForCase.mockResolvedValue({ frozen: true })
    mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([])
    mocks.bindActivationFinancialLineage.mockResolvedValue(undefined)
    mocks.hydrateLegacyActivationBatchEvidence.mockResolvedValue({
      invoiceId: 'invoice-activation-1',
      orderId: 'order-activation-1',
      paymentId: 'payment-activation-1',
    })
    mocks.activateFinanciallyBoundAccount.mockResolvedValue(
      activationFunded({
        status: 'active',
        provisioningStatus: 'completed',
        stripePaymentId: 'order-activation-1',
      }),
    )
    mocks.loadTradeseaActivationContract.mockResolvedValue({
      evalAccountId: 'eval-activation-1',
      userId: 'user-1',
      accountSize: 50_000,
      accountStyle: 'track',
      billingStyle: 'activation',
      externalUserId: 'PFMuser',
      invoice: {
        id: 'invoice-activation-1',
        amount: 12_900,
      },
      payment: { id: 'payment-activation-1' },
    })
    mocks.getUserById.mockResolvedValue({
      id: 'user-1',
      email: 'trader@example.com',
      name: 'Trader',
      rithmicUserId: 'PFMuser',
      rithmicPassword: 'existing-password',
      purchaseBlocked: false,
      caseFrozenAt: null,
    })
  })

  it('propagates an existing-account lookup failure without inserting or completing', async () => {
    mocks.getAccountByExternalAccountIdStrict
      .mockRejectedValue(new Error('account lookup unavailable'))

    await expect(completeGrant(grantBatch))
      .rejects.toThrow('account lookup unavailable')

    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.getUserById).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.scrubPendingSecret).not.toHaveBeenCalled()
    expect(mocks.sendAccountCreatedEmail).not.toHaveBeenCalled()
  })

  it('propagates an account update failure without completing the batch', async () => {
    mocks.getAccountByExternalAccountIdStrict.mockResolvedValue({
      id: 'account-1',
      userId: 'user-1',
      provider: 'tradesea',
      externalAccountId: 'red00000147',
      externalUserId: 'PFMuser',
      accountSize: 50_000,
      accountType: 'evaluation',
      accountStyle: 'track',
      billingStyle: 'standard',
      status: 'provisioning',
    })
    mocks.updateAccount
      .mockRejectedValue(new Error('account update unavailable'))

    await expect(completeGrant(grantBatch))
      .rejects.toThrow('account update unavailable')

    expect(mocks.resolveActivationStatusForRow)
      .toHaveBeenCalledWith('account-1', 'active')
    expect(mocks.updateAccount).toHaveBeenCalledWith(
      'account-1',
      {
        status: 'active',
        provisioningStatus: 'completed',
      },
    )
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.getUserById).toHaveBeenCalledWith('user-1')
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.scrubPendingSecret).not.toHaveBeenCalled()
    expect(mocks.sendAccountCreatedEmail).not.toHaveBeenCalled()
  })

  it('retains the pending secret when credential promotion fails', async () => {
    const existing = {
      id: 'account-1',
      userId: 'user-1',
      provider: 'tradesea',
      externalAccountId: 'red00000147',
      externalUserId: 'PFMuser',
      accountSize: 50_000,
      accountType: 'evaluation',
      accountStyle: 'track',
      billingStyle: 'standard',
      status: 'provisioning',
    }
    mocks.getAccountByExternalAccountIdStrict.mockResolvedValue(existing)
    mocks.updateAccount.mockResolvedValue({ ...existing, status: 'active' })
    mocks.getUserById.mockResolvedValue({
      id: 'user-1',
      email: 'trader@example.com',
      name: 'Trader',
      rithmicUserId: null,
      rithmicPassword: null,
    })
    mocks.updateUser.mockRejectedValue(
      new Error('credential promotion unavailable'),
    )

    await expect(completeGrant(grantBatch))
      .rejects.toThrow('credential promotion unavailable')

    expect(mocks.updateUser).toHaveBeenCalledWith('user-1', {
      rithmicUserId: 'PFMuser',
      rithmicPassword: 'pending-password',
    })
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.scrubPendingSecret).not.toHaveBeenCalled()
    expect(mocks.sendAccountCreatedEmail).not.toHaveBeenCalled()
  })

  it('materializes a frozen acknowledgement as nontradeable, refreshes its hold binding, and quarantines before credentials', async () => {
    const existing = {
      id: 'account-1',
      userId: 'user-1',
      provider: 'tradesea',
      externalAccountId: 'red00000147',
      externalUserId: 'PFMuser',
      accountSize: 50_000,
      accountType: 'evaluation',
      accountStyle: 'track',
      billingStyle: 'standard',
      status: 'provisioning',
    }
    mocks.getAccountByExternalAccountIdStrict.mockResolvedValue(existing)
    mocks.getUserById.mockResolvedValue({
      id: 'user-1',
      email: 'trader@example.com',
      name: 'Trader',
      rithmicUserId: 'PFMuser',
      rithmicPassword: 'existing-password',
      purchaseBlocked: false,
      caseFrozenAt: '2026-07-30T00:00:00.000Z',
    })
    mocks.refreshHeldCaseVendorTargets.mockResolvedValue({
      disposition: 'idempotent',
      generation: 1,
      unfreezeToken: null,
      holdCount: 1,
      operationCount: 0,
      reviewCount: 0,
    })
    mocks.updateAccount.mockResolvedValue({
      ...existing,
      status: 'awaiting_agreement',
    })

    await expect(completeGrant(grantBatch))
      .rejects.toThrow('parked under held case authority')

    expect(mocks.updateAccount).toHaveBeenCalledWith('account-1', {
      status: 'awaiting_agreement',
      provisioningStatus: 'completed',
    })
    expect(mocks.resolveActivationStatusForRow).not.toHaveBeenCalled()
    expect(mocks.refreshHeldCaseVendorTargets).toHaveBeenCalledTimes(2)
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.updateUser).not.toHaveBeenCalled()
    expect(mocks.scrubPendingSecret).not.toHaveBeenCalled()
    expect(mocks.sendAccountCreatedEmail).not.toHaveBeenCalled()
  })

  it('repairs an activation-paid originating eval when its funded grant materializes', async () => {
    const fundedBatch = activationGrantBatch()
    const fundedAccount = activationFunded()
    const evalAccount = activationEval()
    mocks.getAccountByIdStrict.mockResolvedValue(evalAccount)
    mocks.getAccountByExternalAccountIdStrict.mockResolvedValue(null)
    mocks.createAccount.mockResolvedValue(fundedAccount)
    mocks.updateAccount.mockImplementation(async (
      _accountId: string,
      patch: Record<string, unknown>,
    ) => ({ ...evalAccount, ...patch }))
    mocks.upsertSnapshot.mockResolvedValue(undefined)
    mocks.sendAccountCreatedEmail.mockResolvedValue(undefined)

    await expect(completeGrant(fundedBatch)).resolves.toBeUndefined()

    expect(mocks.createAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        fundedEvalAccountId: 'eval-activation-1',
        status: 'provisioning',
        provisioningStatus: 'pending',
        stripePaymentId: 'order-activation-1',
        giveawayStatus: undefined,
      }),
    )
    expect(mocks.bindActivationFinancialLineage).toHaveBeenCalledWith({
      invoiceId: 'invoice-activation-1',
      orderId: 'order-activation-1',
      paymentId: 'payment-activation-1',
      evalAccountId: 'eval-activation-1',
      userId: 'user-1',
      fundedAccountId: fundedAccount.id,
      amountCents: 12_900,
    })
    expect(mocks.activateFinanciallyBoundAccount).toHaveBeenCalledWith({
      invoiceId: 'invoice-activation-1',
      orderId: 'order-activation-1',
      paymentId: 'payment-activation-1',
      evalAccountId: 'eval-activation-1',
      userId: 'user-1',
      fundedAccountId: fundedAccount.id,
      amountCents: 12_900,
      accountSize: 50_000,
      accountStyle: 'track',
      externalAccountId: 'red00000147',
      externalUserId: 'PFMuser',
      expectedStatus: 'provisioning',
      nextStatus: 'active',
    })
    expect(mocks.updateAccount).toHaveBeenCalledTimes(1)
    expect(mocks.updateAccount).toHaveBeenCalledWith(
      'eval-activation-1',
      { status: 'upgraded' },
    )
    expect(mocks.bindActivationFinancialLineage.mock.invocationCallOrder[0])
      .toBeLessThan(
        mocks.activateFinanciallyBoundAccount.mock.invocationCallOrder[0],
      )
    expect(
      mocks.activateFinanciallyBoundAccount.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.updateAccount.mock.invocationCallOrder[0])
    expect(mocks.markCompleted).toHaveBeenCalledWith(
      fundedBatch.id,
      fundedAccount.id,
    )
  })

  it('hydrates an all-absent legacy activation batch before any account side effect', async () => {
    const fundedBatch = activationGrantBatch({
      activationInvoiceId: undefined,
      activationOrderId: undefined,
      activationPaymentId: undefined,
    })
    const fundedAccount = activationFunded()
    const evalAccount = activationEval()
    mocks.getAccountByIdStrict.mockResolvedValue(evalAccount)
    mocks.getAccountByExternalAccountIdStrict.mockResolvedValue(null)
    mocks.createAccount.mockResolvedValue(fundedAccount)
    mocks.updateAccount.mockResolvedValue({
      ...evalAccount,
      status: 'upgraded',
    })
    mocks.upsertSnapshot.mockResolvedValue(undefined)
    mocks.sendAccountCreatedEmail.mockResolvedValue(undefined)

    await expect(completeGrant(fundedBatch)).resolves.toBeUndefined()

    expect(
      mocks.hydrateLegacyActivationBatchEvidence,
    ).toHaveBeenCalledWith({
      batchId: fundedBatch.id,
      evalAccountId: 'eval-activation-1',
      userId: 'user-1',
    })
    expect(
      mocks.hydrateLegacyActivationBatchEvidence.mock
        .invocationCallOrder[0],
    ).toBeLessThan(
      mocks.loadTradeseaActivationContract.mock
        .invocationCallOrder[0],
    )
    expect(
      mocks.loadTradeseaActivationContract,
    ).toHaveBeenCalledWith(expect.objectContaining({
      expectedInvoiceId: 'invoice-activation-1',
      expectedOrderId: 'order-activation-1',
      expectedPaymentId: 'payment-activation-1',
      phase: 'acknowledgement',
    }))
    expect(mocks.bindActivationFinancialLineage).toHaveBeenCalledTimes(1)
    expect(mocks.activateFinanciallyBoundAccount).toHaveBeenCalledTimes(1)
    expect(mocks.markCompleted).toHaveBeenCalledWith(
      fundedBatch.id,
      fundedAccount.id,
    )
  })

  it('rejects partial legacy batch evidence without hydrating or materializing an account', async () => {
    const fundedBatch = activationGrantBatch({
      activationOrderId: ' ',
      activationPaymentId: undefined,
    })
    mocks.getAccountByIdStrict.mockResolvedValue(activationEval())

    await expect(completeGrant(fundedBatch))
      .rejects.toThrow('partial or blank immutable payment evidence')

    expect(
      mocks.hydrateLegacyActivationBatchEvidence,
    ).not.toHaveBeenCalled()
    expect(mocks.loadTradeseaActivationContract).not.toHaveBeenCalled()
    expect(mocks.getAccountByExternalAccountIdStrict).not.toHaveBeenCalled()
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.bindActivationFinancialLineage).not.toHaveBeenCalled()
    expect(mocks.activateFinanciallyBoundAccount).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
  })

  it('contains legacy hydration failure before activation contract or account writes', async () => {
    const fundedBatch = activationGrantBatch({
      activationInvoiceId: undefined,
      activationOrderId: undefined,
      activationPaymentId: undefined,
    })
    mocks.getAccountByIdStrict.mockResolvedValue(activationEval())
    mocks.hydrateLegacyActivationBatchEvidence.mockRejectedValue(
      new Error('no unique clean activation payment lineage'),
    )

    await expect(completeGrant(fundedBatch))
      .rejects.toThrow('no unique clean activation payment lineage')

    expect(mocks.loadTradeseaActivationContract).not.toHaveBeenCalled()
    expect(mocks.getAccountByExternalAccountIdStrict).not.toHaveBeenCalled()
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.bindActivationFinancialLineage).not.toHaveBeenCalled()
    expect(mocks.activateFinanciallyBoundAccount).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
  })

  it('contains a financial-lineage bind failure before funded promotion or eval upgrade', async () => {
    const fundedBatch = activationGrantBatch()
    const fundedAccount = activationFunded()
    mocks.getAccountByIdStrict.mockResolvedValue(activationEval())
    mocks.getAccountByExternalAccountIdStrict.mockResolvedValue(null)
    mocks.createAccount.mockResolvedValue(fundedAccount)
    mocks.bindActivationFinancialLineage.mockRejectedValue(
      new Error('activation financial lineage refused'),
    )

    await expect(completeGrant(fundedBatch))
      .rejects.toThrow('activation financial lineage refused')

    expect(mocks.createAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'provisioning',
        provisioningStatus: 'pending',
      }),
    )
    expect(mocks.bindActivationFinancialLineage).toHaveBeenCalledTimes(1)
    expect(mocks.activateFinanciallyBoundAccount).not.toHaveBeenCalled()
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.upsertSnapshot).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.scrubPendingSecret).not.toHaveBeenCalled()
    expect(mocks.sendAccountCreatedEmail).not.toHaveBeenCalled()
  })

  it('contains a promotion CAS rejection after bind before eval or batch completion', async () => {
    const fundedBatch = activationGrantBatch()
    const fundedAccount = activationFunded()
    const promotionError = new Error(
      `activation account ${fundedAccount.id} lost financial authority before promotion`,
    )
    mocks.getAccountByIdStrict.mockResolvedValue(activationEval())
    mocks.getAccountByExternalAccountIdStrict.mockResolvedValue(null)
    mocks.createAccount.mockResolvedValue(fundedAccount)
    mocks.activateFinanciallyBoundAccount.mockRejectedValue(
      promotionError,
    )

    await expect(completeGrant(fundedBatch))
      .rejects.toBe(promotionError)

    expect(mocks.bindActivationFinancialLineage).toHaveBeenCalledTimes(1)
    expect(mocks.loadTradeseaActivationContract).toHaveBeenCalledTimes(2)
    expect(mocks.activateFinanciallyBoundAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        fundedAccountId: fundedAccount.id,
        expectedStatus: 'provisioning',
        nextStatus: 'active',
      }),
    )
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.upsertSnapshot).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.scrubPendingSecret).not.toHaveBeenCalled()
    expect(mocks.sendAccountCreatedEmail).not.toHaveBeenCalled()
  })

  it('parks a promotion CAS loss when fresh case authority advanced after bind', async () => {
    const fundedBatch = activationGrantBatch()
    const fundedAccount = activationFunded()
    const unfrozenOwner = {
      id: 'user-1',
      email: 'trader@example.com',
      name: 'Trader',
      rithmicUserId: 'PFMuser',
      rithmicPassword: 'existing-password',
      purchaseBlocked: false,
      caseFrozenAt: null,
    }
    const heldAuthority = {
      disposition: 'idempotent',
      generation: 2,
      unfreezeToken: null,
      holdCount: 1,
      operationCount: 0,
      reviewCount: 0,
    }
    mocks.getAccountByIdStrict.mockResolvedValue(activationEval())
    mocks.getAccountByExternalAccountIdStrict.mockResolvedValue(null)
    mocks.createAccount.mockResolvedValue(fundedAccount)
    mocks.getUserById
      .mockResolvedValueOnce(unfrozenOwner)
      .mockResolvedValueOnce({
        ...unfrozenOwner,
        purchaseBlocked: true,
        caseFrozenAt: '2026-07-31T05:50:00.000Z',
      })
    mocks.refreshHeldCaseVendorTargets
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(heldAuthority)
    mocks.activateFinanciallyBoundAccount.mockRejectedValue(
      new Error(
        `activation account ${fundedAccount.id} lost financial or case authority before promotion`,
      ),
    )

    let thrown: unknown
    try {
      await completeGrant(fundedBatch)
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(TradeseaGrantAuthorityParkedError)
    expect(thrown).toMatchObject({
      name: 'TradeseaGrantAuthorityParkedError',
      accountId: fundedAccount.id,
      message: expect.stringContaining(
        'case authority advanced before activation promotion',
      ),
    })
    expect(mocks.bindActivationFinancialLineage).toHaveBeenCalledTimes(1)
    expect(mocks.activateFinanciallyBoundAccount).toHaveBeenCalledTimes(1)
    expect(mocks.getUserById).toHaveBeenCalledTimes(2)
    expect(mocks.refreshHeldCaseVendorTargets).toHaveBeenCalledTimes(3)
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.upsertSnapshot).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.scrubPendingSecret).not.toHaveBeenCalled()
    expect(mocks.sendAccountCreatedEmail).not.toHaveBeenCalled()
  })

  it('freezes a newly purchase-blocked owner after a promotion CAS loss and parks on the second refresh', async () => {
    const fundedBatch = activationGrantBatch()
    const fundedAccount = activationFunded()
    const unfrozenOwner = {
      id: 'user-1',
      email: 'trader@example.com',
      name: 'Trader',
      rithmicUserId: 'PFMuser',
      rithmicPassword: 'existing-password',
      purchaseBlocked: false,
      caseFrozenAt: null,
    }
    const heldAuthority = {
      disposition: 'idempotent',
      generation: 3,
      unfreezeToken: null,
      holdCount: 1,
      operationCount: 0,
      reviewCount: 0,
    }
    mocks.getAccountByIdStrict.mockResolvedValue(activationEval())
    mocks.getAccountByExternalAccountIdStrict.mockResolvedValue(null)
    mocks.createAccount.mockResolvedValue(fundedAccount)
    mocks.getUserById
      .mockResolvedValueOnce(unfrozenOwner)
      .mockResolvedValueOnce({
        ...unfrozenOwner,
        purchaseBlocked: true,
      })
    mocks.refreshHeldCaseVendorTargets
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(heldAuthority)
    mocks.activateFinanciallyBoundAccount.mockRejectedValue(
      new Error(
        `activation account ${fundedAccount.id} lost financial or case authority before promotion`,
      ),
    )

    let thrown: unknown
    try {
      await completeGrant(fundedBatch)
    } catch (error) {
      thrown = error
    }

    expect(mocks.freezeUserForCase).toHaveBeenCalledWith('user-1', {
      actor: 'rithmic-poll',
      reason:
        'Purchase-blocked user won the TradeSea activation promotion race',
      deferVendorPauses: true,
    })
    expect(mocks.refreshHeldCaseVendorTargets).toHaveBeenCalledTimes(4)
    expect(thrown).toBeInstanceOf(TradeseaGrantAuthorityParkedError)
    expect(thrown).toMatchObject({
      name: 'TradeseaGrantAuthorityParkedError',
      accountId: fundedAccount.id,
      message: expect.stringContaining(
        'case authority advanced before activation promotion',
      ),
    })
    expect(mocks.bindActivationFinancialLineage).toHaveBeenCalledTimes(1)
    expect(mocks.activateFinanciallyBoundAccount).toHaveBeenCalledTimes(1)
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.upsertSnapshot).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.scrubPendingSecret).not.toHaveBeenCalled()
    expect(mocks.sendAccountCreatedEmail).not.toHaveBeenCalled()
  })

  it('replays an upgraded eval with the same bound funded lineage without inserting a duplicate', async () => {
    const fundedBatch = activationGrantBatch()
    const fundedAccount = activationFunded({
      status: 'active',
      provisioningStatus: 'completed',
      stripePaymentId: 'order-activation-1',
    })
    const evalAccount = activationEval({ status: 'upgraded' })
    mocks.getAccountByIdStrict.mockResolvedValue(evalAccount)
    mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([
      fundedAccount,
    ])
    mocks.getAccountByExternalAccountIdStrict.mockResolvedValue(fundedAccount)
    mocks.upsertSnapshot.mockResolvedValue(undefined)
    mocks.sendAccountCreatedEmail.mockResolvedValue(undefined)

    await expect(completeGrant(fundedBatch)).resolves.toBeUndefined()

    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.bindActivationFinancialLineage).toHaveBeenCalledTimes(1)
    expect(mocks.activateFinanciallyBoundAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        fundedAccountId: fundedAccount.id,
        expectedStatus: 'active',
        nextStatus: 'active',
      }),
    )
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.markCompleted).toHaveBeenCalledWith(
      fundedBatch.id,
      fundedAccount.id,
    )
  })

  it('rejects a competing funded lineage before lookup, bind, or promotion', async () => {
    const fundedBatch = activationGrantBatch()
    mocks.getAccountByIdStrict.mockResolvedValue(activationEval())
    mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([
      activationFunded({
        id: 'funded-competing',
        externalAccountId: 'red00000999',
        volumetricaAccountId: 'tradesea:red00000999',
      }),
    ])

    await expect(completeGrant(fundedBatch))
      .rejects.toThrow('is already linked to another funded account')

    expect(mocks.getAccountByExternalAccountIdStrict).not.toHaveBeenCalled()
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.bindActivationFinancialLineage).not.toHaveBeenCalled()
    expect(mocks.activateFinanciallyBoundAccount).not.toHaveBeenCalled()
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
  })

  it('resumes an activation acknowledgement after its case hold clears without rematerializing', async () => {
    const fundedBatch = activationGrantBatch()
    const fundedAccount = activationFunded()
    const evalAccount = activationEval()
    let held = true
    mocks.getAccountByIdStrict.mockImplementation(
      async () => ({ ...evalAccount }),
    )
    mocks.listAccountsByFundedEvalAccountIdStrict.mockImplementation(
      async () => [{ ...fundedAccount }],
    )
    mocks.getAccountByExternalAccountIdStrict.mockImplementation(
      async () => ({ ...fundedAccount }),
    )
    mocks.getUserById.mockImplementation(async () => ({
      id: 'user-1',
      email: 'trader@example.com',
      name: 'Trader',
      rithmicUserId: 'PFMuser',
      rithmicPassword: 'existing-password',
      purchaseBlocked: false,
      caseFrozenAt: held ? '2026-07-30T00:00:00.000Z' : null,
    }))
    mocks.refreshHeldCaseVendorTargets.mockImplementation(
      async () => held ? {
        disposition: 'idempotent',
        generation: 1,
        unfreezeToken: null,
        holdCount: 1,
        operationCount: 0,
        reviewCount: 0,
      } : null,
    )
    mocks.updateAccount.mockImplementation(async (
      accountId: string,
      patch: Record<string, unknown>,
    ) => {
      if (accountId === fundedAccount.id) {
        Object.assign(fundedAccount, patch)
        return { ...fundedAccount }
      }
      Object.assign(evalAccount, patch)
      return { ...evalAccount }
    })
    mocks.upsertSnapshot.mockResolvedValue(undefined)
    mocks.sendAccountCreatedEmail.mockResolvedValue(undefined)

    await expect(completeGrant(fundedBatch))
      .rejects.toThrow('parked under held case authority')

    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.bindActivationFinancialLineage).toHaveBeenCalledTimes(1)
    expect(mocks.activateFinanciallyBoundAccount).not.toHaveBeenCalled()
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()

    held = false
    await expect(completeGrant(fundedBatch)).resolves.toBeUndefined()

    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.bindActivationFinancialLineage).toHaveBeenCalledTimes(2)
    expect(mocks.activateFinanciallyBoundAccount).toHaveBeenCalledTimes(1)
    expect(mocks.activateFinanciallyBoundAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        fundedAccountId: fundedAccount.id,
        expectedStatus: 'provisioning',
        nextStatus: 'active',
      }),
    )
    expect(mocks.updateAccount).toHaveBeenCalledTimes(1)
    expect(mocks.updateAccount).toHaveBeenCalledWith(evalAccount.id, {
      status: 'upgraded',
    })
    expect(mocks.markCompleted).toHaveBeenCalledTimes(1)
    expect(mocks.markCompleted).toHaveBeenCalledWith(
      fundedBatch.id,
      fundedAccount.id,
    )
  })

  it('lets an earned funded conversion inherit giveaway status from its eval', async () => {
    const fundedBatch = {
      ...grantBatch,
      id: 'rab-grant-auto-funded-1',
      accountId: null,
      payloadJson: {
        ...grantBatch.payloadJson,
        accountType: 'funded',
        billingStyle: 'standard',
        releaseCapability: 'funded_auto_grant',
        evalAccountId: 'eval-auto-1',
      },
    } as any
    const fundedAccount = {
      id: 'funded-auto-1',
      userId: 'user-1',
      provider: 'tradesea',
      externalAccountId: 'red00000147',
      externalUserId: 'PFMuser',
      volumetricaAccountId: 'tradesea:red00000147',
      accountSize: 50_000,
      accountType: 'funded',
      accountStyle: 'track',
      billingStyle: 'standard',
      status: 'active',
      fundedEvalAccountId: 'eval-auto-1',
      createdAt: '2026-07-31T00:00:00.000Z',
    }
    mocks.getAccountByIdStrict.mockResolvedValue({
      id: 'eval-auto-1',
      userId: 'user-1',
      provider: 'tradesea',
      externalAccountId: 'red00000146',
      externalUserId: 'PFMuser',
      volumetricaAccountId: 'tradesea:red00000146',
      accountSize: 50_000,
      accountType: 'evaluation',
      accountStyle: 'track',
      billingStyle: 'standard',
      status: 'passed',
    })
    mocks.getAccountByExternalAccountIdStrict.mockResolvedValue(null)
    mocks.createAccount.mockResolvedValue(fundedAccount)
    mocks.updateAccount.mockResolvedValue({
      id: 'eval-auto-1',
      status: 'upgraded',
    })
    mocks.upsertSnapshot.mockResolvedValue(undefined)
    mocks.sendAccountCreatedEmail.mockResolvedValue(undefined)

    await expect(completeGrant(fundedBatch)).resolves.toBeUndefined()

    expect(mocks.createAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        fundedEvalAccountId: 'eval-auto-1',
        giveawayStatus: undefined,
      }),
    )
    expect(mocks.markCompleted).toHaveBeenCalledWith(
      fundedBatch.id,
      fundedAccount.id,
    )
  })

  it('marks only a standalone admin grant as a confirmed giveaway', async () => {
    const adminBatch = {
      ...grantBatch,
      id: 'rab-grant-admin-comp-1',
      accountId: null,
      payloadJson: {
        ...grantBatch.payloadJson,
        releaseCapability: 'admin_expansive_write',
      },
    } as any
    const grantedAccount = {
      id: 'admin-comp-1',
      userId: 'user-1',
      provider: 'tradesea',
      externalAccountId: 'red00000147',
      externalUserId: 'PFMuser',
      volumetricaAccountId: 'tradesea:red00000147',
      accountSize: 50_000,
      accountType: 'evaluation',
      accountStyle: 'track',
      billingStyle: 'standard',
      status: 'active',
      createdAt: '2026-07-31T00:00:00.000Z',
    }
    mocks.getAccountByExternalAccountIdStrict.mockResolvedValue(null)
    mocks.createAccount.mockResolvedValue(grantedAccount)
    mocks.upsertSnapshot.mockResolvedValue(undefined)
    mocks.sendAccountCreatedEmail.mockResolvedValue(undefined)

    await expect(completeGrant(adminBatch)).resolves.toBeUndefined()

    expect(mocks.createAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        fundedEvalAccountId: undefined,
        giveawayStatus: 'confirmed',
      }),
    )
    expect(mocks.markCompleted).toHaveBeenCalledWith(
      adminBatch.id,
      grantedAccount.id,
    )
  })
})
