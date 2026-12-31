import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listOpenRithmicBatches: vi.fn(),
  listDir: vi.fn(),
  getFile: vi.fn(),
  claim: vi.fn(),
  releaseClaim: vi.fn(),
  quarantineClaim: vi.fn(),
  parkGrantClaim: vi.fn(),
  markArchiveObserved: vi.fn(),
  markNeedsReview: vi.fn(),
  scrubPendingSecret: vi.fn(),
  markCompleted: vi.fn(),
  markFailed: vi.fn(),
  markAck: vi.fn(),
  createAccount: vi.fn(),
  getAccountByExternalAccountIdStrict: vi.fn(),
  getAccountByIdStrict: vi.fn(),
  listAccountsByFundedEvalAccountIdStrict: vi.fn(),
  updateAccount: vi.fn(),
  updateUser: vi.fn(),
  resolveActivationStatusForRow: vi.fn(),
  getUserById: vi.fn(),
  upsertSnapshot: vi.fn(),
  sendEmail: vi.fn(),
  sendOpsAlert: vi.fn(),
  getReleaseDecision: vi.fn(),
  assertVendorCapability: vi.fn(),
  deleteReportMarker: vi.fn(),
  getCaseOperationByBatchId: vi.fn(),
  observeCaseTransport: vi.fn(),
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
  withSftpSession: async (
    _capability: string,
    fn: (client: object) => unknown,
  ) => fn({}),
  requestReport: vi.fn(),
  listDir: mocks.listDir,
  getFile: mocks.getFile,
  deleteFile: vi.fn(),
  deleteReportMarker: mocks.deleteReportMarker,
}))

vi.mock('@/lib/db', () => ({
  listOpenRithmicBatches: mocks.listOpenRithmicBatches,
  markRithmicBatchCompleted: mocks.markCompleted,
  markRithmicBatchFailed: mocks.markFailed,
  markRithmicOutgoingAck: mocks.markAck,
  touchRithmicOutgoingPolled: vi.fn(),
  claimRithmicBatchForCompletion: mocks.claim,
  releaseRithmicBatchClaim: mocks.releaseClaim,
  quarantineRithmicBatchClaim: mocks.quarantineClaim,
  parkRithmicGrantBatchClaim: mocks.parkGrantClaim,
  markRithmicBatchArchiveObserved: mocks.markArchiveObserved,
  markRithmicBatchNeedsReview: mocks.markNeedsReview,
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

vi.mock('@/lib/email', () => ({
  sendTradeseaAccountCreatedEmail: mocks.sendEmail,
}))
vi.mock('@/lib/discord', () => ({
  syncDiscordRoleForUser: vi.fn(),
  isDiscordConfigured: () => false,
}))
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: mocks.sendOpsAlert }))
vi.mock('@/lib/tradesea-release-policy', () => ({
  getTradeseaReleaseDecision: mocks.getReleaseDecision,
  assertTradeseaVendorWriteCapability: mocks.assertVendorCapability,
}))

