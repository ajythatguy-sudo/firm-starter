import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { getAuthnetTransactionDetailsResponse } from '@/lib/authnet-reporting'

const originalLoginId = process.env.AUTHNET_API_LOGIN_ID
const originalTransactionKey = process.env.AUTHNET_TRANSACTION_KEY
const originalSandbox = process.env.AUTHNET_SANDBOX

function response(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

beforeEach(() => {
  process.env.AUTHNET_API_LOGIN_ID = 'fixture-login'
  process.env.AUTHNET_TRANSACTION_KEY = 'fixture-transaction-key'
  process.env.AUTHNET_SANDBOX = 'true'
})

afterEach(() => {
  vi.unstubAllGlobals()
  if (originalLoginId === undefined) {
    delete process.env.AUTHNET_API_LOGIN_ID
  } else {
    process.env.AUTHNET_API_LOGIN_ID = originalLoginId
  }
  if (originalTransactionKey === undefined) {
    delete process.env.AUTHNET_TRANSACTION_KEY
  } else {
    process.env.AUTHNET_TRANSACTION_KEY = originalTransactionKey
  }
  if (originalSandbox === undefined) {
    delete process.env.AUTHNET_SANDBOX
  } else {
    process.env.AUTHNET_SANDBOX = originalSandbox
  }
})

describe('Authorize.net read-only transaction details', () => {
  it('returns the complete untrusted detail envelope without a lossy projection', async () => {
    const transaction = {
      transId: '60027744829',
      refTransId: '60027744000',
      transactionType: 'refundTransaction',
      transactionStatus: 'refundSettledSuccessfully',
      submitTimeUTC: '2026-07-30T12:34:56.789Z',
      responseCode: 1,
      authAmount: 12.34,
      settleAmount: 12.34,
      order: { invoiceNumber: 'tsrr0123456789abcdef' },
    }
    const fetchMock = vi.fn().mockResolvedValue(response(
      `\uFEFF${JSON.stringify({
        transaction,
        messages: {
          resultCode: 'Ok',
          message: [{ code: 'I00001', text: 'Successful.' }],
        },
      })}`,
    ))
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      getAuthnetTransactionDetailsResponse('60027744829'),
    ).resolves.toEqual({
      transaction,
      messages: {
        resultCode: 'Ok',
        message: [{ code: 'I00001', text: 'Successful.' }],
      },
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(
      'https://apitest.authorize.net/xml/v1/request.api',
    )
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({
      getTransactionDetailsRequest: {
        merchantAuthentication: {
          name: 'fixture-login',
          transactionKey: 'fixture-transaction-key',
        },
        transId: '60027744829',
      },
    })
  })

  it('uses production only when AUTHNET_SANDBOX is exactly false', async () => {
    process.env.AUTHNET_SANDBOX = 'false'
    const fetchMock = vi.fn().mockResolvedValue(response(JSON.stringify({
      transaction: { transId: '60027744829' },
      messages: { resultCode: 'Ok' },
    })))
    vi.stubGlobal('fetch', fetchMock)

    await getAuthnetTransactionDetailsResponse('60027744829')

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://api.authorize.net/xml/v1/request.api',
    )
  })

  it('rejects malformed IDs and missing credentials before network I/O', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    for (const transId of [
      '',
      '0',
      '060027744829',
      '60027744829 ',
      'refund-60027744829',
      '1'.repeat(21),
    ]) {
      await expect(
        getAuthnetTransactionDetailsResponse(transId),
      ).rejects.toThrow('transaction ID is invalid')
    }

    delete process.env.AUTHNET_API_LOGIN_ID
    await expect(
      getAuthnetTransactionDetailsResponse('60027744829'),
    ).rejects.toThrow(
      'AUTHNET_API_LOGIN_ID and AUTHNET_TRANSACTION_KEY are required',
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('fails closed on processor errors and malformed detail envelopes', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response(JSON.stringify({
        messages: {
          resultCode: 'Error',
          message: [{ code: 'E00040', text: 'The record cannot be found.' }],
        },
      })))
      .mockResolvedValueOnce(response('<html>maintenance</html>', 503))
      .mockResolvedValueOnce(response(JSON.stringify({
        messages: { resultCode: 'Ok' },
        transaction: { transId: '60027744829' },
      }), 503))
      .mockResolvedValueOnce(response(JSON.stringify({
        transaction: { transId: '60027744829' },
      })))
      .mockResolvedValueOnce(response(JSON.stringify({
        messages: { resultCode: 'Unknown' },
        transaction: { transId: '60027744829' },
      })))
      .mockResolvedValueOnce(response(JSON.stringify({
        messages: { resultCode: 'Ok' },
      })))
      .mockResolvedValueOnce(response(JSON.stringify({
        messages: { resultCode: 'Ok' },
        transaction: [],
      })))
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      getAuthnetTransactionDetailsResponse('60027744829'),
    ).rejects.toThrow(
      'Authorize.net: The record cannot be found. (E00040)',
    )
    await expect(
      getAuthnetTransactionDetailsResponse('60027744829'),
    ).rejects.toThrow('returned non-JSON response')
    await expect(
      getAuthnetTransactionDetailsResponse('60027744829'),
    ).rejects.toThrow('returned HTTP 503')
    await expect(
      getAuthnetTransactionDetailsResponse('60027744829'),
    ).rejects.toThrow('missing an Ok result code')
    await expect(
      getAuthnetTransactionDetailsResponse('60027744829'),
    ).rejects.toThrow('missing an Ok result code')
    await expect(
      getAuthnetTransactionDetailsResponse('60027744829'),
    ).rejects.toThrow('response is malformed')
    await expect(
      getAuthnetTransactionDetailsResponse('60027744829'),
    ).rejects.toThrow('response is malformed')
  })
})
