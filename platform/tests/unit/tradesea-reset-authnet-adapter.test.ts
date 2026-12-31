import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  begin: vi.fn(),
}))

vi.mock('@/lib/tradesea-reset-refund', () => ({
  beginTradeseaResetRefundRequestPermit: mocks.begin,
}))

import {
  prepareTradeseaResetAuthnetReversal,
  readTradeseaResetAuthnetSettledParentEvidence,
  TradeseaResetAuthnetAdapterError,
  tradeseaResetAuthnetMoneyCallMayHaveCrossed,
} from '@/lib/tradesea-reset-authnet-adapter'

const ATTEMPT_ID = 'tsrr0123456789abcdef'
const INTENT_ID = 'tradesea-reset-intent-1'
const PARENT_ID = '60027744000'
const CHILD_ID = '60027744829'
const RESET_REFERENCE = 'rs0123456789abcdef01'
const AMOUNT_CENTS = 1234
const CLAIM_TOKEN = 'claim-token-1'
const CLAIMED_BY = 'unit-worker-1'
const PROBE_ID = `anprb_${'a'.repeat(32)}`

const originalLoginId = process.env.AUTHNET_API_LOGIN_ID
const originalTransactionKey = process.env.AUTHNET_TRANSACTION_KEY
const originalSandbox = process.env.AUTHNET_SANDBOX

function apiMessage(
  resultCode: 'Ok' | 'Error' = 'Ok',
): Record<string, unknown> {
  return {
    resultCode,
    message: [{
      code: resultCode === 'Ok' ? 'I00001' : 'E00027',
      text:
        resultCode === 'Ok'
          ? 'Successful.'
          : 'The transaction was unsuccessful.',
    }],
  }
}

function apiResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(
    typeof body === 'string' ? body : JSON.stringify(body),
    {
      status,
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
    },
  )
}

function parentDetails(
  status:
    | 'capturedPendingSettlement'
    | 'settledSuccessfully'
    | 'pendingFinalSettlement'
    | string = 'capturedPendingSettlement',
): Record<string, any> {
  const settled =
    status === 'settledSuccessfully'
    || status === 'pendingFinalSettlement'
  return {
    messages: apiMessage(),
    transaction: {
      transId: PARENT_ID,
      transactionType: 'authCaptureTransaction',
      transactionStatus: status,
      responseCode: '1',
      authAmount: '12.3400',
      settleAmount: settled ? '12.34' : '0.00',
      currencyCode: 'USD',
      order: {
        invoiceNumber: RESET_REFERENCE,
      },
      payment: {
        creditCard: {
          cardNumber: 'XXXX1111',
        },
      },
      ...(status === 'settledSuccessfully'
        ? {
            batch: {
              batchId: '123456789',
              settlementState: 'settledSuccessfully',
              settlementTimeUTC: '2026-07-31T01:02:03.456789Z',
            },
          }
        : {}),
    },
  }
}

function acceptedResponse(
  kind: 'void' | 'refund',
): Record<string, unknown> {
  return {
    messages: apiMessage(),
    refId: ATTEMPT_ID,
    transactionResponse: {
      responseCode: '1',
      transId: kind === 'void' ? PARENT_ID : CHILD_ID,
      refTransID: PARENT_ID,
    },
  }
}

function negativeResponse(input: {
  code: '2' | '3' | '4'
  outer?: 'Ok' | 'Error'
}): Record<string, unknown> {
  return {
    messages: apiMessage(input.outer ?? 'Ok'),
    refId: ATTEMPT_ID,
    transactionResponse: {
      responseCode: input.code,
      transId: '0',
      refTransID: PARENT_ID,
      errors: [{
        errorCode: input.code === '4' ? '252' : '54',
        errorText:
          input.code === '4'
            ? 'The transaction was held for review.'
            : 'The referenced transaction does not meet the criteria.',
      }],
    },
  }
}

