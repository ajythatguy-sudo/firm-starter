import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'

import {
  TradeseaReleaseDeniedError,
} from '@/lib/tradesea-release-policy'
import {
  canonicalGenericOrderProvider,
  UnsupportedGenericOrderProviderError,
} from '@/lib/order-provider-routing'

const root = path.join(__dirname, '../..')
const read = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8')

describe('TradeSea customer-money ceiling', () => {
  it('keeps the generic completion rail on an explicit provider allow-list', () => {
    expect(canonicalGenericOrderProvider(undefined)).toBe('volumetrica')
    expect(canonicalGenericOrderProvider(' VOLUMETRICA ')).toBe('volumetrica')
    expect(canonicalGenericOrderProvider(' WealthCharts ')).toBe('wealthcharts')

    for (const provider of [null, '', 'tradesea', 'rithmic', 'invented-provider']) {
      expect(canonicalGenericOrderProvider(provider)).toBeNull()
    }
  })

  it.each([
    'tradesea',
    ' TradeSea ',
    'trade-sea',
    'trade sea',
    'RITHMIC',
  ])('blocks generic-checkout TradeSea alias %j before checkout work', async (provider) => {
    const { POST } = await import('@/app/api/checkout/route')
    const response = await POST(new NextRequest(
      'https://example.com/api/checkout',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          accountProvider: provider,
          guestEmail: 'buyer@example.com',
          guestName: 'Buyer Example',
          paymentMethod: 'card',
        }),
      },
    ))

    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      code: 'tradesea_customer_purchase_disabled',
    })
  })

  it.each([
    { provider: 'tradesea' },
    { platform: 'Rithmic' },
    { provider: 'whop', platform: 'TradeSea.ai' },
  ])('blocks TradeSea hidden in ambiguous legacy fields before checkout work: %j', async (legacyFields) => {
    const { POST } = await import('@/app/api/checkout/route')
    const response = await POST(new NextRequest(
      'https://example.com/api/checkout',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...legacyFields,
          guestEmail: 'buyer@example.com',
          guestName: 'Buyer Example',
          paymentMethod: 'card',
        }),
      },
    ))

    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      code: 'tradesea_customer_purchase_disabled',
    })
  })

  it('rejects an explicit unknown provider instead of defaulting to Volumetrica', async () => {
    const { POST } = await import('@/app/api/checkout/route')
    const response = await POST(new NextRequest(
      'https://example.com/api/checkout',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          accountProvider: 'invented-provider',
          guestEmail: 'buyer@example.com',
          guestName: 'Buyer Example',
          paymentMethod: 'card',
        }),
      },
    ))

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      code: 'account_provider_invalid',
    })
  })

  it('blocks the dedicated checkout even when every legacy flag is on', async () => {
    const env = process.env as Record<string, string | undefined>
    const previous = {
      ceiling: env.TRADESEA_RELEASE_CEILING,
      customer: env.TRADESEA_CUSTOMER_PURCHASE_ENABLED,
      publicPurchase: env.NEXT_PUBLIC_TRADESEA_PURCHASE_ENABLED,
    }
    env.TRADESEA_RELEASE_CEILING = 'customer'
    env.TRADESEA_CUSTOMER_PURCHASE_ENABLED = 'true'
    env.NEXT_PUBLIC_TRADESEA_PURCHASE_ENABLED = 'true'

    try {
      const { POST } = await import('@/app/api/checkout/tradesea/route')
      const response = await POST(new NextRequest(
        'https://example.com/api/checkout/tradesea',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            sizeKey: '50k',
            dataDescriptor: 'COMMON.ACCEPT.INAPP.PAYMENT',
            dataValue: 'never-used',
          }),
        },
      ))

      expect(response.status).toBe(503)
      expect(await response.json()).toMatchObject({
        code: 'tradesea_customer_purchase_disabled',
      })
    } finally {
      for (const [key, value] of [
        ['TRADESEA_RELEASE_CEILING', previous.ceiling],
        ['TRADESEA_CUSTOMER_PURCHASE_ENABLED', previous.customer],
        ['NEXT_PUBLIC_TRADESEA_PURCHASE_ENABLED', previous.publicPurchase],
      ] as const) {
        if (value === undefined) delete env[key]
        else env[key] = value
      }
    }
  })

  it('blocks direct customer completion before database or grant work', async () => {
    const { completeTradeseaPurchase } = await import('@/lib/order-completion')

    await expect(completeTradeseaPurchase({
      id: 'forged-order',
      userId: 'user-1',
      email: 'buyer@example.com',
      nonce: 'nonce',
      amountUsd: 159,
      productId: 'tradesea:50k',
      accountSize: '50000',
      billingStyle: 'standard',
      accountStyle: 'track',
      provider: 'tradesea',
      platform: 0,
      addressIn: 'card_payment',
      status: 'pending',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })).rejects.toBeInstanceOf(TradeseaReleaseDeniedError)
  })

  it.each([
    undefined,
    'volumetrica',
    'tradesea',
  ])('rejects a TradeSea product at the generic completion primitive with historical provider %j', async (provider) => {
    const { completePlanPurchase } = await import('@/lib/order-completion')

    await expect(completePlanPurchase({
      id: 'wrong-rail-order',
      userId: 'user-1',
      email: 'buyer@example.com',
      nonce: 'nonce',
      amountUsd: 159,
      productId: 'tradesea:50k',
      accountSize: '50000',
      billingStyle: 'standard',
      accountStyle: 'track',
      ...(provider === undefined ? {} : { provider }),
      platform: 0,
      addressIn: 'card_payment',
      status: 'pending',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })).rejects.toBeInstanceOf(UnsupportedGenericOrderProviderError)
  })

  it('places every customer route gate before its charge or expansive write', () => {
    const dedicated = read('src/app/api/checkout/tradesea/route.ts')
    expect(dedicated.indexOf('canAcceptTradeseaCustomerPurchase()'))
      .toBeLessThan(dedicated.indexOf('await createInstasettleOrder({'))

    const generic = read('src/app/api/checkout/route.ts')
    expect(generic.indexOf('resolveCheckoutAccountProvider(body)'))
      .toBeLessThan(generic.indexOf('await ensureSchema()'))

    const activation = read('src/app/api/activate/route.ts')
    expect(activation.indexOf("getTradeseaReleaseDecision('activation_purchase')"))
      .toBeLessThan(activation.indexOf('await createInstasettleOrder({'))
    expect(activation.indexOf("getTradeseaReleaseDecision('activation_purchase')"))
      .toBeLessThan(activation.indexOf('await chargeWithNonce({'))

    const reset = read('src/app/api/accounts/[accountId]/reset/start/route.ts')
    expect(reset.indexOf("getTradeseaReleaseDecision('reset_purchase')"))
      .toBeLessThan(reset.indexOf('await claimChargeDup('))
    expect(reset.indexOf("getTradeseaReleaseDecision('reset_purchase')"))
      .toBeLessThan(reset.indexOf('await chargeWithNonce({'))

    const payouts = read('src/app/api/payouts/route.ts')
    const payoutProviderResolution = payouts.indexOf(
      'const accountProviderResolution = resolveStoredAccountProvider(account)',
    )
    const payoutReleaseGate = payouts.indexOf(
      "getTradeseaReleaseDecision('payout_request')",
    )
    expect(payoutProviderResolution).toBeGreaterThan(-1)
    expect(payoutProviderResolution).toBeLessThan(payoutReleaseGate)
    expect(payoutReleaseGate)
      .toBeLessThan(payouts.indexOf('await createPayoutRequest({'))

    for (const route of [
      'src/app/api/admin/payouts/[payoutId]/mercury-propose/route.ts',
      'src/app/api/admin/payouts/[payoutId]/wise-propose/route.ts',
    ]) {
      const source = read(route)
      const gate = source.indexOf("getTradeseaReleaseDecision('payout_dispatch')")
      const claim = source.indexOf('send_status = \'proposing_v2\'')
      expect(gate).toBeGreaterThanOrEqual(0)
      expect(claim).toBeGreaterThan(gate)
    }

    for (const route of [
      'src/app/api/admin/payouts/[payoutId]/mercury-retry/route.ts',
      'src/app/api/admin/payouts/[payoutId]/wise-retry/route.ts',
    ]) {
      const source = read(route)
      expect(source).toContain("code: 'manual_payout_retry_retired'")
      expect(source).not.toContain('SET ')
      expect(source).not.toContain('fetch(')
    }
  })

  it('keeps generic completion and repair primitives off TradeSea orders', () => {
    const completion = read('src/lib/order-completion.ts')
    for (const operation of [
      'completePlanPurchase',
      'completeMultiAccountPurchase',
      'repairPartialPlanPurchase',
      'repairPartialMultiCartPurchase',
    ]) {
      const start = completion.indexOf(`export async function ${operation}`)
      const nextExport = completion.indexOf('export async function ', start + 1)
      const section = completion.slice(start, nextExport === -1 ? undefined : nextExport)
      expect(section).toMatch(/assert(GenericOrderProvider|VolumetricaRepairOrderProvider)\(/)
      expect(section).toContain('order.productId')
      expect(section.indexOf('assert')).toBeLessThan(section.indexOf('await sql.query('))
    }
  })

  it('records captured webhook evidence, then gates before TradeSea completion', () => {
    const webhook = read('src/app/api/webhooks/authnet/route.ts')
    const branch = webhook.indexOf("if (order.productId.startsWith('tradesea:'))")
    const gate = webhook.indexOf("getTradeseaReleaseDecision('new_eval_purchase')", branch)
    const transIdWrite = webhook.indexOf('await setAuthnetTransId(orderId')
    const completion = webhook.indexOf('await completeTradeseaPurchase(order', branch)

    expect(branch).toBeGreaterThanOrEqual(0)
    expect(transIdWrite).toBeGreaterThanOrEqual(0)
    expect(branch).toBeGreaterThan(transIdWrite)
    expect(gate).toBeGreaterThan(branch)
    expect(completion).toBeGreaterThan(gate)
  })
})
