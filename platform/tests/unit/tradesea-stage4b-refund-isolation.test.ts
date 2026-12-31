import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

const root = path.join(__dirname, '../..')
const read = (relative: string) =>
  fs.readFileSync(path.join(root, relative), 'utf8')

function filesUnder(relative: string): string[] {
  const absolute = path.join(root, relative)
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap(entry => {
    const nested = path.join(relative, entry.name)
    return entry.isDirectory() ? filesUnder(nested) : [nested]
  })
}

describe('TradeSea Stage 4B-B3B1 dormant refund isolation', () => {
  it('keeps production Coming Soon with every purchase permit absent', () => {
    expect(JSON.parse(read('config/tradesea-release-permits.json')))
      .toEqual({ posture: 'coming_soon', permits: [] })

    const env = read('.env.example')
    expect(env).toContain('NEXT_PUBLIC_TRADESEA_PURCHASE_ENABLED=false')
    expect(env).toContain('TRADESEA_CUSTOMER_PURCHASE_ENABLED=false')
    expect(env).toContain('TRADESEA_RELEASE_CEILING=coming_soon')
  })

  it('does not connect the customer reset route to charge, dispatch, or refund ownership', () => {
    const route = read(
      'src/app/api/accounts/[accountId]/reset/start/route.ts',
    )
    for (const forbidden of [
      'reserveTradeseaResetPurchase',
      'claimTradeseaResetCharge',
      'dispatchTradeseaResetPurchase',
      'claimTradeseaResetRefund',
      'beginTradeseaResetRefundRequest',
      'beginTradeseaResetRefundRequestPermit',
      'recordTradeseaResetVoidRefusal',
      'beginTradeseaResetVoidNoEffectProbe',
      'confirmTradeseaResetVoidNoEffect',
    ]) {
      expect(route).not.toContain(forbidden)
    }
    expect(route).toContain(
      'TradeSea reset release invariant violated; vendor dispatch suppressed',
    )
  })

  it('keeps the refund ledger free of processor and entitlement side effects', () => {
    const refund = read('src/lib/tradesea-reset-refund.ts')
    for (const forbidden of [
      "from '@/lib/authnet'",
      'chargeWithNonce',
      'createTransactionRequest',
      'executePaymentTransaction',
      'shipAdminOp',
      'dispatchTradeseaResetPurchase',
      'assertTradeseaReleaseCapability',
      'UPDATE accounts',
      'reset_count',
      "status = 'active'",
    ]) {
      expect(refund).not.toContain(forbidden)
    }
    expect(refund).toContain(
      'export async function beginTradeseaResetRefundRequest',
    )
  })

  it('has no scheduled route that invokes the dormant refund reducers', () => {
    const routeSources = filesUnder('src/app/api')
      .filter(file => file.endsWith('.ts'))
      .map(read)
      .join('\n')
    expect(routeSources).not.toContain(
      "from '@/lib/tradesea-reset-refund'",
    )
    expect(routeSources).not.toContain(
      "from '@/lib/authnet-void-no-effect-evidence'",
    )
    expect(routeSources).not.toContain(
      "from '@/lib/tradesea-reset-authnet-adapter'",
    )
    for (const dormantReducer of [
      'recordTradeseaResetVoidRefusal',
      'beginTradeseaResetVoidNoEffectProbe',
      'confirmTradeseaResetVoidNoEffect',
      'prepareTradeseaResetAuthnetReversal',
      'readTradeseaResetAuthnetSettledParentEvidence',
    ]) {
      expect(routeSources).not.toContain(dormantReducer)
    }

    const vercel = read('vercel.json')
    expect(vercel).not.toContain('tradesea-reset-refund')
    expect(vercel).not.toContain('tradesea-refund-recovery-v2')
    expect(vercel).not.toContain('tradesea-reset-void')
    expect(vercel).not.toContain('tradesea-void-no-effect')
    expect(vercel).not.toContain('tradesea-reset-authnet')
  })

  it('keeps the processor adapter permit-bound and separate from legacy money helpers', () => {
    const adapter = read(
      'src/lib/tradesea-reset-authnet-adapter.ts',
    )
    expect(adapter).toContain(
      'beginTradeseaResetRefundRequestPermit',
    )
    expect(adapter).toContain(
      'permit.requestSha256 !== requestSha256',
    )
    expect(adapter).toContain(
      "fail('database_permit_mismatch')",
    )
    expect(adapter).not.toContain("from '@/lib/authnet'")
    expect(adapter).not.toContain('refundTransaction(')
    expect(adapter).not.toContain('chargeWithNonce(')
    expect(adapter).not.toContain('recordTradeseaResetRefundSubmitted')
  })

  it('blocks both release binding and final unfreeze on unresolved reset money', () => {
    const holds = read('src/lib/case-vendor-hold-ledger.ts')
    expect(
      holds.match(/unresolvedTradeseaResetMoneySql\('owner'\)/g),
    ).toHaveLength(2)
    expect(
      holds.match(/unresolvedTradeseaResetMoneySql\('locked_user'\)/g),
    ).toHaveLength(2)
    for (const token of [
      "'capture_unknown'",
      "'fraud_held'",
      "'vendor_unknown'",
      "'refund_pending'",
      "'refunding'",
      "'refund_unknown'",
      "'refund_review'",
      "dispute_state IN ('open', 'lost', 'review')",
      'tradesea_reset_processor_candidates AS late_candidate',
      "prior_void.state = 'confirmed_no_effect'",
      "late_candidate.transaction_type = 'voidTransaction'",
      "late_candidate.transaction_status = 'voided'",
      'late_candidate.received_at >= prior_void.reconciled_at',
    ]) {
      expect(holds).toContain(token)
    }
  })
})
