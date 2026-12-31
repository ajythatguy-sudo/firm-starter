import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createAccount: vi.fn(),
  disableAccount: vi.fn(),
  getAccount: vi.fn(),
  getAccountsByUserId: vi.fn(),
  getAccountsByUserIdStrict: vi.fn(),
  getUserById: vi.fn(),
  getUserByIdStrict: vi.fn(),
  listAccountsByFundedEvalAccountIdStrict: vi.fn(),
  listAccountsByVolumetricaIdsStrict: vi.fn(),
  listVolAccountsByUserId: vi.fn(),
  logWebhook: vi.fn(),
  repairVolumetricaOrphanAccountAtomic: vi.fn(),
  sendFundedAccountActivatedEmail: vi.fn(),
  updateAccount: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  createAccount: mocks.createAccount,
  getAccountsByUserId: mocks.getAccountsByUserId,
  getAccountsByUserIdStrict: mocks.getAccountsByUserIdStrict,
  getUserById: mocks.getUserById,
  getUserByIdStrict: mocks.getUserByIdStrict,
  listAccountsByFundedEvalAccountIdStrict:
    mocks.listAccountsByFundedEvalAccountIdStrict,
  listAccountsByVolumetricaIdsStrict:
    mocks.listAccountsByVolumetricaIdsStrict,
  logWebhook: mocks.logWebhook,
  repairVolumetricaOrphanAccountAtomic:
    mocks.repairVolumetricaOrphanAccountAtomic,
  updateAccount: mocks.updateAccount,
}))

vi.mock('@/lib/volumetrica', () => ({
  ACCOUNT_CONFIGS: {
    '50k': {
      size: 50_000,
      evalRuleId: 'rule-50k-eval',
      fundedRuleId: 'rule-50k-funded',
      profitTarget: 2_750,
      maxDrawdown: 2_000,
      description: '$50K Evaluation',
    },
  },
  disableAccount: mocks.disableAccount,
  getAccount: mocks.getAccount,
  getAccountsByUserId: mocks.listVolAccountsByUserId,
}))

vi.mock('@/lib/accountRules', () => ({
  VOL_STATUS: {
    INITIALIZED: 0,
    ACTIVE: 1,
    DISABLED: 4,
    ON_HOLD: 5,
    EXPIRED: 6,
    CHALLENGE_FAILED: 8,
  },
  classifyAccountGeneration: vi.fn(() => 'gen3'),
}))

vi.mock('@/lib/email', () => ({
  sendFundedAccountActivatedEmail: mocks.sendFundedAccountActivatedEmail,
}))

import {
  reconcileUserOrphans,
  scanUserForOrphans,
} from '@/lib/orphan-reconcile'

const USER_ID = 'user-1'
const VOL_USER_ID = 'vol-user-1'
const ORPHAN_VOL_ID = 'vol-funded-orphan-1'
const CREATED_AT = '2026-07-29T00:00:00.000Z'

const user = {
  id: USER_ID,
  email: 'trader@example.com',
  name: 'Test Trader',
  volumetricaUserId: VOL_USER_ID,
}

const orphanVolListRow = {
  accountId: ORPHAN_VOL_ID,
  userId: VOL_USER_ID,
  header: 'DFX-FUNDED-ORPHAN',
  description: 'orphan',
  status: 0,
  initialBalance: 50_000,
  balance: 50_000,
  equity: 50_000,
  currency: 1,
  tradingRuleId: 'internal-rule-50k-funded',
  tradingRuleOrganizationReferenceId: 'rule-50k-funded',
  enabled: true,
  createdAt: CREATED_AT,
}

const orphanVolDetail = {
  ...orphanVolListRow,
  status: 1,
}