function permit(
  kind: 'void' | 'refund',
  environment: 'sandbox' | 'production' = 'sandbox',
) {
  return {
    intentId: INTENT_ID,
    attemptId: ATTEMPT_ID,
    kind,
    processorEnvironment: environment,
    parentTransactionId: PARENT_ID,
    merchantReferenceId: RESET_REFERENCE,
    amountCents: AMOUNT_CENTS,
    currency: 'usd',
    requestSha256: '',
    claimedBy: CLAIMED_BY,
    startedAt: '2026-07-31T01:02:04.000Z',
  }
}

function authorizePrepared(
  kind: 'void' | 'refund',
  environment: 'sandbox' | 'production' = 'sandbox',
): void {
  mocks.begin.mockImplementation(async input => ({
    ...permit(kind, environment),
    requestSha256: input.requestSha256,
  }))
}

function executionInput() {
  return {
    intentId: INTENT_ID,
    claimToken: CLAIM_TOKEN,
    claimedBy: CLAIMED_BY,
  }
}

async function readyPlan(
  kind: 'void' | 'refund',
  environment: 'sandbox' | 'production' = 'sandbox',
) {
  const prepared = await prepareTradeseaResetAuthnetReversal({
    processorEnvironment: environment,
    attemptId: ATTEMPT_ID,
    parentTransactionId: PARENT_ID,
    merchantReferenceId: RESET_REFERENCE,
    amountCents: AMOUNT_CENTS,
  })
  expect(prepared.disposition).toBe('ready')
  if (prepared.disposition !== 'ready') {
    throw new Error('fixture did not produce a ready plan')
  }
  expect(prepared.kind).toBe(kind)
  return prepared
}

