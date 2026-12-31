import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  acquireProvisioningLock: vi.fn(),
  releaseProvisioningLock: vi.fn(),
  getAccountById: vi.fn(),
  getAccountByIdStrict: vi.fn(),
  getAccountsByUserId: vi.fn(),
  getAccountsByUserIdStrict: vi.fn(),
  listAccountsByFundedEvalAccountIdStrict: vi.fn(),
  getUserById: vi.fn(),
  updateAccount: vi.fn(),
  activateParkedWealthchartsFundedExact: vi.fn(),
  commitWealthchartsFundedHandoffBeforeEmailExact: vi.fn(),
  markWealthchartsFundedWelcomeDeliveredExact: vi.fn(),
  upgradeRetiredWealthchartsEvaluationExact: vi.fn(),
  disableWealthchartsFundedAfterHandoffConflictExact: vi.fn(),
  claimWealthchartsFundedHandoffExact: vi.fn(),
  ownsWealthchartsFundedHandoffClaimExact: vi.fn(),
  releaseWealthchartsFundedHandoffClaimExact: vi.fn(),
  wealthchartsSeatConfirmedEnabledExact: vi.fn(),
  markWealthchartsSeatConfirmedEnabledExact: vi.fn(),
  recordLifecycleEvent: vi.fn(),
  getLatestAccountAgreement: vi.fn(),
  getCaseVendorAuthoritySnapshot: vi.fn(),
  sendEvaluationPassedEmail: vi.fn(),
  provisionWealthchartsAccount: vi.fn(),
  retireWealthchartsEvaluation: vi.fn(),
  modifyWcAccount: vi.fn(),
  getWcAccount: vi.fn(),
  setWcUserStatus: vi.fn(),
  withAccountLease: vi.fn(),
  withSeatLease: vi.fn(),
  withAccountsLeases: vi.fn(),
  sendFundedAccountActivatedEmail: vi.fn(),
  sqlQuery: vi.fn(),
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
  getAccountByIdStrict: mocks.getAccountByIdStrict,
  getAccountsByUserId: mocks.getAccountsByUserId,
  getAccountsByUserIdStrict: mocks.getAccountsByUserIdStrict,
  getUserById: mocks.getUserById,
  listAccountsByFundedEvalAccountIdStrict:
    mocks.listAccountsByFundedEvalAccountIdStrict,
  listActiveRithmicGrantBatchesForUser: vi.fn(),
  listRithmicGrantBatchesForEval: vi.fn(),
  updateAccount: mocks.updateAccount,
  activateParkedWealthchartsFundedExact:
    mocks.activateParkedWealthchartsFundedExact,
  commitWealthchartsFundedHandoffBeforeEmailExact:
    mocks.commitWealthchartsFundedHandoffBeforeEmailExact,
  markWealthchartsFundedWelcomeDeliveredExact:
    mocks.markWealthchartsFundedWelcomeDeliveredExact,
  upgradeRetiredWealthchartsEvaluationExact:
    mocks.upgradeRetiredWealthchartsEvaluationExact,
  disableWealthchartsFundedAfterHandoffConflictExact:
    mocks.disableWealthchartsFundedAfterHandoffConflictExact,
  claimWealthchartsFundedHandoffExact:
    mocks.claimWealthchartsFundedHandoffExact,
  ownsWealthchartsFundedHandoffClaimExact:
    mocks.ownsWealthchartsFundedHandoffClaimExact,
  releaseWealthchartsFundedHandoffClaimExact:
    mocks.releaseWealthchartsFundedHandoffClaimExact,
  wealthchartsSeatConfirmedEnabledExact:
    mocks.wealthchartsSeatConfirmedEnabledExact,
  markWealthchartsSeatConfirmedEnabledExact:
    mocks.markWealthchartsSeatConfirmedEnabledExact,
  createAccount: vi.fn(),
  logWebhook: vi.fn(),
  getActivationInvoiceByEvalAccount: vi.fn(),
  updateActivationInvoice: vi.fn(),
  setAccountFailedWithResetWindow: vi.fn(),
  getLatestAccountAgreement: mocks.getLatestAccountAgreement,
  recordLifecycleEvent: mocks.recordLifecycleEvent,
}))

