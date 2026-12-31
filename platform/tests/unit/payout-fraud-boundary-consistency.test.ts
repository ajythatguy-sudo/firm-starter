import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (path: string) =>
  readFileSync(resolve(process.cwd(), path), 'utf8')

describe('typed payout fraud disposition at every boundary', () => {
  const paths = [
    'src/app/api/payouts/route.ts',
    'src/lib/payout-ai-pipeline.ts',
    'src/app/api/admin/payouts/route.ts',
    'src/app/api/admin/payouts/[payoutId]/mercury-propose/route.ts',
    'src/app/api/admin/payouts/[payoutId]/wise-propose/route.ts',
  ]

  it.each(paths)('%s classifies heterogeneous account signals before blocking', path => {
    const source = read(path)
    const lookup = source.indexOf('userHasChargebackOrFraudFlag(')
    const classifier = source.indexOf('classifyPayoutFraud(', lookup)

    expect(lookup).toBeGreaterThan(-1)
    expect(classifier).toBeGreaterThan(lookup)
  })

  it('keeps refunds and awareness out of the confirmed-fraud set', () => {
    const classifier = read('src/lib/payout-fraud-disposition.ts')
    const confirmedStart = classifier.indexOf('const ACCOUNT_CONFIRMED')
    const confirmedEnd = classifier.indexOf('const CONFIRMED_INTEGRITY')
    const confirmed = classifier.slice(confirmedStart, confirmedEnd)

    expect(confirmed).toContain("'purchase_blocked'")
    expect(confirmed).toContain("'chargeback_order'")
    expect(confirmed).not.toContain("'refunded_order'")
    expect(confirmed).not.toContain("'awareness_flag'")
  })
})
