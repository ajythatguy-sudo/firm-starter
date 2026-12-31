import crypto from 'node:crypto'

import { verifyAuthnetWebhookSignature } from './authnet-webhook-signature'

export type AuthnetProcessorEnvironment = 'sandbox' | 'production'
export type AuthnetReversalKind = 'refund' | 'void'

export interface NormalizedAuthnetReversalEvidence {
  id: string
  source: 'authnet_webhook' | 'authnet_reporting'
  sourceEventId: string
  eventType: string
  transactionId: string
  parentTransactionId: string
  merchantReferenceId: string
  transactionType: 'refundTransaction' | 'voidTransaction'
  transactionStatus: 'refundSettledSuccessfully' | 'voided'
  amountCents: number
  currency: 'usd'
  payloadSha256: string
  evidence: Record<string, never>
  sourceObservedAt: string
  processorEnvironment: AuthnetProcessorEnvironment
}

type WebhookNormalizationInput = {
  source: 'authnet_webhook'
  environment: AuthnetProcessorEnvironment
  rawBody: Uint8Array
  signatureHeader: string
  signatureKey: string
  transactionDetailsResponse: unknown
}

type ReportingNormalizationInput = {
  source: 'authnet_reporting'
  environment: AuthnetProcessorEnvironment
  reversalKind: AuthnetReversalKind
  transactionDetailsResponse: unknown
}

const ATTEMPT_ID_RE = /^tsrr[0-9a-f]{16}$/
const TRANSACTION_ID_RE = /^[1-9][0-9]{0,19}$/
const NOTIFICATION_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DECIMAL_RE = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,4}))?$/
const ISO_UTC_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/
const MAX_WEBHOOK_BYTES = 1_048_576
const MAX_POSTGRES_INTEGER_CENTS = BigInt(2_147_483_647)

function fail(code: string): never {
  throw new Error(`authnet_reversal_evidence:${code}`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
  )
}

function own(
  record: Record<string, unknown>,
  key: string,
): boolean {
  return Object.prototype.hasOwnProperty.call(record, key)
}

function exactString(
  value: unknown,
  pattern: RegExp,
  code: string,
): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    fail(code)
  }
  return value
}

function exactResponseCode(value: unknown): 1 {
  if (value !== 1 && value !== '1') {
    fail('response_code_not_approved')
  }
  return 1
}

function exactUsdCents(
  value: unknown,
  code: string,
  allowZero = false,
): number {
  if (
    typeof value !== 'string'
    && typeof value !== 'number'
  ) {
    fail(code)
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    fail(code)
  }

  const text = typeof value === 'number' ? String(value) : value
  const match = DECIMAL_RE.exec(text)
  if (!match) fail(code)

  const fraction = (match[2] ?? '').padEnd(4, '0')
  if (fraction.slice(2) !== '00') {
    fail(`${code}_fractional_cent`)
  }

  const cents =
    (BigInt(match[1]) * BigInt(100))
    + BigInt(fraction.slice(0, 2) || '0')
  if (
    cents > MAX_POSTGRES_INTEGER_CENTS
    || (!allowZero && cents === BigInt(0))
  ) {
    fail(code)
  }
  return Number(cents)
}

function exactUtc(value: unknown, code: string): string {
  if (typeof value !== 'string' || !ISO_UTC_RE.test(value)) {
    fail(code)
  }
  const parsed = new Date(value)
  if (!Number.isFinite(parsed.getTime())) fail(code)
  const normalized = parsed.toISOString()
  if (normalized.slice(0, 19) !== value.slice(0, 19)) {
    fail(code)
  }
  return value
}

function exactEnvironment(
  value: unknown,
): AuthnetProcessorEnvironment {
  if (value !== 'sandbox' && value !== 'production') {
    fail('environment_invalid')
  }
  return value
}

function unwrapTransactionDetails(
  input: unknown,
): Record<string, unknown> {
  if (!isRecord(input)) fail('details_envelope_invalid')

  const hasWrapped = own(input, 'getTransactionDetailsResponse')
  const hasUnwrapped = own(input, 'transaction') || own(input, 'messages')
  if (hasWrapped && hasUnwrapped) {
    fail('details_envelope_ambiguous')
  }

  const envelope = hasWrapped
    ? input.getTransactionDetailsResponse
    : input
  if (!isRecord(envelope)) fail('details_envelope_invalid')

  const messages = envelope.messages
  const transaction = envelope.transaction
  if (
    !isRecord(messages)
    || messages.resultCode !== 'Ok'
    || !isRecord(transaction)
  ) {
    fail('details_response_not_ok')
  }
  return transaction
}

function detailIdentity(
  transaction: Record<string, unknown>,
): {
  transId: string
  responseCode: 1
} {
  return {
    transId: exactString(
      transaction.transId,
      TRANSACTION_ID_RE,
      'transaction_id_invalid',
    ),
    responseCode: exactResponseCode(transaction.responseCode),
  }
}

