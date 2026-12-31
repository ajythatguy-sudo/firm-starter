import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  listDir: vi.fn(),
  deleteFile: vi.fn(),
  sqlQuery: vi.fn(),
  ensureSchema: vi.fn(),
  escalateStalePendingRithmicGrants: vi.fn(),
}))

vi.mock('@/lib/cron-auth', () => ({ verifyCronAuth: () => true }))
vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  escalateStalePendingRithmicGrants:
    mocks.escalateStalePendingRithmicGrants,
}))
vi.mock('@/lib/rithmic/composer', () => ({
  isSafeFilename: (name: string) => /^[A-Za-z0-9._-]+$/.test(name),
}))
vi.mock('@/lib/rithmic/sftp', () => ({
  SFTP_FOLDERS: { IN_FLIGHT: 'RithmicTest/in_flight' },
  isRithmicConfigured: () => true,
  withSftpSession: async (
    _capability: string,
    fn: (client: object) => unknown,
  ) => fn({}),
  listDir: mocks.listDir,
  deleteFile: mocks.deleteFile,
}))

import { GET } from '@/app/api/cron/rithmic-cleanup/route'

describe('Rithmic cleanup uncertainty preservation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.ensureSchema.mockResolvedValue(undefined)
    mocks.escalateStalePendingRithmicGrants.mockResolvedValue(1)
    mocks.deleteFile.mockResolvedValue(undefined)
    mocks.sqlQuery.mockResolvedValue({ rowCount: 2, rows: [] })
  })

  it('deletes only a safe filename with a proven stale mtime', async () => {
    const now = Date.now()
    mocks.listDir.mockResolvedValue([
      { type: '-', name: 'unknown-age.csv', modifyTime: 0 },
      { type: '-', name: '../unsafe.csv', modifyTime: now - 48 * 60 * 60 * 1000 },
      { type: '-', name: 'fresh.csv', modifyTime: now - 60 * 60 * 1000 },
      { type: '-', name: 'stale.csv', modifyTime: now - 48 * 60 * 60 * 1000 },
    ])

    const response = await GET(new NextRequest(
      'https://pilot.test/api/cron/rithmic-cleanup',
    ))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(mocks.deleteFile).toHaveBeenCalledTimes(1)
    expect(mocks.deleteFile).toHaveBeenCalledWith(
      {},
      'RithmicTest/in_flight/stale.csv',
      'risk_containment_write',
    )
    expect(body).toMatchObject({ inFlightDeleted: 1, inFlightErrors: 0 })
  })

  it('escalates stale unresolved actions to review instead of failed', async () => {
    mocks.listDir.mockResolvedValue([])

    const response = await GET(new NextRequest(
      'https://pilot.test/api/cron/rithmic-cleanup',
    ))
    const body = await response.json()
    const update = String(mocks.sqlQuery.mock.calls[0]?.[0])

    expect(response.status).toBe(200)
    expect(mocks.ensureSchema).toHaveBeenCalledTimes(1)
    expect(
      mocks.escalateStalePendingRithmicGrants,
    ).toHaveBeenCalledWith(24)
    expect(update).toContain("SET status = 'needs_review'")
    expect(update).toContain("status = 'unknown_outcome'")
    expect(update).toContain('unknown_at')
    expect(update).toContain("status = 'completing'")
    expect(update).not.toContain("SET status = 'failed'")
    expect(body).toMatchObject({
      stalePendingGrantsMarked: 1,
      stuckBatchesMarked: 3,
    })
  })
})
