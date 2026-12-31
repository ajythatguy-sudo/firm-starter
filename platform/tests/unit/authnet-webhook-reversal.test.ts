import { describe, expect, it } from 'vitest'

import {
  resolveAuthnetWebhookReversal,
} from '@/lib/authnet-webhook-reversal'

const PARENT_ID = '60027744000'
const REFUND_ID = '60027744829'

function refundInput() {
  return {
    eventType: 'net.authorize.payment.refund.created',
    payload: {
      entityName: 'transaction',
      responseCode: 1,
      id: REFUND_ID,
      merchantReferenceId: 'Rrefundrequest12345',
    },
    transaction: {
      transId: REFUND_ID,
      refTransId: PARENT_ID,
      invoiceNumber: 'Rrefundrequest12345',
      transactionType: 'refundTransaction',
      amount: 12.34,
      status: 'refundSettledSuccessfully',
      responseCode: 1,
    },
    parentTransaction: {
      transId: PARENT_ID,
      invoiceNumber: 'rl0123456789abcdef12',
      transactionType: 'authCaptureTransaction',
      amount: 99,
      status: 'settledSuccessfully',
      responseCode: 1,
    },
  }
}

describe('Authorize.net webhook reversal correlation', () => {
  it('resolves a refund child through refTransId to the original charge invoice', () => {
    expect(resolveAuthnetWebhookReversal(refundInput())).toEqual({
      kind: 'refund',
      transactionId: REFUND_ID,
      parentTransactionId: PARENT_ID,
      lookupReference: 'rl0123456789abcdef12',
      requestReference: 'Rrefundrequest12345',
      amount: 12.34,
      processorStatus: 'refundSettledSuccessfully',
    })
  })

  it('supports legacy refund requests without a persisted request invoice', () => {
    const input = refundInput()
    delete input.transaction.invoiceNumber
    delete input.payload.merchantReferenceId

    expect(resolveAuthnetWebhookReversal(input)).toMatchObject({
      lookupReference: 'rl0123456789abcdef12',
      requestReference: null,
    })
  })

  it('resolves a void directly against the reused parent transaction ID', () => {
    expect(resolveAuthnetWebhookReversal({
      eventType: 'net.authorize.payment.void.created',
      payload: {
        entityName: 'transaction',
        responseCode: '1',
        id: PARENT_ID,
        merchantReferenceId: 'tsrr0123456789abcdef',
      },
      transaction: {
        transId: PARENT_ID,
        invoiceNumber: 'rl0123456789abcdef12',
        transactionType: 'authCaptureTransaction',
        amount: 99,
        status: 'voided',
        responseCode: 1,
      },
    })).toEqual({
      kind: 'void',
      transactionId: PARENT_ID,
      parentTransactionId: PARENT_ID,
      lookupReference: 'rl0123456789abcdef12',
      requestReference: 'tsrr0123456789abcdef',
      amount: 99,
      processorStatus: 'voided',
    })
  })

  it('rejects crossed child, parent, and request references', () => {
    const crossedChild = refundInput()
    crossedChild.payload.id = PARENT_ID
    expect(() => resolveAuthnetWebhookReversal(
      crossedChild,
    )).toThrow('payload_detail_transaction_mismatch')

    const crossedParent = refundInput()
    crossedParent.parentTransaction.transId = '60027744001'
    expect(() => resolveAuthnetWebhookReversal(
      crossedParent,
    )).toThrow('parent_detail_transaction_mismatch')

    const crossedRequest = refundInput()
    crossedRequest.transaction.invoiceNumber =
      'Ranotherrequest1234'
    expect(() => resolveAuthnetWebhookReversal(
      crossedRequest,
    )).toThrow('refund_request_reference_collision')
  })

  it('rejects nonterminal and unapproved processor states', () => {
    for (const mutate of [
      (input: ReturnType<typeof refundInput>) => {
        input.transaction.status = 'settlementError'
      },
      (input: ReturnType<typeof refundInput>) => {
        input.transaction.transactionType =
          'authCaptureTransaction'
      },
      (input: ReturnType<typeof refundInput>) => {
        input.transaction.responseCode = 2
      },
      (input: ReturnType<typeof refundInput>) => {
        input.payload.responseCode = 4
      },
    ]) {
      const input = refundInput()
      mutate(input)
      expect(() => resolveAuthnetWebhookReversal(input)).toThrow()
    }
  })

  it('preserves approved pending-refund creation for the generic live webhook', () => {
    const input = refundInput()
    input.transaction.status = 'refundPendingSettlement'

    expect(resolveAuthnetWebhookReversal(input)).toMatchObject({
      kind: 'refund',
      lookupReference: 'rl0123456789abcdef12',
      processorStatus: 'refundPendingSettlement',
    })
  })
})
