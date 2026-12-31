import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ query: vi.fn() }))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.query } }))

import { getAffiliateWisePayoutsToPoll } from '@/lib/db'

describe('affiliate Wise polling lifecycle', () => {
  beforeEach(() => {
    mocks.query.mockReset()
    mocks.query.mockResolvedValue({ rows: [] })
  })

  it('polls every inconclusive provider state, including old bounce and failed rows', async () => {
    await getAffiliateWisePayoutsToPoll(17)

    const [statement, params] = mocks.query.mock.calls[0]
    const query = String(statement)
    expect(query).toContain("wise_send_status IN ('bounced_back', 'failed')")
    expect(query).toContain("COALESCE(wise_send_status, '') NOT IN")
    expect(query).toContain("('outgoing_payment_sent', 'cancelled', 'funds_refunded'")
    expect(query).not.toMatch(/NOT IN\s*\([^)]*bounced_back/s)
    expect(query).not.toMatch(/NOT IN\s*\([^)]*failed/s)
    expect(params).toEqual([17])
  })
})
