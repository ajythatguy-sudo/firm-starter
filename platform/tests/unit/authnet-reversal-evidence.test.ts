import crypto from 'node:crypto'

import { describe, expect, it } from 'vitest'

import {
  normalizeAuthnetReversalEvidence,
} from '@/lib/authnet-reversal-evidence'
import type {
  TradeseaResetProcessorObservation,
} from '@/lib/tradesea-reset-refund'

const ATTEMPT_ID = 'tsrr0123456789abcdef'
const OTHER_ATTEMPT_ID = 'tsrrfedcba9876543210'
const PARENT_ID = '60027744000'
const REFUND_ID = '60027744829'
const NOTIFICATION_ID = 'e5afba4c-a3c8-4085-afdf-99596cdacf90'
const SIGNATURE_KEY =
  '000102030405060708090a0b0c0d0e0f'
  + '101112131415161718191a1b1c1d1e1f'
  + '202122232425262728292a2b2c2d2e2f'
  + '303132333435363738393a3b3c3d3e3f'

function signature(rawBody: Uint8Array): string {
  return `sha512=${crypto
    .createHmac('sha512', Buffer.from(SIGNATURE_KEY, 'hex'))
    .update(rawBody)
    .digest('hex')}`
}

function refundDetails(): Record<string, unknown> {
  return {
    messages: {
      resultCode: 'Ok',
      message: [{ code: 'I00001', text: 'Successful.' }],
    },
    transaction: {
      transId: REFUND_ID,
      refTransId: PARENT_ID,
      transactionType: 'refundTransaction',
      transactionStatus: 'refundSettledSuccessfully',
      responseCode: 1,
      submitTimeUTC: '2026-07-30T12:34:56.789Z',
      authAmount: '12.3400',
      settleAmount: 12.34,
      requestedAmount: '12.34',
      order: { invoiceNumber: ATTEMPT_ID },
      batch: {
        batchId: '123456789',
        settlementState: 'settledSuccessfully',
        settlementTimeUTC: '2026-07-31T01:02:03.456789Z',
      },
    },
  }
}

function refundEvent(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    notificationId: NOTIFICATION_ID,
    eventType: 'net.authorize.payment.refund.created',
    eventDate: '2026-07-30T12:34:56.789123Z',
    webhookId: '56872c2d-c0fb-4d5d-81fb-f34ac45547a3',
    payload: {
      responseCode: 1,
      authAmount: 12.34,
      entityName: 'transaction',
      id: REFUND_ID,
      merchantReferenceId: ATTEMPT_ID,
    },
    ...overrides,
  }
}

function webhookInput(
  event: Record<string, unknown> = refundEvent(),
  details: unknown = refundDetails(),
) {
  const rawBody = Buffer.from(JSON.stringify(event), 'utf8')
  return {
    source: 'authnet_webhook' as const,
    environment: 'sandbox' as const,
    rawBody,
    signatureHeader: signature(rawBody),
    signatureKey: SIGNATURE_KEY,
    transactionDetailsResponse: details,
  }
}

function webhookInputFromBytes(
  rawBody: Uint8Array,
  details: unknown = refundDetails(),
) {
  return {
    source: 'authnet_webhook' as const,
    environment: 'sandbox' as const,
    rawBody,
    signatureHeader: signature(rawBody),
    signatureKey: SIGNATURE_KEY,
    transactionDetailsResponse: details,
  }
}

function reportingInput(
  details: unknown = refundDetails(),
) {
  return {
    source: 'authnet_reporting' as const,
    environment: 'production' as const,
    reversalKind: 'refund' as const,
    transactionDetailsResponse: details,
  }
}

