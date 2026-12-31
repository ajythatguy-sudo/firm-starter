import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { refundTransaction } from '@/lib/authnet'

const originalLoginId = process.env.AUTHNET_API_LOGIN_ID
const originalTransactionKey = process.env.AUTHNET_TRANSACTION_KEY
const originalSandbox = process.env.AUTHNET_SANDBOX

function response(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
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

describe('Authorize.net linked refund request contract', () => {
  it('stamps the exact attempt reference into refId and invoiceNumber', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response({
        messages: { resultCode: 'Ok' },
        transaction: {
          transId: '60027744000',
          transactionStatus: 'settledSuccessfully',
          responseCode: 1,
          authAmount: 12.34,
          payment: {
            creditCard: {
              cardNumber: 'XXXX1111',
            },
          },
        },
      }))
      .mockResolvedValueOnce(response({
        messages: { resultCode: 'Ok' },
        transactionResponse: {
          responseCode: '1',
          transId: '60027744829',
        },
      }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(refundTransaction({
      parentTransId: '60027744000',
      amount: 12.34,
      refId: 'tsrr0123456789abcdef',
      description: 'TradeSea reset restitution',
    })).resolves.toEqual({
      transId: '60027744829',
      responseCode: '1',
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const refundBody = JSON.parse(String(
      (fetchMock.mock.calls[1]?.[1] as RequestInit).body,
    ))
    expect(refundBody).toEqual({
      createTransactionRequest: {
        merchantAuthentication: {
          name: 'fixture-login',
          transactionKey: 'fixture-transaction-key',
        },
        refId: 'tsrr0123456789abcdef',
        transactionRequest: {
          transactionType: 'refundTransaction',
          amount: '12.34',
          currencyCode: 'USD',
          payment: {
            creditCard: {
              cardNumber: '1111',
              expirationDate: 'XXXX',
            },
          },
          refTransId: '60027744000',
          order: {
            invoiceNumber: 'tsrr0123456789abcdef',
            description: 'TradeSea reset restitution',
          },
        },
      },
    })
  })

  it('rejects rounded amounts and truncated references before network I/O', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    for (const amount of [
      0,
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      12.345,
      1e21,
    ]) {
      await expect(refundTransaction({
        parentTransId: '60027744000',
        amount,
      })).rejects.toThrow('positive exact-cent USD value')
    }
    await expect(refundTransaction({
      parentTransId: '60027744000',
      amount: 12.34,
      refId: 'x'.repeat(21),
    })).rejects.toThrow('between 1 and 20 characters')
    await expect(refundTransaction({
      parentTransId: 'refund-parent',
      amount: 12.34,
    })).rejects.toThrow('parent transaction ID is invalid')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