vi.mock('@/lib/case-vendor-hold-ledger', () => ({
  getCaseVendorHoldOperationByBatchId: mocks.getCaseOperationByBatchId,
  observeCaseVendorHoldTransport: mocks.observeCaseTransport,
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

import { runRithmicPoll } from '@/lib/rithmic/poll'

function batch(
  opType: string,
  payloadJson: Record<string, unknown> = {},
) {
  return {
    id: `batch-${opType}`,
    opType,
    accountId: 'account-1',
    userId: 'user-1',
    payloadJson: {
      externalAccountId: 'PFM0001',
      externalUserId: 'user-pfm',
      accountSize: 50_000,
      accountType: 'evaluation',
      password: 'legacy-test-password',
      ...payloadJson,
    },
    status: 'submitted',
    createdAt: '2026-07-20T00:00:00.000Z',
    submittedAt: '2026-07-20T00:00:00.000Z',
    submittedFilename: `${opType}.csv`,
    archiveObservedAt: '2026-07-20T00:00:00.000Z',
    completedAt: null,
    failedAt: null,
    lastError: null,
    attempts: 1,
  } as any
}

function archiveFile(opType: string) {
  return `coperations_${opType}.csv_20260720_120000`
}

function configureArchive(opType: string, error?: string) {
  mocks.listDir.mockImplementation(async (_client: object, folder: string) => {
    if (folder === 'archive') {
      return [{ type: '-', name: archiveFile(opType) }]
    }
    if (folder === 'errors' && error) {
      return [{ type: '-', name: `${archiveFile(opType)}.err` }]
    }
    return []
  })
  mocks.getFile.mockResolvedValue(Buffer.from(error || ''))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getCaseOperationByBatchId.mockResolvedValue(null)
  mocks.refreshHeldCaseVendorTargets.mockResolvedValue(null)
  mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([])
  mocks.bindActivationFinancialLineage.mockResolvedValue(undefined)
  mocks.hydrateLegacyActivationBatchEvidence.mockResolvedValue({
    invoiceId: 'invoice-activation-1',
    orderId: 'order-activation-1',
    paymentId: 'payment-activation-1',
  })
  mocks.activateFinanciallyBoundAccount.mockResolvedValue({
    id: 'account-1',
    userId: 'user-1',
    provider: 'tradesea',
    externalAccountId: 'PFM0001',
    externalUserId: 'user-pfm',
    accountType: 'funded',
    accountSize: 50_000,
    accountStyle: 'track',
    billingStyle: 'activation',
    status: 'active',
    provisioningStatus: 'completed',
    fundedEvalAccountId: 'eval-activation-1',
  })
  mocks.loadTradeseaActivationContract.mockResolvedValue({
    evalAccountId: 'eval-activation-1',
    userId: 'user-1',
    accountSize: 50_000,
    accountStyle: 'track',
    billingStyle: 'activation',
    externalUserId: 'user-pfm',
    invoice: {
      id: 'invoice-activation-1',
      amount: 12_900,
    },
    payment: { id: 'payment-activation-1' },
  })
  mocks.claim.mockResolvedValue(true)
  mocks.releaseClaim.mockResolvedValue(undefined)
  mocks.quarantineClaim.mockResolvedValue(true)
  mocks.parkGrantClaim.mockResolvedValue(true)
  mocks.markArchiveObserved.mockResolvedValue(true)
  mocks.markNeedsReview.mockResolvedValue(true)
  mocks.markCompleted.mockResolvedValue(true)
  mocks.markFailed.mockResolvedValue(true)
  mocks.markAck.mockResolvedValue(undefined)
  mocks.sendOpsAlert.mockResolvedValue(undefined)
  mocks.deleteReportMarker.mockResolvedValue(undefined)
  mocks.freezeUserForCase.mockResolvedValue({ frozen: true })
  mocks.getUserById.mockResolvedValue({
    id: 'user-1',
    email: 'trader@pilot.test',
    name: 'Trader',
    rithmicUserId: 'user-pfm',
    rithmicPassword: 'existing-password',
    purchaseBlocked: false,
    caseFrozenAt: null,
  })
  mocks.updateUser.mockResolvedValue({
    id: 'user-1',
    rithmicUserId: 'user-pfm',
    rithmicPassword: 'legacy-test-password',
  })
  mocks.getReleaseDecision.mockImplementation((capability: string) => ({
    allowed: true,
    capability,
    ceiling: 'internal_canary',
    reason: 'allowed_customer_release',
  }))
})

describe('TradeSea inbound batch acknowledgement controls', () => {
  it('claims and cleanly completes a non-grant archive without grant side-effects', async () => {
    const row = batch('set_rms_account')
    mocks.listOpenRithmicBatches.mockResolvedValue([row])
    configureArchive(row.opType)

    const result = await runRithmicPoll()

    expect(mocks.markCompleted).toHaveBeenCalledWith(row.id, row.accountId)
    expect(mocks.markAck).toHaveBeenCalledWith(
      row.submittedFilename,
      'processed',
      `archive=${archiveFile(row.opType)}`,
    )
    expect(mocks.claim).toHaveBeenCalledWith(row.id)
    expect(mocks.scrubPendingSecret).toHaveBeenCalledWith(row.id)
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.getAccountByExternalAccountIdStrict).not.toHaveBeenCalled()
    expect(mocks.upsertSnapshot).not.toHaveBeenCalled()
    expect(mocks.getUserById).not.toHaveBeenCalled()
    expect(mocks.sendEmail).not.toHaveBeenCalled()
    expect(result).toMatchObject({ processed: 1, rejected: 0, errors: [] })
  })

  it('quarantines every non-grant archive with a row error without grant side-effects', async () => {
    const row = batch('modify_account')
    mocks.listOpenRithmicBatches.mockResolvedValue([row])
    configureArchive(row.opType, 'modify_account rejected')

    const result = await runRithmicPoll()

    expect(mocks.markNeedsReview).toHaveBeenCalledWith(
      row.id,
      expect.stringContaining('rithmic_row_error'),
    )
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.markAck).toHaveBeenCalledWith(
      row.submittedFilename,
      'processed',
      expect.stringContaining('row errors'),
    )
    expect(mocks.claim).toHaveBeenCalledWith(row.id)
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.getUserById).not.toHaveBeenCalled()
    expect(mocks.sendEmail).not.toHaveBeenCalled()
    expect(result).toMatchObject({ processed: 0, rejected: 1, errors: [] })
  })

  it('deletes only safe stale markers with a proven modification time', async () => {
    const row = batch('set_rms_account')
    const now = Date.now()
    mocks.listOpenRithmicBatches.mockResolvedValue([row])
    mocks.listDir.mockImplementation(async (_client: object, folder: string) => {
      if (folder === 'archive') {
        return [{ type: '-', name: archiveFile(row.opType) }]
      }
      if (folder === 'report_accounts') {
        return [
          { type: '-', name: 'marker.unknown.txt', modifyTime: 0 },
          { type: '-', name: 'marker../unsafe.txt', modifyTime: now - 60 * 60 * 1000 },
          { type: '-', name: 'marker.fresh.txt', modifyTime: now - 60_000 },
          { type: '-', name: 'marker.stale.txt', modifyTime: now - 60 * 60 * 1000 },
          { type: 'd', name: 'marker.directory', modifyTime: now - 60 * 60 * 1000 },
        ]
      }
      return []
    })

    await runRithmicPoll()

    expect(mocks.deleteReportMarker).toHaveBeenCalledTimes(1)
    expect(mocks.deleteReportMarker).toHaveBeenCalledWith(
      {},
      'report_accounts',
      'marker.stale.txt',
      'background_vendor_read',
    )
  })

  it.each([
    ['missing', {}],
    ['invalid', { releaseCapability: 'risk_containment_write' }],
  ])('quarantines a %s grant capability after owning the completion claim', async (_label, payload) => {
    const row = batch('grant_account', payload)
    mocks.listOpenRithmicBatches.mockResolvedValue([row])
    configureArchive(row.opType)

    const result = await runRithmicPoll()

    expect(mocks.markNeedsReview).toHaveBeenCalledWith(
      row.id,
      expect.stringContaining('missing or invalid releaseCapability'),
    )
    expect(mocks.markAck).toHaveBeenCalledWith(
      row.submittedFilename,
      'processed',
      expect.stringContaining('archive='),
    )
    expect(mocks.getReleaseDecision).not.toHaveBeenCalled()
    expect(mocks.claim).toHaveBeenCalledWith(row.id)
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.getUserById).not.toHaveBeenCalled()
    expect(mocks.sendEmail).not.toHaveBeenCalled()
    expect(result).toMatchObject({ processed: 0, rejected: 1, errors: [] })
  })

  it('quarantines a partially processed grant without account or credential side-effects', async () => {
    const row = batch('grant_account', {
      releaseCapability: 'new_eval_purchase',
    })
    mocks.listOpenRithmicBatches.mockResolvedValue([row])
    configureArchive(row.opType, 'set_rms_account rejected')

    const result = await runRithmicPoll()

    expect(mocks.markNeedsReview).toHaveBeenCalledWith(
      row.id,
      expect.stringContaining('rithmic_row_error'),
    )
    expect(mocks.markAck).toHaveBeenCalledWith(
      row.submittedFilename,
      'processed',
      expect.stringContaining('row errors'),
    )
    expect(mocks.getReleaseDecision).not.toHaveBeenCalled()
    expect(mocks.claim).toHaveBeenCalledWith(row.id)
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.sendEmail).not.toHaveBeenCalled()
    expect(result).toMatchObject({ processed: 0, rejected: 1, errors: [] })
  })

  it.each([
    'new_eval_purchase',
    'admin_expansive_write',
  ])(
    'reconciles an already-dispatched %s grant under frozen persisted authority',
    async (releaseCapability) => {
      const row = batch('grant_account', { releaseCapability })
      const existing = {
        id: 'account-1',
        userId: 'user-1',
        status: 'provisioning',
        provider: 'tradesea',
        volumetricaAccountId: 'tradesea:PFM0001',
        externalAccountId: 'PFM0001',
        externalUserId: 'user-pfm',
        accountType: 'evaluation',
        accountSize: 50_000,
        billingStyle: 'standard',
        accountStyle: 'track',
      }
      mocks.listOpenRithmicBatches.mockResolvedValue([row])
      configureArchive(row.opType)
      mocks.getReleaseDecision.mockReturnValue({
        allowed: false,
        capability: releaseCapability,
        ceiling: 'coming_soon',
        reason: 'runtime_control_missing',
      })
      mocks.getAccountByExternalAccountIdStrict.mockResolvedValue(existing)
      mocks.resolveActivationStatusForRow.mockResolvedValue('active')
      mocks.updateAccount.mockResolvedValue({
        ...existing,
        status: 'active',
        provisioningStatus: 'completed',
      })
      mocks.upsertSnapshot.mockResolvedValue(undefined)
      mocks.sendEmail.mockResolvedValue(undefined)

      const result = await runRithmicPoll()

      expect(mocks.getReleaseDecision).not.toHaveBeenCalled()
      expect(mocks.claim).toHaveBeenCalledWith(row.id)
      expect(mocks.updateAccount).toHaveBeenCalledWith(existing.id, {
        status: 'active',
        provisioningStatus: 'completed',
      })
      expect(mocks.activateFinanciallyBoundAccount).not.toHaveBeenCalled()
      expect(mocks.markCompleted).toHaveBeenCalledWith(row.id, existing.id)
      expect(mocks.quarantineClaim).not.toHaveBeenCalled()
      expect(mocks.markNeedsReview).not.toHaveBeenCalled()
      expect(result).toMatchObject({
        processed: 1,
        rejected: 0,
        stillPending: 0,
        errors: [],
      })
    },
  )

  it('contains a dispatch-then-purchase-block race and parks the exact local row for automatic retry', async () => {
    const row = batch('grant_account', {
      releaseCapability: 'new_eval_purchase',
    })
    const existing = {
      id: 'account-1',
      userId: 'user-1',
      status: 'provisioning',
      provider: 'tradesea',
      volumetricaAccountId: 'tradesea:PFM0001',
      externalAccountId: 'PFM0001',
      externalUserId: 'user-pfm',
      accountType: 'evaluation',
      accountSize: 50_000,
      billingStyle: 'standard',
      accountStyle: 'track',
    }
    const held = {
      disposition: 'idempotent',
      generation: 1,
      unfreezeToken: null,
      holdCount: 1,
      operationCount: 1,
      reviewCount: 0,
    }
    mocks.listOpenRithmicBatches.mockResolvedValue([row])
    configureArchive(row.opType)
    mocks.getAccountByExternalAccountIdStrict.mockResolvedValue(existing)
    mocks.getUserById.mockResolvedValue({
      id: 'user-1',
      email: 'trader@pilot.test',
      name: 'Trader',
      rithmicUserId: 'user-pfm',
      rithmicPassword: 'existing-password',
      purchaseBlocked: true,
      caseFrozenAt: null,
    })
    mocks.refreshHeldCaseVendorTargets
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(held)
      .mockResolvedValueOnce(held)
    mocks.updateAccount.mockResolvedValue({
      ...existing,
      status: 'awaiting_agreement',
    })

    const result = await runRithmicPoll()

    expect(mocks.freezeUserForCase).toHaveBeenCalledWith('user-1', {
      actor: 'rithmic-poll',
      reason:
        'Purchase-blocked user had an in-flight TradeSea grant acknowledgement',
      deferVendorPauses: true,
    })
    expect(mocks.updateAccount).toHaveBeenCalledWith('account-1', {
      status: 'awaiting_agreement',
      provisioningStatus: 'completed',
    })
    expect(mocks.refreshHeldCaseVendorTargets).toHaveBeenCalledTimes(3)
    expect(mocks.parkGrantClaim).toHaveBeenCalledWith(
      row.id,
      'account-1',
      expect.stringContaining('parked under held case authority'),
    )
    expect(mocks.quarantineClaim).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.updateUser).not.toHaveBeenCalled()
    expect(mocks.sendEmail).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      processed: 0,
      rejected: 0,
      stillPending: 1,
      errors: [],
    })
  })

  it('resumes a held acknowledgement exactly once after the case release settles', async () => {
    const row = batch('grant_account', {
      releaseCapability: 'new_eval_purchase',
    })
    const account = {
      id: 'account-1',
      userId: 'user-1',
      status: 'provisioning',
      provider: 'tradesea',
      volumetricaAccountId: 'tradesea:PFM0001',
      externalAccountId: 'PFM0001',
      externalUserId: 'user-pfm',
      accountType: 'evaluation',
      accountSize: 50_000,
      billingStyle: 'standard',
      accountStyle: 'track',
      splitBasisAt: '2026-07-20T00:00:00.000Z',
      createdAt: '2026-07-20T00:00:00.000Z',
    }
    const held = {
      disposition: 'idempotent',
      generation: 1,
      unfreezeToken: null,
      holdCount: 1,
      operationCount: 0,
      reviewCount: 0,
    }
    let caseReleased = false

    mocks.listOpenRithmicBatches.mockResolvedValue([row])
    configureArchive(row.opType)
    mocks.getAccountByExternalAccountIdStrict.mockImplementation(
      async () => ({ ...account }),
    )
    mocks.getUserById.mockImplementation(async () => ({
      id: 'user-1',
      email: 'trader@pilot.test',
      name: 'Trader',
      rithmicUserId: 'user-pfm',
      rithmicPassword: 'existing-password',
      purchaseBlocked: false,
      caseFrozenAt: caseReleased
        ? null
        : '2026-07-20T00:00:00.000Z',
    }))
    mocks.refreshHeldCaseVendorTargets.mockImplementation(
      async () => caseReleased ? null : held,
    )
    mocks.updateAccount.mockImplementation(async (
      _accountId: string,
      patch: Record<string, unknown>,
    ) => {
      Object.assign(account, patch)
      return { ...account }
    })

    const heldResult = await runRithmicPoll()

    expect(heldResult).toMatchObject({
      processed: 0,
      rejected: 0,
      stillPending: 1,
      errors: [],
    })
    expect(account).toMatchObject({
      status: 'awaiting_agreement',
      provisioningStatus: 'completed',
    })
    expect(mocks.parkGrantClaim).toHaveBeenCalledTimes(1)
    expect(mocks.parkGrantClaim).toHaveBeenCalledWith(
      row.id,
      account.id,
      expect.stringContaining('parked under held case authority'),
    )
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.scrubPendingSecret).not.toHaveBeenCalled()
    expect(mocks.sendEmail).not.toHaveBeenCalled()
    expect(mocks.quarantineClaim).not.toHaveBeenCalled()

    caseReleased = true

    const releasedResult = await runRithmicPoll()

    expect(releasedResult).toMatchObject({
      processed: 1,
      rejected: 0,
      stillPending: 0,
      errors: [],
    })
    expect(mocks.claim).toHaveBeenCalledTimes(2)
    expect(mocks.parkGrantClaim).toHaveBeenCalledTimes(1)
    expect(mocks.markCompleted).toHaveBeenCalledTimes(1)
    expect(mocks.markCompleted).toHaveBeenCalledWith(row.id, account.id)
    expect(mocks.scrubPendingSecret).toHaveBeenCalledTimes(1)
    expect(mocks.scrubPendingSecret).toHaveBeenCalledWith(row.id)
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1)
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'trader@pilot.test',
        externalUserId: 'user-pfm',
        externalAccountId: 'PFM0001',
        password: 'existing-password',
      }),
    )
    expect(mocks.quarantineClaim).not.toHaveBeenCalled()
  })

  it('does not reinterpret an account lookup failure as an absent account', async () => {
    const row = batch('grant_account', {
      releaseCapability: 'new_eval_purchase',
    })
    mocks.listOpenRithmicBatches.mockResolvedValue([row])
    configureArchive(row.opType)
    mocks.getAccountByExternalAccountIdStrict.mockRejectedValue(
      new Error('account lookup unavailable'),
    )

    const result = await runRithmicPoll()

    expect(mocks.getAccountByExternalAccountIdStrict).toHaveBeenCalledWith('PFM0001')
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.quarantineClaim).toHaveBeenCalledWith(
      row.id,
      expect.stringContaining('account lookup unavailable'),
    )
    expect(mocks.getUserById).not.toHaveBeenCalled()
    expect(mocks.sendEmail).not.toHaveBeenCalled()
    expect(result.errors[0]?.error).toContain('account lookup unavailable')
  })

  it('rejects mismatched funded-eval lineage before account creation', async () => {
    const row = batch('grant_account', {
      releaseCapability: 'funded_auto_grant',
      accountType: 'funded',
      evalAccountId: 'eval-1',
    })
    mocks.listOpenRithmicBatches.mockResolvedValue([row])
    configureArchive(row.opType)
    mocks.getAccountByIdStrict.mockResolvedValue({
      id: 'eval-1',
      userId: 'different-user',
      accountType: 'evaluation',
      status: 'passed',
      provider: 'tradesea',
      volumetricaAccountId: 'tradesea:PFM-EVAL',
      externalAccountId: 'PFM-EVAL',
      externalUserId: 'user-pfm',
    })

    const result = await runRithmicPoll()

    expect(mocks.claim).toHaveBeenCalledWith(row.id)
    expect(mocks.getAccountByIdStrict).toHaveBeenCalledWith('eval-1')
    expect(mocks.getAccountByExternalAccountIdStrict).not.toHaveBeenCalled()
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.quarantineClaim).toHaveBeenCalledWith(
      row.id,
      expect.stringContaining('funded eval lineage eval-1 does not match'),
    )
    expect(result.errors[0]?.error).toContain(
      'funded eval lineage eval-1 does not match',
    )
  })

  it.each([
    ['account size', { accountSize: 100_000 }, {}],
    ['billing style', { billingStyle: 'instant' }, {}],
    ['account style', { accountStyle: 'street' }, {}],
    ['external user', { externalUserId: 'other-rithmic-user' }, {}],
    ['eval account size', {}, { accountSize: 100_000 }],
    ['eval billing style', {}, { billingStyle: 'instant' }],
    ['eval account style', {}, { accountStyle: 'street' }],
  ])(
    'quarantines a funded grant with mismatched %s before any account side-effect',
    async (_field, payloadPatch, evalPatch) => {
      const row = batch('grant_account', {
        releaseCapability: 'funded_auto_grant',
        accountType: 'funded',
        evalAccountId: 'eval-1',
        accountSize: 50_000,
        billingStyle: 'standard',
        accountStyle: 'track',
        ...payloadPatch,
      })
      mocks.listOpenRithmicBatches.mockResolvedValue([row])
      configureArchive(row.opType)
      mocks.getAccountByIdStrict.mockResolvedValue({
        id: 'eval-1',
        userId: 'user-1',
        accountType: 'evaluation',
        accountSize: 50_000,
        billingStyle: 'standard',
        accountStyle: 'track',
        status: 'passed',
        provider: 'tradesea',
        volumetricaAccountId: 'tradesea:PFM-EVAL',
        externalAccountId: 'PFM-EVAL',
        externalUserId: 'user-pfm',
        ...evalPatch,
      })

      const result = await runRithmicPoll()

      expect(mocks.quarantineClaim).toHaveBeenCalledWith(
        row.id,
        expect.stringContaining('does not exactly match'),
      )
      expect(mocks.getAccountByExternalAccountIdStrict).not.toHaveBeenCalled()
      expect(mocks.createAccount).not.toHaveBeenCalled()
      expect(mocks.updateAccount).not.toHaveBeenCalled()
      expect(mocks.getUserById).not.toHaveBeenCalled()
      expect(mocks.markCompleted).not.toHaveBeenCalled()
      expect(mocks.upsertSnapshot).not.toHaveBeenCalled()
      expect(mocks.sendEmail).not.toHaveBeenCalled()
      expect(result.errors[0]?.error).toContain('does not exactly match')
    },
  )

  it.each([
    ['account type', { accountType: 'evaluation' }],
    ['eval lineage', { fundedEvalAccountId: 'eval-2' }],
    ['account size', { accountSize: 100_000 }],
    ['billing style', { billingStyle: 'activation' }],
    ['account style', { accountStyle: 'street' }],
  ])(
    'quarantines a funded pre-row with mismatched %s before promotion',
    async (_field, accountPatch) => {
      const row = batch('grant_account', {
        releaseCapability: 'funded_auto_grant',
        accountType: 'funded',
        evalAccountId: 'eval-1',
        accountSize: 50_000,
        billingStyle: 'standard',
        accountStyle: 'track',
      })
      mocks.listOpenRithmicBatches.mockResolvedValue([row])
      configureArchive(row.opType)
      mocks.getAccountByIdStrict.mockResolvedValue({
        id: 'eval-1',
        userId: 'user-1',
        accountType: 'evaluation',
        accountSize: 50_000,
        billingStyle: 'standard',
        accountStyle: 'track',
        status: 'passed',
        provider: 'tradesea',
        volumetricaAccountId: 'tradesea:PFM-EVAL',
        externalAccountId: 'PFM-EVAL',
        externalUserId: 'user-pfm',
      })
      mocks.getAccountByExternalAccountIdStrict.mockResolvedValue({
        id: 'account-1',
        userId: 'user-1',
        status: 'provisioning',
        provider: 'tradesea',
        volumetricaAccountId: 'tradesea:PFM0001',
        externalAccountId: 'PFM0001',
        externalUserId: 'user-pfm',
        accountType: 'funded',
        fundedEvalAccountId: 'eval-1',
        accountSize: 50_000,
        billingStyle: 'standard',
        accountStyle: 'track',
        ...accountPatch,
      })

      const result = await runRithmicPoll()

      expect(mocks.quarantineClaim).toHaveBeenCalledWith(
        row.id,
        expect.stringContaining('does not match the funded contract'),
      )
      expect(mocks.updateAccount).not.toHaveBeenCalled()
      expect(mocks.createAccount).not.toHaveBeenCalled()
      expect(mocks.getUserById).not.toHaveBeenCalled()
      expect(mocks.markCompleted).not.toHaveBeenCalled()
      expect(mocks.upsertSnapshot).not.toHaveBeenCalled()
      expect(mocks.sendEmail).not.toHaveBeenCalled()
      expect(result.errors[0]?.error).toContain(
        'does not match the funded contract',
      )
    },
  )

  it.each([
    ['externalAccountId', { externalAccountId: '   ' }],
    ['externalUserId', { externalUserId: '' }],
  ])('quarantines an empty %s before claiming or looking up an account', async (
    _field,
    payload,
  ) => {
    const row = batch('grant_account', {
      releaseCapability: 'new_eval_purchase',
      ...payload,
    })
    mocks.listOpenRithmicBatches.mockResolvedValue([row])
    configureArchive(row.opType)

    const result = await runRithmicPoll()

    expect(mocks.markNeedsReview).toHaveBeenCalledWith(
      row.id,
      expect.stringContaining(`empty ${_field}`),
    )
    expect(mocks.markAck).toHaveBeenCalledWith(
      row.submittedFilename,
      'processed',
      expect.stringContaining('archive='),
    )
    expect(mocks.claim).toHaveBeenCalledWith(row.id)
    expect(mocks.getAccountByExternalAccountIdStrict).not.toHaveBeenCalled()
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(result).toMatchObject({ processed: 0, rejected: 1, errors: [] })
  })

  it.each([
    [
      'provider',
      {
        provider: 'volumetrica',
        userId: 'user-1',
        externalAccountId: 'PFM0001',
        externalUserId: 'user-pfm',
      },
      'not unambiguously attributed to TradeSea',
    ],
    [
      'owner',
      {
        provider: 'tradesea',
        userId: 'different-user',
        externalAccountId: 'PFM0001',
        externalUserId: 'user-pfm',
      },
      'belongs to a different user',
    ],
    [
      'external account id',
      {
        provider: 'tradesea',
        userId: 'user-1',
        volumetricaAccountId: 'tradesea:PFM-DIFFERENT',
        externalAccountId: 'PFM-DIFFERENT',
        externalUserId: 'user-pfm',
      },
      'externalAccountId does not match',
    ],
    [
      'external user id',
      {
        provider: 'tradesea',
        userId: 'user-1',
        externalAccountId: 'PFM0001',
        externalUserId: 'different-rithmic-user',
      },
      'externalUserId does not match',
    ],
  ])('rejects a strict lookup with a mismatched %s', async (
    _field,
    existing,
    expectedError,
  ) => {
    const row = batch('grant_account', {
      releaseCapability: 'new_eval_purchase',
    })
    mocks.listOpenRithmicBatches.mockResolvedValue([row])
    configureArchive(row.opType)
    mocks.getAccountByExternalAccountIdStrict.mockResolvedValue({
      id: 'account-1',
      status: 'provisioning',
      volumetricaAccountId: 'tradesea:PFM0001',
      ...existing,
    })

    const result = await runRithmicPoll()

    expect(mocks.quarantineClaim).toHaveBeenCalledWith(
      row.id,
      expect.stringContaining(expectedError),
    )
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.upsertSnapshot).not.toHaveBeenCalled()
    expect(mocks.sendEmail).not.toHaveBeenCalled()
    expect(result.errors[0]?.error).toContain(expectedError)
  })

  it.each([
    'disabled',
    'failed',
    'failed_terminal',
    'refunded',
    'cancelled',
    'breached',
    'upgraded',
    'provisioning_failed',
  ])('quarantines a grant for a closed or lifecycle-advanced %s row', async (
    status,
  ) => {
    const row = batch('grant_account', {
      releaseCapability: 'new_eval_purchase',
    })
    mocks.listOpenRithmicBatches.mockResolvedValue([row])
    configureArchive(row.opType)
    mocks.getAccountByExternalAccountIdStrict.mockResolvedValue({
      id: 'account-1',
      userId: 'user-1',
      status,
      provider: 'tradesea',
      volumetricaAccountId: 'tradesea:PFM0001',
      externalAccountId: 'PFM0001',
      externalUserId: 'user-pfm',
    })

    const result = await runRithmicPoll()

    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.quarantineClaim).toHaveBeenCalledWith(
      row.id,
      expect.stringContaining('closed or lifecycle-advanced'),
    )
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.resolveActivationStatusForRow).not.toHaveBeenCalled()
    expect(mocks.upsertSnapshot).not.toHaveBeenCalled()
    expect(mocks.getUserById).toHaveBeenCalledWith('user-1')
    expect(mocks.sendEmail).not.toHaveBeenCalled()
    expect(result).toMatchObject({ processed: 0, rejected: 0 })
    expect(result.errors[0]?.error).toContain('closed or lifecycle-advanced')
  })

  it('fails closed on a malformed encrypted legacy password', async () => {
    const row = batch('grant_account', {
      releaseCapability: 'new_eval_purchase',
      password: 'enc:v1:malformed',
    })
    mocks.listOpenRithmicBatches.mockResolvedValue([row])
    configureArchive(row.opType)

    const result = await runRithmicPoll()

    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.quarantineClaim).toHaveBeenCalledWith(
      row.id,
      expect.stringContaining('no decryptable pending credential'),
    )
    expect(mocks.sendEmail).not.toHaveBeenCalled()
    expect(result.errors[0]?.error).toContain('no decryptable pending credential')
  })
})
