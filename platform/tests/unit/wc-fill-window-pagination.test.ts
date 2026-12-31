import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sqlTag: any = vi.fn(async () => ({ rows: [] }))
  sqlTag.query = vi.fn(async () => ({ rows: [] }))
  return { sql: sqlTag }
})

vi.mock('@vercel/postgres', () => ({
  sql: mocks.sql,
  db: { connect: vi.fn() },
  createPool: vi.fn(),
  createClient: vi.fn(),
}))

import {
  getWealthchartsEvaluationSnapshots,
  getWealthchartsFillsInWindow,
  WC_EVALUATION_SNAPSHOT_LIMIT,
  WC_FILL_WINDOW_LIMIT,
} from '@/lib/db'
import {
  FILL_WINDOW_READER_LIMIT,
  WC_FILL_WINDOW_READER_LIMIT,
} from '@/lib/cross-account-positions'
import {
  TRADESEA_PROVIDER_FILL_LIMIT,
  WC_PROVIDER_FILL_LIMIT,
} from '@/lib/copy-trade-similarity'

const START_ISO = '2026-06-01T00:00:00.000Z'
const END_ISO = '2026-07-01T00:00:00.000Z'

const fillReaderCalls = () =>
  mocks.sql.query.mock.calls.filter(([text]: [string]) => text.includes('keyset_fill_time'))

const snapshotWindowCalls = () =>
  mocks.sql.query.mock.calls.filter(([text]: [string]) => text.includes('keyset_observed_at'))

const snapshotSeedCalls = () =>
  mocks.sql.query.mock.calls.filter(([text]: [string]) =>
    text.includes('FROM wc_account_snapshots s') && text.includes('LIMIT 1'))

const fillRow = (id: number, overrides: Record<string, unknown> = {}) => ({
  keyset_id: id,
  keyset_fill_time: `2026-06-15 00:00:00.${String(id % 1000000).padStart(6, '0')}+00`,
  external_account_id: 'wc-acct',
  redis_message_id: `${1700000000000 + id}-0`,
  fill_id: `fill-${id}`,
  fill_time: new Date(Date.UTC(2026, 5, 15) + id * 1000).toISOString(),
  ...overrides,
})

const snapRow = (id: number) => ({
  keyset_id: id,
  keyset_observed_at: `2026-06-15 00:00:00.${String(id % 1000000).padStart(6, '0')}+00`,
  redis_message_id: `${1700000000000 + id}-0`,
  observed_at: new Date(Date.UTC(2026, 5, 15) + id * 1000).toISOString(),
  balance: '50000',
  provider_payload_present: true,
})

beforeEach(() => {
  mocks.sql.mockClear()
  mocks.sql.query.mockClear()
  mocks.sql.query.mockImplementation(async () => ({ rows: [] }))
})

