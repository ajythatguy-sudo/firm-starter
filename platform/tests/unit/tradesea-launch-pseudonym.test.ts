import { describe, expect, it } from 'vitest'
import { pseudonymizeTradeseaLaunchSessionId } from '../../src/lib/tradesea-launch-pseudonym'

describe('TradeSea launch session pseudonyms', () => {
  it('stores a deterministic one-way fixed-width token, never the client value', () => {
    const raw = '12345678-1234-4234-9234-123456789012'
    const first = pseudonymizeTradeseaLaunchSessionId(raw, 'test-secret')
    const second = pseudonymizeTradeseaLaunchSessionId(raw, 'test-secret')

    expect(first).toBe(second)
    expect(first).toMatch(/^[a-f0-9]{64}$/)
    expect(first).not.toContain(raw)
  })

  it('uses the secret as part of the pseudonym boundary', () => {
    expect(
      pseudonymizeTradeseaLaunchSessionId(
        '12345678-1234-4234-9234-123456789012',
        'secret-a',
      ),
    ).not.toBe(
      pseudonymizeTradeseaLaunchSessionId(
        '12345678-1234-4234-9234-123456789012',
        'secret-b',
      ),
    )
  })

  it('fails closed when no hash secret is configured', () => {
    expect(() =>
      pseudonymizeTradeseaLaunchSessionId(
        '12345678-1234-4234-9234-123456789012',
        '',
      ),
    ).toThrow('hash secret is not configured')
  })
})
