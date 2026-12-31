import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { changeAccountSchedule, getAccount } from '@/lib/volumetrica'

vi.mock('@/lib/feed-shutdown', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/feed-shutdown')>(),
  isFeedActivationBlocked: () => false,
}))

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function read(data: Record<string, unknown>) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
    JSON.stringify({ success: true, data }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )))
  return getAccount('vol-account-1', { retries: 0 })
}

describe('Volumetrica account status evidence', () => {
  it.each([0, 1, 2, 4, 8])('preserves explicitly returned status %s as authoritative', async status => {
    const response = await read({ status, snapshot: { balance: 50_000 } })
    expect(response.data).toMatchObject({ status, statusFieldPresent: true, balance: 50_000 })
  })

  it('distinguishes the legacy Initialized fallback from a real Initialized read', async () => {
    const response = await read({})
    expect(response.data).toMatchObject({ status: 0, statusFieldPresent: false })
    expect(response.data?.balance).toBeUndefined()
  })

  it.each([null, '', '1', false, 16, 1.5])('rejects malformed or unknown status %j as evidence', async status => {
    const response = await read({ status })
    expect(response.data?.statusFieldPresent).toBe(false)
  })

  it('supports an explicitly returned capitalized status through existing normalization', async () => {
    const response = await read({ Status: 1, Snapshot: { Balance: 50_000 } })
    expect(response.data).toMatchObject({ status: 1, statusFieldPresent: true, balance: 50_000 })
  })

  it('preserves an explicit vendor ID separately from the numeric snapshot header', async () => {
    const vendorId = '92ac038b-9be1-4390-9493-eb530e7b6e2d'
    const response = await read({ accountId: vendorId, status: 1, snapshot: { accountId: 6653, balance: 50_000 } })
    expect(response.data).toMatchObject({
      accountId: vendorId,
      header: `${process.env.ACCOUNT_HEADER_PREFIX || 'RED'}06653`,
      statusFieldPresent: true,
    })
  })

  it('does not fabricate a UUID when the detail endpoint returns only the documented numeric snapshot ID', async () => {
    const response = await read({ status: 1, snapshot: { accountId: 6653, balance: 50_000 } })
    expect(response.data).toMatchObject({
      accountId: '6653',
      header: `${process.env.ACCOUNT_HEADER_PREFIX || 'RED'}06653`,
      statusFieldPresent: true,
    })
  })
})

describe('Volumetrica bounded schedule update', () => {
  it('does not retry or honor retry backoff when a completed reset requests one attempt', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ message: 'temporarily unavailable' }),
      { status: 503, headers: { 'content-type': 'application/json', 'retry-after': '30' } },
    ))
    vi.stubGlobal('fetch', fetchMock)
    const timeout = vi.spyOn(AbortSignal, 'timeout')

    await expect(changeAccountSchedule(
      'vol-account-1', undefined, '2026-10-09T19:00:00.000Z', { retries: 0 },
    )).resolves.toMatchObject({ success: false, statusCode: 503 })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(timeout).toHaveBeenCalledWith(15_000)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toContain('/TradingAccount/ChangeSchedule')
    expect(JSON.parse(init.body)).toEqual({ accountId: 'vol-account-1', endDate: '2026-10-09T19:00:00.000Z' })
  })
})
