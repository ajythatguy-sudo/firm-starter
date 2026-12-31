import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getUserById: vi.fn(),
  getAccountByIdStrict: vi.fn(),
  getAccountsByUserIdStrict: vi.fn(),
  setUserCaseFreeze: vi.fn(),
  clearUserCaseFreeze: vi.fn(),
  logWebhook: vi.fn(),
  recordCaseFreezeAction: vi.fn(),
  reserveCaseFreezePauseAction: vi.fn(),
  finishCaseFreezePauseAction: vi.fn(),
  listUnrevertedCaseFreezeActions: vi.fn(),
  markCaseFreezeActionReverted: vi.fn(),
  claimCaseFreezeActionsForRelease: vi.fn(),
  releaseCaseFreezeActionClaims: vi.fn(),
  completeCaseFreezeActionsForRelease: vi.fn(),
  recordStaleCaseFreezeReleaseCompletion: vi.fn(),
  setUserPurchaseBlock: vi.fn(),
  setAccountStatus: vi.fn(),
  ensureSchema: vi.fn(),
  ensureSchemaStrict: vi.fn(),
  changeAccountStatus: vi.fn(),
  enableAccount: vi.fn(),
  getAccount: vi.fn(),
  disableAccount: vi.fn(),
  modifyWcAccount: vi.fn(),
  getWcAccount: vi.fn(),
  shipAdminOp: vi.fn(),
  modifyAccountStatus: vi.fn(),
  setUserStatus: vi.fn(),
  sqlQuery: vi.fn(),
  logClaudeEvent: vi.fn(),
  getCaseVendorAuthoritySnapshot: vi.fn(),
  reserveCaseVendorAuthority: vi.fn(),
  refreshHeldCaseVendorTargets: vi.fn(),
  finalizeCaseVendorRelease: vi.fn(),
  canFinalizeCaseRelease: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))
vi.mock('@/lib/db', () => ({
  getUserById: mocks.getUserById,
  getAccountByIdStrict: mocks.getAccountByIdStrict,
  getAccountsByUserIdStrict: mocks.getAccountsByUserIdStrict,
  setUserCaseFreeze: mocks.setUserCaseFreeze,
  clearUserCaseFreeze: mocks.clearUserCaseFreeze,
  logWebhook: mocks.logWebhook,
  recordCaseFreezeAction: mocks.recordCaseFreezeAction,
  reserveCaseFreezePauseAction: mocks.reserveCaseFreezePauseAction,
  finishCaseFreezePauseAction: mocks.finishCaseFreezePauseAction,
  listUnrevertedCaseFreezeActions: mocks.listUnrevertedCaseFreezeActions,
  markCaseFreezeActionReverted: mocks.markCaseFreezeActionReverted,
  claimCaseFreezeActionsForRelease: mocks.claimCaseFreezeActionsForRelease,
  releaseCaseFreezeActionClaims: mocks.releaseCaseFreezeActionClaims,
  completeCaseFreezeActionsForRelease:
    mocks.completeCaseFreezeActionsForRelease,
  recordStaleCaseFreezeReleaseCompletion:
    mocks.recordStaleCaseFreezeReleaseCompletion,
  setUserPurchaseBlock: mocks.setUserPurchaseBlock,
  setAccountStatus: mocks.setAccountStatus,
  ensureSchema: mocks.ensureSchema,
  ensureSchemaStrict: mocks.ensureSchemaStrict,
}))
vi.mock('@/lib/volumetrica', () => ({
  changeAccountStatus: mocks.changeAccountStatus,
  enableAccount: mocks.enableAccount,
  getAccount: mocks.getAccount,
  disableAccount: mocks.disableAccount,
  AccountStatus: { ENABLED: 1, DISABLED: 8 },
}))
vi.mock('@/lib/wealthcharts', () => ({
  modifyWcAccount: mocks.modifyWcAccount,
  getWcAccount: mocks.getWcAccount,
}))
vi.mock('@/lib/rithmic/admin-ops', () => ({ shipAdminOp: mocks.shipAdminOp }))
vi.mock('@/lib/rithmic/composer', () => ({
  modifyAccountStatus: mocks.modifyAccountStatus,
  setUserStatus: mocks.setUserStatus,
}))
vi.mock('@/lib/claude-events', () => ({ logClaudeEvent: mocks.logClaudeEvent }))
vi.mock('@/lib/case-vendor-hold-ledger', () => ({
  getCaseVendorAuthoritySnapshot: mocks.getCaseVendorAuthoritySnapshot,
  reserveCaseVendorAuthority: mocks.reserveCaseVendorAuthority,
  refreshHeldCaseVendorTargets: mocks.refreshHeldCaseVendorTargets,
  finalizeCaseVendorRelease: mocks.finalizeCaseVendorRelease,
}))
vi.mock('@/lib/tradesea-release-policy', () => ({
  canFinalizeTradeseaCaseRelease: mocks.canFinalizeCaseRelease,
}))

