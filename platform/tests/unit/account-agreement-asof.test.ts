import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.query } }))

import { getLatestAccountAgreement } from '@/lib/db'

describe('getLatestAccountAgreement historical strict mode', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('selects the latest agreement accepted no later than the payout instant', async () => {
    mocks.query.mockResolvedValue({ rows: [] })

    await expect(getLatestAccountAgreement('acct-1', {
      acceptedAtOrBefore: '2026-07-01T12:34:56.000Z',
      throwOnError: true,
    })).resolves.toBeNull()

    const [query, params] = mocks.query.mock.calls[0]
    expect(query).toContain('accepted_at <= $2::timestamptz')
    expect(query).toContain('ORDER BY accepted_at DESC')
    expect(params).toEqual(['acct-1', '2026-07-01T12:34:56.000Z'])
  })

  it('propagates database failures when a money-path caller requests strict mode', async () => {
    mocks.query.mockRejectedValue(new Error('agreement database unavailable'))

    await expect(getLatestAccountAgreement('acct-1', {
      acceptedAtOrBefore: '2026-07-01T12:34:56.000Z',
      throwOnError: true,
    })).rejects.toThrow('agreement database unavailable')
  })

  it('retains the legacy fail-soft default for non-money-path callers', async () => {
    mocks.query.mockRejectedValue(new Error('agreement database unavailable'))

    await expect(getLatestAccountAgreement('acct-1')).resolves.toBeNull()
  })
})
