import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  resolveAccount: vi.fn(),
  shipAdminOp: vi.fn(),
  sqlQuery: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({
  sql: { query: mocks.sqlQuery },
}))

vi.mock('@/lib/admin-auth', () => ({
  requireAdmin: mocks.requireAdmin,
}))

vi.mock('@/lib/admin-tradesea', () => ({
  resolveTradeseaAccount: mocks.resolveAccount,
}))

vi.mock('@/lib/rithmic/admin-ops', () => ({
  shipAdminOp: mocks.shipAdminOp,
}))

vi.mock('@/lib/rithmic/composer', () => ({
  composeBatch: vi.fn(() => ({ csv: 'canonical-reset-csv', rowCount: 4 })),
  modifyAccountStatus: vi.fn(() => ({ op: 'modify_account', fields: [] })),
  setPeakAccountBalance: vi.fn(() => ({
    op: 'set_peak_account_balance',
    fields: [],
  })),
  resetAutoLiquidateThresholdValue: vi.fn(() => ({
    op: 'reset_auto_liquidate_threshold_value',
    fields: [],
  })),
  resetAutoLiquidateEodThresholdValue: vi.fn(() => ({
    op: 'reset_auto_liquidate_eod_threshold_value',
    fields: [],
  })),
  equityRun: vi.fn(() => ({ op: 'equity_run', fields: [] })),
}))

vi.mock('@/lib/db', () => ({
  getUserById: vi.fn(),
  markTradeseaCycleResetBatchCompleted: vi.fn(),
  markTradeseaCycleResetBatchFailed: vi.fn(),
  markTradeseaCycleResetBatchNeedsReview: vi.fn(),
  updateUser: vi.fn(),
}))

vi.mock('@/lib/rithmic-password-crypto', () => ({
  decryptRithmicPassword: vi.fn(),
}))

import { POST } from '@/app/api/admin/tradesea/accounts/[id]/full-reset/route'
import {
  ADMIN_FULL_RESET_PROJECTION_KIND,
  applyRithmicNonGrantAcknowledgement,
} from '@/lib/rithmic/acknowledgement'

const account = {
  id: 'account-ts-1',
  userId: 'user-1',
  provider: 'tradesea',
  externalAccountId: 'red00000147',
  accountSize: 50_000,
  accountType: 'evaluation',
  billingStyle: 'standard',
  accountStyle: 'track',
  status: 'failed',
  resetCount: 2,
  createdAt: '2026-07-20T05:00:00.000Z',
  updatedAt: '2026-07-30T05:00:00.000Z',
}

function acknowledgedBatch(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rab-full-reset-1',
    opType: 'full_eval_reset',
    accountId: account.id,
    userId: account.userId,
    status: 'completing',
    payloadJson: {
      externalAccountId: account.externalAccountId,
      acknowledgementProjection: {
        kind: ADMIN_FULL_RESET_PROJECTION_KIND,
        reference: 'projection-ref-1',
        accountId: account.id,
        externalAccountId: account.externalAccountId,
        expectedStatus: account.status,
        expectedResetCount: account.resetCount,
        expectedUpdatedAt: account.updatedAt,
      },
    },
    ...overrides,
  } as any
}

describe('Tradesea admin full-reset acknowledgement projection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAdmin.mockResolvedValue({
      user: { email: 'admin@example.com' },
    })
    mocks.resolveAccount.mockResolvedValue({
      ok: true,
      data: { account, ibId: 'PFM-IB' },
    })
    mocks.shipAdminOp.mockResolvedValue({
      ok: true,
      outcome: 'submitted',
      batchId: 'rab-full-reset-1',
      filename: 'reset.csv',
    })
  })

  it('submits a fenced projection without mutating the account locally', async () => {
    const response = await POST(
      new NextRequest(
        `https://example.test/api/admin/tradesea/accounts/${account.id}/full-reset`,
        { method: 'POST' },
      ),
      { params: { id: account.id } },
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      ok: true,
      outcome: 'submitted',
      batchId: 'rab-full-reset-1',
    })
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
    expect(mocks.shipAdminOp).toHaveBeenCalledTimes(1)

    const input = mocks.shipAdminOp.mock.calls[0][0]
    expect(input).toMatchObject({
      account,
      opType: 'full_eval_reset',
      payload: {
        startingBalance: 50_000,
        ddThreshold: 2_000,
        requestedBy: 'admin@example.com',
        acknowledgementProjection: {
          kind: ADMIN_FULL_RESET_PROJECTION_KIND,
          accountId: account.id,
          externalAccountId: account.externalAccountId,
          expectedStatus: 'failed',
          expectedResetCount: 2,
          expectedUpdatedAt: account.updatedAt,
        },
      },
    })
    expect(input.payload.acknowledgementProjection.reference)
      .toEqual(expect.any(String))
  })

  it('validates exact references but never reactivates from archive evidence', async () => {
    await expect(
      applyRithmicNonGrantAcknowledgement(acknowledgedBatch()),
    ).resolves.toBeUndefined()

    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })

  it('is idempotent because acknowledgement has no local account projection', async () => {
    const batch = acknowledgedBatch()
    await applyRithmicNonGrantAcknowledgement(batch)
    await expect(
      applyRithmicNonGrantAcknowledgement(batch),
    ).resolves.toBeUndefined()

    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })

  it('refuses mismatched or malformed acknowledgement references', async () => {
    await expect(
      applyRithmicNonGrantAcknowledgement(
        acknowledgedBatch({ accountId: 'different-account' }),
      ),
    ).rejects.toThrow('failed its projection references')
    expect(mocks.sqlQuery).not.toHaveBeenCalled()

    await expect(
      applyRithmicNonGrantAcknowledgement(acknowledgedBatch({
        payloadJson: {
          externalAccountId: account.externalAccountId,
          acknowledgementProjection: {
            kind: ADMIN_FULL_RESET_PROJECTION_KIND,
            reference: 'projection-ref-1',
            accountId: account.id,
            externalAccountId: account.externalAccountId,
            expectedStatus: account.status,
            expectedResetCount: account.resetCount,
            expectedUpdatedAt: 'not-a-date',
          },
        },
      })),
    ).rejects.toThrow('failed its projection references')
  })

  it('leaves non-admin full-reset producers projection-free', async () => {
    const batch = acknowledgedBatch({
      payloadJson: { externalAccountId: account.externalAccountId },
    })

    await expect(
      applyRithmicNonGrantAcknowledgement(batch),
    ).resolves.toBeUndefined()
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })
})
