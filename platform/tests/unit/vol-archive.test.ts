import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  sqlQuery: vi.fn(),
  trades: vi.fn(),
  execs: vi.fn(),
  snaps: vi.fn(),
}))
vi.mock('@vercel/postgres', () => {
  const tag: any = (...a: any[]) => mocks.sqlQuery(...a)
  tag.query = mocks.sqlQuery
  return { sql: tag }
})
vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ensureSchema: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/volumetrica', () => ({
  getHistoricalTrades: mocks.trades,
  getAccountExecutionsInWindow: mocks.execs,
  getAccountDailySnapshots: mocks.snaps,
}))

import { syncVolAccountArchive, pickVolArchiveCandidates } from '@/lib/vol-archive'

const cursorWrites = () => mocks.sqlQuery.mock.calls
  .map(c => String(c[0]))
  .filter(q => q.includes('vol_archive_cursors') && q.includes('INSERT'))

beforeEach(() => {
  mocks.sqlQuery.mockReset().mockResolvedValue({ rows: [] })
  mocks.trades.mockReset()
  mocks.execs.mockReset()
  mocks.snaps.mockReset()
})

describe('cursor honesty — synced_through only advances on a CLEAN pull', () => {
  it('a fully-clean sync stores rows and advances the cursor', async () => {
    mocks.trades.mockResolvedValue({ success: true, data: [{ tradeId: 't1', exitDate: 1789000000000 }] })
    mocks.execs.mockResolvedValue({ complete: true, fills: [{ orderId: 'o1', executeDtUtc: '2026-07-28T01:00:00Z' }] })
    mocks.snaps.mockResolvedValue({ success: true, data: [{ date: '2026-07-27' }] })
    const r = await syncVolAccountArchive('VOL-1')
    expect(r.ok).toBe(true)
    expect(r.trades).toBe(1)
    expect(r.executions).toBe(1)
    expect(r.snapshots).toBe(1)
    const cw = cursorWrites()
    expect(cw.some(q => q.includes('synced_through'))).toBe(true)
  })

  it('THE PROPERTY: incomplete executions store what arrived but do NOT advance the boundary', async () => {
    mocks.trades.mockResolvedValue({ success: true, data: [{ tradeId: 't1', exitDate: 1789000000000 }] })
    mocks.execs.mockResolvedValue({ complete: false, fills: [{ orderId: 'o1', executeDtUtc: '2026-07-28T01:00:00Z' }], reason: 'window_exceeds_chunk_cap' })
    mocks.snaps.mockResolvedValue({ success: true, data: [] })
    const r = await syncVolAccountArchive('VOL-1')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('executions_incomplete')

    expect(r.trades).toBe(1)
    expect(r.executions).toBe(1)

    expect(cursorWrites().some(q => q.includes('synced_through'))).toBe(false)
  })

  it('a failed trades fetch records the failure and counts toward parking', async () => {
    mocks.trades.mockResolvedValue({ success: false, data: [] })
    mocks.execs.mockResolvedValue({ complete: true, fills: [] })
    mocks.snaps.mockResolvedValue({ success: true, data: [] })
    const r = await syncVolAccountArchive('VOL-1')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('trades_fetch_failed')
    expect(cursorWrites().some(q => q.includes('consecutive_failures + 1'))).toBe(true)
  })

  it('a thrown sync never throws out — it records and returns the error', async () => {
    mocks.sqlQuery.mockRejectedValueOnce(new Error('pg down'))
    const r = await syncVolAccountArchive('VOL-1')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('pg down')
  })
})

describe('archive writes are idempotent upserts', () => {
  it('every row write is ON CONFLICT DO UPDATE keyed on the provider id', async () => {
    mocks.trades.mockResolvedValue({ success: true, data: [{ tradeId: 't1', exitDate: 1789000000000 }] })
    mocks.execs.mockResolvedValue({ complete: true, fills: [{ orderId: 'o1', executeDtUtc: '2026-07-28T01:00:00Z' }] })
    mocks.snaps.mockResolvedValue({ success: true, data: [{ date: '2026-07-27' }] })
    await syncVolAccountArchive('VOL-1')
    const writes = mocks.sqlQuery.mock.calls.map(c => String(c[0]))
      .filter(q => q.includes('INSERT INTO vol_') && !q.includes('cursors'))
    expect(writes.length).toBe(3)
    for (const w of writes) expect(w).toContain('ON CONFLICT')
  })

  it('rows without a provider id are skipped, never stored under a blank key', async () => {
    mocks.trades.mockResolvedValue({ success: true, data: [{ tradeId: '', exitDate: 1 }, { exitDate: 2 }] })
    mocks.execs.mockResolvedValue({ complete: true, fills: [{ orderId: '  ' }] })
    mocks.snaps.mockResolvedValue({ success: true, data: [{}] })
    const r = await syncVolAccountArchive('VOL-1')
    expect(r.trades).toBe(0)
    expect(r.executions).toBe(0)
    expect(r.snapshots).toBe(0)
  })
})

describe('candidate rotation', () => {
  it('excludes provider-managed ids, dead accounts, and parked cursors; oldest first', async () => {
    mocks.sqlQuery.mockResolvedValue({ rows: [{ vol_id: 'V1' }] })
    await pickVolArchiveCandidates(12)
    const q = String(mocks.sqlQuery.mock.calls.at(-1)?.[0] ?? '')
    expect(q).toContain(`NOT LIKE 'wealthcharts:%'`)
    expect(q).toContain(`NOT LIKE 'tradesea:%'`)
    expect(q).toContain(`<> 'pending'`)
    expect(q).toContain('consecutive_failures, 0) < 10')
    expect(q).toContain('ORDER BY c.last_synced_at ASC NULLS FIRST')
  })
})

describe('wiring', () => {
  it('the cron exists and is scheduled', async () => {
    const { readFileSync } = await import('fs')
    const vercel = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'))
    expect(vercel.crons.some((c: any) => c.path === '/api/cron/vol-archive')).toBe(true)
  })
})
