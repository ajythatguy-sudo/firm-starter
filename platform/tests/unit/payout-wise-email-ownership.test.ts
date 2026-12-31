import { describe, expect, it } from 'vitest'
import {
  checkWisePayoutEmailOwnership,
  normalizePayoutEmail,
} from '@/lib/payout-wise-email-ownership'

describe('Wise payout email ownership', () => {
  it('normalizes with trim and lower-case only', () => {
    expect(normalizePayoutEmail('  Trader@Example.COM ')).toBe('trader@example.com')
    expect(normalizePayoutEmail('   ')).toBeNull()
    expect(normalizePayoutEmail(null)).toBeNull()
  })

  it('accepts an exact case-insensitive owner match from JSON or an object', () => {
    for (const paymentDetails of [
      { email: ' Trader@Example.com ' },
      JSON.stringify({ email: 'trader@example.com' }),
    ]) {
      expect(checkWisePayoutEmailOwnership({
        paymentMethod: ' WISE ',
        paymentDetails,
        ownerEmail: 'TRADER@example.com',
        ownerEmailVerified: true,
      })).toMatchObject({ applicable: true, ok: true })
    }
  })

  it('checks historical wrapped Wise details with the same exact rule', () => {
    expect(checkWisePayoutEmailOwnership({
      paymentMethod: 'wise',
      paymentDetails: {
        value: JSON.stringify({ email: ' Trader@Example.com ' }),
      },
      ownerEmail: 'trader@example.com',
      ownerEmailVerified: true,
    })).toMatchObject({ applicable: true, ok: true })
  })

  it('does not canonicalize provider aliases', () => {
    expect(checkWisePayoutEmailOwnership({
      paymentMethod: 'wise',
      paymentDetails: { email: 'trader+wise@gmail.com' },
      ownerEmail: 'trader@gmail.com',
      ownerEmailVerified: true,
    })).toMatchObject({
      applicable: true,
      ok: false,
      reason: 'wise_email_mismatch',
    })
    expect(checkWisePayoutEmailOwnership({
      paymentMethod: 'wise',
      paymentDetails: { email: 'trade.r@gmail.com' },
      ownerEmail: 'trader@gmail.com',
      ownerEmailVerified: true,
    })).toMatchObject({
      applicable: true,
      ok: false,
      reason: 'wise_email_mismatch',
    })
  })

  it('fails closed when either Wise email cannot be verified', () => {
    expect(checkWisePayoutEmailOwnership({
      paymentMethod: 'wise',
      paymentDetails: '{bad-json',
      ownerEmail: 'trader@example.com',
      ownerEmailVerified: true,
    })).toMatchObject({ ok: false, reason: 'wise_destination_email_unavailable' })
    expect(checkWisePayoutEmailOwnership({
      paymentMethod: 'wise',
      paymentDetails: { email: 'trader@example.com' },
      ownerEmail: null,
      ownerEmailVerified: true,
    })).toMatchObject({ ok: false, reason: 'wise_owner_email_unavailable' })
  })

  it('rejects an exact destination match until mailbox ownership is verified', () => {
    for (const ownerEmailVerified of [false, null, undefined]) {
      expect(checkWisePayoutEmailOwnership({
        paymentMethod: 'wise',
        paymentDetails: { email: 'trader@example.com' },
        ownerEmail: 'trader@example.com',
        ownerEmailVerified,
      })).toMatchObject({
        applicable: true,
        ok: false,
        reason: 'wise_owner_email_unverified',
      })
    }
  })

  it('does not apply the Wise rule to another rail', () => {
    expect(checkWisePayoutEmailOwnership({
      paymentMethod: 'ach',
      paymentDetails: null,
      ownerEmail: null,
      ownerEmailVerified: false,
    })).toEqual({ applicable: false, ok: true })
  })
})
