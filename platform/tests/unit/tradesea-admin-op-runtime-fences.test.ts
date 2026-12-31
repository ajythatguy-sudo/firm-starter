import { describe, expect, it, vi } from 'vitest'

import {
  assertAdminOpCapabilityCompatibility,
  assertCaseControlShipCompatibility,
  assertResetPurchaseShipCompatibility,
  RithmicAdminOpCapabilityError,
} from '@/lib/rithmic/admin-ops'
import {
  equityRun,
  modifyAccountStatus,
  resetAutoLiquidateThresholdValue,
  resetPassword,
  setLiqOnly,
  setPeakAccountBalance,
  setUserExchangeEntitlements,
  setUserStatus,
} from '@/lib/rithmic/composer'
import { buildTradeseaResetPlan } from '@/lib/tradesea-reset-plan'

const ibId = 'PFM'
const accountId = 'red00042'
const userId = 'pfmuser42'

describe('TradeSea admin-operation runtime capability fences', () => {
  it('rejects an expansive op type under the customer self-service capability', () => {
    expect(() => assertAdminOpCapabilityCompatibility({
      releaseCapability: 'customer_self_service_write',
      opType: 'set_user_status',
      ops: [setUserStatus({ ibId, userId, status: 'Enabled' })],
    })).toThrow(RithmicAdminOpCapabilityError)
  })

  it('pins paid resets to one exact captured intent and wire recipe', () => {
    const plan = buildTradeseaResetPlan({
      ibId,
      externalAccountId: accountId,
      accountSize: 50_000,
      accountType: 'evaluation',
      billingStyle: 'standard',
      accountStyle: 'track',
      createdAt: '2026-07-20T00:00:00.000Z',
    })
    expect(() => assertAdminOpCapabilityCompatibility({
      releaseCapability: 'reset_purchase',
      opType: 'full_eval_reset',
      ops: plan.ops,
    })).toThrow(RithmicAdminOpCapabilityError)

    expect(() => assertAdminOpCapabilityCompatibility({
      releaseCapability: 'reset_purchase',
      opType: 'paid_reset',
      ops: plan.ops,
    })).not.toThrow()

    const intentId = 'tsr_0123456789abcdef'
    const account = {
      id: 'account-1',
      userId: 'user-1',
      externalAccountId: accountId,
    } as any
    const acknowledgementProjection = {
      kind: 'tradesea_paid_reset_v1',
      intentId,
      accountId: account.id,
      externalAccountId: account.externalAccountId,
      resetPlanSha256: plan.sha256,
      resetPlanCsvSha256: plan.csvSha256,
      authnetTransId: 'authnet-1',
    }
    const input = {
      releaseCapability: 'reset_purchase' as const,
      account,
      opType: 'paid_reset' as const,
      ops: plan.ops,
      payload: {
        resetPlan: {
          sha256: plan.sha256,
          csvSha256: plan.csvSha256,
        },
        acknowledgementProjection,
      },
      resetPurchaseReservation: {
        intentId,
        expectedPlanSha256: plan.sha256,
        expectedCsvSha256: plan.csvSha256,
      },
    }
    expect(() => assertResetPurchaseShipCompatibility({
      ...input,
      resetPurchaseReservation: undefined,
    })).toThrow(/exact paid-reset intent reservation/i)
    expect(() => assertResetPurchaseShipCompatibility({
      ...input,
      beforeDispatch: vi.fn(),
    })).toThrow(/owns the pre-dispatch reservation callback/i)
    expect(() => assertResetPurchaseShipCompatibility(input)).not.toThrow()
    expect(() => assertResetPurchaseShipCompatibility({
      ...input,
      ops: [
        ...plan.ops.slice(0, -1),
        equityRun({
          operation: 'set',
          ibId,
          accountId,
          amount: 49_999,
        }),
      ],
    })).toThrow(/vendor bytes/i)
  })

  it('allows only monotonic directions under risk containment', () => {
    for (const input of [
      {
        opType: 'modify_account_status' as const,
        ops: [modifyAccountStatus(ibId, accountId, 'Active')],
      },
      {
        opType: 'set_user_status' as const,
        ops: [setUserStatus({ ibId, userId, status: 'Enabled' })],
      },
      {
        opType: 'set_liq_only' as const,
        ops: [setLiqOnly(ibId, accountId, false)],
      },
      {
        opType: 'set_user_exchange_entitlements' as const,
        ops: [setUserExchangeEntitlements({
          userId,
          exchange: 'CME',
          status: 'Disabled',
          marketDepth: 'Enabled',
        })],
      },
    ]) {
      expect(() => assertAdminOpCapabilityCompatibility({
        releaseCapability: 'risk_containment_write',
        ...input,
      })).toThrow(RithmicAdminOpCapabilityError)
    }

    expect(() => assertAdminOpCapabilityCompatibility({
      releaseCapability: 'risk_containment_write',
      opType: 'modify_account_status',
      ops: [modifyAccountStatus(ibId, accountId, 'Inactive')],
    })).not.toThrow()
    expect(() => assertAdminOpCapabilityCompatibility({
      releaseCapability: 'risk_containment_write',
      opType: 'set_user_status',
      ops: [setUserStatus({ ibId, userId, status: 'Disabled' })],
    })).not.toThrow()
    expect(() => assertAdminOpCapabilityCompatibility({
      releaseCapability: 'risk_containment_write',
      opType: 'set_liq_only',
      ops: [setLiqOnly(ibId, accountId, true)],
    })).toThrow(/owned exclusively/i)
  })

  it('rejects unrelated batch types under reset, reconciliation, and containment', () => {
    for (const input of [
      {
        releaseCapability: 'reset_purchase' as const,
        opType: 'reset_password' as const,
        ops: [resetPassword({ ibId, userId, password: 'NewPassword42!' })],
      },
      {
        releaseCapability: 'vendor_reconciliation' as const,
        opType: 'equity_run' as const,
        ops: [equityRun({
          operation: 'set' as const,
          ibId,
          accountId,
          amount: 50_000,
        })],
      },
      {
        releaseCapability: 'risk_containment_write' as const,
        opType: 'equity_run' as const,
        ops: [equityRun({
          operation: 'set' as const,
          ibId,
          accountId,
          amount: 50_000,
        })],
      },
    ]) {
      expect(() => assertAdminOpCapabilityCompatibility(input))
        .toThrow(RithmicAdminOpCapabilityError)
    }
  })

  it('accepts the exact customer password-reset and reconciliation shapes', () => {
    expect(() => assertAdminOpCapabilityCompatibility({
      releaseCapability: 'customer_self_service_write',
      opType: 'reset_password',
      ops: [resetPassword({ ibId, userId, password: 'NewPassword42!' })],
    })).not.toThrow()

    expect(() => assertAdminOpCapabilityCompatibility({
      releaseCapability: 'vendor_reconciliation',
      opType: 'reset_cycle_anchor',
      ops: [
        setPeakAccountBalance(ibId, accountId, 50_000),
        equityRun({
          operation: 'set',
          ibId,
          accountId,
          amount: 50_000,
        }),
      ],
    })).not.toThrow()
  })

  it('keeps case control narrow to one FCM liquidate-only row', () => {
    expect(() => assertAdminOpCapabilityCompatibility({
      releaseCapability: 'case_control_write',
      opType: 'set_liq_only',
      ops: [setLiqOnly(ibId, accountId, true)],
    })).not.toThrow()
    expect(() => assertAdminOpCapabilityCompatibility({
      releaseCapability: 'case_control_write',
      opType: 'set_liq_only',
      ops: [setLiqOnly(ibId, accountId, false)],
    })).not.toThrow()
    expect(() => assertAdminOpCapabilityCompatibility({
      releaseCapability: 'case_control_write',
      opType: 'modify_account_status',
      ops: [modifyAccountStatus(ibId, accountId, 'Inactive')],
    })).toThrow(RithmicAdminOpCapabilityError)
    expect(() => assertAdminOpCapabilityCompatibility({
      releaseCapability: 'admin_expansive_write',
      opType: 'set_liq_only',
      ops: [setLiqOnly(ibId, accountId, true)],
    })).toThrow(/owned exclusively/i)
  })

  it('requires the ledger reservation and exact direction before case dispatch', () => {
    const previousIbId = process.env.RITHMIC_IB_ID
    process.env.RITHMIC_IB_ID = ibId
    const base = {
      releaseCapability: 'case_control_write' as const,
      account: {
        id: 'account-1',
        userId: 'user-1',
        externalAccountId: accountId,
      } as any,
      opType: 'set_liq_only' as const,
      ops: [setLiqOnly(ibId, accountId, false)],
    }
    try {
      expect(() => assertCaseControlShipCompatibility(base))
        .toThrow(/exact case-ledger reservation/i)
      expect(() => assertCaseControlShipCompatibility({
        ...base,
        caseControlReservation: {
          operationId: 'cvho-1',
          workerId: 'worker-1',
          claimToken: 'claim-1',
          expectedHoldVersion: 3,
          controlObservationId: '17',
          direction: 'release_hold',
        },
      })).not.toThrow()
      expect(() => assertCaseControlShipCompatibility({
        ...base,
        caseControlReservation: {
          operationId: 'cvho-1',
          workerId: 'worker-1',
          claimToken: 'claim-1',
          expectedHoldVersion: 3,
          controlObservationId: '17',
          direction: 'release_hold',
        },
        beforeDispatch: vi.fn(),
      })).toThrow(/owns the pre-dispatch reservation callback/i)
      expect(() => assertCaseControlShipCompatibility({
        ...base,
        caseControlReservation: {
          operationId: 'cvho-1',
          workerId: 'worker-1',
          claimToken: 'claim-1',
          expectedHoldVersion: 3,
          controlObservationId: '17',
          direction: 'apply_hold',
        },
      })).toThrow(/direction/i)
    } finally {
      if (previousIbId == null) delete process.env.RITHMIC_IB_ID
      else process.env.RITHMIC_IB_ID = previousIbId
    }
  })
})
