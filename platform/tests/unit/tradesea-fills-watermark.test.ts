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
  getLatestTradeseaFillsIngestWatermark,
  recordTradeseaFillsIngestWatermark,
} from '@/lib/db'

beforeEach(() => {
  mocks.sql.mockClear()
  mocks.sql.query.mockClear()
  mocks.sql.query.mockImplementation(async () => ({ rows: [] }))
})

describe('watermark db rail', () => {
  it('records the dump identity, mtime, and row count', async () => {
    await recordTradeseaFillsIngestWatermark({
      sourceFilename: 'fills_20260720.csv',
      dumpMtimeIso: '2026-07-20T04:00:00.000Z',
      fillRowCount: 120,
    })
    const calls = mocks.sql.query.mock.calls.filter(([t]: [string]) =>
      t.includes('INSERT INTO tradesea_fills_ingest_watermark'))
    expect(calls).toHaveLength(1)
    expect(calls[0][1]).toEqual(['fills_20260720.csv', '2026-07-20T04:00:00.000Z', 120])
  })

  it('returns the latest watermark mapped, or null before the first one', async () => {
    expect(await getLatestTradeseaFillsIngestWatermark()).toBeNull()

    mocks.sql.query.mockImplementation(async (text: string) => {
      if (text.includes('FROM tradesea_fills_ingest_watermark')) {
        expect(text).toContain('ORDER BY id DESC')
        return {
          rows: [{
            id: 3,
            source_filename: 'fills_20260720.csv',
            dump_mtime: new Date('2026-07-20T04:00:00.000Z'),
            fill_row_count: '120',
            ingested_at: new Date('2026-07-20T04:05:00.000Z'),
          }],
        }
      }
      return { rows: [] }
    })
    expect(await getLatestTradeseaFillsIngestWatermark()).toEqual({
      id: 3,
      sourceFilename: 'fills_20260720.csv',
      dumpMtime: '2026-07-20T04:00:00.000Z',
      fillRowCount: 120,
      ingestedAt: '2026-07-20T04:05:00.000Z',
    })
  })
})

describe('sync-cron writer guard (source lockstep)', () => {
  it('mints a watermark only on a clean ingest, stamped with the dump mtime', () => {
    const sync = readFileSync(resolve(process.cwd(), 'src/lib/rithmic/sync.ts'), 'utf8')

    expect(sync).toContain('fillsUpsertErrorCount === 0')
    expect(sync).toContain('recordTradeseaFillsIngestWatermark({')

    expect(sync).toContain('new Date(fillsDump.entry.modifyTime).toISOString()')

    expect(sync).toContain('fillsUpsertErrorCount += 1')

    const consumer = readFileSync(
      resolve(process.cwd(), 'src/lib/cross-account-positions.ts'), 'utf8')
    expect(consumer).not.toContain('recordTradeseaFillsIngestWatermark')
    expect(consumer).toContain('getLatestTradeseaFillsIngestWatermark')
  })
})
