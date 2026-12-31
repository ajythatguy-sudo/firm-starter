import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ sqlQuery: vi.fn(), sqlTag: vi.fn() }))
vi.mock('@vercel/postgres', () => {
  const tag: any = (...a: any[]) => mocks.sqlTag(...a)
  tag.query = mocks.sqlQuery
  return { sql: tag }
})

import { recordLifecycleEventForCycle } from '@/lib/db'

const ANCHOR = '2026-08-20T18:05:49.655Z'

beforeEach(() => {
  mocks.sqlQuery.mockReset()
  mocks.sqlTag.mockReset()

  mocks.sqlTag.mockResolvedValue({ rows: [], rowCount: 0 })
})

function lastQuery() {
  const calls = mocks.sqlQuery.mock.calls.filter(([text]) =>
    String(text).includes('INSERT INTO lifecycle_event_log'),
  )
  expect(calls.length).toBe(1)
  return { text: String(calls[0][0]), params: calls[0][1] as unknown[] }
}

describe('recordLifecycleEventForCycle', () => {
  it('re-arms an existing row only when it predates the cycle anchor, in ONE statement', async () => {
    mocks.sqlQuery.mockResolvedValue({ rows: [{ id: 42 }], rowCount: 1 })

    const out = await recordLifecycleEventForCycle({
      accountId: 'acc_1',
      eventType: 'eval_expired',
      provider: 'wealthcharts',
      cycleStartedAt: ANCHOR,
      payload: { handler: 'wc-eval-expiry', lifespanDays: 25 },
    })

    expect(out).toEqual({ fired: true })
    const { text, params } = lastQuery()
    expect(text).toContain('ON CONFLICT (account_id, event_type) DO UPDATE')
    expect(text).toContain('SET fired_at = NOW()')
    expect(text).toContain('lifecycle_event_log.fired_at < $5::timestamptz')
    expect(text).toContain('$5::timestamptz IS NOT NULL')
    expect(text).toContain('RETURNING id')
    expect(params).toEqual([
      'acc_1',
      'eval_expired',
      'wealthcharts',
      JSON.stringify({ handler: 'wc-eval-expiry', lifespanDays: 25 }),
      ANCHOR,
    ])
  })

  it('reports fired=false when neither insert nor re-arm returned a row (same cycle)', async () => {
    mocks.sqlQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    await expect(
      recordLifecycleEventForCycle({
        accountId: 'acc_1',
        eventType: 'eval_expired',
        provider: 'tradesea',
        cycleStartedAt: ANCHOR,
      }),
    ).resolves.toEqual({ fired: false })
    const { params } = lastQuery()
    expect(params[3]).toBeNull()
    expect(params[4]).toBe(ANCHOR)
  })

  it('degrades to once-per-lifetime when no anchor is known (null binds $5)', async () => {
    mocks.sqlQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    await recordLifecycleEventForCycle({
      accountId: 'acc_1',
      eventType: 'eval_expired',
      provider: 'wealthcharts',
      cycleStartedAt: null,
    })
    const { params } = lastQuery()
    expect(params[4]).toBeNull()
  })
})