describe('getWealthchartsFillsInWindow keyset pagination', () => {
  it('returns a short window in one page with a total-order sort and no keyset clause', async () => {
    mocks.sql.query.mockImplementation(async (text: string) => {
      if (text.includes('keyset_fill_time')) {
        return { rows: [fillRow(1), fillRow(2), fillRow(3)] }
      }
      return { rows: [] }
    })

    const fills = await getWealthchartsFillsInWindow('wc-acct', START_ISO, END_ISO)

    expect(fills).toHaveLength(3)
    expect(fills.map(f => f.fillId)).toEqual(['fill-1', 'fill-2', 'fill-3'])
    const calls = fillReaderCalls()
    expect(calls).toHaveLength(1)
    const [text, params] = calls[0]
    expect(params).toEqual(['wc-acct', START_ISO, END_ISO, 5000])

    expect(text).toContain("COALESCE")
    expect(text).toContain('f.id ASC')
    expect(text).not.toContain('::timestamptz, $')
  })

  it('continues past a full page with a keyset from the last row', async () => {
    const page1 = Array.from({ length: 5000 }, (_, i) => fillRow(i + 1))
    const page2 = [fillRow(5001), fillRow(5002)]
    let readerCall = 0
    mocks.sql.query.mockImplementation(async (text: string) => {
      if (!text.includes('keyset_fill_time')) return { rows: [] }
      readerCall += 1
      return { rows: readerCall === 1 ? page1 : page2 }
    })

    const fills = await getWealthchartsFillsInWindow('wc-acct', START_ISO, END_ISO)

    expect(fills).toHaveLength(5002)
    const calls = fillReaderCalls()
    expect(calls).toHaveLength(2)
    const [text, params] = calls[1]
    expect(text).toContain('> ROW($4::timestamptz, $5::numeric, $6::numeric, $7::integer)')
    expect(params).toEqual([
      'wc-acct',
      START_ISO,
      END_ISO,
      page1[4999].keyset_fill_time,
      '1700000005000',
      '0',
      5000,
      5000,
    ])
  })

  it('keys a CSV-backfilled boundary row (NULL redis_message_id) as +Infinity', async () => {
    const page1 = Array.from({ length: 5000 }, (_, i) =>
      i === 4999 ? fillRow(i + 1, { redis_message_id: null }) : fillRow(i + 1))
    let readerCall = 0
    mocks.sql.query.mockImplementation(async (text: string) => {
      if (!text.includes('keyset_fill_time')) return { rows: [] }
      readerCall += 1
      return { rows: readerCall === 1 ? page1 : [fillRow(5001)] }
    })

    const fills = await getWealthchartsFillsInWindow('wc-acct', START_ISO, END_ISO)

    expect(fills).toHaveLength(5001)
    const [, params] = fillReaderCalls()[1]
    expect(params.slice(3, 7)).toEqual([
      page1[4999].keyset_fill_time,
      'Infinity',
      'Infinity',
      5000,
    ])
  })

  it('stops at the global cap so consumers can flag length >= cap as truncated', async () => {
    let base = 0
    mocks.sql.query.mockImplementation(async (text: string) => {
      if (!text.includes('keyset_fill_time')) return { rows: [] }
      const rows = Array.from({ length: 5000 }, (_, i) => fillRow(base + i + 1))
      base += 5000
      return { rows }
    })

    const fills = await getWealthchartsFillsInWindow('wc-acct', START_ISO, END_ISO)

    expect(fills).toHaveLength(WC_FILL_WINDOW_LIMIT)
    expect(fillReaderCalls()).toHaveLength(WC_FILL_WINDOW_LIMIT / 5000)
  })

  it('threads the frozen evidence cursor bounds through every page', async () => {
    const page1 = Array.from({ length: 5000 }, (_, i) => fillRow(i + 1))
    let readerCall = 0
    mocks.sql.query.mockImplementation(async (text: string) => {
      if (!text.includes('keyset_fill_time')) return { rows: [] }
      readerCall += 1
      return { rows: readerCall === 1 ? page1 : [] }
    })

    await getWealthchartsFillsInWindow('wc-acct', START_ISO, END_ISO, {
      startExclusiveCursor: '1690000000000-0',
      endInclusiveCursor: '1799999999999-0',
    })

    const calls = fillReaderCalls()
    expect(calls).toHaveLength(2)
    for (const [text, params] of calls) {
      expect(params.slice(0, 7)).toEqual([
        'wc-acct', START_ISO, END_ISO,
        '1690000000000', '0',
        '1799999999999', '0',
      ])
      expect(text).toContain('> ROW($4::numeric, $5::numeric)')
      expect(text).toContain('<= ROW($6::numeric, $7::numeric)')
    }

    expect(calls[1][0]).toContain('> ROW($8::timestamptz, $9::numeric, $10::numeric, $11::integer)')
    expect(calls[1][1].slice(7)).toEqual([
      page1[4999].keyset_fill_time, '1700000005000', '0', 5000, 5000,
    ])
  })
})

