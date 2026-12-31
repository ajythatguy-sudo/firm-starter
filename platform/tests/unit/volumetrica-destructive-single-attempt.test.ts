import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import {
  deleteTradingAccount,
  disableAccountOnce,
} from '@/lib/volumetrica'

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Volumetrica destructive single-attempt transport', () => {
  it('does not retry a 5xx disable response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ message: 'upstream failed after request' }),
        {
          status: 503,
          headers: { 'content-type': 'application/json' },
        },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      disableAccountOnce('vol-account-1', 'exact admin cancellation'),
    ).resolves.toMatchObject({
      success: false,
      statusCode: 503,
      message: 'upstream failed after request',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not retry a thrown network outcome', async () => {
    const fetchMock = vi.fn().mockRejectedValue(
      new Error('socket closed after request write'),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      disableAccountOnce('vol-account-1', 'exact admin cancellation'),
    ).resolves.toEqual({
      success: false,
      message: 'socket closed after request write',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not retry a 5xx delete response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ message: 'delete result is unknown' }),
        {
          status: 503,
          headers: { 'content-type': 'application/json' },
        },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      deleteTradingAccount('vol-account-1'),
    ).resolves.toMatchObject({
      success: false,
      statusCode: 503,
      message: 'delete result is unknown',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(
        '/TradingAccount?accountId=vol-account-1',
      ),
      expect.objectContaining({ method: 'DELETE' }),
    )
  })

  it('does not retry a thrown delete network outcome', async () => {
    const fetchMock = vi.fn().mockRejectedValue(
      new Error('socket closed after delete request write'),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      deleteTradingAccount('vol-account-1'),
    ).resolves.toEqual({
      success: false,
      message: 'socket closed after delete request write',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