function detailAmounts(
  transaction: Record<string, unknown>,
  kind: AuthnetReversalKind,
): number {
  const authCents = exactUsdCents(
    transaction.authAmount,
    'auth_amount_invalid',
  )
  const settleCents = exactUsdCents(
    transaction.settleAmount,
    'settle_amount_invalid',
    kind === 'void',
  )

  if (
    (kind === 'refund' && settleCents !== authCents)
    || (kind === 'void' && settleCents !== 0)
  ) {
    fail('amount_fields_conflict')
  }

  if (own(transaction, 'requestedAmount')) {
    const requestedCents = exactUsdCents(
      transaction.requestedAmount,
      'requested_amount_invalid',
    )
    if (requestedCents !== authCents) {
      fail('amount_fields_conflict')
    }
  }

  return authCents
}

function invoiceNumber(
  transaction: Record<string, unknown>,
): string {
  if (!isRecord(transaction.order)) {
    fail('invoice_number_missing')
  }
  return exactString(
    transaction.order.invoiceNumber,
    ATTEMPT_ID_RE,
    'invoice_number_invalid',
  )
}

function sha256(bytes: Uint8Array | string): string {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function reportingDigest(input: {
  environment: AuthnetProcessorEnvironment
  transactionId: string
  parentTransactionId: string
  merchantReferenceId: string
  transactionType: 'refundTransaction'
  transactionStatus: 'refundSettledSuccessfully'
  amountCents: number
  sourceObservedAt: string
}): string {
  return sha256(JSON.stringify(input))
}

export function deriveAuthnetReversalObservationId(input: {
  source: 'authnet_webhook' | 'authnet_reporting'
  sourceEventId: string
  transactionId: string
  parentTransactionId: string
  merchantReferenceId: string
  payloadSha256: string
}): string {
  return `anobs_${sha256(JSON.stringify({
    source: input.source,
    sourceEventId: input.sourceEventId,
    transactionId: input.transactionId,
    parentTransactionId: input.parentTransactionId,
    merchantReferenceId: input.merchantReferenceId,
    payloadSha256: input.payloadSha256,
  }))}`
}

function decodeWebhook(rawBody: Uint8Array): Record<string, unknown> {
  if (
    !(rawBody instanceof Uint8Array)
    || rawBody.byteLength === 0
    || rawBody.byteLength > MAX_WEBHOOK_BYTES
  ) {
    fail('webhook_body_invalid')
  }

  let decoded: string
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(rawBody)
  } catch {
    fail('webhook_body_utf8_invalid')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(decoded)
  } catch {
    fail('webhook_body_json_invalid')
  }
  if (!isRecord(parsed)) fail('webhook_event_invalid')
  return parsed
}

function normalizeWebhook(
  input: WebhookNormalizationInput,
): NormalizedAuthnetReversalEvidence {
  const environment = exactEnvironment(input.environment)
  if (!verifyAuthnetWebhookSignature({
    rawBody: input.rawBody,
    signatureHeader: input.signatureHeader,
    signatureKey: input.signatureKey,
  })) {
    fail('signature_invalid')
  }
  const event = decodeWebhook(input.rawBody)
  const transaction = unwrapTransactionDetails(
    input.transactionDetailsResponse,
  )
  const notificationId = exactString(
    event.notificationId,
    NOTIFICATION_ID_RE,
    'notification_id_invalid',
  )
  const eventDate = exactUtc(event.eventDate, 'event_date_invalid')
  const payload = event.payload
  if (!isRecord(payload) || payload.entityName !== 'transaction') {
    fail('webhook_payload_invalid')
  }
  exactResponseCode(payload.responseCode)
  const attemptId = exactString(
    payload.merchantReferenceId,
    ATTEMPT_ID_RE,
    'merchant_reference_id_invalid',
  )
  const payloadTransactionId = exactString(
    payload.id,
    TRANSACTION_ID_RE,
    'payload_transaction_id_invalid',
  )
  const detail = detailIdentity(transaction)
  if (detail.transId !== payloadTransactionId) {
    fail('webhook_detail_transaction_mismatch')
  }

  if (event.eventType === 'net.authorize.payment.refund.created') {
    if (
      transaction.transactionType !== 'refundTransaction'
      || transaction.transactionStatus
        !== 'refundSettledSuccessfully'
    ) {
      fail('refund_not_terminal')
    }
    const parentTransactionId = exactString(
      transaction.refTransId,
      TRANSACTION_ID_RE,
      'parent_transaction_id_invalid',
    )
    if (parentTransactionId === detail.transId) {
      fail('refund_child_transaction_invalid')
    }
    if (invoiceNumber(transaction) !== attemptId) {
      fail('invoice_reference_mismatch')
    }
    const amountCents = detailAmounts(transaction, 'refund')
    if (
      exactUsdCents(
        payload.authAmount,
        'webhook_auth_amount_invalid',
      ) !== amountCents
    ) {
      fail('webhook_detail_amount_mismatch')
    }
    const sourceEventId = `${environment}:${notificationId}`
    const payloadSha256 = sha256(input.rawBody)
    const identity = {
      source: 'authnet_webhook' as const,
      sourceEventId,
      transactionId: detail.transId,
      parentTransactionId,
      merchantReferenceId: attemptId,
      payloadSha256,
    }

    return {
      id: deriveAuthnetReversalObservationId(identity),
      source: 'authnet_webhook',
      sourceEventId,
      eventType: event.eventType,
      transactionId: detail.transId,
      parentTransactionId,
      merchantReferenceId: attemptId,
      transactionType: 'refundTransaction',
      transactionStatus: 'refundSettledSuccessfully',
      amountCents,
      currency: 'usd',
      payloadSha256,
      evidence: {},
      sourceObservedAt: eventDate,
      processorEnvironment: environment,
    }
  }

  if (event.eventType === 'net.authorize.payment.void.created') {
    if (transaction.transactionStatus !== 'voided') {
      fail('void_not_terminal')
    }
    const amountCents = detailAmounts(transaction, 'void')
    if (!own(payload, 'authAmount')) {
      fail('webhook_auth_amount_missing')
    }

    const webhookAmountCents = exactUsdCents(
      payload.authAmount,
      'webhook_auth_amount_invalid',
      true,
    )
    if (
      webhookAmountCents !== 0
      && webhookAmountCents !== amountCents
    ) {
      fail('webhook_detail_amount_mismatch')
    }
    const sourceEventId = `${environment}:${notificationId}`
    const payloadSha256 = sha256(input.rawBody)
    const identity = {
      source: 'authnet_webhook' as const,
      sourceEventId,
      transactionId: detail.transId,
      parentTransactionId: detail.transId,
      merchantReferenceId: attemptId,
      payloadSha256,
    }

    return {
      id: deriveAuthnetReversalObservationId(identity),
      source: 'authnet_webhook',
      sourceEventId,
      eventType: event.eventType,
      transactionId: detail.transId,
      parentTransactionId: detail.transId,
      merchantReferenceId: attemptId,
      transactionType: 'voidTransaction',
      transactionStatus: 'voided',
      amountCents,
      currency: 'usd',
      payloadSha256,
      evidence: {},
      sourceObservedAt: eventDate,
      processorEnvironment: environment,
    }
  }

  fail('event_type_not_reversal')
}

