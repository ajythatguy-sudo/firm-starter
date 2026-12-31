import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

const root = path.join(__dirname, '../..')
const read = (relative: string) =>
  fs.readFileSync(path.join(root, relative), 'utf8')

function activationSection(
  source: string,
  startMarker: string,
  endMarker: string,
): string {
  const start = source.indexOf(startMarker)
  const end = source.indexOf(endMarker, start)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  return source.slice(start, end)
}

describe('TradeSea legacy paid-activation producer fences', () => {
  it.each([
    {
      route: 'src/app/api/webhooks/stripe/route.ts',
      start: "if (checkoutType === 'activation_fee')",
      end: '// ── L2 market data subscription ──',
      lookup: 'resolveStoredAccountProvider(evalAccount)',
      mutations: [
        'await updateActivationInvoice(',
        'await createPayment({',
        'await enqueueProvisioningTask({',
      ],
    },
    {
      route: 'src/app/api/webhooks/whop/route.ts',
      start: "if (checkoutType === 'activation_fee')",
      end: '// ---- Regular new subscription/purchase ----',
      lookup: 'resolveStoredAccountProvider(activationEvalAccount)',
      mutations: [
        'await updateUser(',
        'await updateActivationInvoice(',
        'await createPayment({',
        'await enqueueProvisioningTask({',
      ],
    },
  ])(
    'quarantines $route before invoice, payment, or task mutation',
    ({ route, start, end, lookup, mutations }) => {
      const section = activationSection(read(route), start, end)
      const fence = section.indexOf(lookup)
      const quarantine = section.indexOf(
        "code: 'tradesea_activation_legacy_rail_unsupported'",
        fence,
      )

      expect(fence).toBeGreaterThanOrEqual(0)
      expect(quarantine).toBeGreaterThan(fence)
      expect(section.slice(fence, quarantine)).toContain(
        "providerResolution.provider === 'tradesea'",
      )
      expect(section.slice(quarantine)).toContain(
        'manualReconciliationRequired: true',
      )
      for (const mutation of mutations) {
        expect(quarantine).toBeLessThan(section.indexOf(mutation))
      }
    },
  )

  it('refuses admin crypto recovery before claiming or verifying a transaction', () => {
    const source = read('src/app/api/admin/crypto-verify/route.ts')
    const orderLookup = source.indexOf('await getInstasettleOrderById(orderId)')
    const accountLookup = source.indexOf(
      'await getAccountById(evalAccountId)',
      orderLookup,
    )
    const providerFence = source.indexOf(
      'resolveStoredAccountProvider(evalAccount)',
      accountLookup,
    )
    const refusal = source.indexOf(
      "code: 'tradesea_activation_legacy_rail_unsupported'",
      providerFence,
    )

    expect(accountLookup).toBeGreaterThan(orderLookup)
    expect(providerFence).toBeGreaterThan(accountLookup)
    expect(refusal).toBeGreaterThan(providerFence)
    for (const mutation of [
      'await submitCryptoTxHash(orderId, hash)',
      'await verifyTransaction({',
      'await completeActivationFee(order, hash, result.actualAmount)',
    ]) {
      expect(refusal).toBeLessThan(source.indexOf(mutation))
    }
  })

  it('allows repair only through the exact contract and strict enqueue', () => {
    const source = read(
      'src/app/api/admin/accounts/repair-stuck-paid/route.ts',
    )
    const providerFence = source.indexOf(
      'resolveStoredAccountProvider(evalAccount)',
    )
    const contractLoad = source.indexOf(
      'await loadTradeseaActivationContract({',
      providerFence,
    )
    const strictEnqueue = source.indexOf(
      'await enqueueTradeseaActivationTaskStrict({',
      contractLoad,
    )
    const genericReset = source.indexOf(
      '`UPDATE provisioning_queue',
      strictEnqueue,
    )
    const genericEnqueue = source.indexOf(
      'await enqueueProvisioningTask({',
      strictEnqueue,
    )

    expect(contractLoad).toBeGreaterThan(providerFence)
    expect(source.slice(contractLoad, strictEnqueue)).toContain(
      'requirePaymentEvidence: true',
    )
    expect(source.slice(contractLoad, strictEnqueue)).toContain(
      "phase: 'dispatch'",
    )
    expect(strictEnqueue).toBeGreaterThan(contractLoad)
    expect(source.slice(strictEnqueue, genericReset)).toContain(
      'activationInvoiceId:',
    )
    expect(source.slice(strictEnqueue, genericReset)).toContain(
      'activationOrderId:',
    )
    expect(source.slice(strictEnqueue, genericReset)).toContain(
      'activationPaymentId:',
    )
    expect(strictEnqueue).toBeLessThan(genericReset)
    expect(strictEnqueue).toBeLessThan(genericEnqueue)
  })
})