vi.mock('@/lib/volumetrica', () => ({}))

vi.mock('@/lib/email', () => ({
  sendEvaluationPassedEmail: mocks.sendEvaluationPassedEmail,
  sendFundedAccountActivatedEmail: mocks.sendFundedAccountActivatedEmail,
  sendEvaluationFailedEmail: vi.fn(),
}))

vi.mock('@/lib/discord', () => ({
  syncDiscordRoleForUser: vi.fn(),
  isDiscordConfigured: vi.fn(() => false),
}))

vi.mock('@/lib/case-vendor-hold-ledger', () => ({
  getCaseVendorAuthoritySnapshot: mocks.getCaseVendorAuthoritySnapshot,
}))

vi.mock('@/lib/tradesea-release-policy', () => ({
  getTradeseaReleaseDecision: vi.fn(() => ({
    allowed: true,
    capability: 'funded_auto_grant',
    ceiling: 'customer',
    reason: 'allowed_customer_release',
  })),
}))

vi.mock('@/lib/wealthcharts', () => ({

  applyWcAccountChangesWithLeaseHeld: async (id: string, changes: any) => {
    const before = await mocks.getWcAccount(id)
    if (
      before?.success !== true
      || String(before?.data?.account_id ?? '').trim() !== id
    ) {
      return { ok: false, error: `WC state read ${before?.status}: ${before?.message}` }
    }
    const applied = await mocks.modifyWcAccount(id, changes)
    if (applied?.success !== true) {
      return { ok: false, error: `WC apply ${applied?.status}: ${applied?.message}` }
    }
    await Promise.resolve(mocks.getWcAccount(id)).catch(() => null)
    return { ok: true, readToken: null }
  },
  wcAccountIdentity: (result: any, id: string) => ({
    matched: result?.success === true
      && String(result?.data?.account_id ?? '').trim() === id,
    token: String(result?.data?.status ?? '').trim() || null,
    balance: Number.isFinite(Number(result?.data?.current_balance))
      ? Number(result?.data?.current_balance)
      : null,
  }),
  recordWcReadVocabulary: () => {},
  newWcAccountId: vi.fn((_type: string, evalId: string) =>
    `PILOT-FUNDED-${evalId}`,
  ),
  modifyWcAccount: mocks.modifyWcAccount,
  modifyWcAccountWithLeaseHeld: mocks.modifyWcAccount,
  getWcAccount: mocks.getWcAccount,
  setWcUserStatus: mocks.setWcUserStatus,
  setWcUserStatusWithLeaseHeld: mocks.setWcUserStatus,
  isWcUserStatusAlreadyAtRequestedState: vi.fn(() => false),
}))

vi.mock('@/lib/wealthcharts-account-mutation-lease', () => ({
  withWealthchartsAccountMutationLease: mocks.withAccountLease,
  withWealthchartsUserSeatMutationLease: mocks.withSeatLease,
  withWealthchartsAccountsMutationLeasesAfterUserSeatLeaseHeld:
    mocks.withAccountsLeases,
}))

vi.mock('@/lib/wealthcharts/grant', () => ({
  provisionWealthchartsAccount: mocks.provisionWealthchartsAccount,
}))

vi.mock('@/lib/wealthcharts-eval-retirement', () => ({
  retireWealthchartsEvaluation: mocks.retireWealthchartsEvaluation,
}))

import { handleEvaluationPassed } from '@/lib/auto-activate'

const owner = {
  id: 'user-wc-1',
  email: 'wc-trader@example.test',
  name: 'WealthCharts Trader',
}