function normalizeReporting(
  input: ReportingNormalizationInput,
): NormalizedAuthnetReversalEvidence {
  const environment = exactEnvironment(input.environment)
  if (input.reversalKind === 'void') {

    fail('void_reporting_identity_unavailable')
  }
  if (input.reversalKind !== 'refund') {
    fail('reversal_kind_invalid')
  }

  const transaction = unwrapTransactionDetails(
    input.transactionDetailsResponse,
  )
  const detail = detailIdentity(transaction)
  if (
    transaction.transactionType !== 'refundTransaction'
    || transaction.transactionStatus !== 'refundSettledSuccessfully'
  ) {
    fail('refund_not_terminal')
  }
  const parentTransactionId = exactString(
    transaction.refTransId,
    TRANSACTION_ID_RE,
    'parent_transaction_id_invalid',
  )
  if (parentTransactionId === detail.transId) {
    fail('refund_child_transaction_invalid')
  }
  const merchantReferenceId = invoiceNumber(transaction)
  const amountCents = detailAmounts(transaction, 'refund')

  const batch = transaction.batch
  if (
    !isRecord(batch)
    || batch.settlementState !== 'settledSuccessfully'
  ) {
    fail('settled_batch_invalid')
  }
  const sourceObservedAt = exactUtc(
    batch.settlementTimeUTC,
    'settlement_time_invalid',
  )
  const eventType = 'authnet.reporting.refund.settled'
  const sourceEventId =
    `${environment}:refund:${detail.transId}:settled`
  const payloadSha256 = reportingDigest({
    environment,
    transactionId: detail.transId,
    parentTransactionId,
    merchantReferenceId,
    transactionType: 'refundTransaction',
    transactionStatus: 'refundSettledSuccessfully',
    amountCents,
    sourceObservedAt,
  })
  const identity = {
    source: 'authnet_reporting' as const,
    sourceEventId,
    transactionId: detail.transId,
    parentTransactionId,
    merchantReferenceId,
    payloadSha256,
  }

  return {
    id: deriveAuthnetReversalObservationId(identity),
    source: 'authnet_reporting',
    sourceEventId,
    eventType,
    transactionId: detail.transId,
    parentTransactionId,
    merchantReferenceId,
    transactionType: 'refundTransaction',
    transactionStatus: 'refundSettledSuccessfully',
    amountCents,
    currency: 'usd',
    payloadSha256,
    evidence: {},
    sourceObservedAt,
    processorEnvironment: environment,
  }
}

export function normalizeAuthnetReversalEvidence(
  input: WebhookNormalizationInput | ReportingNormalizationInput,
): NormalizedAuthnetReversalEvidence {
  if (input.source === 'authnet_webhook') {
    return normalizeWebhook(input)
  }
  if (input.source === 'authnet_reporting') {
    return normalizeReporting(input)
  }
  fail('source_invalid')
}
