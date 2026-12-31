export interface AuthnetWebhookTransactionProjection {
  transId: string
  refTransId?: string
  invoiceNumber?: string
  transactionType?: string
  amount: number
  status: string
  responseCode: number
}

export interface ResolvedAuthnetWebhookReversal {
  kind: 'refund' | 'void'
  transactionId: string
  parentTransactionId: string
  lookupReference: string
  requestReference: string | null
  amount: number
  processorStatus:
    | 'refundPendingSettlement'
    | 'refundSettledSuccessfully'
    | 'voided'
}

const TRANSACTION_ID_RE = /^[1-9][0-9]{0,19}$/

function fail(code: string): never {
  throw new Error(`authnet_webhook_reversal:${code}`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
  )
}

function transactionId(value: unknown, code: string): string {
  if (typeof value !== 'string' || !TRANSACTION_ID_RE.test(value)) {
    fail(code)
  }
  return value
}

function reference(
  value: unknown,
  code: string,
): string {
  if (
    typeof value !== 'string'
    || value.length < 1
    || value.length > 20
    || value.trim() !== value
  ) {
    fail(code)
  }
  return value
}

function exactAmount(value: unknown): number {
  if (
    typeof value !== 'number'
    || !Number.isFinite(value)
    || value <= 0
    || Number(value.toFixed(2)) !== value
  ) {
    fail('amount_invalid')
  }
  return value
}

export function resolveAuthnetWebhookReversal(input: {
  eventType: unknown
  payload: unknown
  transaction: AuthnetWebhookTransactionProjection
  parentTransaction?: AuthnetWebhookTransactionProjection
}): ResolvedAuthnetWebhookReversal {
  if (!isRecord(input.payload)) fail('payload_invalid')
  if (input.payload.entityName !== 'transaction') {
    fail('payload_entity_invalid')
  }
  if (
    input.payload.responseCode !== 1
    && input.payload.responseCode !== '1'
  ) {
    fail('payload_response_not_approved')
  }

  const payloadTransactionId = transactionId(
    input.payload.id,
    'payload_transaction_id_invalid',
  )
  const detailTransactionId = transactionId(
    input.transaction.transId,
    'detail_transaction_id_invalid',
  )
  if (payloadTransactionId !== detailTransactionId) {
    fail('payload_detail_transaction_mismatch')
  }
  if (input.transaction.responseCode !== 1) {
    fail('detail_response_not_approved')
  }
  const amount = exactAmount(input.transaction.amount)
  const requestReference =
    input.payload.merchantReferenceId === undefined
      || input.payload.merchantReferenceId === null
      ? null
      : reference(
          input.payload.merchantReferenceId,
          'request_reference_invalid',
        )

  if (input.eventType === 'net.authorize.payment.refund.created') {
    if (
      input.transaction.transactionType !== 'refundTransaction'
      || ![
        'refundPendingSettlement',
        'refundSettledSuccessfully',
      ].includes(input.transaction.status)
    ) {
      fail('refund_not_approved')
    }
    const parentTransactionId = transactionId(
      input.transaction.refTransId,
      'parent_transaction_id_invalid',
    )
    if (parentTransactionId === detailTransactionId) {
      fail('refund_child_transaction_invalid')
    }
    if (
      input.transaction.invoiceNumber !== undefined
      && input.transaction.invoiceNumber !== null
    ) {
      const refundInvoice = reference(
        input.transaction.invoiceNumber,
        'refund_invoice_invalid',
      )
      if (
        requestReference !== null
        && refundInvoice !== requestReference
      ) {
        fail('refund_request_reference_collision')
      }
    }

    const parent = input.parentTransaction
    if (!parent) fail('parent_transaction_missing')
    if (
      transactionId(
        parent.transId,
        'parent_detail_transaction_id_invalid',
      ) !== parentTransactionId
    ) {
      fail('parent_detail_transaction_mismatch')
    }
    const lookupReference = reference(
      parent.invoiceNumber,
      'parent_invoice_invalid',
    )

    return {
      kind: 'refund',
      transactionId: detailTransactionId,
      parentTransactionId,
      lookupReference,
      requestReference,
      amount,
      processorStatus: input.transaction.status as
        | 'refundPendingSettlement'
        | 'refundSettledSuccessfully',
    }
  }

  if (input.eventType === 'net.authorize.payment.void.created') {
    if (input.transaction.status !== 'voided') {
      fail('void_not_terminal')
    }
    return {
      kind: 'void',
      transactionId: detailTransactionId,
      parentTransactionId: detailTransactionId,
      lookupReference: reference(
        input.transaction.invoiceNumber,
        'void_invoice_invalid',
      ),
      requestReference,
      amount,
      processorStatus: 'voided',
    }
  }

  fail('event_type_not_terminal_reversal')
}