const evalAccount = {
  id: 'eval-wc-1',
  userId: owner.id,
  provider: 'wealthcharts',
  externalAccountId: 'PILOT-EVAL-1',
  externalUserId: 'pf-user-wc-1',
  volumetricaAccountId: 'wealthcharts:PILOT-EVAL-1',
  accountType: 'evaluation',
  accountSize: 50_000,
  accountStyle: 'track',
  billingStyle: 'standard',
  status: 'passed',
  splitBasisAt: '2026-08-01T00:00:00.000Z',
  createdAt: '2026-08-01T00:00:00.000Z',
}

const fundedAccount = {
  id: 'funded-wc-1',
  userId: owner.id,
  provider: 'wealthcharts',
  externalAccountId: 'PILOT-FUNDED-eval-wc-1',
  externalUserId: 'pf-user-wc-1',
  volumetricaAccountId: 'wealthcharts:PILOT-FUNDED-eval-wc-1',
  accountType: 'funded',
  fundedEvalAccountId: evalAccount.id,
  accountSize: 50_000,
  accountStyle: 'track',
  billingStyle: 'standard',
  status: 'active',
  provisioningStatus: 'completed',
  welcomeEmailSentAt: '2026-08-13T12:05:00.000Z',
  wcHandoffNoticeState: 'delivered',
  splitBasisAt: evalAccount.splitBasisAt,
  createdAt: '2026-08-13T12:00:00.000Z',
}

const parkedFundedAccount = {
  ...fundedAccount,
  status: 'provisioning',
  provisioningStatus: 'pending',
  welcomeEmailSentAt: null,
  wcHandoffNoticeState: null,
  createdAt: '2026-08-13T12:00:00.000Z',
  splitBasisAt: evalAccount.splitBasisAt,
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.acquireProvisioningLock.mockResolvedValue(true)
  mocks.releaseProvisioningLock.mockResolvedValue(undefined)
  mocks.getAccountById.mockResolvedValue(evalAccount)
  mocks.getAccountByIdStrict.mockImplementation(async (id: string) =>
    id === evalAccount.id ? evalAccount : fundedAccount,
  )
  mocks.getAccountsByUserId.mockResolvedValue([])
  mocks.getAccountsByUserIdStrict.mockResolvedValue([
    evalAccount,
    parkedFundedAccount,
  ])
  mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([])
  mocks.getUserById.mockResolvedValue(owner)
  mocks.updateAccount.mockImplementation(
    async (id: string, patch: Record<string, unknown>) => ({
      ...(id === fundedAccount.id ? parkedFundedAccount : evalAccount),
      ...patch,
    }),
  )
  mocks.recordLifecycleEvent.mockResolvedValue({ fired: false })
  mocks.getLatestAccountAgreement.mockResolvedValue(null)
  mocks.getCaseVendorAuthoritySnapshot.mockResolvedValue({
    userId: owner.id,
    caseFrozenAt: null,
    caseFreezeReason: null,
    generation: 0,
    unfreezeToken: null,
    vendorPending: false,
    vendorPendingGeneration: null,
  })
  mocks.sendEvaluationPassedEmail.mockResolvedValue(undefined)
  mocks.provisionWealthchartsAccount.mockResolvedValue({
    account: parkedFundedAccount,
    vendorAccountId: fundedAccount.externalAccountId,
  })
  mocks.modifyWcAccount.mockResolvedValue({ success: true, status: 200, message: 'ok' })
  mocks.getWcAccount.mockResolvedValue({
    success: true,
    status: 200,
    message: 'ok',
    data: {
      account_id: fundedAccount.externalAccountId,
      status: 'enabled',
      current_balance: 50_000,
    },
  })
  mocks.sendFundedAccountActivatedEmail.mockResolvedValue({ success: true })
  mocks.setWcUserStatus.mockResolvedValue({
    success: true,
    status: 200,
    message: 'enabled',
  })
  mocks.activateParkedWealthchartsFundedExact.mockImplementation(
    async (input: { activationStatus: string }) => ({
      ...parkedFundedAccount,
      status: input.activationStatus,
    }),
  )
  mocks.commitWealthchartsFundedHandoffBeforeEmailExact.mockImplementation(
    async (input: { activationStatus: string }) => ({
      ...parkedFundedAccount,
      status: input.activationStatus,
      provisioningStatus: 'completed',
      wcHandoffNoticeState: 'pending',
    }),
  )
  mocks.markWealthchartsFundedWelcomeDeliveredExact.mockImplementation(
    async (input: { activationStatus: string }) => ({
      ...parkedFundedAccount,
      status: input.activationStatus,
      provisioningStatus: 'completed',
      welcomeEmailSentAt: '2026-08-13T12:05:00.000Z',
      wcHandoffNoticeState: 'delivered',
    }),
  )
  mocks.upgradeRetiredWealthchartsEvaluationExact.mockResolvedValue(true)
  mocks.disableWealthchartsFundedAfterHandoffConflictExact.mockResolvedValue(true)
  mocks.claimWealthchartsFundedHandoffExact.mockResolvedValue(true)
  mocks.ownsWealthchartsFundedHandoffClaimExact.mockResolvedValue(true)
  mocks.releaseWealthchartsFundedHandoffClaimExact.mockResolvedValue(undefined)
  mocks.wealthchartsSeatConfirmedEnabledExact.mockResolvedValue(true)
  mocks.markWealthchartsSeatConfirmedEnabledExact.mockResolvedValue(true)
  mocks.retireWealthchartsEvaluation.mockResolvedValue({
    ok: true,
    alreadyRetired: false,
    status: 200,
    message: 'disabled',
  })
  mocks.sqlQuery.mockResolvedValue({ rows: [] })
  mocks.withAccountLease.mockImplementation(
    async (_id: string, work: () => Promise<unknown>) => work(),
  )
  mocks.withSeatLease.mockImplementation(
    async (_id: string, work: () => Promise<unknown>) => work(),
  )
  mocks.withAccountsLeases.mockImplementation(
    async (_ids: string[], work: () => Promise<unknown>) => work(),
  )
})

