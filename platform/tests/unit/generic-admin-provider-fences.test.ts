import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  adminAccountProviderFencePayload,
  resolveStoredAccountProvider,
} from '@/lib/account-provider-attribution'
import {
  assertVolumetricaRepairOrderProvider,
  UnsupportedGenericOrderProviderError,
} from '@/lib/order-provider-routing'

const root = path.join(__dirname, '../..')
const read = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8')

describe('generic admin provider fences', () => {
  it('preserves only the unambiguous legacy Volumetrica fallback', () => {
    expect(resolveStoredAccountProvider({
      provider: undefined,
      volumetricaAccountId: 'vol-123',
      externalAccountId: null,
      externalUserId: null,
    })).toEqual({
      kind: 'resolved',
      provider: 'volumetrica',
      source: 'legacy_default',
    })

    expect(resolveStoredAccountProvider({
      provider: null,
      volumetricaAccountId: 'tradesea:red00042',
      externalAccountId: 'red00042',
      externalUserId: 'pfm-user-42',
    })).toEqual({
      kind: 'resolved',
      provider: 'tradesea',
      source: 'sentinel',
    })

    expect(resolveStoredAccountProvider({
      provider: null,
      volumetricaAccountId: 'wealthcharts:wc-42',
      externalAccountId: 'wc-42',
      externalUserId: 'wc-user-42',
    })).toEqual({
      kind: 'resolved',
      provider: 'wealthcharts',
      source: 'sentinel',
    })
  })

  it.each([
    [{ provider: '' }, 'unknown_provider'],
    [{ provider: 'rithmic' }, 'unknown_provider'],
    [{ provider: 'invented-provider' }, 'unknown_provider'],
    [{
      provider: 'volumetrica',
      volumetricaAccountId: 'tradesea:red00042',
    }, 'conflicting_provider_signals'],
    [{
      provider: null,
      volumetricaAccountId: 'pending',
      externalAccountId: 'red00042',
    }, 'external_id_without_provider'],
    [{
      provider: null,
      volumetricaAccountId: 'pending',
      externalUserId: 'pfm-user-42',
    }, 'external_id_without_provider'],
    [{
      provider: 'volumetrica',
      volumetricaAccountId: 'vol-42',
      externalAccountId: 'red00042',
    }, 'external_id_on_volumetrica'],
    [{
      provider: 'volumetrica',
      volumetricaAccountId: 'vol-42',
      externalUserId: 'pfm-user-42',
    }, 'external_id_on_volumetrica'],
  ])('fails closed on corrupt attribution %#', (account, reason) => {
    expect(resolveStoredAccountProvider(account)).toEqual({
      kind: 'invalid',
      reason,
    })
  })

  it('allows the generic editor for Volumetrica/WC but rejects TradeSea', () => {
    const supported = ['volumetrica', 'wealthcharts'] as const

    for (const provider of supported) {
      expect(adminAccountProviderFencePayload(
        'Generic account update',
        { kind: 'resolved', provider, source: 'explicit' },
        supported,
      )).toBeNull()
    }

    expect(adminAccountProviderFencePayload(
      'Generic account update',
      { kind: 'resolved', provider: 'tradesea', source: 'explicit' },
      supported,
    )).toMatchObject({
      code: 'admin_account_provider_not_supported',
      provider: 'tradesea',
    })
  })

  it('keeps generic repair orders Volumetrica-only', () => {
    expect(assertVolumetricaRepairOrderProvider(
      undefined,
      'repair',
      'account:50k',
    )).toBe('volumetrica')

    for (const [provider, productId] of [
      ['wealthcharts', 'account:50k'],
      ['tradesea', 'tradesea:50k'],
      [undefined, 'tradesea:50k'],
      ['invented-provider', 'account:50k'],
    ] as const) {
      expect(() => assertVolumetricaRepairOrderProvider(
        provider,
        'repair',
        productId,
      )).toThrow(UnsupportedGenericOrderProviderError)
    }
  })

  it('resolves accounts before generic admin mutations or vendor calls', () => {
    const accounts = read('src/app/api/admin/accounts/route.ts')
    const enrichStart = accounts.indexOf('async function enrichAccountWithVolData')
    const enrichEnd = accounts.indexOf('export async function GET', enrichStart)
    const enrich = accounts.slice(enrichStart, enrichEnd)
    expect(enrich.indexOf('resolveStoredAccountProvider(acc)'))
      .toBeLessThan(enrich.indexOf('await cache.get'))
    expect(enrich.indexOf('resolveStoredAccountProvider(acc)'))
      .toBeLessThan(enrich.indexOf('volumetrica.getAccount('))

    const putStart = accounts.indexOf('export async function PUT')
    const put = accounts.slice(putStart)
    expect(put.indexOf('resolveStoredAccountProvider(existingAccount)'))
      .toBeLessThan(put.indexOf('await updateAccount(accountId'))

    const activate = read('src/app/api/admin/accounts/activate/route.ts')
    const activateGate = activate.indexOf('resolveStoredAccountProvider(evalAccount)')
    expect(activateGate).toBeGreaterThan(activate.indexOf('await getAccountById(accountId)'))
    expect(activateGate).toBeLessThan(activate.indexOf('await getUserById(evalAccount.userId)'))
    expect(activateGate).toBeLessThan(activate.indexOf('await volumetrica.disableAccount('))

    const retry = read('src/app/api/admin/accounts/retry-provisioning/route.ts')
    const retryGate = retry.indexOf('resolveStoredAccountProvider(account)')
    const retryPendingLinkGate = retry.indexOf(
      "account.volumetricaAccountId !== 'pending'",
    )
    expect(retryGate).toBeGreaterThan(retry.indexOf('await getAccountById(accountId)'))
    expect(retryPendingLinkGate).toBeGreaterThan(retryGate)
    expect(retryPendingLinkGate).toBeLessThan(
      retry.indexOf('await acquireUserProvisioningLock('),
    )
    expect(retryGate).toBeLessThan(retry.indexOf('await acquireUserProvisioningLock('))
    expect(retryGate).toBeLessThan(retry.indexOf('await volumetrica.createUser('))
    expect(retry).toContain('provisioning_retry_source_not_pending')
    const retryLockedReread = retry.indexOf(
      'const currentAccount = await getAccountById(accountId)',
    )
    expect(retryLockedReread).toBeGreaterThan(
      retry.indexOf('await acquireUserProvisioningLock('),
    )
    expect(retryLockedReread).toBeLessThan(
      retry.indexOf('const user = await getUserById(account.userId)'),
    )
    expect(retry).toContain('provisioning_retry_source_changed')

    const backfill = read('src/app/api/admin/backfill-passes/route.ts')
    const loop = backfill.indexOf('for (const evalAccount of evals)')
    const backfillGate = backfill.indexOf('resolveStoredAccountProvider(evalAccount)', loop)
    expect(backfillGate).toBeGreaterThan(loop)
    expect(backfillGate).toBeLessThan(backfill.indexOf('await getAccountsByUserId(', loop))
    expect(backfillGate).toBeLessThan(backfill.indexOf('volumetrica.getAccount(', loop))
    expect(backfillGate).toBeLessThan(backfill.indexOf('await updateAccount(evalAccount.id', loop))
  })

  it('resolves orders before either generic repair helper runs', () => {
    for (const [route, repairCall] of [
      [
        'src/app/api/admin/orders/repair-partial/route.ts',
        'await repairPartialPlanPurchase(order as InstasettleOrder)',
      ],
      [
        'src/app/api/admin/orders/repair-multi-cart/route.ts',
        'await repairPartialMultiCartPurchase(order)',
      ],
    ] as const) {
      const source = read(route)
      const lookup = source.indexOf('await getInstasettleOrderById(')
      const gate = source.indexOf('assertVolumetricaRepairOrderProvider(', lookup)
      const repair = source.indexOf(repairCall)

      expect(gate).toBeGreaterThan(lookup)
      expect(gate).toBeLessThan(repair)
      expect(source.slice(gate, repair)).toContain('UnsupportedGenericOrderProviderError')
    }
  })
})