describe('strict Authorize.net reversal evidence normalization', () => {
  it('normalizes a signed refund event only when full detail identity is terminal', () => {
    const input = webhookInput()
    const result = normalizeAuthnetReversalEvidence(input)
    const ledgerCompatible: TradeseaResetProcessorObservation =
      result

    expect(ledgerCompatible).toEqual({
      id: expect.stringMatching(/^anobs_[0-9a-f]{64}$/),
      source: 'authnet_webhook',
      sourceEventId: `sandbox:${NOTIFICATION_ID}`,
      eventType: 'net.authorize.payment.refund.created',
      transactionId: REFUND_ID,
      parentTransactionId: PARENT_ID,
      merchantReferenceId: ATTEMPT_ID,
      transactionType: 'refundTransaction',
      transactionStatus: 'refundSettledSuccessfully',
      amountCents: 1234,
      currency: 'usd',
      payloadSha256: crypto
        .createHash('sha256')
        .update(input.rawBody)
        .digest('hex'),
      evidence: {},
      sourceObservedAt: '2026-07-30T12:34:56.789123Z',
      processorEnvironment: 'sandbox',
    })
  })

  it('normalizes a signed void without inventing a child transaction or detail refId', () => {
    const event = {
      notificationId: 'a13b978b-d6f3-48cd-9c0f-e2c9d8ab6356',
      eventType: 'net.authorize.payment.void.created',
      eventDate: '2026-07-30T13:00:00Z',
      payload: {
        responseCode: '1',
        authAmount: 0,
        entityName: 'transaction',
        id: PARENT_ID,
        merchantReferenceId: ATTEMPT_ID,
      },
    }
    const details = {
      messages: { resultCode: 'Ok' },
      transaction: {
        transId: PARENT_ID,

        transactionType: 'authCaptureTransaction',
        transactionStatus: 'voided',
        responseCode: '1',
        authAmount: 12.34,
        settleAmount: '0.00',
        requestedAmount: '12.3400',
        submitTimeUTC: '2026-07-30T11:00:00Z',
        order: { invoiceNumber: 'purchase-reference' },
      },
    }

    const result = normalizeAuthnetReversalEvidence(
      webhookInput(event, details),
    )

    expect(result).toMatchObject({
      transactionId: PARENT_ID,
      parentTransactionId: PARENT_ID,
      merchantReferenceId: ATTEMPT_ID,
      transactionType: 'voidTransaction',
      transactionStatus: 'voided',
      amountCents: 1234,
      sourceObservedAt: '2026-07-30T13:00:00Z',
    })
    expect(result.sourceObservedAt).not.toBe(
      '2026-07-30T11:00:00Z',
    )
  })

  it('normalizes a settled reporting refund from an authoritative batch timestamp', () => {
    const first = normalizeAuthnetReversalEvidence(reportingInput())
    const wrapped = {
      getTransactionDetailsResponse: refundDetails(),
    }
    const second = normalizeAuthnetReversalEvidence(
      reportingInput(wrapped),
    )

    expect(first).toEqual(second)
    expect(first).toMatchObject({
      id: expect.stringMatching(/^anobs_[0-9a-f]{64}$/),
      source: 'authnet_reporting',
      sourceEventId: `production:refund:${REFUND_ID}:settled`,
      eventType: 'authnet.reporting.refund.settled',
      transactionId: REFUND_ID,
      parentTransactionId: PARENT_ID,
      merchantReferenceId: ATTEMPT_ID,
      amountCents: 1234,
      sourceObservedAt: '2026-07-31T01:02:03.456789Z',
      processorEnvironment: 'production',
      evidence: {},
    })
    expect(first.payloadSha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('refuses to fabricate a void attempt identity from reporting', () => {
    expect(() => normalizeAuthnetReversalEvidence({
      source: 'authnet_reporting',
      environment: 'production',
      reversalKind: 'void',
      transactionDetailsResponse: {
        messages: { resultCode: 'Ok' },
        transaction: {
          transId: PARENT_ID,
          transactionStatus: 'voided',
        },
      },
    })).toThrow(
      'authnet_reversal_evidence:void_reporting_identity_unavailable',
    )
  })

  it('rejects crossed webhook, invoice, child, and parent identities', () => {
    const wrongPayload = refundEvent({
      payload: {
        responseCode: 1,
        authAmount: 12.34,
        entityName: 'transaction',
        id: PARENT_ID,
        merchantReferenceId: ATTEMPT_ID,
      },
    })
    expect(() => normalizeAuthnetReversalEvidence(
      webhookInput(wrongPayload),
    )).toThrow('webhook_detail_transaction_mismatch')

    const wrongInvoice = refundDetails()
    ;(wrongInvoice.transaction as any).order.invoiceNumber =
      OTHER_ATTEMPT_ID
    expect(() => normalizeAuthnetReversalEvidence(
      webhookInput(refundEvent(), wrongInvoice),
    )).toThrow('invoice_reference_mismatch')

    const selfLinked = refundDetails()
    ;(selfLinked.transaction as any).refTransId = REFUND_ID
    expect(() => normalizeAuthnetReversalEvidence(
      reportingInput(selfLinked),
    )).toThrow('refund_child_transaction_invalid')
  })

  it('rejects nonterminal, crossed-type, and unapproved details', () => {
    for (const mutate of [
      (tx: any) => {
        tx.transactionStatus = 'refundPendingSettlement'
      },
      (tx: any) => {
        tx.transactionStatus = 'settlementError'
      },
      (tx: any) => {
        tx.transactionType = 'authCaptureTransaction'
      },
      (tx: any) => {
        tx.responseCode = 2
      },
    ]) {
      const details = refundDetails()
      mutate(details.transaction)
      expect(() => normalizeAuthnetReversalEvidence(
        reportingInput(details),
      )).toThrow()
    }
  })

  it('parses exact cents and rejects fractional-cent or conflicting amounts', () => {
    const accepted = refundDetails()
    ;(accepted.transaction as any).authAmount = 12.3
    ;(accepted.transaction as any).settleAmount = '12.3000'
    ;(accepted.transaction as any).requestedAmount = '12.30'
    expect(
      normalizeAuthnetReversalEvidence(
        reportingInput(accepted),
      ).amountCents,
    ).toBe(1230)

    for (const mutate of [
      (tx: any) => {
        tx.authAmount = '12.3410'
      },
      (tx: any) => {
        tx.authAmount = '1e2'
      },
      (tx: any) => {
        tx.authAmount = 0.30000000000000004
      },
      (tx: any) => {
        tx.settleAmount = '12.35'
      },
      (tx: any) => {
        tx.requestedAmount = '12.35'
      },
      (tx: any) => {
        tx.authAmount = 0
      },
      (tx: any) => {
        tx.authAmount = '21474836.48'
      },
    ]) {
      const details = refundDetails()
      mutate(details.transaction)
      expect(() => normalizeAuthnetReversalEvidence(
        reportingInput(details),
      )).toThrow()
    }
  })

  it('rejects malformed envelopes, result codes, IDs, and settlement metadata', () => {
    expect(() => normalizeAuthnetReversalEvidence(
      reportingInput({
        getTransactionDetailsResponse: refundDetails(),
        ...refundDetails(),
      }),
    )).toThrow('details_envelope_ambiguous')

    const errorResponse = refundDetails()
    ;(errorResponse.messages as any).resultCode = 'Error'
    expect(() => normalizeAuthnetReversalEvidence(
      reportingInput(errorResponse),
    )).toThrow('details_response_not_ok')

    const numericId = refundDetails()
    ;(numericId.transaction as any).transId = 60027744829
    expect(() => normalizeAuthnetReversalEvidence(
      reportingInput(numericId),
    )).toThrow('transaction_id_invalid')

    const badBatch = refundDetails()
    ;(badBatch.transaction as any).batch.settlementState =
      'settlementError'
    expect(() => normalizeAuthnetReversalEvidence(
      reportingInput(badBatch),
    )).toThrow('settled_batch_invalid')

    const rolledDate = refundDetails()
    ;(rolledDate.transaction as any).batch.settlementTimeUTC =
      '2026-02-30T01:02:03Z'
    expect(() => normalizeAuthnetReversalEvidence(
      reportingInput(rolledDate),
    )).toThrow('settlement_time_invalid')
  })

  it('binds the exact raw webhook bytes and rejects malformed event bodies', () => {
    const compact = webhookInput()
    const pretty = webhookInput()
    pretty.rawBody = Buffer.from(
      JSON.stringify(refundEvent(), null, 2),
      'utf8',
    )
    pretty.signatureHeader = signature(pretty.rawBody)
    const compactResult =
      normalizeAuthnetReversalEvidence(compact)
    const prettyResult =
      normalizeAuthnetReversalEvidence(pretty)
    expect(compactResult.payloadSha256).not.toBe(
      prettyResult.payloadSha256,
    )

    expect(() => normalizeAuthnetReversalEvidence(
      webhookInputFromBytes(Uint8Array.from([0xc3, 0x28])),
    )).toThrow('webhook_body_utf8_invalid')
    expect(() => normalizeAuthnetReversalEvidence(
      webhookInputFromBytes(Buffer.from('[]')),
    )).toThrow('webhook_event_invalid')
    expect(() => normalizeAuthnetReversalEvidence(
      webhookInput(refundEvent({
        eventType: 'net.authorize.payment.authcapture.created',
      })),
    )).toThrow('event_type_not_reversal')
  })

  it('requires signature verification inside the normalization boundary', () => {
    const input = webhookInput()
    input.signatureHeader = input.signatureHeader.replace(
      /.$/,
      input.signatureHeader.endsWith('0') ? '1' : '0',
    )
    expect(() => normalizeAuthnetReversalEvidence(input)).toThrow(
      'authnet_reversal_evidence:signature_invalid',
    )

    const tampered = webhookInput()
    tampered.rawBody = Buffer.concat([
      Buffer.from(tampered.rawBody),
      Buffer.from(' '),
    ])
    expect(() => normalizeAuthnetReversalEvidence(tampered)).toThrow(
      'authnet_reversal_evidence:signature_invalid',
    )
  })

  it('rejects missing or conflicting signed void amounts and invalid event time', () => {
    const validEvent = {
      notificationId: 'a13b978b-d6f3-48cd-9c0f-e2c9d8ab6356',
      eventType: 'net.authorize.payment.void.created',
      eventDate: '2026-07-30T13:00:00Z',
      payload: {
        responseCode: 1,
        authAmount: 0,
        entityName: 'transaction',
        id: PARENT_ID,
        merchantReferenceId: ATTEMPT_ID,
      },
    }
    const details = {
      messages: { resultCode: 'Ok' },
      transaction: {
        transId: PARENT_ID,
        transactionStatus: 'voided',
        responseCode: 1,
        authAmount: 12.34,
        settleAmount: 0,
      },
    }

    const missingAmount = structuredClone(validEvent)
    delete (missingAmount.payload as any).authAmount
    expect(() => normalizeAuthnetReversalEvidence(
      webhookInput(missingAmount, details),
    )).toThrow('webhook_auth_amount_missing')

    const wrongAmount = structuredClone(validEvent)
    ;(wrongAmount.payload as any).authAmount = 12.35
    expect(() => normalizeAuthnetReversalEvidence(
      webhookInput(wrongAmount, details),
    )).toThrow('webhook_detail_amount_mismatch')

    const rolledDate = structuredClone(validEvent)
    rolledDate.eventDate = '2026-02-30T13:00:00Z'
    expect(() => normalizeAuthnetReversalEvidence(
      webhookInput(rolledDate, details),
    )).toThrow('event_date_invalid')
  })

  it('emits only a redacted projection even when details contain PCI-safe PII', () => {
    const details = refundDetails()
    ;(details.transaction as any).customer = {
      email: 'trader@example.test',
    }
    ;(details.transaction as any).payment = {
      creditCard: {
        cardNumber: 'XXXX1111',
        expirationDate: 'XXXX',
      },
    }

    const serialized = JSON.stringify(
      normalizeAuthnetReversalEvidence(reportingInput(details)),
    )
    expect(serialized).not.toContain('trader@example.test')
    expect(serialized).not.toContain('XXXX1111')
    expect(JSON.parse(serialized).evidence).toEqual({})
  })
})