import {
  applyVendorPausesForCase,
  freezeUserForCase,
  unfreezeUserForCase,
} from '@/lib/case-freeze'
import { enforceChargebackBan } from '@/lib/chargeback-ban'

const originalIbId = process.env.RITHMIC_IB_ID
const SENTINEL_ACCOUNT = {
  id: 'account-1',
  userId: 'user-1',
  provider: null,
  volumetricaAccountId: 'tradesea:PFM0001',
  externalAccountId: 'PFM0001',
  externalUserId: 'PFMUSER1',
  accountType: 'evaluation',
  accountSize: 50_000,
  billingStyle: 'standard',
  status: 'active',
}
const VOLUMETRICA_ACCOUNT = {
  ...SENTINEL_ACCOUNT,
  id: 'vol-account-1',
  provider: 'volumetrica',
  volumetricaAccountId: 'vol-vendor-1',
  externalAccountId: null,
  externalUserId: null,
}

function openAction(overrides: Record<string, unknown> = {}) {
  return {
    id: 91,
    userId: 'user-1',
    caseGeneration: 7,
    accountId: VOLUMETRICA_ACCOUNT.id,
    vendorAccountId: VOLUMETRICA_ACCOUNT.volumetricaAccountId,
    vendor: 'volumetrica',
    action: 'vol_paused',
    priorState: 'enabled(1)',
    note: null,
    applyClaimToken: null,
    applyClaimedAt: null,
    revertClaimToken: null,
    revertClaimGeneration: null,
    revertClaimUnfreezeToken: null,
    revertClaimedAt: null,
    createdAt: new Date().toISOString(),
    revertedAt: null,
    revertResult: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.RITHMIC_IB_ID = 'PILOT-IB'
  mocks.ensureSchema.mockResolvedValue(undefined)
  mocks.ensureSchemaStrict.mockResolvedValue(undefined)
  mocks.setUserPurchaseBlock.mockResolvedValue(undefined)
  mocks.listUnrevertedCaseFreezeActions.mockResolvedValue([])
  mocks.recordCaseFreezeAction.mockResolvedValue(101)
  mocks.reserveCaseFreezePauseAction.mockResolvedValue({
    disposition: 'reserved',
    rowId: 101,
    wasExisting: false,
  })
  mocks.finishCaseFreezePauseAction.mockResolvedValue(true)
  mocks.claimCaseFreezeActionsForRelease.mockResolvedValue([])
  mocks.releaseCaseFreezeActionClaims.mockResolvedValue(0)
  mocks.completeCaseFreezeActionsForRelease.mockResolvedValue(true)
  mocks.recordStaleCaseFreezeReleaseCompletion.mockResolvedValue({
    closed: 1,
    reassertedGeneration: null,
  })
  mocks.logWebhook.mockResolvedValue(undefined)
  mocks.logClaudeEvent.mockResolvedValue(undefined)
  mocks.modifyAccountStatus.mockReturnValue({ kind: 'inactive' })
  mocks.setUserStatus.mockReturnValue({ kind: 'user-disabled' })
  mocks.shipAdminOp.mockResolvedValue({
    ok: true,
    batchId: 'batch-1',
    filename: 'containment.csv',
  })
  mocks.setAccountStatus.mockResolvedValue(undefined)
  mocks.getCaseVendorAuthoritySnapshot.mockResolvedValue({
    userId: 'user-1',
    caseFrozenAt: new Date().toISOString(),
    caseFreezeReason: 'review',
    generation: 7,
    unfreezeToken: null,
    vendorPending: false,
    vendorPendingGeneration: null,
  })
  mocks.getAccountByIdStrict.mockResolvedValue(null)
  mocks.reserveCaseVendorAuthority.mockResolvedValue({
    disposition: 'idempotent',
    generation: 7,
    unfreezeToken: null,
    holdCount: 1,
    operationCount: 0,
    reviewCount: 0,
  })
  mocks.refreshHeldCaseVendorTargets.mockResolvedValue({
    disposition: 'idempotent',
    generation: 7,
    unfreezeToken: null,
    holdCount: 1,
    operationCount: 0,
    reviewCount: 0,
  })
  mocks.finalizeCaseVendorRelease.mockResolvedValue(false)
  mocks.canFinalizeCaseRelease.mockReturnValue(true)
  mocks.sqlQuery.mockResolvedValue({ rows: [], rowCount: 0 })
})

