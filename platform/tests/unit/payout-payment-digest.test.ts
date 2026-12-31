import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import {
  PAYOUT_PAYMENT_DIGEST_RECIPIENTS,
  pacificDateAndHour,
  parsePayoutPaymentDigestDestination,
  payoutPaymentDigestTotals,
  type PayoutPaymentDigestEntry,
} from '../../src/lib/payout-payment-digest'

const source = (path: string) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

describe('manual payout payment digest', () => {
  it('targets the requested operations inbox and resolves 5 PM across Pacific DST', () => {
    expect(PAYOUT_PAYMENT_DIGEST_RECIPIENTS).toEqual([
      'Reviewer@example.com',
      'Ops@example.com',
    ])
    expect(pacificDateAndHour(new Date('2026-08-22T00:00:00.000Z'))).toEqual({
      date: '2026-08-21',
      hour: 17,
    })
    expect(pacificDateAndHour(new Date('2026-12-02T01:00:00.000Z'))).toEqual({
      date: '2026-12-01',
      hour: 17,
    })
  })

  it('preserves the exact ACH fields needed for a manual payment', () => {
    const result = parsePayoutPaymentDigestDestination({
      paymentMethod: 'ach',
      paymentDetails: JSON.stringify({
        type: 'ach',
        accountHolderName: 'Ada Trader',
        routingNumber: '123456789',
        accountNumber: '000112223333',
        accountType: 'personalChecking',
        address: {
          address1: '1 Main Street',
          address2: 'Unit 2',
          city: 'Austin',
          state: 'TX',
          postalCode: '78701',
          country: 'US',
        },
      }),
    })
    expect(result).toEqual({
      ok: true,
      destination: {
        type: 'ach',
        accountHolderName: 'Ada Trader',
        routingNumber: '123456789',
        accountNumber: '000112223333',
        accountType: 'personalChecking',
        address: {
          address1: '1 Main Street',
          address2: 'Unit 2',
          city: 'Austin',
          state: 'TX',
          postalCode: '78701',
          country: 'US',
        },
      },
    })
  })

  it('preserves confirmed Wise coordinates and refuses incomplete destinations', () => {
    expect(parsePayoutPaymentDigestDestination({
      paymentMethod: 'wise',
      paymentDetails: {
        type: 'wise',
        accountHolderName: 'Wise Trader',
        email: 'WISE@Example.com',
        country: 'GB',
        currency: 'gbp',
        reference: 'Payout 123',
        emailConfirmed: true,
      },
    })).toEqual({
      ok: true,
      destination: {
        type: 'wise',
        accountHolderName: 'Wise Trader',
        email: 'wise@example.com',
        country: 'GB',
        currency: 'GBP',
        reference: 'Payout 123',
      },
    })
    expect(parsePayoutPaymentDigestDestination({
      paymentMethod: 'wise',
      paymentDetails: {
        type: 'wise',
        accountHolderName: 'Wise Trader',
        email: 'wise@example.com',
        country: 'GB',
        currency: 'GBP',
        emailConfirmed: false,
      },
    })).toEqual({ ok: false, reason: 'Wise destination is incomplete or unconfirmed' })
  })

  it('totals the exact integer-cent command amounts', () => {
    const base = {
      payoutId: 'payout-1',
      accountId: 'account-1',
      provider: 'volumetrica',
      traderName: 'Trader',
      traderEmail: 'trader@example.com',
      requestedAt: '2026-08-21T00:00:00.000Z',
      traderShareBps: 9000,
      destination: {
        type: 'wise' as const,
        accountHolderName: 'Trader',
        email: 'trader@example.com',
        country: 'US',
        currency: 'USD',
      },
    }
    const entries: PayoutPaymentDigestEntry[] = [
      { ...base, grossAmountCents: 150_000, netAmountCents: 135_000 },
      { ...base, payoutId: 'payout-2', grossAmountCents: 50_050, netAmountCents: 45_045 },
    ]
    expect(payoutPaymentDigestTotals(entries)).toEqual({
      grossAmountCents: 200_050,
      netAmountCents: 180_045,
    })
  })

  it('keeps the evaluator paused (2026-09-05 owner directive) and every payment execution rail off', () => {
    const policy = source('config/bot/bot-policy.yaml')
    expect(policy).toMatch(/^payout_auto_eval_enabled: false$/m)
    expect(policy).toMatch(/^mercury_send_enabled: false$/m)
    expect(policy).toMatch(/^wise_send_enabled: false$/m)
    expect(policy).toMatch(/^manual_propose_enabled: false$/m)

    const route = source('src/app/api/cron/payout-payment-digest/route.ts')
    expect(route).toContain('validatePendingPayoutDispatchCommand')
    expect(route).toContain('ADMIN_CARD_CHARGE_SQL')
    expect(route).toContain('previousDayRevenue')
    expect(route).toContain("new URL(request.url).searchParams.get('dryRun') === '1'")
    expect(route).not.toContain("from '@/lib/mercury")
    expect(route).not.toContain("from '@/lib/wise")
  })
})
