import { describe, expect, it } from 'vitest'

import {
  deriveAuthnetSettledChargeEvidenceId,
  deriveAuthnetVoidRefusalEvidenceId,
  normalizeAuthnetSettledChargeEvidence,
  normalizeAuthnetVoidRefusalEvidence,
} from '@/lib/authnet-void-no-effect-evidence'

const ATTEMPT_ID = 'tsrr0123456789abcdef'
const OTHER_ATTEMPT_ID = 'tsrrfedcba9876543210'
const REQUEST_SHA = 'a'.repeat(64)
const PROBE_ID = `anprb_${'b'.repeat(32)}`
const TRANSACTION_ID = '60027744000'
const MERCHANT_REFERENCE_ID = 'rs0123456789abcdef01'

function refusalResponse(
  responseCode: '2' | '3' | 2 | 3 = '2',
): Record<string, unknown> {
  return {
    messages: {
      resultCode: 'Ok',
      message: [{ code: 'I00001', text: 'Successful.' }],
    },
    refId: ATTEMPT_ID,
    transactionResponse: {
      responseCode,
      transId: '0',
      errors: [{
        errorCode: '11',
        errorText: 'A duplicate transaction has been submitted.',
      }],
    },
  }
}

function refusalInput(
  response = refusalResponse(),
) {
  return {
    processorEnvironment: 'sandbox' as const,
    attemptId: ATTEMPT_ID,
    requestSha256: REQUEST_SHA,
    createTransactionResponse: response,
  }
}

function settledDetails(): Record<string, unknown> {
  return {
    messages: {
      resultCode: 'Ok',
      message: [{ code: 'I00001', text: 'Successful.' }],
    },
    transaction: {
      transId: TRANSACTION_ID,
      transactionType: 'authCaptureTransaction',
      transactionStatus: 'settledSuccessfully',
      responseCode: 1,
      authAmount: '12.3400',
      settleAmount: 12.34,
      currencyCode: 'USD',
      order: {
        invoiceNumber: MERCHANT_REFERENCE_ID,
      },
      batch: {
        batchId: '123456789',
        settlementState: 'settledSuccessfully',
        settlementTimeUTC: '2026-07-31T01:02:03.456789Z',
      },
    },
  }
}

function settledInput(
  details = settledDetails(),
) {
  return {
    processorEnvironment: 'production' as const,
    probeId: PROBE_ID,
    transactionDetailsResponse: details,
  }
}