function parentEval(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 'eval-vol-1',
    userId: USER_ID,
    volumetricaAccountId: 'vol-eval-1',
    accountType: 'evaluation',
    accountSize: 50_000,
    status: 'passed',
    stripePaymentId: 'payment-1',
    billingStyle: 'standard',
    accountStyle: 'track',
    fundedEvalAccountId: null,
    provisioningStatus: 'completed',
    provider: 'volumetrica',
    externalAccountId: null,
    externalUserId: null,
    createdAt: '2026-07-20T00:00:00.000Z',
    updatedAt: '2026-07-20T00:00:00.000Z',
    splitBasisAt: '2026-07-20T00:00:00.000Z',
    ...overrides,
  }
}

function fundedAccount(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 'funded-local-1',
    userId: USER_ID,
    volumetricaAccountId: ORPHAN_VOL_ID,
    accountType: 'funded',
    accountSize: 50_000,
    status: 'active',
    billingStyle: 'standard',
    accountStyle: 'track',
    fundedEvalAccountId: 'eval-vol-1',
    provisioningStatus: 'completed',
    provider: 'volumetrica',
    externalAccountId: null,
    externalUserId: null,
    createdAt: '2026-07-31T00:00:00.000Z',
    updatedAt: '2026-07-31T00:00:00.000Z',
    splitBasisAt: '2026-07-20T00:00:00.000Z',
    ...overrides,
  }
}

function useLocalAccounts(accounts: Array<Record<string, unknown>>): void {
  mocks.getAccountsByUserId.mockResolvedValue(accounts)
  mocks.getAccountsByUserIdStrict.mockResolvedValue(accounts)
}

function useLocalAccountSequence(
  ...reads: Array<Array<Record<string, unknown>>>
): void {
  for (const read of [
    mocks.getAccountsByUserId,
    mocks.getAccountsByUserIdStrict,
  ]) {
    read.mockReset()
    for (const accounts of reads) read.mockResolvedValueOnce(accounts)
    read.mockResolvedValue(reads.at(-1) ?? [])
  }
}

function expectNoRepairSideEffects(): void {
  expect(mocks.repairVolumetricaOrphanAccountAtomic).not.toHaveBeenCalled()
  expect(mocks.createAccount).not.toHaveBeenCalled()
  expect(mocks.updateAccount).not.toHaveBeenCalled()
  expect(mocks.sendFundedAccountActivatedEmail).not.toHaveBeenCalled()
}

async function applyWith(
  accounts: Array<Record<string, unknown>>,
) {
  useLocalAccounts(accounts)
  return reconcileUserOrphans(USER_ID, {
    dryRun: false,
    autoApplyOnly: false,
  })
}

function expectQuarantinedFinding(
  result: Awaited<ReturnType<typeof reconcileUserOrphans>>,
  reasonCode:
    | 'orphan_parent_provider_not_supported'
    | 'orphan_parent_provider_attribution_invalid'
    | 'orphan_parent_lineage_ambiguous',
  candidateCount: number,
): void {
  expect(result).not.toHaveProperty('error')
  const reconcile = result as Exclude<typeof result, { error: string }>
  expect(reconcile.orphans).toHaveLength(1)
  expect(reconcile.skipped).toHaveLength(1)
  expect(reconcile.orphans[0]).toMatchObject({
    volumetricaAccountId: ORPHAN_VOL_ID,
    classification: 'funded',
    candidateCount,
    quarantined: true,
    reasonCode,
  })
  expect(reconcile.orphans[0].parentEvalId).toBeUndefined()
  expect(['low', 'unknown']).toContain(reconcile.orphans[0].confidence)
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()
  vi.useRealTimers()

  mocks.getUserById.mockResolvedValue(user)
  mocks.getUserByIdStrict.mockResolvedValue(user)
  mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([])
  mocks.listAccountsByVolumetricaIdsStrict.mockResolvedValue([])
  mocks.listVolAccountsByUserId.mockResolvedValue({
    success: true,
    data: [orphanVolListRow],
  })
  mocks.getAccount.mockResolvedValue({
    success: true,
    data: orphanVolDetail,
  })
  useLocalAccounts([parentEval()])
  mocks.disableAccount.mockResolvedValue({ success: true })
  mocks.logWebhook.mockResolvedValue(undefined)
  mocks.repairVolumetricaOrphanAccountAtomic
    .mockResolvedValue({
      kind: 'applied',
      account: fundedAccount(),
    })
  mocks.sendFundedAccountActivatedEmail.mockResolvedValue({ success: true })
})

