import { describe, expect, it, vi } from 'vitest'

import {
  runAdminAccountCancelFlow,
  type AdminAccountCancelAttempt,
} from '@/lib/admin-account-cancel-flow'

describe('legacy admin account cancel confirmation flow', () => {
  it('handles trade guard then ambiguous vendor confirmation in three bounded submissions', async () => {
    const responses: AdminAccountCancelAttempt[] = [
      {
        ok: false,
        data: {
          code: 'admin_account_trade_guard_requires_force',
          requiresForce: true,
          tradeCount: 7,
          vendorAlreadyHandled: false,
        },
      },
      {
        ok: false,
        data: {
          code: 'admin_account_vendor_disable_requires_force',
          requiresForce: true,
          vendorAlreadyHandled: true,
        },
      },
      {
        ok: true,
        data: {
          success: true,
          operationId: 'aado-existing-cancel',
        },
      },
    ]
    const submit = vi.fn(async () => responses.shift()!)
    const confirmTradeGuard = vi.fn(() => true)
    const confirmVendorAmbiguity = vi.fn(() => true)

    const result = await runAdminAccountCancelFlow({
      submit,
      confirmTradeGuard,
      confirmVendorAmbiguity,
    })

    expect(result).toMatchObject({
      kind: 'response',
      submissions: 3,
      response: {
        ok: true,
        data: { operationId: 'aado-existing-cancel' },
      },
    })
    expect(submit.mock.calls.map(([force]) => force))
      .toEqual([false, true, true])
    expect(confirmTradeGuard).toHaveBeenCalledTimes(1)
    expect(confirmVendorAmbiguity).toHaveBeenCalledTimes(1)
  })

  it('stops a repeated force gate without an unbounded resubmission', async () => {
    const response: AdminAccountCancelAttempt = {
      ok: false,
      data: {
        code: 'admin_account_trade_guard_requires_force',
        requiresForce: true,
      },
    }
    const submit = vi.fn(async () => response)

    const result = await runAdminAccountCancelFlow({
      submit,
      confirmTradeGuard: () => true,
      confirmVendorAmbiguity: () => true,
    })

    expect(result).toMatchObject({
      kind: 'blocked',
      reason: 'repeated_force_gate',
      submissions: 2,
    })
    expect(submit.mock.calls.map(([force]) => force))
      .toEqual([false, true])
  })

  it('rejects an unknown force gate without resubmitting', async () => {
    const submit = vi.fn(async () => ({
      ok: false,
      data: {
        code: 'unexpected_destructive_confirmation',
        requiresForce: true,
      },
    }))

    const result = await runAdminAccountCancelFlow({
      submit,
      confirmTradeGuard: () => true,
      confirmVendorAmbiguity: () => true,
    })

    expect(result).toMatchObject({
      kind: 'blocked',
      reason: 'unknown_force_gate',
      submissions: 1,
    })
    expect(submit).toHaveBeenCalledTimes(1)
  })
})