describe('WealthCharts automatic passed-evaluation retirement', () => {
  it('persists an explicit pending-to-delivered notice outbox contract', () => {
    const source = readFileSync(
      new URL('../../src/lib/db.ts', import.meta.url),
      'utf8',
    )
    const commit = source.slice(
      source.indexOf('export async function commitWealthchartsFundedHandoffBeforeEmailExact'),
      source.indexOf('/** Mark only the exact committed notification outbox'),
    )
    const delivery = source.slice(
      source.indexOf('export async function markWealthchartsFundedWelcomeDeliveredExact'),
      source.indexOf('export async function upgradeRetiredWealthchartsEvaluationExact'),
    )
    const admission = commit.slice(0, commit.indexOf('FOR UPDATE OF evaluation, funded, owner'))
    const finalUpdate = commit.slice(commit.indexOf('UPDATE accounts AS funded'))

    expect(admission).toContain('AND funded.welcome_email_sent_at IS NULL')
    expect(admission).toContain('AND funded.wc_handoff_notice_state IS NULL')
    expect(finalUpdate).toContain("wc_handoff_notice_state = 'pending'")
    expect(delivery).toContain("AND funded.wc_handoff_notice_state = 'pending'")
    expect(delivery).toContain('AND funded.welcome_email_sent_at IS NULL')
    expect(delivery).toContain("wc_handoff_notice_state = 'delivered'")
    expect(source).toContain('CONSTRAINT ck_accounts_wc_handoff_notice_state')
    expect(source).toContain("CHECK (wc_handoff_notice_state IN ('pending', 'delivered'))")
  })

  it('binds every WC notice retry and lost-response convergence to the durable state', () => {
    const autoSource = readFileSync(
      new URL('../../src/lib/auto-activate.ts', import.meta.url),
      'utf8',
    )
    const handoff = autoSource.slice(
      autoSource.indexOf('async function finishWealthchartsFundedHandoffOwned'),
      autoSource.indexOf('async function handleWealthchartsEvaluationPassed'),
    )
    const lifecycleSource = readFileSync(
      new URL('../../src/app/api/cron/wc-lifecycle/route.ts', import.meta.url),
      'utf8',
    )

    expect(handoff.match(/wcHandoffNoticeState === 'pending'/g)).toHaveLength(3)
    expect(handoff).toContain("currentFunded.wcHandoffNoticeState === 'delivered'")
    expect(handoff).toContain('!!currentFunded.welcomeEmailSentAt')
    expect(lifecycleSource).toContain("a.wcHandoffNoticeState === 'pending'")
    expect(lifecycleSource).toContain('&& !a.welcomeEmailSentAt')
  })

  it('retires an eval with an existing funded child before marking it upgraded', async () => {
    mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([fundedAccount])

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: true,
      fundedAccountId: fundedAccount.id,
      warning: 'Funded already exists',
    })

    expect(mocks.provisionWealthchartsAccount).not.toHaveBeenCalled()
    expect(mocks.retireWealthchartsEvaluation).toHaveBeenCalledWith(
      evalAccount.externalAccountId,
    )
    expect(mocks.upgradeRetiredWealthchartsEvaluationExact).toHaveBeenCalled()
    expect(mocks.retireWealthchartsEvaluation.mock.invocationCallOrder[0])
      .toBeLessThan(
        mocks.upgradeRetiredWealthchartsEvaluationExact.mock.invocationCallOrder[0],
      )
  })

  it('leaves an existing-child eval passed and retryable when disable fails', async () => {
    mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([fundedAccount])
    mocks.retireWealthchartsEvaluation.mockResolvedValue({
      ok: false,
      alreadyRetired: false,
      status: 503,
      message: 'temporarily unavailable',
    })

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: false,
      retryable: true,
      fundedAccountId: fundedAccount.id,
      error: expect.stringContaining('old evaluation could not be disabled'),
    })

    expect(mocks.provisionWealthchartsAccount).not.toHaveBeenCalled()
    expect(mocks.updateAccount).not.toHaveBeenCalled()
  })

  it('never mints past an existing terminal funded lineage', async () => {
    mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([{
      ...fundedAccount,
      status: 'cancelled',
    }])

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: false,
      silentGuard: true,
      fundedAccountId: fundedAccount.id,
      error: expect.stringContaining('must not mint a replacement'),
    })
    expect(mocks.provisionWealthchartsAccount).not.toHaveBeenCalled()
    expect(mocks.retireWealthchartsEvaluation).not.toHaveBeenCalled()
  })

  it('retires a newly funded eval before persisting upgraded', async () => {
    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: true,
      fundedAccountId: fundedAccount.id,
    })

    expect(mocks.provisionWealthchartsAccount).toHaveBeenCalledOnce()
    expect(mocks.provisionWealthchartsAccount).toHaveBeenCalledWith(
      owner,
      expect.objectContaining({
        initiallyDisabled: true,
        deferEmail: true,
      }),
    )
    expect(mocks.retireWealthchartsEvaluation).toHaveBeenCalledWith(
      evalAccount.externalAccountId,
    )
    expect(mocks.commitWealthchartsFundedHandoffBeforeEmailExact).toHaveBeenCalled()
    expect(mocks.markWealthchartsFundedWelcomeDeliveredExact).toHaveBeenCalled()
    expect(mocks.provisionWealthchartsAccount.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.retireWealthchartsEvaluation.mock.invocationCallOrder[0])
    expect(mocks.retireWealthchartsEvaluation.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.modifyWcAccount.mock.invocationCallOrder[0])
    expect(mocks.modifyWcAccount.mock.invocationCallOrder[0])
      .toBeLessThan(
        mocks.commitWealthchartsFundedHandoffBeforeEmailExact.mock.invocationCallOrder[0],
      )
    expect(mocks.commitWealthchartsFundedHandoffBeforeEmailExact.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.sendFundedAccountActivatedEmail.mock.invocationCallOrder[0])
    expect(mocks.sendFundedAccountActivatedEmail.mock.invocationCallOrder[0])
      .toBeLessThan(
        mocks.markWealthchartsFundedWelcomeDeliveredExact.mock.invocationCallOrder[0],
      )
    expect(mocks.wealthchartsSeatConfirmedEnabledExact).toHaveBeenCalledWith(
      owner.id,
      evalAccount.externalUserId,
    )
    expect(mocks.setWcUserStatus).not.toHaveBeenCalled()
    expect(mocks.withAccountsLeases).toHaveBeenCalledWith(
      [evalAccount.externalAccountId, fundedAccount.externalAccountId],
      expect.any(Function),
    )
  })

  it('preserves a pre-marker eval-to-funded seat across an ambiguous enable', async () => {
    mocks.wealthchartsSeatConfirmedEnabledExact.mockResolvedValue(false)
    mocks.setWcUserStatus.mockResolvedValue({
      success: false,
      status: 400,
      message: 'ambiguous',
    })

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: true,
      fundedAccountId: fundedAccount.id,
    })

    expect(mocks.setWcUserStatus.mock.calls.map((call) => call[1]))
      .toEqual(['enabled'])
    expect(mocks.markWealthchartsSeatConfirmedEnabledExact).not.toHaveBeenCalled()
    expect(mocks.commitWealthchartsFundedHandoffBeforeEmailExact).toHaveBeenCalled()
  })

  it('preserves unmarked continuity with another live account under the full lock set', async () => {
    const otherLive = {
      ...fundedAccount,
      id: 'other-live-wc',
      externalAccountId: 'PILOT-EVAL-OTHER',
      volumetricaAccountId: 'wealthcharts:PILOT-EVAL-OTHER',
      fundedEvalAccountId: undefined,
      accountType: 'evaluation',
      status: 'active',
    }
    mocks.getAccountsByUserIdStrict.mockResolvedValue([
      evalAccount,
      parkedFundedAccount,
      otherLive,
    ])
    mocks.wealthchartsSeatConfirmedEnabledExact.mockResolvedValue(false)
    mocks.setWcUserStatus.mockResolvedValue({
      success: false,
      status: 400,
      message: 'ambiguous',
    })

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: true,
      fundedAccountId: fundedAccount.id,
    })

    expect(mocks.withAccountsLeases).toHaveBeenCalledWith(
      [
        evalAccount.externalAccountId,
        fundedAccount.externalAccountId,
        otherLive.externalAccountId,
      ],
      expect.any(Function),
    )
    expect(mocks.setWcUserStatus).toHaveBeenCalledWith(
      evalAccount.externalUserId,
      'enabled',
    )
    expect(mocks.markWealthchartsSeatConfirmedEnabledExact).not.toHaveBeenCalled()
  })

  it('stamps an unmarked seat only after a positive enable response', async () => {
    mocks.wealthchartsSeatConfirmedEnabledExact.mockResolvedValue(false)
    mocks.getWcAccount.mockImplementation(async (id: string) => ({
      success: true,
      status: 200,
      message: 'ok',
      data: {
        account_id: id,
        status: 'enabled',
        current_balance: 50_000,
      },
    }))

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: true,
      fundedAccountId: fundedAccount.id,
    })

    expect(mocks.setWcUserStatus).toHaveBeenCalledWith(
      evalAccount.externalUserId,
      'enabled',
    )
    expect(mocks.markWealthchartsSeatConfirmedEnabledExact).toHaveBeenCalledWith(
      owner.id,
      evalAccount.externalUserId,
    )
  })

  it('leaves the new funded child parked and unsent when eval retirement fails', async () => {
    mocks.retireWealthchartsEvaluation.mockResolvedValue({
      ok: false,
      alreadyRetired: false,
      status: 503,
      message: 'temporarily unavailable',
    })

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: false,
      retryable: true,
      fundedAccountId: parkedFundedAccount.id,
    })

    expect(mocks.provisionWealthchartsAccount).toHaveBeenCalledWith(
      owner,
      expect.objectContaining({ initiallyDisabled: true, deferEmail: true }),
    )
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
    expect(mocks.sendFundedAccountActivatedEmail).not.toHaveBeenCalled()
    expect(mocks.updateAccount).not.toHaveBeenCalled()
  })

  it('keeps the handoff retryable when email resolves success false', async () => {
    mocks.sendFundedAccountActivatedEmail.mockResolvedValue({
      success: false,
      error: 'mail unavailable',
    })

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: false,
      retryable: true,
      fundedAccountId: parkedFundedAccount.id,
      error: expect.stringContaining('activation email failed'),
    })

    expect(mocks.modifyWcAccount).toHaveBeenCalledWith(
      fundedAccount.externalAccountId,
      { accountStatus: 'enabled' },
    )
    expect(mocks.updateAccount).not.toHaveBeenCalledWith(
      fundedAccount.id,
      expect.objectContaining({ provisioningStatus: 'completed' }),
    )
    expect(mocks.updateAccount).not.toHaveBeenCalledWith(
      evalAccount.id,
      { status: 'upgraded' },
    )
    expect(mocks.commitWealthchartsFundedHandoffBeforeEmailExact).toHaveBeenCalledOnce()
    expect(mocks.markWealthchartsFundedWelcomeDeliveredExact).not.toHaveBeenCalled()
  })

  it('retries a committed activation-notice outbox without re-enabling the child', async () => {
    const committed = {
      ...fundedAccount,
      welcomeEmailSentAt: null,
      wcHandoffNoticeState: 'pending',
    }
    mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([committed])
    mocks.getAccountById.mockResolvedValue({ ...evalAccount, status: 'upgraded' })

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: true,
      fundedAccountId: fundedAccount.id,
    })

    expect(mocks.activateParkedWealthchartsFundedExact).not.toHaveBeenCalled()
    expect(mocks.sendFundedAccountActivatedEmail).toHaveBeenCalledOnce()
    expect(mocks.markWealthchartsFundedWelcomeDeliveredExact).toHaveBeenCalledOnce()
  })

  it('never infers a welcome-email retry for a historical completed row', async () => {
    const historical = {
      ...fundedAccount,
      welcomeEmailSentAt: null,
      wcHandoffNoticeState: null,
    }
    mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([historical])

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: true,
      fundedAccountId: fundedAccount.id,
      warning: 'Funded already exists',
    })

    expect(mocks.upgradeRetiredWealthchartsEvaluationExact).toHaveBeenCalledOnce()
    expect(mocks.sendFundedAccountActivatedEmail).not.toHaveBeenCalled()
    expect(mocks.markWealthchartsFundedWelcomeDeliveredExact).not.toHaveBeenCalled()
  })

  it('retries only retirement after a funded mint succeeds but disable fails', async () => {
    mocks.listAccountsByFundedEvalAccountIdStrict
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([fundedAccount])
    mocks.retireWealthchartsEvaluation
      .mockResolvedValueOnce({
        ok: false,
        alreadyRetired: false,
        status: 503,
        message: 'temporarily unavailable',
      })
      .mockResolvedValueOnce({
        ok: true,
        alreadyRetired: false,
        status: 200,
        message: 'disabled',
      })

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: false,
      retryable: true,
      fundedAccountId: fundedAccount.id,
    })
    expect(mocks.updateAccount).not.toHaveBeenCalled()

    await expect(handleEvaluationPassed(evalAccount.id)).resolves.toMatchObject({
      success: true,
      fundedAccountId: fundedAccount.id,
      warning: 'Funded already exists',
    })

    expect(mocks.provisionWealthchartsAccount).toHaveBeenCalledOnce()
    expect(mocks.retireWealthchartsEvaluation).toHaveBeenCalledTimes(2)
    expect(mocks.upgradeRetiredWealthchartsEvaluationExact).toHaveBeenCalledOnce()
  })
})