describe('TradeSea isolation in unlinked Volumetrica orphan reconciliation', () => {
  it('quarantines an explicit TradeSea parent before local, vendor, or email mutation', async () => {
    const result = await applyWith([
      parentEval({
        id: 'eval-tradesea-explicit',
        provider: 'tradesea',
        volumetricaAccountId: 'tradesea:RED-EVAL-1',
        externalAccountId: 'RED-EVAL-1',
        externalUserId: 'PFMTrader',
      }),
    ])

    expectQuarantinedFinding(
      result,
      'orphan_parent_provider_not_supported',
      1,
    )
    expectNoRepairSideEffects()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
  })

  it('quarantines a legacy null-provider TradeSea sentinel', async () => {
    const result = await applyWith([
      parentEval({
        id: 'eval-tradesea-legacy',
        provider: null,
        volumetricaAccountId: 'tradesea:RED-EVAL-2',
        externalAccountId: 'RED-EVAL-2',
        externalUserId: 'PFMTrader',
      }),
    ])

    expectQuarantinedFinding(
      result,
      'orphan_parent_provider_not_supported',
      1,
    )
    expectNoRepairSideEffects()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
  })

  it.each([
    [
      'conflicting explicit and sentinel providers',
      {
        provider: 'volumetrica',
        volumetricaAccountId: 'tradesea:RED-CONFLICT',
      },
    ],
    [
      'a mismatched sentinel and external account id',
      {
        provider: null,
        volumetricaAccountId: 'tradesea:RED-ONE',
        externalAccountId: 'RED-TWO',
      },
    ],
    [
      'an external account id without a provider',
      {
        provider: null,
        volumetricaAccountId: 'legacy-looking-id',
        externalAccountId: 'FOREIGN-ACCOUNT',
      },
    ],
    [
      'an external account id on an explicit Volumetrica row',
      {
        provider: 'volumetrica',
        externalAccountId: 'FOREIGN-ACCOUNT',
      },
    ],
    [
      'an unknown provider',
      {
        provider: 'future-provider',
      },
    ],
    [
      'an external-user-only partial identity',
      {
        provider: 'volumetrica',
        externalUserId: 'PFMForeignUser',
      },
    ],
    [
      'a legacy-looking external-user-only partial identity',
      {
        provider: null,
        volumetricaAccountId: 'legacy-vol-eval-id',
        externalUserId: 'PFMForeignUser',
      },
    ],
  ])('quarantines %s', async (_label, overrides) => {
    const result = await applyWith([
      parentEval({
        id: `eval-invalid-${String(_label)}`,
        ...overrides,
      }),
    ])

    expectQuarantinedFinding(
      result,
      'orphan_parent_provider_attribution_invalid',
      1,
    )
    expectNoRepairSideEffects()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
  })

  it('quarantines mixed Volumetrica and foreign matching lineages instead of selecting the Vol row', async () => {
    const result = await applyWith([
      parentEval({ id: 'eval-vol-clean' }),
      parentEval({
        id: 'eval-tradesea-mixed',
        provider: 'tradesea',
        volumetricaAccountId: 'tradesea:RED-MIXED',
        externalAccountId: 'RED-MIXED',
        externalUserId: 'PFMTrader',
        createdAt: '2026-07-21T00:00:00.000Z',
      }),
    ])

    expectQuarantinedFinding(
      result,
      'orphan_parent_lineage_ambiguous',
      2,
    )
    expectNoRepairSideEffects()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
  })

  it('does not let an admin apply override auto-pick between multiple clean Volumetrica parents', async () => {
    const result = await applyWith([
      parentEval({ id: 'eval-vol-older' }),
      parentEval({
        id: 'eval-vol-newer',
        volumetricaAccountId: 'vol-eval-2',
        createdAt: '2026-07-22T00:00:00.000Z',
      }),
    ])

    expectQuarantinedFinding(
      result,
      'orphan_parent_lineage_ambiguous',
      2,
    )
    expectNoRepairSideEffects()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
  })

  it.each([
    [
      'explicit',
      parentEval(),
    ],
    [
      'legacy',
      parentEval({
        id: 'eval-vol-legacy',
        provider: null,
        volumetricaAccountId: 'legacy-vol-eval-id',
      }),
    ],
  ])('repairs one clean %s Volumetrica lineage through the atomic seam', async (
    _label,
    evalAccount,
  ) => {
    const created = fundedAccount({
      fundedEvalAccountId: evalAccount.id,
    })
    mocks.repairVolumetricaOrphanAccountAtomic.mockResolvedValue({
      kind: 'applied',
      account: created,
    })

    const result = await applyWith([evalAccount])

    expect(result).not.toHaveProperty('error')
    expect(mocks.repairVolumetricaOrphanAccountAtomic).toHaveBeenCalledTimes(1)
    const atomicInput =
      mocks.repairVolumetricaOrphanAccountAtomic.mock.calls[0][0]
    expect(atomicInput).toEqual({
      userId: USER_ID,
      parentEvalId: evalAccount.id,
      orphanVolumetricaAccountId: ORPHAN_VOL_ID,
      accountSize: 50_000,
      expectedParentStatus: evalAccount.status,
      expectedParentProvider: evalAccount.provider,
      expectedParentVolumetricaAccountId: evalAccount.volumetricaAccountId,
      expectedParentExternalAccountId: evalAccount.externalAccountId,
      expectedParentExternalUserId: evalAccount.externalUserId,
    })

    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
    expect(mocks.sendFundedAccountActivatedEmail).toHaveBeenCalledTimes(1)
    expect(mocks.sendFundedAccountActivatedEmail).toHaveBeenCalledWith(
      user.email,
      user.name,
      created.id,
      50_000,
      2_000,
      expect.objectContaining({
        provider: 'volumetrica',
      }),
    )
  })

  it('refuses a parent that drifts from Volumetrica to TradeSea between scan and apply', async () => {
    const clean = parentEval()
    const drifted = parentEval({
      provider: 'tradesea',
      volumetricaAccountId: 'tradesea:RED-DRIFT',
      externalAccountId: 'RED-DRIFT',
      externalUserId: 'PFMTrader',
    })
    useLocalAccountSequence([clean], [drifted])

    const result = await reconcileUserOrphans(USER_ID, {
      dryRun: false,
      autoApplyOnly: false,
    })

    expect(result).not.toHaveProperty('error')
    const reconcile = result as Exclude<typeof result, { error: string }>
    expect(reconcile.applied).toHaveLength(0)
    expect(reconcile.errors).toEqual([
      expect.objectContaining({
        volumetricaAccountId: ORPHAN_VOL_ID,
        error: expect.stringContaining('orphan_parent_identity_changed'),
      }),
    ])
    expectNoRepairSideEffects()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
  })

  it('treats an atomic identity conflict as apply-time drift and sends no email', async () => {
    mocks.repairVolumetricaOrphanAccountAtomic.mockResolvedValue({
      kind: 'conflict',
      reason:
        'orphan_parent_identity_changed: atomic parent claim returned no row',
    })

    const result = await applyWith([parentEval()])

    expect(result).not.toHaveProperty('error')
    const reconcile = result as Exclude<typeof result, { error: string }>
    expect(reconcile.applied).toHaveLength(0)
    expect(reconcile.errors).toEqual([
      expect.objectContaining({
        volumetricaAccountId: ORPHAN_VOL_ID,
        error: expect.stringContaining('orphan_parent_identity_changed'),
      }),
    ])
    expect(mocks.repairVolumetricaOrphanAccountAtomic).toHaveBeenCalledTimes(1)
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.sendFundedAccountActivatedEmail).not.toHaveBeenCalled()
  })

  it('fails closed when the strict local inventory read fails', async () => {
    const readError = new Error('database unavailable')
    mocks.getAccountsByUserId.mockRejectedValue(readError)
    mocks.getAccountsByUserIdStrict.mockRejectedValue(readError)

    const result = await scanUserForOrphans(USER_ID)

    expect(result).toEqual({
      error: expect.stringMatching(/database unavailable|inventory.*failed/i),
    })
    expect(mocks.getAccount).not.toHaveBeenCalled()
    expectNoRepairSideEffects()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
  })

  it('never stale-disables a Vol orphan whose only lineage-shaped parent is foreign', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-31T12:00:00.000Z'))

    const result = await applyWith([
      parentEval({
        provider: 'tradesea',
        volumetricaAccountId: 'tradesea:RED-STALE',
        externalAccountId: 'RED-STALE',
        externalUserId: 'PFMTrader',
      }),
    ])

    expectQuarantinedFinding(
      result,
      'orphan_parent_provider_not_supported',
      1,
    )
    expect(mocks.disableAccount).not.toHaveBeenCalled()
    expectNoRepairSideEffects()
  })

  it('preserves one unused Vol parent when a separate foreign lineage is cleanly spent', async () => {
    const cleanVol = parentEval({ id: 'eval-vol-unused' })
    const linkedTradesea = parentEval({
      id: 'eval-ts-linked',
      provider: 'tradesea',
      volumetricaAccountId: 'tradesea:RED-LINKED-EVAL',
      externalAccountId: 'RED-LINKED-EVAL',
      externalUserId: 'PFMLinked',
    })
    const tradeseaChild = fundedAccount({
      id: 'funded-ts-linked',
      fundedEvalAccountId: linkedTradesea.id,
      provider: 'tradesea',
      volumetricaAccountId: 'tradesea:RED-LINKED-FUNDED',
      externalAccountId: 'RED-LINKED-FUNDED',
      externalUserId: 'PFMLinked',
    })
    useLocalAccounts([cleanVol, linkedTradesea, tradeseaChild])
    mocks.listAccountsByFundedEvalAccountIdStrict.mockImplementation(
      async (evalAccountId: string) =>
        evalAccountId === linkedTradesea.id ? [tradeseaChild] : [],
    )
    mocks.repairVolumetricaOrphanAccountAtomic.mockResolvedValue({
      kind: 'applied',
      account: fundedAccount({
        fundedEvalAccountId: cleanVol.id,
      }),
    })

    const result = await reconcileUserOrphans(USER_ID, {
      dryRun: false,
      autoApplyOnly: false,
    })

    expect(result).not.toHaveProperty('error')
    expect(mocks.repairVolumetricaOrphanAccountAtomic)
      .toHaveBeenCalledWith(expect.objectContaining({
        parentEvalId: cleanVol.id,
      }))
    expect(mocks.sendFundedAccountActivatedEmail).toHaveBeenCalledTimes(1)
  })

  it('quarantines an unproven spent lineage instead of ignoring its corrupt child', async () => {
    const cleanVol = parentEval({ id: 'eval-vol-unused' })
    const linkedTradesea = parentEval({
      id: 'eval-ts-corrupt-child',
      provider: 'tradesea',
      volumetricaAccountId: 'tradesea:RED-CORRUPT-EVAL',
      externalAccountId: 'RED-CORRUPT-EVAL',
      externalUserId: 'PFMLinked',
    })
    const wrongProviderChild = fundedAccount({
      id: 'funded-wrong-provider',
      fundedEvalAccountId: linkedTradesea.id,
      provider: 'volumetrica',
      volumetricaAccountId: 'vol-wrong-provider-child',
    })
    useLocalAccounts([cleanVol, linkedTradesea, wrongProviderChild])
    mocks.listAccountsByFundedEvalAccountIdStrict.mockImplementation(
      async (evalAccountId: string) =>
        evalAccountId === linkedTradesea.id ? [wrongProviderChild] : [],
    )

    const result = await reconcileUserOrphans(USER_ID, {
      dryRun: false,
      autoApplyOnly: false,
    })

    expectQuarantinedFinding(
      result,
      'orphan_parent_lineage_ambiguous',
      1,
    )
    expectNoRepairSideEffects()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
  })

  it('fails closed when the strict user lookup fails', async () => {
    mocks.getUserByIdStrict.mockRejectedValue(
      new Error('user database unavailable'),
    )

    await expect(scanUserForOrphans(USER_ID)).resolves.toEqual({
      error: expect.stringContaining('user database unavailable'),
    })
    expect(mocks.listVolAccountsByUserId).not.toHaveBeenCalled()
    expectNoRepairSideEffects()
  })

  it('fails closed when global vendor ownership cannot be proven', async () => {
    mocks.listAccountsByVolumetricaIdsStrict.mockRejectedValue(
      new Error('ownership query unavailable'),
    )

    await expect(scanUserForOrphans(USER_ID)).resolves.toEqual({
      error: expect.stringContaining('ownership query unavailable'),
    })
    expect(mocks.getAccount).not.toHaveBeenCalled()
    expectNoRepairSideEffects()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
  })

  it('quarantines a wrong-owner local row occupying the vendor account ID', async () => {
    mocks.listAccountsByVolumetricaIdsStrict.mockResolvedValue([
      fundedAccount({
        id: 'funded-wrong-owner',
        userId: 'user-other',
      }),
    ])

    const result = await reconcileUserOrphans(USER_ID, {
      dryRun: false,
      autoApplyOnly: false,
    })

    expect(result).not.toHaveProperty('error')
    const reconcile = result as Exclude<typeof result, { error: string }>
    expect(reconcile.orphans[0]).toMatchObject({
      quarantined: true,
      reasonCode: 'orphan_vendor_identity_conflict',
    })
    expect(mocks.getAccount).not.toHaveBeenCalled()
    expectNoRepairSideEffects()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
  })

  it('fails closed when a global funded-lineage read fails', async () => {
    mocks.listAccountsByFundedEvalAccountIdStrict.mockRejectedValue(
      new Error('lineage query unavailable'),
    )

    await expect(scanUserForOrphans(USER_ID)).resolves.toEqual({
      error: expect.stringContaining('lineage query unavailable'),
    })
    expectNoRepairSideEffects()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
  })

  it('revalidates vendor status immediately before the atomic repair', async () => {
    mocks.getAccount
      .mockResolvedValueOnce({
        success: true,
        data: orphanVolDetail,
      })
      .mockResolvedValueOnce({
        success: true,
        data: {
          ...orphanVolDetail,
          status: 4,
        },
      })

    const result = await applyWith([parentEval()])

    expect(result).not.toHaveProperty('error')
    const reconcile = result as Exclude<typeof result, { error: string }>
    expect(reconcile.errors).toEqual([
      expect.objectContaining({
        error: expect.stringContaining('orphan_vendor_identity_changed'),
      }),
    ])
    expect(mocks.repairVolumetricaOrphanAccountAtomic).not.toHaveBeenCalled()
    expect(mocks.sendFundedAccountActivatedEmail).not.toHaveBeenCalled()
  })

  it('does not duplicate the funded email for an idempotent concurrent winner', async () => {
    mocks.repairVolumetricaOrphanAccountAtomic.mockResolvedValue({
      kind: 'already_applied',
      account: fundedAccount(),
    })

    const result = await applyWith([parentEval()])

    expect(result).not.toHaveProperty('error')
    const reconcile = result as Exclude<typeof result, { error: string }>
    expect(reconcile.applied).toHaveLength(1)
    expect(mocks.repairVolumetricaOrphanAccountAtomic).toHaveBeenCalledTimes(1)
    expect(mocks.sendFundedAccountActivatedEmail).not.toHaveBeenCalled()
  })

  it('quarantines pending vendor IDs that lack the unique-index arbiter', async () => {
    mocks.listVolAccountsByUserId.mockResolvedValue({
      success: true,
      data: [{
        ...orphanVolListRow,
        accountId: 'pending-repair-placeholder',
      }],
    })

    const result = await reconcileUserOrphans(USER_ID, {
      dryRun: false,
      autoApplyOnly: false,
    })

    expect(result).not.toHaveProperty('error')
    const reconcile = result as Exclude<typeof result, { error: string }>
    expect(reconcile.orphans[0]).toMatchObject({
      quarantined: true,
      reasonCode: 'orphan_vendor_identity_conflict',
    })
    expectNoRepairSideEffects()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
  })

  it('revalidates global ownership, lineage, vendor list, and vendor detail before stale-disable', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-31T12:00:00.000Z'))

    const spentEval = parentEval({ id: 'eval-vol-spent' })
    const existingFunded = fundedAccount({
      id: 'funded-vol-existing',
      volumetricaAccountId: 'vol-funded-existing',
      fundedEvalAccountId: spentEval.id,
    })
    useLocalAccounts([spentEval, existingFunded])
    mocks.listAccountsByFundedEvalAccountIdStrict.mockImplementation(
      async (evalAccountId: string) =>
        evalAccountId === spentEval.id ? [existingFunded] : [],
    )

    const result = await reconcileUserOrphans(USER_ID, {
      dryRun: false,
      autoApplyOnly: true,
    })

    expect(result).not.toHaveProperty('error')
    const reconcile = result as Exclude<typeof result, { error: string }>
    expect(reconcile.disabled).toEqual([
      expect.objectContaining({
        volumetricaAccountId: ORPHAN_VOL_ID,
      }),
    ])
    expect(mocks.disableAccount).toHaveBeenCalledTimes(1)
    expect(mocks.getAccountsByUserIdStrict).toHaveBeenCalledTimes(2)
    expect(mocks.listAccountsByVolumetricaIdsStrict).toHaveBeenCalledTimes(2)
    expect(mocks.listAccountsByFundedEvalAccountIdStrict).toHaveBeenCalledTimes(2)
    expect(mocks.listVolAccountsByUserId).toHaveBeenCalledTimes(2)
    expect(mocks.getAccount).toHaveBeenCalledTimes(2)

    const disableOrder = mocks.disableAccount.mock.invocationCallOrder[0]
    for (const read of [
      mocks.getAccountsByUserIdStrict,
      mocks.listAccountsByVolumetricaIdsStrict,
      mocks.listAccountsByFundedEvalAccountIdStrict,
      mocks.listVolAccountsByUserId,
      mocks.getAccount,
    ]) {
      expect(read.mock.invocationCallOrder.at(-1)).toBeLessThan(disableOrder)
    }
    expectNoRepairSideEffects()
  })

  it('does not stale-disable when a local row acquires the vendor ID after scan', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-31T12:00:00.000Z'))

    mocks.listAccountsByVolumetricaIdsStrict
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        fundedAccount({
          id: 'funded-concurrent-owner',
          volumetricaAccountId: ORPHAN_VOL_ID,
        }),
      ])
    useLocalAccounts([])

    const result = await reconcileUserOrphans(USER_ID, {
      dryRun: false,
      autoApplyOnly: true,
    })

    expect(result).not.toHaveProperty('error')
    expect(mocks.listAccountsByVolumetricaIdsStrict).toHaveBeenCalledTimes(2)
    expect(mocks.disableAccount).not.toHaveBeenCalled()
    expectNoRepairSideEffects()
  })

  it('does not stale-disable when a new eligible Volumetrica eval appears after scan', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-31T12:00:00.000Z'))

    const newlyEligible = parentEval({ id: 'eval-vol-newly-eligible' })
    useLocalAccountSequence([], [newlyEligible])

    const result = await reconcileUserOrphans(USER_ID, {
      dryRun: false,
      autoApplyOnly: true,
    })

    expect(result).not.toHaveProperty('error')
    expect(mocks.getAccountsByUserIdStrict).toHaveBeenCalledTimes(2)
    expect(mocks.listAccountsByFundedEvalAccountIdStrict)
      .toHaveBeenCalledWith(newlyEligible.id)
    expect(mocks.disableAccount).not.toHaveBeenCalled()
    expectNoRepairSideEffects()
  })

  it('does not stale-disable when the fresh vendor list no longer proves an enabled orphan', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-31T12:00:00.000Z'))

    useLocalAccounts([])
    mocks.listVolAccountsByUserId
      .mockResolvedValueOnce({
        success: true,
        data: [orphanVolListRow],
      })
      .mockResolvedValueOnce({
        success: true,
        data: [{
          ...orphanVolListRow,
          enabled: false,
        }],
      })

    const result = await reconcileUserOrphans(USER_ID, {
      dryRun: false,
      autoApplyOnly: true,
    })

    expect(result).not.toHaveProperty('error')
    expect(mocks.listVolAccountsByUserId).toHaveBeenCalledTimes(2)
    expect(mocks.getAccount).toHaveBeenCalledTimes(1)
    expect(mocks.disableAccount).not.toHaveBeenCalled()
    expectNoRepairSideEffects()
  })

  it('does not stale-disable when fresh vendor detail is no longer active', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-31T12:00:00.000Z'))

    useLocalAccounts([])
    mocks.getAccount
      .mockResolvedValueOnce({
        success: true,
        data: orphanVolDetail,
      })
      .mockResolvedValueOnce({
        success: true,
        data: {
          ...orphanVolDetail,
          status: 4,
        },
      })

    const result = await reconcileUserOrphans(USER_ID, {
      dryRun: false,
      autoApplyOnly: true,
    })

    expect(result).not.toHaveProperty('error')
    expect(mocks.listVolAccountsByUserId).toHaveBeenCalledTimes(2)
    expect(mocks.getAccount).toHaveBeenCalledTimes(2)
    expect(mocks.disableAccount).not.toHaveBeenCalled()
    expectNoRepairSideEffects()
  })

  it('fails closed when the strict global ownership re-read fails before stale-disable', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-31T12:00:00.000Z'))

    useLocalAccounts([])
    mocks.listAccountsByVolumetricaIdsStrict
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('fresh ownership unavailable'))

    const result = await reconcileUserOrphans(USER_ID, {
      dryRun: false,
      autoApplyOnly: true,
    })

    expect(result).not.toHaveProperty('error')
    const reconcile = result as Exclude<typeof result, { error: string }>
    expect(reconcile.errors).toEqual([
      expect.objectContaining({
        volumetricaAccountId: ORPHAN_VOL_ID,
        error: expect.stringContaining('fresh ownership unavailable'),
      }),
    ])
    expect(mocks.listAccountsByVolumetricaIdsStrict).toHaveBeenCalledTimes(2)
    expect(mocks.disableAccount).not.toHaveBeenCalled()
    expectNoRepairSideEffects()
  })

  it.each([
    '',
    ' vol-untrimmed ',
    'pending-repair-placeholder',
    'tradesea:RED-ORPHAN-1',
    'tradesea :RED-ORPHAN-2',
    'wealthcharts:WC-ORPHAN-1',
  ])('quarantines provider/placeholder orphan ID %s before repair or disable', async (
    orphanAccountId,
  ) => {
    const vendorRow = {
      ...orphanVolListRow,
      accountId: orphanAccountId,
    }
    mocks.listVolAccountsByUserId.mockResolvedValue({
      success: true,
      data: [vendorRow],
    })
    mocks.getAccount.mockResolvedValue({
      success: true,
      data: {
        ...orphanVolDetail,
        accountId: orphanAccountId,
      },
    })

    const result = await reconcileUserOrphans(USER_ID, {
      dryRun: false,
      autoApplyOnly: false,
    })

    expect(result).not.toHaveProperty('error')
    const reconcile = result as Exclude<typeof result, { error: string }>
    expect(reconcile.orphans).toEqual([
      expect.objectContaining({
        volumetricaAccountId: orphanAccountId,
        classification: 'unknown',
        candidateCount: 0,
        quarantined: true,
        reasonCode: 'orphan_vendor_identity_conflict',
      }),
    ])
    expect(reconcile.skipped).toHaveLength(1)
    expect(mocks.getAccount).not.toHaveBeenCalled()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
    expectNoRepairSideEffects()
  })
})
