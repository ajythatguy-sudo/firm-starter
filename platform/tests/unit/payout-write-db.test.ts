import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  query: vi.fn(),
  end: vi.fn(),
  createClient: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({
  createClient: mocks.createClient,
}))

import { payoutReadWriteQuery } from '@/lib/payout-write-db'

describe('payout direct write authority', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.createClient.mockReturnValue({
      connect: mocks.connect,
      query: mocks.query,
      end: mocks.end,
    })
    mocks.connect.mockResolvedValue(undefined)
    mocks.end.mockResolvedValue(undefined)
  })

  it('pins the mutation inside an explicit READ WRITE transaction', async () => {
    const mutationResult = { rows: [{ id: 'payout-1' }], rowCount: 1 }
    mocks.query
      .mockResolvedValueOnce({ rows: [], rowCount: null })
      .mockResolvedValueOnce(mutationResult)
      .mockResolvedValueOnce({ rows: [], rowCount: null })

    await expect(
      payoutReadWriteQuery('UPDATE payout_requests SET status = $2 WHERE id = $1', [
        'payout-1',
        'approved',
      ]),
    ).resolves.toBe(mutationResult)

    expect(mocks.query.mock.calls).toEqual([
      ['BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE'],
      ['UPDATE payout_requests SET status = $2 WHERE id = $1', ['payout-1', 'approved']],
      ['COMMIT'],
    ])
    expect(mocks.end).toHaveBeenCalledOnce()
  })

  it('rolls back and closes the direct connection when the mutation fails', async () => {
    const failure = new Error('write failed')
    mocks.query
      .mockResolvedValueOnce({ rows: [], rowCount: null })
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({ rows: [], rowCount: null })

    await expect(
      payoutReadWriteQuery('UPDATE payout_requests SET status = $1', ['approved']),
    ).rejects.toBe(failure)

    expect(mocks.query).toHaveBeenLastCalledWith('ROLLBACK')
    expect(mocks.end).toHaveBeenCalledOnce()
  })
})