beforeEach(() => {
  process.env.AUTHNET_API_LOGIN_ID = 'fixture-login'
  process.env.AUTHNET_TRANSACTION_KEY = 'fixture-transaction-key'
  process.env.AUTHNET_SANDBOX = 'true'
  mocks.begin.mockReset()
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

describe('dormant TradeSea Authorize.net reversal adapter', () => {
  it('plans and submits an exact, permit-bound void once', async () => {
    authorizePrepared('void')
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(apiResponse(parentDetails()))
      .mockResolvedValueOnce(apiResponse(acceptedResponse('void')))
    vi.stubGlobal('fetch', fetchMock)

    const prepared = await readyPlan('void')

    expect(prepared).toMatchObject({
      processorEnvironment: 'sandbox',
      attemptId: ATTEMPT_ID,
      parentTransactionId: PARENT_ID,
      merchantReferenceId: RESET_REFERENCE,
      amountCents: AMOUNT_CENTS,
      currency: 'usd',
      parentTransactionStatus: 'capturedPendingSettlement',
      parentReadSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      requestSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    const serializedPlan = JSON.stringify(prepared)
    expect(serializedPlan).not.toContain('fixture-login')
    expect(serializedPlan).not.toContain('fixture-transaction-key')
    expect(serializedPlan).not.toContain('1111')

    await expect(
      prepared.execute(executionInput()),
    ).resolves.toEqual({
      disposition: 'submitted',
      kind: 'void',
      processorEnvironment: 'sandbox',
      attemptId: ATTEMPT_ID,
      parentTransactionId: PARENT_ID,
      responseTransactionId: PARENT_ID,
      responseCode: '1',
      requestSha256: prepared.requestSha256,
      responseSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    })

    expect(mocks.begin).toHaveBeenCalledWith({
      ...executionInput(),
      attemptId: ATTEMPT_ID,
      requestSha256: prepared.requestSha256,
      processorEnvironment: 'sandbox',
      kind: 'void',
      parentTransactionId: PARENT_ID,
      merchantReferenceId: RESET_REFERENCE,
      amountCents: AMOUNT_CENTS,
      currency: 'usd',
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(mocks.begin.mock.invocationCallOrder[0]).toBeLessThan(
      fetchMock.mock.invocationCallOrder[1],
    )
    expect(fetchMock.mock.calls.map(row => row[0])).toEqual([
      'https://apitest.authorize.net/xml/v1/request.api',
      'https://apitest.authorize.net/xml/v1/request.api',
    ])
    expect(JSON.parse(String(
      (fetchMock.mock.calls[0]?.[1] as RequestInit).body,
    ))).toEqual({
      getTransactionDetailsRequest: {
        merchantAuthentication: {
          name: 'fixture-login',
          transactionKey: 'fixture-transaction-key',
        },
        transId: PARENT_ID,
      },
    })
    const voidWire = String(
      (fetchMock.mock.calls[1]?.[1] as RequestInit).body,
    )
    expect(JSON.parse(voidWire)).toEqual({
      createTransactionRequest: {
        merchantAuthentication: {
          name: 'fixture-login',
          transactionKey: 'fixture-transaction-key',
        },
        refId: ATTEMPT_ID,
        transactionRequest: {
          transactionType: 'voidTransaction',
          refTransId: PARENT_ID,
        },
      },
    })

    await expect(
      prepared.execute(executionInput()),
    ).rejects.toThrow(
      'tradesea_reset_authnet_adapter:execution_already_consumed',
    )
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(mocks.begin).toHaveBeenCalledTimes(1)
  })

  it('plans a settled linked refund without exposing credentials or card last four', async () => {
    process.env.AUTHNET_SANDBOX = 'false'
    authorizePrepared('refund', 'production')
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        apiResponse(`\uFEFF${JSON.stringify(
          parentDetails('settledSuccessfully'),
        )}`),
      )
      .mockResolvedValueOnce(apiResponse(acceptedResponse('refund')))
    vi.stubGlobal('fetch', fetchMock)

    const prepared = await readyPlan('refund', 'production')
    expect(prepared.parentTransactionStatus).toBe('settledSuccessfully')
    expect(JSON.stringify(prepared)).not.toContain('1111')

    const result = await prepared.execute(executionInput())
    expect(result).toMatchObject({
      disposition: 'submitted',
      kind: 'refund',
      processorEnvironment: 'production',
      responseTransactionId: CHILD_ID,
      requestSha256: prepared.requestSha256,
      responseSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    expect(JSON.stringify(result)).not.toContain('1111')
    expect(fetchMock.mock.calls.map(row => row[0])).toEqual([
      'https://api.authorize.net/xml/v1/request.api',
      'https://api.authorize.net/xml/v1/request.api',
    ])
    const refundWire = String(
      (fetchMock.mock.calls[1]?.[1] as RequestInit).body,
    )
    expect(JSON.parse(refundWire)).toEqual({
      createTransactionRequest: {
        merchantAuthentication: {
          name: 'fixture-login',
          transactionKey: 'fixture-transaction-key',
        },
        refId: ATTEMPT_ID,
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
          refTransId: PARENT_ID,
          order: {
            invoiceNumber: ATTEMPT_ID,
            description: 'TradeSea reset restitution',
          },
        },
      },
    })
    const orderedFields = [
      '"transactionType"',
      '"amount"',
      '"currencyCode"',
      '"payment"',
      '"refTransId"',
      '"order"',
    ].map(field => refundWire.indexOf(field))
    expect(orderedFields.every(index => index >= 0)).toBe(true)
    expect(orderedFields).toEqual([...orderedFields].sort((a, b) => a - b))
  })

  it('does not cross the processor boundary when the durable begin permit loses', async () => {
    mocks.begin.mockResolvedValue(null)
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(apiResponse(parentDetails()))
    vi.stubGlobal('fetch', fetchMock)

    const prepared = await readyPlan('void')
    await expect(
      prepared.execute(executionInput()),
    ).resolves.toEqual({
      disposition: 'not_issued',
      kind: 'void',
      processorEnvironment: 'sandbox',
      attemptId: ATTEMPT_ID,
      parentTransactionId: PARENT_ID,
      requestSha256: prepared.requestSha256,
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rejects padded execution authority before begin and keeps the plan usable', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(apiResponse(parentDetails()))
      .mockResolvedValueOnce(apiResponse(acceptedResponse('void')))
    vi.stubGlobal('fetch', fetchMock)

    const prepared = await readyPlan('void')
    for (const invalid of [
      { ...executionInput(), intentId: ` ${INTENT_ID}` },
      { ...executionInput(), claimToken: `${CLAIM_TOKEN} ` },
      { ...executionInput(), claimedBy: ` ${CLAIMED_BY}` },
    ]) {
      await expect(prepared.execute(invalid)).rejects.toThrow(
        /^tradesea_reset_authnet_adapter:execution_/,
      )
    }
    expect(mocks.begin).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    authorizePrepared('void')
    await expect(
      prepared.execute(executionInput()),
    ).resolves.toMatchObject({
      disposition: 'submitted',
      kind: 'void',
    })
    expect(mocks.begin).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('refuses a crossed database permit before processor I/O', async () => {
    mocks.begin.mockImplementation(async input => ({
      ...permit('void'),
      amountCents: AMOUNT_CENTS + 1,
      requestSha256: input.requestSha256,
    }))
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(apiResponse(parentDetails()))
    vi.stubGlobal('fetch', fetchMock)

    const prepared = await readyPlan('void')
    await expect(
      prepared.execute(executionInput()),
    ).rejects.toThrow(
      'tradesea_reset_authnet_adapter:database_permit_mismatch',
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('preserves an outer Error/E00027 plus exact void code 3 as refusal evidence', async () => {
    authorizePrepared('void')
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(apiResponse(parentDetails()))
      .mockResolvedValueOnce(apiResponse(
        negativeResponse({ code: '3', outer: 'Error' }),
      ))
    vi.stubGlobal('fetch', fetchMock)

    const prepared = await readyPlan('void')
    const result = await prepared.execute(executionInput())

    expect(result).toMatchObject({
      disposition: 'void_not_approved',
      kind: 'void',
      processorEnvironment: 'sandbox',
      attemptId: ATTEMPT_ID,
      parentTransactionId: PARENT_ID,
      requestSha256: prepared.requestSha256,
      evidence: {
        id: expect.stringMatching(/^anvrsp_[0-9a-f]{64}$/),
        source: 'authnet_sync',
        eventType: 'authnet.sync.void.not_approved',
        responseCode: '3',
        responseTransactionId: null,
        reasonCode: '54',
        evidence: {},
      },
    })
    expect(JSON.stringify(result)).not.toContain(
      'The transaction was unsuccessful.',
    )
  })

  it('rejects a contradictory outer Error/code-2 void envelope as unknown after dispatch', async () => {
    authorizePrepared('void')
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(apiResponse(parentDetails()))
      .mockResolvedValueOnce(apiResponse(
        negativeResponse({ code: '2', outer: 'Error' }),
      ))
    vi.stubGlobal('fetch', fetchMock)

    const prepared = await readyPlan('void')
    let caught: unknown
    try {
      await prepared.execute(executionInput())
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(TradeseaResetAuthnetAdapterError)
    expect(caught).toMatchObject({
      code: 'void_refusal_evidence_invalid',
      moneyCallMayHaveCrossed: true,
    })
    expect(tradeseaResetAuthnetMoneyCallMayHaveCrossed(caught)).toBe(true)
  })

  it('rejects crossed parent identity in a void refusal after dispatch', async () => {
    authorizePrepared('void')
    const crossed = negativeResponse({
      code: '3',
      outer: 'Error',
    }) as Record<string, any>
    crossed.transactionResponse.refTransID = CHILD_ID
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(apiResponse(parentDetails()))
      .mockResolvedValueOnce(apiResponse(crossed))
    vi.stubGlobal('fetch', fetchMock)

    const prepared = await readyPlan('void')
    let caught: unknown
    try {
      await prepared.execute(executionInput())
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({
      code: 'response_parent_transaction_mismatch',
      moneyCallMayHaveCrossed: true,
    })
    expect(tradeseaResetAuthnetMoneyCallMayHaveCrossed(caught)).toBe(true)
  })

  it.each([
    {
      kind: 'refund' as const,
      status: 'settledSuccessfully',
      code: '2' as const,
      outer: 'Ok' as const,
      reviewReason: 'refund_not_approved',
    },
    {
      kind: 'refund' as const,
      status: 'settledSuccessfully',
      code: '3' as const,
      outer: 'Error' as const,
      reviewReason: 'refund_not_approved',
    },
    {
      kind: 'refund' as const,
      status: 'settledSuccessfully',
      code: '4' as const,
      outer: 'Ok' as const,
      reviewReason: 'refund_held_for_review',
    },
    {
      kind: 'void' as const,
      status: 'capturedPendingSettlement',
      code: '4' as const,
      outer: 'Ok' as const,
      reviewReason: 'void_held_for_review',
    },
  ])(
    'parks $kind response $code for review without fabricating settlement',
    async ({ kind, status, code, outer, reviewReason }) => {
      authorizePrepared(kind)
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(apiResponse(parentDetails(status)))
        .mockResolvedValueOnce(apiResponse(
          negativeResponse({ code, outer }),
        ))
      vi.stubGlobal('fetch', fetchMock)

      const prepared = await readyPlan(kind)
      await expect(
        prepared.execute(executionInput()),
      ).resolves.toMatchObject({
        disposition: 'needs_review',
        kind,
        responseCode: code,
        responseTransactionId: null,
        reasonCode: code === '4' ? '252' : '54',
        reviewReason,
        requestSha256: prepared.requestSha256,
        responseSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      })
    },
  )

  it.each([
    ['pendingFinalSettlement', 'wait', 'pending_final_settlement'],
    ['authorizedPendingCapture', 'needs_review', 'parent_status_not_reversible'],
    ['voided', 'needs_review', 'parent_status_not_reversible'],
    ['settlementError', 'needs_review', 'parent_status_not_reversible'],
    ['refundPendingSettlement', 'needs_review', 'parent_status_not_reversible'],
  ])(
    'does not issue against parent status %s',
    async (status, disposition, reason) => {
      const fetchMock = vi.fn().mockResolvedValue(
        apiResponse(parentDetails(status)),
      )
      vi.stubGlobal('fetch', fetchMock)

      await expect(
        prepareTradeseaResetAuthnetReversal({
          processorEnvironment: 'sandbox',
          attemptId: ATTEMPT_ID,
          parentTransactionId: PARENT_ID,
          merchantReferenceId: RESET_REFERENCE,
          amountCents: AMOUNT_CENTS,
        }),
      ).resolves.toMatchObject({
        disposition,
        parentTransactionStatus: status,
        reason,
        parentReadSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(mocks.begin).not.toHaveBeenCalled()
    },
  )

  it('rejects crossed or lossy parent reads before any claim or money call', async () => {
    const mutations: Array<
      [string, (details: Record<string, any>) => void]
    > = [
      ['transaction id', details => {
        details.transaction.transId = CHILD_ID
      }],
      ['numeric transaction id', details => {
        details.transaction.transId = Number(PARENT_ID)
      }],
      ['invoice', details => {
        details.transaction.order.invoiceNumber =
          'rsfedcba9876543210fe'
      }],
      ['transaction type', details => {
        details.transaction.transactionType = 'refundTransaction'
      }],
      ['response code', details => {
        details.transaction.responseCode = 2
      }],
      ['auth amount', details => {
        details.transaction.authAmount = '12.35'
      }],
      ['settle amount', details => {
        details.transaction.settleAmount = '0.01'
      }],
      ['currency', details => {
        details.transaction.currencyCode = 'EUR'
      }],
      ['outer response', details => {
        details.messages = apiMessage('Error')
      }],
    ]

    for (const [, mutate] of mutations) {
      const details = parentDetails()
      mutate(details)
      const fetchMock = vi.fn().mockResolvedValue(apiResponse(details))
      vi.stubGlobal('fetch', fetchMock)

      await expect(
        prepareTradeseaResetAuthnetReversal({
          processorEnvironment: 'sandbox',
          attemptId: ATTEMPT_ID,
          parentTransactionId: PARENT_ID,
          merchantReferenceId: RESET_REFERENCE,
          amountCents: AMOUNT_CENTS,
        }),
      ).rejects.toThrow(/^tradesea_reset_authnet_adapter:/)
    }
    expect(mocks.begin).not.toHaveBeenCalled()
  })

  it('requires exact batch and masked-card proof before planning a refund', async () => {
    const mutations: Array<(details: Record<string, any>) => void> = [
      details => {
        delete details.transaction.batch
      },
      details => {
        details.transaction.batch.settlementState = 'settlementError'
      },
      details => {
        details.transaction.batch.batchId = 123456789
      },
      details => {
        details.transaction.batch.settlementTimeUTC =
          '2026-07-31 01:02:03'
      },
      details => {
        details.transaction.payment.creditCard.cardNumber =
          '4111111111111111'
      },
      details => {
        delete details.transaction.payment
      },
      details => {
        details.transaction.settleAmount = '12.33'
      },
    ]

    for (const mutate of mutations) {
      const details = parentDetails('settledSuccessfully')
      mutate(details)
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(apiResponse(details)),
      )
      await expect(
        prepareTradeseaResetAuthnetReversal({
          processorEnvironment: 'sandbox',
          attemptId: ATTEMPT_ID,
          parentTransactionId: PARENT_ID,
          merchantReferenceId: RESET_REFERENCE,
          amountCents: AMOUNT_CENTS,
        }),
      ).rejects.toThrow(/^tradesea_reset_authnet_adapter:/)
    }
  })

  it('validates identity, environment, and credentials before network I/O', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    for (const invalid of [
      {
        attemptId: 'TSRR0123456789ABCDEF',
        parentTransactionId: PARENT_ID,
        merchantReferenceId: RESET_REFERENCE,
        amountCents: AMOUNT_CENTS,
      },
      {
        attemptId: ATTEMPT_ID,
        parentTransactionId: '0',
        merchantReferenceId: RESET_REFERENCE,
        amountCents: AMOUNT_CENTS,
      },
      {
        attemptId: ATTEMPT_ID,
        parentTransactionId: PARENT_ID,
        merchantReferenceId: 'reset-reference',
        amountCents: AMOUNT_CENTS,
      },
      {
        attemptId: ATTEMPT_ID,
        parentTransactionId: PARENT_ID,
        merchantReferenceId: RESET_REFERENCE,
        amountCents: 12.34,
      },
    ]) {
      await expect(
        prepareTradeseaResetAuthnetReversal({
          processorEnvironment: 'sandbox',
          ...invalid,
        }),
      ).rejects.toThrow(/^tradesea_reset_authnet_adapter:/)
    }

    delete process.env.AUTHNET_SANDBOX
    await expect(
      prepareTradeseaResetAuthnetReversal({
        processorEnvironment: 'sandbox',
        attemptId: ATTEMPT_ID,
        parentTransactionId: PARENT_ID,
        merchantReferenceId: RESET_REFERENCE,
        amountCents: AMOUNT_CENTS,
      }),
    ).rejects.toThrow('AUTHNET_SANDBOX_must_be_exact')

    process.env.AUTHNET_SANDBOX = 'false'
    await expect(
      prepareTradeseaResetAuthnetReversal({
        processorEnvironment: 'sandbox',
        attemptId: ATTEMPT_ID,
        parentTransactionId: PARENT_ID,
        merchantReferenceId: RESET_REFERENCE,
        amountCents: AMOUNT_CENTS,
      }),
    ).rejects.toThrow('configured_environment_mismatch')

    process.env.AUTHNET_SANDBOX = 'true'
    delete process.env.AUTHNET_TRANSACTION_KEY
    await expect(
      prepareTradeseaResetAuthnetReversal({
        processorEnvironment: 'sandbox',
        attemptId: ATTEMPT_ID,
        parentTransactionId: PARENT_ID,
        merchantReferenceId: RESET_REFERENCE,
        amountCents: AMOUNT_CENTS,
      }),
    ).rejects.toThrow('merchant_authentication_missing')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['non-json', () => apiResponse('<html>maintenance</html>')],
    ['http', () => apiResponse({ error: true }, 503)],
    [
      'declared oversize',
      () => apiResponse('{}', 200, {
        'Content-Length': '1048577',
      }),
    ],
    ['array envelope', () => apiResponse([])],
  ])(
    'fails a read-only %s response without marking money uncertain',
    async (_label, makeResponse) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(makeResponse()),
      )
      let caught: unknown
      try {
        await prepareTradeseaResetAuthnetReversal({
          processorEnvironment: 'sandbox',
          attemptId: ATTEMPT_ID,
          parentTransactionId: PARENT_ID,
          merchantReferenceId: RESET_REFERENCE,
          amountCents: AMOUNT_CENTS,
        })
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(TradeseaResetAuthnetAdapterError)
      expect(
        tradeseaResetAuthnetMoneyCallMayHaveCrossed(caught),
      ).toBe(false)
    },
  )

  it('distinguishes read failure from unknown outcome after a durable begin', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('network down')),
    )
    let readError: unknown
    try {
      await prepareTradeseaResetAuthnetReversal({
        processorEnvironment: 'sandbox',
        attemptId: ATTEMPT_ID,
        parentTransactionId: PARENT_ID,
        merchantReferenceId: RESET_REFERENCE,
        amountCents: AMOUNT_CENTS,
      })
    } catch (error) {
      readError = error
    }
    expect(
      tradeseaResetAuthnetMoneyCallMayHaveCrossed(readError),
    ).toBe(false)

    authorizePrepared('void')
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(apiResponse(parentDetails()))
      .mockRejectedValueOnce(new TypeError('response lost'))
    vi.stubGlobal('fetch', fetchMock)
    const prepared = await readyPlan('void')
    let executionError: unknown
    try {
      await prepared.execute(executionInput())
    } catch (error) {
      executionError = error
    }
    expect(executionError).toMatchObject({
      code: 'transport_failed',
      moneyCallMayHaveCrossed: true,
    })
    expect(
      tradeseaResetAuthnetMoneyCallMayHaveCrossed(executionError),
    ).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('rejects crossed approved responses after begin and never retries', async () => {
    const mutations: Array<
      ['void' | 'refund', (response: Record<string, any>) => void]
    > = [
      ['void', response => {
        response.refId = 'tsrrfedcba9876543210'
      }],
      ['void', response => {
        response.transactionResponse.transId = CHILD_ID
      }],
      ['refund', response => {
        response.transactionResponse.transId = PARENT_ID
      }],
      ['refund', response => {
        response.transactionResponse.refTransID = CHILD_ID
      }],
      ['refund', response => {
        response.transactionResponse.refTransId = CHILD_ID
      }],
      ['refund', response => {
        response.transactionResponse.transId = Number(CHILD_ID)
      }],
      ['refund', response => {
        response.messages = apiMessage('Error')
      }],
    ]

    for (const [kind, mutate] of mutations) {
      authorizePrepared(kind)
      const accepted = acceptedResponse(kind) as Record<string, any>
      mutate(accepted)
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(apiResponse(parentDetails(
          kind === 'void'
            ? 'capturedPendingSettlement'
            : 'settledSuccessfully',
        )))
        .mockResolvedValueOnce(apiResponse(accepted))
      vi.stubGlobal('fetch', fetchMock)

      const prepared = await readyPlan(kind)
      let caught: unknown
      try {
        await prepared.execute(executionInput())
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(TradeseaResetAuthnetAdapterError)
      expect(
        tradeseaResetAuthnetMoneyCallMayHaveCrossed(caught),
      ).toBe(true)
      expect(fetchMock).toHaveBeenCalledTimes(2)
    }
  })

  it('normalizes only the exact separately committed settled-parent probe', async () => {
    const fetchMock = vi.fn().mockResolvedValue(apiResponse(
      parentDetails('settledSuccessfully'),
    ))
    vi.stubGlobal('fetch', fetchMock)
    const probe = {
      id: PROBE_ID,
      intentId: INTENT_ID,
      attemptId: ATTEMPT_ID,
      processorEnvironment: 'sandbox' as const,
      parentTransactionId: PARENT_ID,
      merchantReferenceId: RESET_REFERENCE,
      amountCents: AMOUNT_CENTS,
      currency: 'usd' as const,
      startedAt: '2026-07-31T01:02:04.000Z',
    }

    await expect(
      readTradeseaResetAuthnetSettledParentEvidence({ probe }),
    ).resolves.toMatchObject({
      id: expect.stringMatching(/^anstl_[0-9a-f]{64}$/),
      probeId: PROBE_ID,
      processorEnvironment: 'sandbox',
      source: 'authnet_reporting',
      eventType: 'authnet.reporting.parent.settled',
      transactionId: PARENT_ID,
      merchantReferenceId: RESET_REFERENCE,
      transactionType: 'authCaptureTransaction',
      transactionStatus: 'settledSuccessfully',
      responseCode: 1,
      amountCents: AMOUNT_CENTS,
      currency: 'usd',
      batchId: '123456789',
      evidence: {},
    })
    expect(JSON.parse(String(
      (fetchMock.mock.calls[0]?.[1] as RequestInit).body,
    ))).toEqual({
      getTransactionDetailsRequest: {
        merchantAuthentication: {
          name: 'fixture-login',
          transactionKey: 'fixture-transaction-key',
        },
        transId: PARENT_ID,
      },
    })
  })

  it('rejects a crossed or uncommitted settled-parent probe before state reduction', async () => {
    const probe = {
      id: PROBE_ID,
      intentId: INTENT_ID,
      attemptId: ATTEMPT_ID,
      processorEnvironment: 'sandbox' as const,
      parentTransactionId: PARENT_ID,
      merchantReferenceId: RESET_REFERENCE,
      amountCents: AMOUNT_CENTS,
      currency: 'usd' as const,
      startedAt: '2026-07-31T01:02:04.000Z',
    }
    const crossed = parentDetails('settledSuccessfully')
    crossed.transaction.order.invoiceNumber =
      'rsfedcba9876543210fe'
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(apiResponse(crossed)),
    )
    await expect(
      readTradeseaResetAuthnetSettledParentEvidence({ probe }),
    ).rejects.toThrow('settled_parent_evidence_mismatch')

    const wrongCurrency = parentDetails('settledSuccessfully')
    wrongCurrency.transaction.currencyCode = 'EUR'
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(apiResponse(wrongCurrency)),
    )
    await expect(
      readTradeseaResetAuthnetSettledParentEvidence({ probe }),
    ).rejects.toThrow('settled_parent_evidence_invalid')

    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(
      readTradeseaResetAuthnetSettledParentEvidence({
        probe: {
          ...probe,
          id: 'anprb_not_committed',
        },
      }),
    ).rejects.toThrow('probe_permit_invalid')
    for (const invalidPermit of [
      { ...probe, intentId: '' },
      { ...probe, intentId: ` ${probe.intentId}` },
      { ...probe, startedAt: '2026-07-31 01:02:04' },
    ]) {
      await expect(
        readTradeseaResetAuthnetSettledParentEvidence({
          probe: invalidPermit,
        }),
      ).rejects.toThrow(/^tradesea_reset_authnet_adapter:/)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
