import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({
  sql: { query: mocks.query },
}))

import {
  cleanupOldTradeseaLaunchEvents,
  recordTradeseaLaunchEvent,
} from '../../src/lib/tradesea-launch-funnel-store'

beforeEach(() => {
  process.env.TRADESEA_LAUNCH_HASH_SECRET = 'store-test-secret'
  mocks.query.mockReset().mockResolvedValue({ rows: [], rowCount: 0 })
})

describe('TradeSea launch-event persistence', () => {
  it('stores fixed columns only and never accepts a generic metadata document', async () => {
    await recordTradeseaLaunchEvent({
      eventType: 'coming_soon_click',
      surface: 'accounts_catalog',
      sessionId: '12345678-1234-4234-9234-123456789012',
      metadata: { placement: 'info_link', accountSize: '25k' },
    })

    const insert = mocks.query.mock.calls.find(([statement]) =>
      String(statement).includes('INSERT INTO tradesea_launch_events'),
    )
    expect(insert).toBeDefined()
    expect(insert?.[1]).toEqual([
      expect.stringMatching(/^[a-f0-9]{64}$/),
      'coming_soon_click',
      'accounts_catalog',
      'info_link',
      '25k',
    ])
    expect(insert?.[1]?.[0]).not.toBe(
      '12345678-1234-4234-9234-123456789012',
    )
    expect(String(insert?.[0]).toLowerCase()).not.toMatch(
      /\b(email|ip_address|referrer|user_agent|metadata)\b/,
    )
    expect(mocks.query).toHaveBeenCalledTimes(1)
    expect(String(mocks.query.mock.calls[0]?.[0])).not.toMatch(
      /\b(create|alter|drop)\b/i,
    )
  })

  it('propagates an insert failure without attempting hot-path DDL', async () => {
    mocks.query.mockRejectedValueOnce(new Error('insert unavailable'))
    await expect(recordTradeseaLaunchEvent({
      eventType: 'impression',
      surface: 'home_platforms',
      sessionId: '12345678-1234-4234-9234-123456789012',
    })).rejects.toThrow('insert unavailable')
    expect(mocks.query).toHaveBeenCalledTimes(1)
    expect(String(mocks.query.mock.calls[0]?.[0])).toContain(
      'INSERT INTO tradesea_launch_events',
    )
  })

  it('deletes expired anonymous events through the cleanup path', async () => {
    mocks.query.mockResolvedValue({ rows: [], rowCount: 2 })

    await expect(cleanupOldTradeseaLaunchEvents(180)).resolves.toBe(2)
    expect(mocks.query).toHaveBeenCalledWith(
      expect.stringContaining("INTERVAL '1 day' * $1"),
      [180, 10_000],
    )
  })
})
