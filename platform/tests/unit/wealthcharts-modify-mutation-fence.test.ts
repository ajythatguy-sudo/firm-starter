import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/feed-shutdown', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/feed-shutdown')>(),
  isFeedActivationBlocked: () => false,
}))

const mocks = vi.hoisted(() => {
  process.env.WEALTHCHARTS_API_KEY = 'test-key'
  process.env.WEALTHCHARTS_API_BASE = 'https://wealthcharts.test'
  return {
    withLease: vi.fn(),
    fetch: vi.fn(),
  }
})

vi.mock('@/lib/wealthcharts-account-mutation-lease', () => ({
  withWealthchartsAccountMutationLease: mocks.withLease,
  withWealthchartsUserSeatMutationLease: mocks.withLease,
}))

import {
  modifyWcAccount,
  modifyWcAccountWithLeaseHeld,
} from '@/lib/wealthcharts'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.withLease.mockImplementation(async (
    _vendorAccountId: string,
    work: () => Promise<unknown>,
  ) => work())
  mocks.fetch.mockResolvedValue(new Response(
    JSON.stringify({ message: 'updated' }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  ))
  vi.stubGlobal('fetch', mocks.fetch)
})

describe('WealthCharts modify mutation fence', () => {
  it('routes an ordinary status PUT through the shared account lease', async () => {
    await expect(modifyWcAccount('WC-100', { accountStatus: 'disabled' }))
      .resolves.toMatchObject({ success: true, status: 200 })

    expect(mocks.withLease).toHaveBeenCalledWith('WC-100', expect.any(Function))
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    const [, init] = mocks.fetch.mock.calls[0]
    expect(JSON.parse(String(init.body))).toEqual({
      vendorAccountId: 'WC-100',
      accountStatus: 'disabled',
    })
  })

  it('offers an explicit no-reacquire PUT only for a caller already holding the lease', async () => {
    await expect(modifyWcAccountWithLeaseHeld(
      'WC-100',
      { accountStatus: 'enabled' },
    )).resolves.toMatchObject({ success: true, status: 200 })

    expect(mocks.withLease).not.toHaveBeenCalled()
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
  })

  it('keeps every lock-held bypass on an explicit outer-lease critical section', () => {
    const sourceRoot = join(process.cwd(), 'src')
    const files: string[] = []
    const visit = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name)
        if (entry.isDirectory()) visit(path)
        else if (/\.(?:ts|tsx)$/.test(entry.name)) files.push(path)
      }
    }
    visit(sourceRoot)
    const consumers = files
      .filter((path) => readFileSync(path, 'utf8').includes('modifyWcAccountWithLeaseHeld'))
      .map((path) => path.slice(sourceRoot.length + 1))
      .sort()

    expect(consumers).toEqual([
      'app/api/accounts/[accountId]/reset/start/route.ts',
      'app/api/admin/accounts/volumetrica/route.ts',
      'app/api/admin/wealthcharts/account-op/route.ts',
      'app/api/support/accounts/reactivate/route.ts',
      'lib/auto-activate.ts',
      'lib/case-freeze.ts',
      'lib/support-wc-reactivation-reconcile.ts',
      'lib/wealthcharts-eval-retirement.ts',
      'lib/wealthcharts-paid-reset-reconcile.ts',
      'lib/wealthcharts-payout-risk-reset.ts',
      'lib/wealthcharts.ts',
      'lib/wealthcharts/grant.ts',
    ])

    const requiredFenceByConsumer: Record<string, string> = {
      'app/api/accounts/[accountId]/reset/start/route.ts': 'withWealthchartsAccountMutationLease(',
      'app/api/admin/accounts/volumetrica/route.ts': 'withWealthchartsAccountMutationLease(',
      'app/api/admin/wealthcharts/account-op/route.ts': 'withWealthchartsAccountMutationLease(',
      'app/api/cron/wc-eval-expiry/route.ts': 'withWealthchartsAccountMutationLease(',
      'app/api/cron/wc-lifecycle/route.ts': 'withWealthchartsAccountMutationLease(',
      'app/api/support/accounts/reactivate/route.ts': 'withSupportWealthchartsReactivationLease(',
      'lib/auto-activate.ts': 'withWealthchartsAccountsMutationLeasesAfterUserSeatLeaseHeld<HandoffTransition>',
      'lib/case-freeze.ts': 'withWealthchartsAccountMutationLease(',
      'lib/db.ts': 'withWealthchartsAccountsMutationLeasesAfterUserSeatLeaseHeld(',
      'lib/support-wc-reactivation-reconcile.ts': 'caller must hold the same exact',
      'lib/wealthcharts-eval-retirement.ts': 'withWealthchartsAccountMutationLease(',
      'lib/wealthcharts-paid-reset-reconcile.ts': 'Caller owns the exact WealthCharts account mutation lease',
      'lib/wealthcharts-payout-risk-reset.ts': 'withWealthchartsAccountMutationLease(',
      'lib/wealthcharts.ts': 'withWealthchartsAccountMutationLease(',
      'lib/wealthcharts/grant.ts': 'withWealthchartsAccountsMutationLeasesAfterUserSeatLeaseHeld(',
    }
    for (const relative of consumers) {
      expect(readFileSync(join(sourceRoot, relative), 'utf8')).toContain(
        requiredFenceByConsumer[relative],
      )
    }
  })
})
