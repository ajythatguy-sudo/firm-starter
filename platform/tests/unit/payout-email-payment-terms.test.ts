import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

function source(path: string): string {
  return readFileSync(resolve(process.cwd(), path), 'utf8')
}

describe('immutable payout amounts in customer email copy', () => {
  it('requires exact cents/share inputs in every payout lifecycle amount template', () => {
    const email = source('src/lib/email.ts')
    const payoutTemplates = email.slice(
      email.indexOf('export async function sendPayoutRequestedEmail'),
      email.indexOf('export async function sendPayoutRejectedEmail'),
    )

    expect(payoutTemplates).toContain(
      'paymentTerms: PayoutPaymentAmounts',
    )
    expect(payoutTemplates.match(
      /paymentTerms: PayoutPaymentAmounts/g,
    )).toHaveLength(4)
    expect(payoutTemplates).not.toContain('accountTraderSharePct(')
    expect(payoutTemplates).not.toContain('accountCreatedAt')
    expect(email).toContain(
      'terms.grossAmountCents * terms.traderShareBps',
    )
    expect(email).toContain(
      'terms.netAmountCents * 10_000',
    )
  })

  it('resolves terminal notice amounts from the exact durable command', () => {
    const db = source('src/lib/db.ts')
    const helper = db.slice(
      db.indexOf('export async function getPayoutDispatchPaymentAmounts'),
      db.indexOf('/** Release a claimed dispatch command'),
    )
    expect(helper).toContain("action = 'dispatch_payment'")
    expect(helper).toContain("status IN ('pending', 'applied')")
    expect(helper).toContain(
      'command.eval_generation = payout.ai_eval_generation',
    )
    expect(helper).toContain('JOIN payout_requests AS payout')
    expect(helper).not.toContain('getPayoutRequestById(')
    expect(helper).toContain('payoutCommandMatchesPaymentTerms(')
    expect(helper).toContain(
      'payoutJsonSha256(row.bound_ai_eval_evidence)',
    )

    for (const path of [
      'src/lib/payout-customer-notice-outbox.ts',
      'src/app/api/admin/payouts/mercury-callback/route.ts',
      'src/app/api/admin/payouts/wise-callback/route.ts',
      'src/app/api/cron/poll-mercury-sends/route.ts',
    ]) {
      expect(source(path), path).toContain(
        'getPayoutDispatchPaymentAmounts',
      )
    }
  })

  it('uses the request-frozen contract for the pre-approval receipt', () => {
    const submit = source('src/app/api/payouts/route.ts')
    const requestedEmail = submit.slice(
      submit.indexOf('sendPayoutRequestedEmail('),
      submit.indexOf('sendPayoutRequestedEmail(') + 300,
    )
    expect(requestedEmail).toContain('immutablePaymentTerms.terms')
    expect(requestedEmail).not.toContain('splitBasis')
  })
})
