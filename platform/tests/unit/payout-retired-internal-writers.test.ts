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
  approveCoverageException,
  appendPayoutCoverageAdjudication,
  getActiveCoverageException,
  parkPayoutForReview,
  proposeCoverageException,
  rejectCoverageException,
} from '@/lib/db'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('retired payout operator writers', () => {
  it('cannot propose, activate, or reject a coverage exception', async () => {
    await expect(proposeCoverageException({
      payoutRequestId: 'payout-1',
      evalGeneration: 3,
      tokens: ['drawdown_curve_unverifiable'],
      reason: 'attempted operator exception',
      proposedBy: 'admin-1',
      proposedByEmail: 'admin@pilot.test',
    })).resolves.toBeNull()

    await expect(approveCoverageException({
      exceptionId: 42,
      approvedBy: 'admin-2',
      approvedByEmail: 'admin2@pilot.test',
    })).resolves.toBeNull()

    await expect(rejectCoverageException(42, 'admin-2')).resolves.toBe(false)
    expect(mocks.sql).not.toHaveBeenCalled()
    expect(mocks.sql.query).not.toHaveBeenCalled()
  })

  it('does not expose historical active rows as live verdict authority', async () => {
    await expect(getActiveCoverageException('payout-1')).resolves.toBeNull()
    expect(mocks.sql).not.toHaveBeenCalled()
    expect(mocks.sql.query).not.toHaveBeenCalled()
  })

  it('cannot append a coverage sign-off or revocation', async () => {
    await expect(appendPayoutCoverageAdjudication({
      payoutId: 'payout-1',
      token: 'cycle_start_stream_cursor_missing',
      action: 'accept',
      reason: 'attempted sign-off',
      adjudicatedBy: 'admin-1',
      adjudicatedByEmail: 'admin@pilot.test',
    })).resolves.toBeNull()
    expect(mocks.sql).not.toHaveBeenCalled()
    expect(mocks.sql.query).not.toHaveBeenCalled()
  })

  it('cannot move a payout into the former manual-review queue', async () => {
    await expect(parkPayoutForReview(
      'payout-1',
      'data_unverifiable',
      'attempted manual review',
      3,
    )).resolves.toBe(false)
    expect(mocks.sql).not.toHaveBeenCalled()
    expect(mocks.sql.query).not.toHaveBeenCalled()
  })
})