describe('getWealthchartsEvaluationSnapshots keyset pagination', () => {
  it('paginates the window, keeps limit+1 truncation, and prepends the seed row', async () => {
    let base = 0

    mocks.sql.query.mockImplementation(async (text: string, params?: any[]) => {
      if (text.includes('keyset_observed_at')) {
        const pageLimit = Number(params?.[params.length - 1])
        const rows = Array.from({ length: pageLimit }, (_, i) => snapRow(base + i + 1))
        base += pageLimit
        return { rows }
      }
      if (text.includes('FROM wc_account_snapshots s') && text.includes('LIMIT 1')) {
        return { rows: [snapRow(0)] }
      }
      return { rows: [] }
    })

    const window = await getWealthchartsEvaluationSnapshots('wc-acct', START_ISO, END_ISO, 7000)

    expect(window.truncated).toBe(true)

    expect(window.snapshots).toHaveLength(7001)
    const calls = snapshotWindowCalls()
    expect(calls).toHaveLength(2)
    expect(calls[0][1]).toEqual(['wc-acct', START_ISO, END_ISO, 5000])
    expect(calls[1][0]).toContain('> ROW($4::timestamptz, $5::integer)')
    expect(calls[1][1]).toEqual([
      'wc-acct', START_ISO, END_ISO,
      snapRow(5000).keyset_observed_at, 5000,
      2001,
    ])
    expect(calls[0][0]).toContain('s.observed_at ASC, s.id ASC')
    expect(snapshotSeedCalls()).toHaveLength(1)
  })

  it('returns untruncated when the window ends before the cap', async () => {
    let readerCall = 0
    mocks.sql.query.mockImplementation(async (text: string) => {
      if (text.includes('keyset_observed_at')) {
        readerCall += 1
        return {
          rows: readerCall === 1
            ? Array.from({ length: 5000 }, (_, i) => snapRow(i + 1))
            : [snapRow(5001), snapRow(5002)],
        }
      }
      if (text.includes('FROM wc_account_snapshots s') && text.includes('LIMIT 1')) {
        return { rows: [snapRow(0)] }
      }
      return { rows: [] }
    })

    const window = await getWealthchartsEvaluationSnapshots('wc-acct', START_ISO, END_ISO)

    expect(window.truncated).toBe(false)
    expect(window.snapshots).toHaveLength(5003)
    expect(window.snapshots[0].redisMessageId).toBe(snapRow(0).redis_message_id)
  })

  it('uses the numeric (ms, seq, id) keyset in cursor mode', async () => {
    let readerCall = 0
    mocks.sql.query.mockImplementation(async (text: string) => {
      if (text.includes('keyset_observed_at')) {
        readerCall += 1
        return {
          rows: readerCall === 1
            ? Array.from({ length: 5000 }, (_, i) => snapRow(i + 1))
            : [snapRow(5001)],
        }
      }
      return { rows: [] }
    })

    const window = await getWealthchartsEvaluationSnapshots(
      'wc-acct', START_ISO, END_ISO, undefined,
      { endInclusiveCursor: '1799999999999-0' },
    )

    expect(window.truncated).toBe(false)
    expect(window.snapshots).toHaveLength(5001)
    const calls = snapshotWindowCalls()
    expect(calls).toHaveLength(2)
    expect(calls[0][0]).toContain('s.id ASC')
    expect(calls[1][0]).toContain('> ROW($6::numeric, $7::numeric, $8::integer)')
    expect(calls[1][1]).toEqual([
      'wc-acct', START_ISO, END_ISO,
      '1799999999999', '0',
      '1700000005000', '0', 5000,
      5000,
    ])
  })
})

describe('reader limit lockstep', () => {
  it('keeps every WC mirror constant equal to WC_FILL_WINDOW_LIMIT', () => {
    expect(WC_FILL_WINDOW_LIMIT).toBe(100_000)
    expect(WC_FILL_WINDOW_READER_LIMIT).toBe(WC_FILL_WINDOW_LIMIT)
    expect(WC_PROVIDER_FILL_LIMIT).toBe(WC_FILL_WINDOW_LIMIT)
    expect(WC_EVALUATION_SNAPSHOT_LIMIT).toBe(200_000)
  })

  it('keeps the Tradesea single-query limits at 5000', () => {
    expect(FILL_WINDOW_READER_LIMIT).toBe(5000)
    expect(TRADESEA_PROVIDER_FILL_LIMIT).toBe(5000)
  })

  it('keeps the route-level gates on the provider-correct limits', () => {
    const submitRoute = readFileSync(resolve(process.cwd(), 'src/app/api/payouts/route.ts'), 'utf8')

    expect(submitRoute).toContain('TRADESEA_FILL_WINDOW_LIMIT')
    expect(submitRoute).toContain('WC_FILL_WINDOW_LIMIT')
    expect(submitRoute).toContain('isWealthchartsAccount\n        ? WC_FILL_WINDOW_LIMIT\n        : TRADESEA_FILL_WINDOW_LIMIT')
    const evalRoute = readFileSync(
      resolve(process.cwd(), 'src/app/api/admin/payouts/evaluate/[payoutId]/route.ts'),
      'utf8',
    )
    expect(evalRoute).toContain('windowFills.length >= WC_FILL_WINDOW_READER_LIMIT')

    expect(evalRoute).toContain('windowFills.length >= FILL_WINDOW_READER_LIMIT')
  })
})
