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

beforeEach(() => {
  vi.clearAllMocks()
  mocks.deleteFile.mockResolvedValue(undefined)
  mocks.ensureSchema.mockResolvedValue(undefined)
  mocks.escalateStalePendingRithmicGrants.mockResolvedValue(0)
  mocks.sqlQuery.mockResolvedValue({ rowCount: 0, rows: [] })
})

describe('Rithmic in-flight cleanup safety', () => {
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
})