afterEach(() => {
  if (originalIbId === undefined) delete process.env.RITHMIC_IB_ID
  else process.env.RITHMIC_IB_ID = originalIbId
})

describe('safety-critical account inventory and provider attribution', () => {
  it('atomically reserves a new freeze and its TradeSea work', async () => {
    const frozenAt = new Date().toISOString()
    mocks.getCaseVendorAuthoritySnapshot
      .mockResolvedValueOnce({
        userId: 'user-1',
        caseFrozenAt: null,
        caseFreezeReason: null,
        generation: 0,
        unfreezeToken: null,
        vendorPending: false,
        vendorPendingGeneration: null,
      })
      .mockResolvedValueOnce({
        userId: 'user-1',
        caseFrozenAt: frozenAt,
        caseFreezeReason: 'review',
        generation: 1,
        unfreezeToken: null,
        vendorPending: true,
        vendorPendingGeneration: 1,
      })
    mocks.reserveCaseVendorAuthority.mockResolvedValueOnce({
      disposition: 'transitioned',
      generation: 1,
      unfreezeToken: null,
      holdCount: 1,
      operationCount: 1,
      reviewCount: 0,
    })
    mocks.refreshHeldCaseVendorTargets.mockResolvedValueOnce({
      disposition: 'idempotent',
      generation: 1,
      unfreezeToken: null,
      holdCount: 1,
      operationCount: 0,
      reviewCount: 0,
    })

    const result = await freezeUserForCase('user-1', {
      actor: 'system:test',
      reason: 'review',
      deferVendorPauses: true,
    })

    expect(mocks.reserveCaseVendorAuthority).toHaveBeenCalledWith({
      userId: 'user-1',
      desiredState: 'held',
      expectedGeneration: 0,
      unfreezeToken: null,
      reason: 'review',
      markVendorPending: true,
    })
    expect(result).toMatchObject({
      frozen: true,
      alreadyFrozen: false,
      caseGeneration: 1,
      tradeseaHoldCount: 1,
      tradeseaOperationCount: 1,
    })
    expect(mocks.setUserCaseFreeze).not.toHaveBeenCalled()
  })

  it('classifies a concurrent freeze loser as already frozen', async () => {
    const frozenAt = new Date().toISOString()
    const unfrozen = {
      userId: 'user-1',
      caseFrozenAt: null,
      caseFreezeReason: null,
      generation: 0,
      unfreezeToken: null,
      vendorPending: false,
      vendorPendingGeneration: null,
    }
    const frozen = {
      ...unfrozen,
      caseFrozenAt: frozenAt,
      generation: 1,
      vendorPending: true,
      vendorPendingGeneration: 1,
    }
    mocks.getCaseVendorAuthoritySnapshot
      .mockResolvedValueOnce(unfrozen)
      .mockResolvedValueOnce(frozen)
      .mockResolvedValueOnce(frozen)
    mocks.reserveCaseVendorAuthority
      .mockResolvedValueOnce({
        disposition: 'conflict',
        generation: 1,
        unfreezeToken: null,
        holdCount: 0,
        operationCount: 0,
        reviewCount: 0,
      })
      .mockResolvedValueOnce({
        disposition: 'idempotent',
        generation: 1,
        unfreezeToken: null,
        holdCount: 1,
        operationCount: 0,
        reviewCount: 0,
      })
    mocks.refreshHeldCaseVendorTargets.mockResolvedValueOnce({
      disposition: 'idempotent',
      generation: 1,
      unfreezeToken: null,
      holdCount: 1,
      operationCount: 0,
      reviewCount: 0,
    })

    await expect(freezeUserForCase('user-1', {
      actor: 'system:test',
      deferVendorPauses: true,
    })).resolves.toMatchObject({
      alreadyFrozen: true,
      caseGeneration: 1,
    })
  })

  it('starts a signed TradeSea release but keeps the app gate until finality', async () => {
    let state: any = {
      userId: 'user-1',
      caseFrozenAt: new Date().toISOString(),
      caseFreezeReason: 'review',
      generation: 1,
      unfreezeToken: null,
      vendorPending: false,
      vendorPendingGeneration: null,
    }
    mocks.getCaseVendorAuthoritySnapshot.mockImplementation(
      async () => ({ ...state }),
    )
    mocks.reserveCaseVendorAuthority.mockImplementation(async (input: any) => {
      if (input.desiredState === 'held') {
        return {
          disposition: 'idempotent',
          generation: state.generation,
          unfreezeToken: null,
          holdCount: 1,
          operationCount: 0,
          reviewCount: 0,
        }
      }
      state = {
        ...state,
        generation: 2,
        unfreezeToken: input.unfreezeToken,
      }
      return {
        disposition: 'transitioned',
        generation: 2,
        unfreezeToken: input.unfreezeToken,
        holdCount: 1,
        operationCount: 1,
        reviewCount: 0,
      }
    })
    mocks.refreshHeldCaseVendorTargets.mockResolvedValue({
      disposition: 'idempotent',
      generation: 1,
      unfreezeToken: null,
      holdCount: 1,
      operationCount: 0,
      reviewCount: 0,
    })
    mocks.getAccountsByUserIdStrict.mockResolvedValue([SENTINEL_ACCOUNT])
    mocks.getUserById.mockResolvedValue({
      id: 'user-1',
      email: 'trader@example.com',
      caseFrozenAt: state.caseFrozenAt,
    })

    const result = await unfreezeUserForCase('user-1', {
      actor: 'admin-1',
    })

    expect(result).toMatchObject({
      ok: true,
      frozen: true,
      releasePending: true,
      releaseGeneration: 2,
    })
    expect(mocks.reserveCaseVendorAuthority).toHaveBeenCalledWith(
      expect.objectContaining({
        desiredState: 'released',
        expectedGeneration: 1,
        unfreezeToken: expect.stringMatching(/^case_release_/),
      }),
    )
    expect(mocks.finalizeCaseVendorRelease).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        generation: 2,
      }),
    )
    expect(mocks.shipAdminOp).not.toHaveBeenCalled()
    expect(mocks.clearUserCaseFreeze).not.toHaveBeenCalled()
  })

  it('stops mixed-provider enables when release admission conflicts', async () => {
    const authority = {
      userId: 'user-1',
      caseFrozenAt: new Date().toISOString(),
      caseFreezeReason: 'review',
      generation: 7,
      unfreezeToken: null,
      vendorPending: false,
      vendorPendingGeneration: null,
    }
    const wealthchartsAccount = {
      ...SENTINEL_ACCOUNT,
      id: 'wc-account-1',
      provider: 'wealthcharts',
      volumetricaAccountId: 'wealthcharts:wc-vendor-1',
      externalAccountId: 'wc-vendor-1',
    }
    mocks.getCaseVendorAuthoritySnapshot.mockResolvedValue(authority)
    mocks.getAccountsByUserIdStrict.mockResolvedValue([
      VOLUMETRICA_ACCOUNT,
      wealthchartsAccount,
    ])
    mocks.getUserById.mockResolvedValue({
      id: 'user-1',
      email: 'trader@example.com',
      caseFrozenAt: authority.caseFrozenAt,
    })
    mocks.listUnrevertedCaseFreezeActions.mockResolvedValue([
      openAction(),
      openAction({
        id: 92,
        accountId: wealthchartsAccount.id,
        vendorAccountId: wealthchartsAccount.externalAccountId,
        vendor: 'wealthcharts',
        action: 'wc_disabled',
      }),
    ])
    mocks.reserveCaseVendorAuthority.mockResolvedValue({
      disposition: 'conflict',
      generation: 7,
      unfreezeToken: null,
      holdCount: 1,
      operationCount: 0,
      reviewCount: 0,
    })

    await expect(unfreezeUserForCase('user-1', {
      actor: 'admin-1',
    })).rejects.toThrow(/authority changed repeatedly/i)

    expect(
      mocks.reserveCaseVendorAuthority.mock.calls.filter(
        ([input]) => input.desiredState === 'released',
      ),
    ).toHaveLength(5)
    expect(mocks.claimCaseFreezeActionsForRelease).not.toHaveBeenCalled()
    expect(mocks.enableAccount).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
    expect(mocks.finalizeCaseVendorRelease).not.toHaveBeenCalled()
  })

  it('cannot clear the app freeze while the commit-bound finalization permit is closed', async () => {
    let state: any = {
      userId: 'user-1',
      caseFrozenAt: new Date().toISOString(),
      caseFreezeReason: 'review',
      generation: 1,
      unfreezeToken: null,
      vendorPending: false,
      vendorPendingGeneration: null,
    }
    mocks.canFinalizeCaseRelease.mockReturnValue(false)
    mocks.getCaseVendorAuthoritySnapshot.mockImplementation(
      async () => ({ ...state }),
    )
    mocks.refreshHeldCaseVendorTargets.mockResolvedValue({
      disposition: 'idempotent',
      generation: 1,
      unfreezeToken: null,
      holdCount: 1,
      operationCount: 0,
      reviewCount: 0,
    })
    mocks.reserveCaseVendorAuthority.mockImplementation(async (input: any) => {
      state = {
        ...state,
        generation: 2,
        unfreezeToken: input.unfreezeToken,
      }
      return {
        disposition: 'transitioned',
        generation: 2,
        unfreezeToken: input.unfreezeToken,
        holdCount: 1,
        operationCount: 0,
        reviewCount: 0,
      }
    })
    mocks.getAccountsByUserIdStrict.mockResolvedValue([])
    mocks.getUserById.mockResolvedValue({
      id: 'user-1',
      email: 'trader@example.com',
    })

    await expect(unfreezeUserForCase('user-1', {
      actor: 'admin-1',
    })).resolves.toMatchObject({
      ok: true,
      frozen: true,
      releasePending: true,
      releaseFinalizationBlocked: true,
      releaseGeneration: 2,
    })
    expect(mocks.finalizeCaseVendorRelease).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        generation: 2,
      }),
    )
  })

  it('quarantines historical TradeSea Inactive rows without starting release', async () => {
    mocks.getAccountsByUserIdStrict.mockResolvedValue([SENTINEL_ACCOUNT])
    mocks.getUserById.mockResolvedValue({
      id: 'user-1',
      email: 'trader@example.com',
      caseFrozenAt: new Date().toISOString(),
    })
    mocks.listUnrevertedCaseFreezeActions.mockResolvedValue([{
      id: 77,
      userId: 'user-1',
      caseGeneration: 7,
      accountId: SENTINEL_ACCOUNT.id,
      vendorAccountId: SENTINEL_ACCOUNT.externalAccountId,
      vendor: 'tradesea',
      action: 'rithmic_inactive',
      priorState: 'active',
      note: null,
      applyClaimToken: null,
      applyClaimedAt: null,
      revertClaimToken: null,
      revertClaimGeneration: null,
      revertClaimUnfreezeToken: null,
      revertClaimedAt: null,
      createdAt: new Date().toISOString(),
      revertedAt: null,
      revertResult: null,
    }])

    const result = await unfreezeUserForCase('user-1', {
      actor: 'admin-1',
    })

    expect(result).toMatchObject({
      ok: false,
      frozen: true,
      legacyTradeseaActions: [
        expect.objectContaining({
          id: 77,
          vendorAccountId: SENTINEL_ACCOUNT.externalAccountId,
        }),
      ],
    })
    expect(mocks.refreshHeldCaseVendorTargets).toHaveBeenCalledWith('user-1')
    expect(mocks.reserveCaseVendorAuthority).not.toHaveBeenCalled()
    expect(mocks.finalizeCaseVendorRelease).not.toHaveBeenCalled()
    expect(mocks.shipAdminOp).not.toHaveBeenCalled()
  })

  it('cannot hide a legacy TradeSea Inactive log behind a newer durable note', async () => {
    mocks.getAccountsByUserIdStrict.mockResolvedValue([SENTINEL_ACCOUNT])
    mocks.getUserById.mockResolvedValue({
      id: 'user-1',
      email: 'trader@example.com',
      caseFrozenAt: new Date().toISOString(),
    })
    mocks.listUnrevertedCaseFreezeActions.mockResolvedValue([{
      id: 88,
      userId: 'user-1',
      caseGeneration: 7,
      accountId: 'vol-account',
      vendorAccountId: 'vol-1',
      vendor: 'volumetrica',
      action: 'note',
      priorState: 'vol:8',
      note: 'already disabled',
      applyClaimToken: null,
      applyClaimedAt: null,
      revertClaimToken: null,
      revertClaimGeneration: null,
      revertClaimUnfreezeToken: null,
      revertClaimedAt: null,
      createdAt: new Date().toISOString(),
      revertedAt: null,
      revertResult: null,
    }])
    mocks.sqlQuery.mockResolvedValue({
      rows: [{
        payload: {
          action: 'freeze',
          actions: [{
            accountId: SENTINEL_ACCOUNT.id,
            provider: 'tradesea',
            vendorAccountId: SENTINEL_ACCOUNT.externalAccountId,
            vendorAction: 'rithmic_inactive',
          }],
        },
      }],
      rowCount: 1,
    })

    const result = await unfreezeUserForCase('user-1', {
      actor: 'admin-1',
    })

    expect(result.legacyTradeseaActions).toEqual([
      expect.objectContaining({
        id: null,
        vendorAccountId: SENTINEL_ACCOUNT.externalAccountId,
      }),
    ])
    expect(mocks.finalizeCaseVendorRelease).not.toHaveBeenCalled()
  })

  it('propagates an account-inventory DB failure on freeze, ban, and unfreeze', async () => {
    const dbError = new Error('account inventory unavailable')
    mocks.getAccountsByUserIdStrict.mockRejectedValue(dbError)
    mocks.getUserById.mockResolvedValue({
      id: 'user-1',
      email: 'trader@example.com',
      caseFrozenAt: new Date().toISOString(),
    })

    await expect(applyVendorPausesForCase('user-1', {
      actor: 'admin-1',
      reason: 'review',
      caseGeneration: 7,
    })).rejects.toThrow('account inventory unavailable')

    await expect(enforceChargebackBan('user-1', {
      actor: 'admin-1',
    })).rejects.toThrow('account inventory unavailable')
    expect(mocks.setUserPurchaseBlock.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.getAccountsByUserIdStrict.mock.invocationCallOrder[1])

    await expect(unfreezeUserForCase('user-1', {
      actor: 'admin-1',
    })).rejects.toThrow('account inventory unavailable')
    expect(mocks.clearUserCaseFreeze).not.toHaveBeenCalled()
    expect(mocks.changeAccountStatus).not.toHaveBeenCalled()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
    expect(mocks.shipAdminOp).not.toHaveBeenCalled()
  })

  it('hands legacy TradeSea sentinels only to the signed case ledger', async () => {
    mocks.getAccountsByUserIdStrict.mockResolvedValue([SENTINEL_ACCOUNT])

    const freeze = await applyVendorPausesForCase('user-1', {
      actor: 'admin-1',
      reason: 'review',
      caseGeneration: 7,
    })

    expect(freeze.failures).toEqual([])
    expect(freeze.actions).toEqual([])
    expect(freeze.notes).toEqual([
      expect.objectContaining({
        accountId: SENTINEL_ACCOUNT.id,
        provider: 'tradesea',
        note: expect.stringContaining('signed TradeSea hold reserved'),
      }),
    ])
    expect(mocks.shipAdminOp).not.toHaveBeenCalled()
    expect(mocks.changeAccountStatus).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('keeps the deferred marker unresolved when a prior pause claim is still active', async () => {
    mocks.getAccountsByUserIdStrict.mockResolvedValue([VOLUMETRICA_ACCOUNT])
    mocks.getAccount.mockResolvedValue({
      success: true,
      data: { status: 8 },
    })
    mocks.reserveCaseFreezePauseAction.mockResolvedValue({
      disposition: 'in_progress',
      rowId: 91,
      wasExisting: true,
    })

    const result = await applyVendorPausesForCase('user-1', {
      actor: 'cron:apply-fraud-locks',
      reason: 'review',
      caseGeneration: 7,
    })

    expect(result.failures).toEqual([
      expect.objectContaining({
        vendorError: expect.stringContaining('already in progress'),
      }),
    ])
    expect(mocks.changeAccountStatus).not.toHaveBeenCalled()
    expect(mocks.finishCaseFreezePauseAction).not.toHaveBeenCalled()
  })

  it('treats a completed pause reservation as idempotently settled', async () => {
    mocks.getAccountsByUserIdStrict.mockResolvedValue([VOLUMETRICA_ACCOUNT])
    mocks.getAccount.mockResolvedValue({
      success: true,
      data: { status: 8 },
    })
    mocks.reserveCaseFreezePauseAction.mockResolvedValue({
      disposition: 'applied',
      rowId: 91,
      wasExisting: true,
    })

    const result = await applyVendorPausesForCase('user-1', {
      actor: 'cron:apply-fraud-locks',
      reason: 'review',
      caseGeneration: 7,
    })

    expect(result.failures).toEqual([])
    expect(result.notes).toEqual([
      expect.objectContaining({
        note: expect.stringContaining('already applied'),
      }),
    ])
    expect(mocks.changeAccountStatus).not.toHaveBeenCalled()
  })

  it('reconciles a reclaimed ambiguous pause even when the vendor now reads disabled', async () => {
    mocks.getAccountsByUserIdStrict.mockResolvedValue([VOLUMETRICA_ACCOUNT])
    mocks.getAccount.mockResolvedValue({
      success: true,
      data: { status: 8 },
    })
    mocks.reserveCaseFreezePauseAction.mockResolvedValue({
      disposition: 'reserved',
      rowId: 91,
      wasExisting: true,
    })
    mocks.changeAccountStatus.mockResolvedValue({ success: true })

    const result = await applyVendorPausesForCase('user-1', {
      actor: 'cron:apply-fraud-locks',
      reason: 'review',
      caseGeneration: 7,
    })

    expect(result.failures).toEqual([])
    expect(mocks.changeAccountStatus).toHaveBeenCalledWith(
      VOLUMETRICA_ACCOUNT.volumetricaAccountId,
      8,
      'Case freeze',
      false,
    )
    expect(mocks.finishCaseFreezePauseAction).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'applied' }),
    )
  })

  it('retries a persisted release without re-adopting historical Volumetrica logs', async () => {
    const release = {
      userId: 'user-1',
      caseFrozenAt: new Date().toISOString(),
      caseFreezeReason: 'review',
      generation: 8,
      unfreezeToken: 'persisted-release-token',
      vendorPending: false,
      vendorPendingGeneration: null,
    }
    const action = openAction()
    mocks.getCaseVendorAuthoritySnapshot.mockResolvedValue(release)
    mocks.getAccountsByUserIdStrict.mockResolvedValue([VOLUMETRICA_ACCOUNT])
    mocks.getUserById.mockResolvedValue({
      id: 'user-1',
      email: 'trader@example.com',
    })
    mocks.listUnrevertedCaseFreezeActions.mockResolvedValue([action])
    mocks.sqlQuery.mockResolvedValue({
      rows: [{
        payload: {
          action: 'freeze',
          actions: [{
            accountId: VOLUMETRICA_ACCOUNT.id,
            provider: 'volumetrica',
            vendorAccountId: VOLUMETRICA_ACCOUNT.volumetricaAccountId,
            vendorAction: 'vol_paused',
          }],
        },
      }],
      rowCount: 1,
    })
    mocks.reserveCaseVendorAuthority.mockResolvedValue({
      disposition: 'idempotent',
      generation: 8,
      unfreezeToken: release.unfreezeToken,
      holdCount: 0,
      operationCount: 0,
      reviewCount: 0,
    })
    mocks.claimCaseFreezeActionsForRelease.mockResolvedValue([action])
    mocks.getAccountByIdStrict.mockResolvedValue(VOLUMETRICA_ACCOUNT)
    mocks.enableAccount.mockResolvedValue({ success: true })

    const result = await unfreezeUserForCase('user-1', {
      actor: 'admin-1',
    })

    expect(result).toMatchObject({
      ok: true,
      frozen: true,
      releasePending: true,
      releaseGeneration: 8,
    })
    expect(result.retryRequired).not.toBe(true)
    expect(mocks.reserveCaseFreezePauseAction).not.toHaveBeenCalled()
    expect(mocks.enableAccount).toHaveBeenCalledTimes(1)
  })

  it('returns an explicit admin-retry signal while a synchronous release lease is active', async () => {
    const release = {
      userId: 'user-1',
      caseFrozenAt: new Date().toISOString(),
      caseFreezeReason: 'review',
      generation: 8,
      unfreezeToken: 'persisted-release-token',
      vendorPending: false,
      vendorPendingGeneration: null,
    }
    mocks.getCaseVendorAuthoritySnapshot.mockResolvedValue(release)
    mocks.getAccountsByUserIdStrict.mockResolvedValue([VOLUMETRICA_ACCOUNT])
    mocks.getUserById.mockResolvedValue({ id: 'user-1' })
    mocks.listUnrevertedCaseFreezeActions.mockResolvedValue([openAction()])
    mocks.reserveCaseVendorAuthority.mockResolvedValue({
      disposition: 'idempotent',
      generation: 8,
      unfreezeToken: release.unfreezeToken,
      holdCount: 0,
      operationCount: 0,
      reviewCount: 0,
    })
    mocks.claimCaseFreezeActionsForRelease.mockResolvedValue([])

    await expect(unfreezeUserForCase('user-1', {
      actor: 'admin-1',
    })).resolves.toMatchObject({
      frozen: true,
      releasePending: true,
      retryRequired: true,
    })
    expect(mocks.enableAccount).not.toHaveBeenCalled()
  })

  it('quarantines a malformed durable action without erasing it', async () => {
    mocks.getAccountsByUserIdStrict.mockResolvedValue([VOLUMETRICA_ACCOUNT])
    mocks.getUserById.mockResolvedValue({ id: 'user-1' })
    mocks.listUnrevertedCaseFreezeActions.mockResolvedValue([
      openAction({
        action: 'wc_disabled',
        vendor: 'volumetrica',
      }),
    ])

    const result = await unfreezeUserForCase('user-1', {
      actor: 'admin-1',
    })

    expect(result).toMatchObject({
      ok: false,
      frozen: true,
      malformedActions: [
        expect.objectContaining({
          action: 'wc_disabled',
          vendor: 'volumetrica',
        }),
      ],
    })
    expect(mocks.reserveCaseVendorAuthority).not.toHaveBeenCalled()
    expect(mocks.claimCaseFreezeActionsForRelease).not.toHaveBeenCalled()
  })

  it('joins a concurrent release instead of relocking it', async () => {
    let authority: any = {
      userId: 'user-1',
      caseFrozenAt: new Date().toISOString(),
      caseFreezeReason: 'review',
      generation: 1,
      unfreezeToken: null,
      vendorPending: false,
      vendorPendingGeneration: null,
    }
    mocks.getCaseVendorAuthoritySnapshot.mockImplementation(
      async () => ({ ...authority }),
    )
    mocks.refreshHeldCaseVendorTargets.mockImplementation(async () => {
      authority = {
        ...authority,
        generation: 2,
        unfreezeToken: 'winning-release-token',
      }
      return null
    })
    mocks.reserveCaseVendorAuthority.mockImplementation(async (input: any) => ({
      disposition: 'idempotent',
      generation: 2,
      unfreezeToken: input.unfreezeToken,
      holdCount: 1,
      operationCount: 0,
      reviewCount: 0,
    }))
    mocks.getAccountsByUserIdStrict.mockResolvedValue([SENTINEL_ACCOUNT])
    mocks.getUserById.mockResolvedValue({ id: 'user-1' })

    const result = await unfreezeUserForCase('user-1', {
      actor: 'admin-2',
    })

    expect(result).toMatchObject({
      frozen: true,
      releasePending: true,
      releaseGeneration: 2,
    })
    expect(mocks.reserveCaseVendorAuthority).toHaveBeenCalledTimes(1)
    expect(mocks.reserveCaseVendorAuthority).toHaveBeenCalledWith(
      expect.objectContaining({
        desiredState: 'released',
        unfreezeToken: 'winning-release-token',
      }),
    )
    expect(mocks.reserveCaseVendorAuthority).not.toHaveBeenCalledWith(
      expect.objectContaining({ desiredState: 'held' }),
    )
  })

  it('fails closed on corrupt attribution instead of mutating any vendor', async () => {
    mocks.getAccountsByUserIdStrict.mockResolvedValue([{
      ...SENTINEL_ACCOUNT,
      provider: 'volumetrica',
      volumetricaAccountId: 'vol-1',
    }])

    const result = await enforceChargebackBan('user-1', {
      actor: 'admin-1',
    })

    expect(result.vendorFailures).toEqual([
      expect.objectContaining({
        accountId: SENTINEL_ACCOUNT.id,
        provider: 'invalid',
        vendorError: expect.stringContaining('external_id_on_volumetrica'),
      }),
    ])
    expect(mocks.disableAccount).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
    expect(mocks.shipAdminOp).not.toHaveBeenCalled()
    expect(mocks.setAccountStatus).not.toHaveBeenCalled()
  })
})
