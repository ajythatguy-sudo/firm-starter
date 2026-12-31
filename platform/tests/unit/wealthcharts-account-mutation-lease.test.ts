import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  connect: vi.fn(),
  query: vi.fn(),
  end: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ createClient: mocks.createClient }))

import {
  tryWithWealthchartsAccountMutationLease,
  withWealthchartsAccountMutationLease,
  withWealthchartsUserSeatMutationLease,
} from '@/lib/wealthcharts-account-mutation-lease'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.createClient.mockReturnValue({
    connect: mocks.connect,
    query: mocks.query,
    end: mocks.end,
  })
  mocks.connect.mockResolvedValue(undefined)
  mocks.end.mockResolvedValue(undefined)
  mocks.query.mockImplementation(async (text: string) => ({
    rows: text.includes('pg_try_advisory_lock') ? [{ acquired: true }] : [],
  }))
})

describe('WealthCharts mutation leases', () => {
  it('uses a dedicated direct session, bounded lock wait, and exact account namespace', async () => {
    const work = vi.fn().mockResolvedValue('done')

    await expect(withWealthchartsAccountMutationLease(' WC-100 ', work))
      .resolves.toBe('done')

    expect(mocks.createClient).toHaveBeenCalledTimes(1)
    expect(mocks.connect).toHaveBeenCalledTimes(1)
    expect(String(mocks.query.mock.calls[0][0])).toContain('statement_timeout')
    expect(String(mocks.query.mock.calls[1][0])).toContain('pg_advisory_lock')
    expect(mocks.query.mock.calls[1][1]).toEqual([
      'wealthcharts-account-mutation:v1:WC-100',
    ])
    expect(String(mocks.query.mock.calls[2][0])).toContain('statement_timeout = 0')
    expect(String(mocks.query.mock.calls[3][0])).toContain('pg_advisory_unlock')
    expect(work).toHaveBeenCalledTimes(1)
    expect(mocks.end).toHaveBeenCalledTimes(1)
  })

  it('uses a distinct exact user-seat namespace', async () => {
    await withWealthchartsUserSeatMutationLease(' pf-user-1 ', async () => null)
    expect(mocks.query.mock.calls[1][1]).toEqual([
      'wealthcharts-user-seat-mutation:v1:pf-user-1',
    ])
  })

  it('does not run interactive work when another writer owns the account lease', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ acquired: false }] })
    const work = vi.fn()

    await expect(tryWithWealthchartsAccountMutationLease('WC-100', work))
      .resolves.toEqual({ acquired: false })

    expect(work).not.toHaveBeenCalled()
    expect(mocks.end).toHaveBeenCalledTimes(1)
  })

  it('unlocks and closes the session after callback failure', async () => {
    const failure = new Error('local CAS failed')

    await expect(withWealthchartsAccountMutationLease(
      'WC-100',
      async () => { throw failure },
    )).rejects.toBe(failure)

    expect(String(mocks.query.mock.calls[3][0])).toContain('pg_advisory_unlock')
    expect(mocks.end).toHaveBeenCalledTimes(1)
  })

  it('closes the direct session if bounded lock acquisition times out', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new Error('canceling statement due to statement timeout'))

    await expect(withWealthchartsAccountMutationLease(
      'WC-100',
      async () => 'unreachable',
    )).rejects.toThrow('statement timeout')

    expect(mocks.end).toHaveBeenCalledTimes(1)
  })

  it('attempts end even when connecting the direct session fails', async () => {
    mocks.connect.mockRejectedValueOnce(new Error('direct connection failed'))
    await expect(withWealthchartsAccountMutationLease('WC-100', async () => null))
      .rejects.toThrow('direct connection failed')
    expect(mocks.end).toHaveBeenCalledTimes(1)
  })

  it('closes the session if explicit unlock cannot be confirmed', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new Error('connection lost during unlock'))

    await expect(withWealthchartsAccountMutationLease(
      'WC-100',
      async () => 'done',
    )).resolves.toBe('done')

    expect(mocks.end).toHaveBeenCalledTimes(1)
  })

  it('rejects an empty identity before creating a direct client', async () => {
    expect(() => withWealthchartsAccountMutationLease('   ', async () => null))
      .toThrow('vendorAccountId is required')
    expect(mocks.createClient).not.toHaveBeenCalled()
  })
})
