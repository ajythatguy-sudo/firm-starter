import { describe, it, expect } from 'vitest'
import { redactPii, redactPiiDeep } from '@/lib/pii-redactor'

describe('redactPii', () => {
  describe('emails', () => {
    it('redacts a plain email', () => {
      expect(redactPii('contact me at Ops@example.com please')).toBe(
        'contact me at [REDACTED_EMAIL] please',
      )
    })

    it('redacts emails with + and . in the local part', () => {
      expect(redactPii('user.name+tag@example.co.uk')).toBe('[REDACTED_EMAIL]')
    })
  })

  describe('payment IDs', () => {
    it('redacts Stripe-shaped IDs', () => {
      expect(redactPii('order ch_3ABC123def456ghi789')).toBe('order [REDACTED_PAYMENT_ID]')
      expect(redactPii('payment pi_1NaBcDeF98765432')).toBe('payment [REDACTED_PAYMENT_ID]')
    })

    it('redacts our internal order IDs', () => {
      expect(redactPii('failed for ord_abc123def456')).toBe('failed for [REDACTED_PAYMENT_ID]')
    })
  })

  describe('JWTs', () => {
    it('redacts a 3-part JWT', () => {
      const jwt = [Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url'), Buffer.from(JSON.stringify({sub:'test-user-only'})).toString('base64url'), 'signature_part_here'].join('.')
      expect(redactPii(`token ${jwt} expired`)).toBe('token [REDACTED_JWT] expired')
    })
  })

  describe('Bearer tokens', () => {
    it('redacts the token portion of an Authorization header', () => {
      expect(redactPii('Authorization: Bearer abc123def456ghi')).toBe(
        'Authorization: Bearer [REDACTED_TOKEN]',
      )
    })

    it('preserves casing of the prefix', () => {
      expect(redactPii('authorization: bearer xyz789xyz789')).toBe(
        'authorization: bearer [REDACTED_TOKEN]',
      )
    })
  })

  describe('IP addresses', () => {
    it('redacts IPv4', () => {
      expect(redactPii('client 192.168.1.45 hit /api/x')).toBe('client [REDACTED_IP] hit /api/x')
    })

    it('redacts loopback', () => {
      expect(redactPii('127.0.0.1')).toBe('[REDACTED_IP]')
    })
  })

  describe('card numbers', () => {
    it('redacts a Luhn-valid card number', () => {

      expect(redactPii('card 4111 1111 1111 1111 declined')).toBe('card [REDACTED_CARD] declined')
    })

    it('does NOT redact a 16-digit non-Luhn (e.g. timestamp)', () => {

      expect(redactPii('seq 1234567812345678 done')).toBe('seq 1234567812345678 done')
    })
  })

  describe('phone numbers', () => {
    it('redacts a US-formatted phone', () => {
      expect(redactPii('call (415) 555-1234 today')).toBe('call [REDACTED_PHONE] today')
    })

    it('redacts a phone with dots', () => {
      expect(redactPii('+1 415.555.1234')).toBe('[REDACTED_PHONE]')
    })
  })

  describe('hex tokens', () => {
    it('redacts a 32+ char hex string', () => {
      expect(redactPii('sig=' + 'a'.repeat(64))).toBe('sig=[REDACTED_TOKEN]')
    })

    it('does not redact a short hex (color codes etc.)', () => {
      expect(redactPii('color #ff5500')).toBe('color #ff5500')
    })
  })

  describe('whitelist', () => {
    it('keeps Vercel deployment IDs', () => {
      expect(redactPii('dpl_abc123def456ghi789jkl012mno345pqr678')).toContain('dpl_')
    })
  })

  describe('preserves non-sensitive content', () => {
    it('keeps stack file paths', () => {
      const stack = 'at processFn (src/lib/db.ts:3621:14)'
      expect(redactPii(stack)).toBe(stack)
    })

    it('keeps numeric Volumetrica account IDs', () => {

      expect(redactPii('volAccountId=1234567')).toContain('1234567')
    })
  })

  describe('idempotence', () => {
    it('redacting twice is the same as redacting once', () => {
      const s = 'email user@example.com and ip 1.2.3.4'
      expect(redactPii(redactPii(s))).toBe(redactPii(s))
    })
  })
})

describe('redactPiiDeep', () => {
  it('redacts nested string properties', () => {
    const input = {
      user: { email: 'a@b.com', name: 'Ops' },
      order: 'ord_abc123def456',
      ips: ['1.2.3.4', '5.6.7.8'],
      count: 5,
    }
    const out = redactPiiDeep(input)
    expect(out.user.email).toBe('[REDACTED_EMAIL]')
    expect(out.user.name).toBe('Ops')
    expect(out.order).toBe('[REDACTED_PAYMENT_ID]')
    expect(out.ips).toEqual(['[REDACTED_IP]', '[REDACTED_IP]'])
    expect(out.count).toBe(5)
  })

  it('handles null + primitives', () => {
    expect(redactPiiDeep(null)).toBe(null)
    expect(redactPiiDeep(42)).toBe(42)
    expect(redactPiiDeep(true)).toBe(true)
  })
})