describe('Authorize.net void-refusal evidence normalization', () => {
  it.each([
    ['2', 'errors'],
    [2, 'errors'],
    ['3', 'messages'],
    [3, 'messages'],
  ] as const)(
    'accepts definitive refusal code %s with one exact %s reason',
    (responseCode, reasonContainer) => {
      const response = refusalResponse(responseCode)
      const transaction = response.transactionResponse as Record<
        string,
        unknown
      >
      delete transaction.errors
      transaction[reasonContainer] = reasonContainer === 'errors'
        ? [{
            errorCode: '11',
            errorText: 'The transaction was declined.',
          }]
        : [{
            code: '33',
            description: 'Invoice Number is required.',
          }]

      const result = normalizeAuthnetVoidRefusalEvidence(
        refusalInput(response),
      )

      expect(result).toEqual({
        id: expect.stringMatching(/^anvrsp_[0-9a-f]{64}$/),
        processorEnvironment: 'sandbox',
        source: 'authnet_sync',
        eventType: 'authnet.sync.void.not_approved',
        attemptId: ATTEMPT_ID,
        requestSha256: REQUEST_SHA,
        responseCode: String(responseCode),
        responseTransactionId: null,
        reasonCode: reasonContainer === 'errors' ? '11' : '33',
        responseSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        evidence: {},
      })
      expect(result.id).toBe(deriveAuthnetVoidRefusalEvidenceId(result))
    },
  )

  it('accepts an exact code-3 refusal inside the documented API Error envelope', () => {
    const response = refusalResponse('3')
    response.messages = {
      resultCode: 'Error',
      message: [{
        code: 'E00027',
        text: 'The transaction was unsuccessful.',
      }],
    }
    response.transactionResponse = {
      responseCode: '3',
      transId: '0',
      errors: [{
        errorCode: '16',
        errorText: 'The transaction cannot be found.',
      }],
    }

    const result = normalizeAuthnetVoidRefusalEvidence(
      refusalInput(response),
    )

    expect(result.responseCode).toBe('3')
    expect(result.reasonCode).toBe('16')
    expect(result.responseTransactionId).toBeNull()
  })

  it('rejects an API Error envelope that conflicts with a code-2 decline', () => {
    const response = refusalResponse('2')
    response.messages = {
      resultCode: 'Error',
      message: [{
        code: 'E00027',
        text: 'The transaction was unsuccessful.',
      }],
    }

    expect(() => normalizeAuthnetVoidRefusalEvidence(
      refusalInput(response),
    )).toThrow(
      'authnet_void_no_effect:response_envelope_conflicts_with_refusal',
    )
  })

  it.each([undefined, null, '', '0', 0])(
    'normalizes the documented no-transaction sentinel %s to null',
    (transId) => {
      const response = refusalResponse()
      ;(
        response.transactionResponse as Record<string, unknown>
      ).transId = transId

      expect(
        normalizeAuthnetVoidRefusalEvidence(
          refusalInput(response),
        ).responseTransactionId,
      ).toBeNull()
    },
  )

  it('retains an exact positive string transaction ID without numeric coercion', () => {
    const response = refusalResponse()
    ;(
      response.transactionResponse as Record<string, unknown>
    ).transId = '60027744000'

    expect(
      normalizeAuthnetVoidRefusalEvidence(
        refusalInput(response),
      ).responseTransactionId,
    ).toBe('60027744000')
  })

  it.each([1, '1', 4, '4', '0', 0, [2], { toString: () => '2' }])(
    'rejects non-refusal or coercible response code %j',
    (responseCode) => {
      const response = refusalResponse()
      ;(
        response.transactionResponse as Record<string, unknown>
      ).responseCode = responseCode

      expect(() => normalizeAuthnetVoidRefusalEvidence(
        refusalInput(response),
      )).toThrow(
        'authnet_void_no_effect:response_not_definitive_refusal',
      )
    },
  )

  it('rejects malformed envelopes and crossed attempt identity', () => {
    for (const response of [
      null,
      [],
      {},
      { messages: { resultCode: 'Error' } },
      {
        ...refusalResponse(),
        messages: { resultCode: 'Unknown' },
      },
      {
        ...refusalResponse(),
        refId: OTHER_ATTEMPT_ID,
      },
      {
        ...refusalResponse(),
        transactionResponse: null,
      },
    ]) {
      expect(() => normalizeAuthnetVoidRefusalEvidence(
        refusalInput(response as Record<string, unknown>),
      )).toThrow(/^authnet_void_no_effect:/)
    }

    expect(() => normalizeAuthnetVoidRefusalEvidence({
      ...refusalInput(),
      attemptId: ATTEMPT_ID.toUpperCase(),
    })).toThrow('authnet_void_no_effect:attempt_id_invalid')
    expect(() => normalizeAuthnetVoidRefusalEvidence({
      ...refusalInput(),
      requestSha256: 'A'.repeat(64),
    })).toThrow('authnet_void_no_effect:request_sha256_invalid')
    expect(() => normalizeAuthnetVoidRefusalEvidence({
      ...refusalInput(),
      processorEnvironment: 'staging' as any,
    })).toThrow('authnet_void_no_effect:environment_invalid')
  })

  it('requires exactly one unambiguous, numeric, trimmed refusal reason', () => {
    const mutations = [
      (transaction: Record<string, unknown>) => {
        transaction.errors = []
      },
      (transaction: Record<string, unknown>) => {
        transaction.errors = [
          { errorCode: '11', errorText: 'First.' },
          { errorCode: '12', errorText: 'Second.' },
        ]
      },
      (transaction: Record<string, unknown>) => {
        transaction.messages = [
          { code: '11', description: 'Also present.' },
        ]
      },
      (transaction: Record<string, unknown>) => {
        transaction.errors = [{
          errorCode: 'E00027',
          errorText: 'Not a transaction reason code.',
        }]
      },
      (transaction: Record<string, unknown>) => {
        transaction.errors = [{
          errorCode: '11',
          errorText: ' padded ',
        }]
      },
      (transaction: Record<string, unknown>) => {
        transaction.errors = [{
          errorCode: '11',
          errorText: '',
        }]
      },
    ]

    for (const mutate of mutations) {
      const response = refusalResponse()
      mutate(
        response.transactionResponse as Record<string, unknown>,
      )
      expect(() => normalizeAuthnetVoidRefusalEvidence(
        refusalInput(response),
      )).toThrow(/^authnet_void_no_effect:/)
    }
  })

  it.each([
    1,
    Number.MAX_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER + 1,
    1.1,
    -1,
    '01',
    '1e3',
    '123456789012345678901',
    {},
  ])(
    'rejects unsafe or non-canonical positive transaction ID %j',
    (transId) => {
      const response = refusalResponse()
      ;(
        response.transactionResponse as Record<string, unknown>
      ).transId = transId

      expect(() => normalizeAuthnetVoidRefusalEvidence(
        refusalInput(response),
      )).toThrow(
        'authnet_void_no_effect:response_transaction_id_invalid',
      )
    },
  )

  it('derives stable IDs from the normalized projection and changes them on identity changes', () => {
    const first = normalizeAuthnetVoidRefusalEvidence(
      refusalInput(),
    )
    const replay = normalizeAuthnetVoidRefusalEvidence(
      refusalInput(structuredClone(refusalResponse())),
    )
    const production = normalizeAuthnetVoidRefusalEvidence({
      ...refusalInput(),
      processorEnvironment: 'production',
    })

    expect(replay).toEqual(first)
    expect(production.id).not.toBe(first.id)
    expect(production.responseSha256).toBe(first.responseSha256)
  })

  it('emits only a redacted canonical projection', () => {
    const response = refusalResponse()
    ;(response as any).customerEmail = 'trader@example.test'
    ;(response.transactionResponse as any).accountNumber =
      'XXXX1111'

    const serialized = JSON.stringify(
      normalizeAuthnetVoidRefusalEvidence(refusalInput(response)),
    )

    expect(serialized).not.toContain('trader@example.test')
    expect(serialized).not.toContain('XXXX1111')
    expect(JSON.parse(serialized).evidence).toEqual({})
  })
})

describe('Authorize.net settled-parent evidence normalization', () => {
  it('normalizes exact settled auth/capture identity and cents', () => {
    const result = normalizeAuthnetSettledChargeEvidence(
      settledInput(),
    )

    expect(result).toEqual({
      id: expect.stringMatching(/^anstl_[0-9a-f]{64}$/),
      probeId: PROBE_ID,
      processorEnvironment: 'production',
      source: 'authnet_reporting',
      eventType: 'authnet.reporting.parent.settled',
      transactionId: TRANSACTION_ID,
      merchantReferenceId: MERCHANT_REFERENCE_ID,
      transactionType: 'authCaptureTransaction',
      transactionStatus: 'settledSuccessfully',
      responseCode: 1,
      amountCents: 1234,
      currency: 'usd',
      batchId: '123456789',
      batchSettlementTime: '2026-07-31T01:02:03.456789Z',
      payloadSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      evidence: {},
    })
    expect(result.id).toBe(
      deriveAuthnetSettledChargeEvidenceId(result),
    )
  })

  it('is deterministic across equivalent API amount and response-code encodings', () => {
    const first = normalizeAuthnetSettledChargeEvidence(
      settledInput(),
    )
    const equivalent = settledDetails()
    const transaction = equivalent.transaction as Record<
      string,
      unknown
    >
    transaction.authAmount = 12.34
    transaction.settleAmount = '12.3400'
    transaction.responseCode = '1'
    const second = normalizeAuthnetSettledChargeEvidence(
      settledInput(equivalent),
    )

    expect(second).toEqual(first)
  })

  it('binds explicit currency to USD and treats only absence as the documented default', () => {
    const explicit = normalizeAuthnetSettledChargeEvidence(
      settledInput(),
    )
    const absent = settledDetails()
    delete (absent.transaction as Record<string, unknown>).currencyCode
    expect(normalizeAuthnetSettledChargeEvidence(
      settledInput(absent),
    )).toEqual(explicit)

    for (const currencyCode of ['EUR', 'usd', '', null, 840]) {
      const crossed = settledDetails()
      ;(crossed.transaction as any).currencyCode = currencyCode
      expect(() => normalizeAuthnetSettledChargeEvidence(
        settledInput(crossed),
      )).toThrow('authnet_void_no_effect:currency_invalid')
    }
  })

  it.each([
    ['transaction type', (tx: any) => {
      tx.transactionType = 'refundTransaction'
    }, 'transaction_type_invalid'],
    ['transaction status', (tx: any) => {
      tx.transactionStatus = 'capturedPendingSettlement'
    }, 'transaction_not_settled'],
    ['response code', (tx: any) => {
      tx.responseCode = 2
    }, 'transaction_response_not_approved'],
    ['batch state', (tx: any) => {
      tx.batch.settlementState = 'settlementError'
    }, 'settled_batch_invalid'],
    ['amount mismatch', (tx: any) => {
      tx.settleAmount = '12.35'
    }, 'amount_fields_conflict'],
  ])(
    'rejects crossed or nonterminal %s evidence',
    (_label, mutate, errorCode) => {
      const details = settledDetails()
      mutate(details.transaction)

      expect(() => normalizeAuthnetSettledChargeEvidence(
        settledInput(details),
      )).toThrow(`authnet_void_no_effect:${errorCode}`)
    },
  )

  it('rejects malformed transaction, reference, batch, and probe identities', () => {
    const cases: Array<[
      (details: Record<string, any>) => void,
      string,
    ]> = [
      [
        (details) => {
          details.transaction.transId = 60027744000
        },
        'transaction_id_invalid',
      ],
      [
        (details) => {
          details.transaction.transId = '0'
        },
        'transaction_id_invalid',
      ],
      [
        (details) => {
          details.transaction.order.invoiceNumber =
            'purchase-reference'
        },
        'merchant_reference_id_invalid',
      ],
      [
        (details) => {
          details.transaction.batch.batchId = 123456789
        },
        'batch_id_invalid',
      ],
      [
        (details) => {
          details.transaction.batch = null
        },
        'settled_batch_invalid',
      ],
    ]

    for (const [mutate, errorCode] of cases) {
      const details = settledDetails() as Record<string, any>
      mutate(details)
      expect(() => normalizeAuthnetSettledChargeEvidence(
        settledInput(details),
      )).toThrow(`authnet_void_no_effect:${errorCode}`)
    }

    expect(() => normalizeAuthnetSettledChargeEvidence({
      ...settledInput(),
      probeId: `anprb_${'B'.repeat(32)}`,
    })).toThrow('authnet_void_no_effect:probe_id_invalid')
  })

  it.each([
    '12.3410',
    '1e2',
    0.30000000000000004,
    0,
    '-1.00',
    '21474836.48',
  ])('rejects unsafe or non-cent amount %j', (authAmount) => {
    const details = settledDetails()
    ;(details.transaction as any).authAmount = authAmount

    expect(() => normalizeAuthnetSettledChargeEvidence(
      settledInput(details),
    )).toThrow(/^authnet_void_no_effect:auth_amount_invalid/)
  })

  it.each([
    '2026-02-30T01:02:03Z',
    '2026-07-31T01:02:03-00:00',
    '2026-07-31 01:02:03Z',
    '2026-07-31T01:02:03.12345678Z',
    1_786_153_323,
  ])('rejects non-exact settlement time %j', (settlementTimeUTC) => {
    const details = settledDetails()
    ;(
      (details.transaction as any).batch
    ).settlementTimeUTC = settlementTimeUTC

    expect(() => normalizeAuthnetSettledChargeEvidence(
      settledInput(details),
    )).toThrow(
      'authnet_void_no_effect:batch_settlement_time_invalid',
    )
  })

  it('does not accept caller timestamps as proof freshness or bind them into the evidence ID', () => {
    const first = normalizeAuthnetSettledChargeEvidence(
      settledInput(),
    )
    const forgedInput = {
      ...settledInput(structuredClone(settledDetails())),
      observedAt: '2099-01-01T00:00:00Z',
      probeStartedAt: '2000-01-01T00:00:00Z',
    }
    ;(forgedInput.transactionDetailsResponse as any)
      .transaction.submitTimeUTC = '1999-01-01T00:00:00Z'

    const second = normalizeAuthnetSettledChargeEvidence(
      forgedInput,
    )

    expect(second).toEqual(first)
    expect(second).not.toHaveProperty('observedAt')
    expect(second).not.toHaveProperty('probeStartedAt')
    expect(second).not.toHaveProperty('submitTimeUTC')
  })

  it('changes deterministic identity for a different probe, parent, or merchant reference', () => {
    const first = normalizeAuthnetSettledChargeEvidence(
      settledInput(),
    )
    const differentProbe = normalizeAuthnetSettledChargeEvidence({
      ...settledInput(),
      probeId: `anprb_${'c'.repeat(32)}`,
    })
    const differentParentDetails = settledDetails()
    ;(differentParentDetails.transaction as any).transId =
      '60027744001'
    const differentParent = normalizeAuthnetSettledChargeEvidence(
      settledInput(differentParentDetails),
    )
    const differentReferenceDetails = settledDetails()
    ;(
      differentReferenceDetails.transaction as any
    ).order.invoiceNumber = 'rsfedcba9876543210ab'
    const differentReference =
      normalizeAuthnetSettledChargeEvidence(
        settledInput(differentReferenceDetails),
      )

    expect(new Set([
      first.id,
      differentProbe.id,
      differentParent.id,
      differentReference.id,
    ])).toHaveLength(4)
  })

  it('emits no reporting extras or customer/payment data', () => {
    const details = settledDetails()
    ;(details.transaction as any).customer = {
      email: 'trader@example.test',
    }
    ;(details.transaction as any).payment = {
      creditCard: { cardNumber: 'XXXX1111' },
    }

    const serialized = JSON.stringify(
      normalizeAuthnetSettledChargeEvidence(
        settledInput(details),
      ),
    )

    expect(serialized).not.toContain('trader@example.test')
    expect(serialized).not.toContain('XXXX1111')
    expect(JSON.parse(serialized).evidence).toEqual({})
  })
})
