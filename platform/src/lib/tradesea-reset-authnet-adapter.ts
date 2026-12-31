import crypto from 'node:crypto'

import {
  normalizeAuthnetSettledChargeEvidence,
  normalizeAuthnetVoidRefusalEvidence,
  type NormalizedAuthnetSettledChargeEvidence,
  type NormalizedAuthnetVoidRefusalEvidence,
} from '@/lib/authnet-void-no-effect-evidence'
import {
  beginTradeseaResetRefundRequestPermit,
  type TradeseaResetVoidNoEffectProbePermit,
} from '@/lib/tradesea-reset-refund'

export type TradeseaResetAuthnetEnvironment = 'sandbox' | 'production'
export type TradeseaResetAuthnetReversalKind = 'void' | 'refund'

export class TradeseaResetAuthnetAdapterError extends Error {
  readonly code: string
  readonly moneyCallMayHaveCrossed: boolean

  constructor(
    code: string,
    moneyCallMayHaveCrossed = false,
  ) {
    super(`tradesea_reset_authnet_adapter:${code}`)
    this.name = 'TradeseaResetAuthnetAdapterError'
    this.code = code
    this.moneyCallMayHaveCrossed = moneyCallMayHaveCrossed
  }
}

export interface TradeseaResetAuthnetSubmitted {
  disposition: 'submitted'
  kind: TradeseaResetAuthnetReversalKind
  processorEnvironment: TradeseaResetAuthnetEnvironment
  attemptId: string
  parentTransactionId: string
  responseTransactionId: string
  responseCode: '1'
  requestSha256: string
  responseSha256: string
}

export interface TradeseaResetAuthnetNotIssued {
  disposition: 'not_issued'
  kind: TradeseaResetAuthnetReversalKind
  processorEnvironment: TradeseaResetAuthnetEnvironment
  attemptId: string
  parentTransactionId: string
  requestSha256: string
}

export interface TradeseaResetAuthnetVoidNotApproved {
  disposition: 'void_not_approved'
  kind: 'void'
  processorEnvironment: TradeseaResetAuthnetEnvironment
  attemptId: string
  parentTransactionId: string
  requestSha256: string
  evidence: NormalizedAuthnetVoidRefusalEvidence
}

export interface TradeseaResetAuthnetNeedsReview {
  disposition: 'needs_review'
  kind: TradeseaResetAuthnetReversalKind
  processorEnvironment: TradeseaResetAuthnetEnvironment
  attemptId: string
  parentTransactionId: string
  responseCode: '2' | '3' | '4'
  responseTransactionId: string | null
  reasonCode: string
  reviewReason:
    | 'refund_not_approved'
    | 'refund_held_for_review'
    | 'void_held_for_review'
  requestSha256: string
  responseSha256: string
}

export type TradeseaResetAuthnetExecutionResult =
  | TradeseaResetAuthnetNotIssued
  | TradeseaResetAuthnetSubmitted
  | TradeseaResetAuthnetVoidNotApproved
  | TradeseaResetAuthnetNeedsReview

export interface PreparedTradeseaResetAuthnetReversal {
  disposition: 'ready'
  kind: TradeseaResetAuthnetReversalKind
  processorEnvironment: TradeseaResetAuthnetEnvironment
  attemptId: string
  parentTransactionId: string
  merchantReferenceId: string
  amountCents: number
  currency: 'usd'
  parentTransactionStatus:
    | 'capturedPendingSettlement'
    | 'settledSuccessfully'
  parentReadSha256: string
  requestSha256: string

  execute(input: {
    intentId: string
    claimToken: string
    claimedBy: string
  }): Promise<TradeseaResetAuthnetExecutionResult>
}

export interface DeferredTradeseaResetAuthnetReversal {
  disposition: 'wait' | 'needs_review'
  processorEnvironment: TradeseaResetAuthnetEnvironment
  parentTransactionId: string
  merchantReferenceId: string
  amountCents: number
  currency: 'usd'
  parentTransactionStatus: string
  parentReadSha256: string
  reason:
    | 'pending_final_settlement'
    | 'parent_status_not_reversible'
}

export type TradeseaResetAuthnetPreparation =
  | PreparedTradeseaResetAuthnetReversal
  | DeferredTradeseaResetAuthnetReversal

interface AuthnetConfiguration {
  environment: TradeseaResetAuthnetEnvironment
  apiUrl: string
  name: string
  transactionKey: string
}

interface NormalizedParentRead {
  decision: 'ready' | 'wait' | 'needs_review'
  kind: TradeseaResetAuthnetReversalKind | null
  processorEnvironment: TradeseaResetAuthnetEnvironment
  parentTransactionId: string
  merchantReferenceId: string
  amountCents: number
  currency: 'usd'
  parentTransactionStatus: string
  parentReadSha256: string
  cardLast4: string | null
  reason:
    | 'pending_final_settlement'
    | 'parent_status_not_reversible'
    | null
}

const SANDBOX_API_URL =
  'https://apitest.authorize.net/xml/v1/request.api'
const PRODUCTION_API_URL =
  'https://api.authorize.net/xml/v1/request.api'
const MAX_RESPONSE_BYTES = 1_048_576
const REQUEST_TIMEOUT_MS = 30_000
const ATTEMPT_ID_RE = /^tsrr[0-9a-f]{16}$/
const PROBE_ID_RE = /^anprb_[0-9a-f]{32}$/
const RESET_REFERENCE_RE = /^rs[0-9a-f]{18}$/
const TRANSACTION_ID_RE = /^[1-9][0-9]{0,19}$/
const SHA256_RE = /^[0-9a-f]{64}$/
const REASON_CODE_RE = /^[0-9]{1,6}$/
const API_MESSAGE_CODE_RE = /^[IE][0-9]{5}$/
const DECIMAL_RE = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,4}))?$/
const UTC_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/
const MAX_POSTGRES_INTEGER_CENTS = BigInt(2_147_483_647)

function fail(
  code: string,
  moneyCallMayHaveCrossed = false,
): never {
  throw new TradeseaResetAuthnetAdapterError(
    code,
    moneyCallMayHaveCrossed,
  )
}

function isRecord(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
  )
}

function own(
  value: Record<string, unknown>,
  key: string,
): boolean {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function exactString(
  value: unknown,
  pattern: RegExp,
  code: string,
  moneyCallMayHaveCrossed = false,
): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    fail(code, moneyCallMayHaveCrossed)
  }
  return value
}

function exactBoundedText(
  value: unknown,
  maxLength: number,
  code: string,
): string {
  if (
    typeof value !== 'string'
    || value.length < 1
    || value.length > maxLength
    || value.trim() !== value
  ) {
    fail(code)
  }
  return value
}

function exactUtc(
  value: unknown,
  code: string,
): string {
  if (typeof value !== 'string' || !UTC_RE.test(value)) fail(code)
  const parsed = new Date(value)
  if (
    !Number.isFinite(parsed.getTime())
    || parsed.toISOString().slice(0, 19) !== value.slice(0, 19)
  ) {
    fail(code)
  }
  return value
}

function exactEnvironment(
  value: unknown,
): TradeseaResetAuthnetEnvironment {
  if (value !== 'sandbox' && value !== 'production') {
    fail('environment_invalid')
  }
  return value
}

function exactAttemptId(value: unknown): string {
  return exactString(value, ATTEMPT_ID_RE, 'attempt_id_invalid')
}

function exactTransactionId(
  value: unknown,
  code: string,
  moneyCallMayHaveCrossed = false,
): string {
  return exactString(
    value,
    TRANSACTION_ID_RE,
    code,
    moneyCallMayHaveCrossed,
  )
}

function exactMerchantReferenceId(value: unknown): string {
  return exactString(
    value,
    RESET_REFERENCE_RE,
    'merchant_reference_id_invalid',
  )
}

function exactExpectedCents(value: unknown): number {
  if (
    typeof value !== 'number'
    || !Number.isSafeInteger(value)
    || value <= 0
    || value > 2_147_483_647
  ) {
    fail('amount_cents_invalid')
  }
  return value
}

function exactUsdCents(
  value: unknown,
  code: string,
  allowZero = false,
  moneyCallMayHaveCrossed = false,
): number {
  if (typeof value !== 'string' && typeof value !== 'number') {
    fail(code, moneyCallMayHaveCrossed)
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    fail(code, moneyCallMayHaveCrossed)
  }
  const text = typeof value === 'number' ? String(value) : value
  const match = DECIMAL_RE.exec(text)
  if (!match) fail(code, moneyCallMayHaveCrossed)
  const fraction = (match[2] ?? '').padEnd(4, '0')
  if (fraction.slice(2) !== '00') {
    fail(`${code}_fractional_cent`, moneyCallMayHaveCrossed)
  }
  const cents =
    (BigInt(match[1]) * BigInt(100))
    + BigInt(fraction.slice(0, 2) || '0')
  if (
    cents > MAX_POSTGRES_INTEGER_CENTS
    || (!allowZero && cents === BigInt(0))
  ) {
    fail(code, moneyCallMayHaveCrossed)
  }
  return Number(cents)
}

function usdAmount(amountCents: number): string {
  const dollars = Math.trunc(amountCents / 100)
  const cents = String(amountCents % 100).padStart(2, '0')
  return `${dollars}.${cents}`
}

function canonicalSha(value: Record<string, unknown>): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(value), 'utf8')
    .digest('hex')
}

function configuration(
  expectedEnvironment: TradeseaResetAuthnetEnvironment,
): AuthnetConfiguration {
  const environment = exactEnvironment(expectedEnvironment)
  const configured = process.env.AUTHNET_SANDBOX
  if (configured !== 'true' && configured !== 'false') {
    fail('AUTHNET_SANDBOX_must_be_exact')
  }
  const configuredEnvironment =
    configured === 'true' ? 'sandbox' : 'production'
  if (configuredEnvironment !== environment) {
    fail('configured_environment_mismatch')
  }

  const name = process.env.AUTHNET_API_LOGIN_ID
  const transactionKey = process.env.AUTHNET_TRANSACTION_KEY
  if (
    typeof name !== 'string'
    || name.length < 1
    || name.length > 100
    || name.trim() !== name
    || typeof transactionKey !== 'string'
    || transactionKey.length < 1
    || transactionKey.length > 500
    || transactionKey.trim() !== transactionKey
  ) {
    fail('merchant_authentication_missing')
  }

  return {
    environment,
    apiUrl:
      environment === 'sandbox'
        ? SANDBOX_API_URL
        : PRODUCTION_API_URL,
    name,
    transactionKey,
  }
}

async function boundedResponseText(
  response: Response,
  moneyCallMayHaveCrossed: boolean,
): Promise<string> {
  const declared = response.headers.get('content-length')
  if (
    declared !== null
    && (
      !/^(0|[1-9][0-9]*)$/.test(declared)
      || Number(declared) > MAX_RESPONSE_BYTES
    )
  ) {
    fail('response_too_large', moneyCallMayHaveCrossed)
  }

  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    let row: ReadableStreamReadResult<Uint8Array>
    try {
      row = await reader.read()
    } catch {
      fail('response_body_read_failed', moneyCallMayHaveCrossed)
    }
    if (row.done) break
    total += row.value.byteLength
    if (total > MAX_RESPONSE_BYTES) {
      try {
        await reader.cancel()
      } catch {

      }
      fail('response_too_large', moneyCallMayHaveCrossed)
    }
    chunks.push(row.value)
  }

  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    fail('response_utf8_invalid', moneyCallMayHaveCrossed)
  }
}

async function authnetApiEnvelope(input: {
  configuration: AuthnetConfiguration
  body: Record<string, unknown>
  moneyCallMayHaveCrossed: boolean
}): Promise<Record<string, unknown>> {
  let response: Response
  try {
    response = await fetch(input.configuration.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input.body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      cache: 'no-store',
    })
  } catch {
    fail('transport_failed', input.moneyCallMayHaveCrossed)
  }

  if (!response.ok) {
    fail(
      `http_${response.status || 'unknown'}`,
      input.moneyCallMayHaveCrossed,
    )
  }
  const text = await boundedResponseText(
    response,
    input.moneyCallMayHaveCrossed,
  )
  const withoutBom = text.replace(/^\uFEFF/, '')
  let parsed: unknown
  try {
    parsed = JSON.parse(withoutBom)
  } catch {
    fail('response_json_invalid', input.moneyCallMayHaveCrossed)
  }
  if (!isRecord(parsed)) {
    fail('response_envelope_invalid', input.moneyCallMayHaveCrossed)
  }

  return parsed
}

function resultEnvelope(
  input: unknown,
  allowedResultCodes: readonly ('Ok' | 'Error')[],
  moneyCallMayHaveCrossed = false,
): {
  envelope: Record<string, unknown>
  resultCode: 'Ok' | 'Error'
  messageCode: string
  messageText: string
} {
  if (!isRecord(input)) {
    fail('response_envelope_invalid', moneyCallMayHaveCrossed)
  }
  const messages = input.messages
  const resultCode = isRecord(messages)
    ? messages.resultCode
    : undefined
  if (
    !isRecord(messages)
    || (resultCode !== 'Ok' && resultCode !== 'Error')
    || !allowedResultCodes.includes(resultCode)
  ) {
    fail('response_result_invalid', moneyCallMayHaveCrossed)
  }
  const rows = messages.message
  if (!Array.isArray(rows) || rows.length !== 1 || !isRecord(rows[0])) {
    fail('response_message_invalid', moneyCallMayHaveCrossed)
  }
  const messageCode = exactString(
    rows[0].code,
    API_MESSAGE_CODE_RE,
    'response_message_code_invalid',
    moneyCallMayHaveCrossed,
  )
  const messageText = rows[0].text
  if (
    typeof messageText !== 'string'
    || messageText.length < 1
    || messageText.length > 1_000
    || messageText.trim() !== messageText
    || (resultCode === 'Ok' && !messageCode.startsWith('I'))
    || (resultCode === 'Error' && !messageCode.startsWith('E'))
  ) {
    fail('response_message_invalid', moneyCallMayHaveCrossed)
  }
  return {
    envelope: input,
    resultCode,
    messageCode,
    messageText,
  }
}

function maskedCardLast4(
  transaction: Record<string, unknown>,
): string {
  const payment = transaction.payment
  const creditCard = isRecord(payment) ? payment.creditCard : undefined
  const cardNumber = isRecord(creditCard)
    ? creditCard.cardNumber
    : undefined
  if (
    typeof cardNumber !== 'string'
    || !/^X{4,12}[0-9]{4}$/.test(cardNumber)
  ) {
    fail('settled_parent_masked_card_invalid')
  }
  return cardNumber.slice(-4)
}

function normalizeParentRead(input: {
  processorEnvironment: TradeseaResetAuthnetEnvironment
  parentTransactionId: string
  merchantReferenceId: string
  amountCents: number
  transactionDetailsResponse: unknown
}): NormalizedParentRead {
  const processorEnvironment = exactEnvironment(
    input.processorEnvironment,
  )
  const parentTransactionId = exactTransactionId(
    input.parentTransactionId,
    'parent_transaction_id_invalid',
  )
  const merchantReferenceId = exactMerchantReferenceId(
    input.merchantReferenceId,
  )
  const amountCents = exactExpectedCents(input.amountCents)
  const api = resultEnvelope(
    input.transactionDetailsResponse,
    ['Ok'],
  )
  const transaction = api.envelope.transaction
  if (!isRecord(transaction)) fail('parent_transaction_missing')
  if (
    exactTransactionId(
      transaction.transId,
      'parent_response_transaction_id_invalid',
    ) !== parentTransactionId
  ) {
    fail('parent_response_transaction_mismatch')
  }
  if (transaction.transactionType !== 'authCaptureTransaction') {
    fail('parent_transaction_type_invalid')
  }
  if (transaction.responseCode !== 1 && transaction.responseCode !== '1') {
    fail('parent_response_not_approved')
  }
  const order = transaction.order
  if (
    !isRecord(order)
    || order.invoiceNumber !== merchantReferenceId
  ) {
    fail('parent_merchant_reference_mismatch')
  }
  const authAmountCents = exactUsdCents(
    transaction.authAmount,
    'parent_auth_amount_invalid',
  )
  const settleAmountCents = exactUsdCents(
    transaction.settleAmount,
    'parent_settle_amount_invalid',
    true,
  )
  if (
    authAmountCents !== amountCents
    || settleAmountCents > amountCents
  ) {
    fail('parent_amount_mismatch')
  }
  if (
    own(transaction, 'currencyCode')
    && transaction.currencyCode !== 'USD'
  ) {
    fail('parent_currency_invalid')
  }
  const status = transaction.transactionStatus
  if (
    typeof status !== 'string'
    || status.length < 1
    || status.length > 100
    || status.trim() !== status
  ) {
    fail('parent_status_invalid')
  }

  let decision: NormalizedParentRead['decision']
  let kind: TradeseaResetAuthnetReversalKind | null = null
  let reason: NormalizedParentRead['reason'] = null
  let cardLast4: string | null = null
  let batchId: string | null = null
  let batchSettlementTime: string | null = null

  if (status === 'capturedPendingSettlement') {
    if (settleAmountCents !== 0) {
      fail('unsettled_parent_settle_amount_nonzero')
    }
    decision = 'ready'
    kind = 'void'
  } else if (status === 'settledSuccessfully') {
    if (settleAmountCents !== amountCents) {
      fail('settled_parent_amount_mismatch')
    }
    const batch = transaction.batch
    if (
      !isRecord(batch)
      || batch.settlementState !== 'settledSuccessfully'
    ) {
      fail('settled_parent_batch_invalid')
    }
    batchId = exactTransactionId(
      batch.batchId,
      'settled_parent_batch_id_invalid',
    )
    batchSettlementTime = exactUtc(
      batch.settlementTimeUTC,
      'settled_parent_batch_time_invalid',
    )
    cardLast4 = maskedCardLast4(transaction)
    decision = 'ready'
    kind = 'refund'
  } else if (status === 'pendingFinalSettlement') {
    decision = 'wait'
    reason = 'pending_final_settlement'
  } else {
    decision = 'needs_review'
    reason = 'parent_status_not_reversible'
  }

  const parentReadSha256 = canonicalSha({
    contract: 'tradesea_authnet_parent_read_v1',
    processorEnvironment,
    apiResultCode: api.resultCode,
    apiMessageCode: api.messageCode,
    apiMessageText: api.messageText,
    parentTransactionId,
    merchantReferenceId,
    transactionType: 'authCaptureTransaction',
    transactionStatus: status,
    responseCode: 1,
    authAmountCents,
    settleAmountCents,
    currency: 'usd',
    batchId,
    batchSettlementTime,
    linkedCardLast4Present: cardLast4 !== null,
  })
  return {
    decision,
    kind,
    processorEnvironment,
    parentTransactionId,
    merchantReferenceId,
    amountCents,
    currency: 'usd',
    parentTransactionStatus: status,
    parentReadSha256,
    cardLast4,
    reason,
  }
}

function redactedRequestDescriptor(input: {
  parent: NormalizedParentRead
  attemptId: string
}): Record<string, unknown> {
  const kind = input.parent.kind
  if (!kind) fail('reversal_kind_missing')
  return {
    contract: 'tradesea_authnet_reversal_request_v1',
    processorEnvironment: input.parent.processorEnvironment,
    parentReadSha256: input.parent.parentReadSha256,
    attemptId: input.attemptId,
    parentTransactionId: input.parent.parentTransactionId,
    merchantReferenceId: input.parent.merchantReferenceId,
    amountCents: input.parent.amountCents,
    currency: 'usd',
    createTransactionRequest: {
      merchantAuthentication: '[SERVER_ENV_REDACTED]',
      refId: input.attemptId,
      transactionRequest:
        kind === 'void'
          ? {
              transactionType: 'voidTransaction',
              refTransId: input.parent.parentTransactionId,
            }
          : {
              transactionType: 'refundTransaction',
              amount: usdAmount(input.parent.amountCents),
              currencyCode: 'USD',
              payment: {
                creditCard: {
                  cardNumber: '[MASKED_LAST4]',
                  expirationDate: 'XXXX',
                },
              },
              refTransId: input.parent.parentTransactionId,
              order: {
                invoiceNumber: input.attemptId,
                description: 'TradeSea reset restitution',
              },
            },
    },
  }
}

function wireReversalRequest(input: {
  configuration: AuthnetConfiguration
  parent: NormalizedParentRead
  attemptId: string
}): Record<string, unknown> {
  const kind = input.parent.kind
  if (!kind) fail('reversal_kind_missing')
  if (kind === 'refund' && input.parent.cardLast4 === null) {
    fail('refund_card_last4_missing')
  }
  return {
    createTransactionRequest: {
      merchantAuthentication: {
        name: input.configuration.name,
        transactionKey: input.configuration.transactionKey,
      },
      refId: input.attemptId,
      transactionRequest:
        kind === 'void'
          ? {
              transactionType: 'voidTransaction',
              refTransId: input.parent.parentTransactionId,
            }
          : {
              transactionType: 'refundTransaction',
              amount: usdAmount(input.parent.amountCents),
              currencyCode: 'USD',
              payment: {
                creditCard: {
                  cardNumber: input.parent.cardLast4,
                  expirationDate: 'XXXX',
                },
              },
              refTransId: input.parent.parentTransactionId,
              order: {
                invoiceNumber: input.attemptId,
                description: 'TradeSea reset restitution',
              },
            },
    },
  }
}

function responseTransactionIdOrNull(
  value: unknown,
): string | null {
  if (value === undefined || value === null || value === '' || value === '0') {
    return null
  }
  if (value === 0) return null
  return exactTransactionId(
    value,
    'response_transaction_id_invalid',
    true,
  )
}

function exactNegativeReason(
  transaction: Record<string, unknown>,
): { code: string; text: string } {
  const errors = transaction.errors
  const messages = transaction.messages
  if (errors !== undefined && messages !== undefined) {
    fail('negative_reason_ambiguous', true)
  }
  const rows = errors ?? messages
  if (!Array.isArray(rows) || rows.length !== 1 || !isRecord(rows[0])) {
    fail('negative_reason_invalid', true)
  }
  const code = exactString(
    rows[0].errorCode ?? rows[0].code,
    REASON_CODE_RE,
    'negative_reason_code_invalid',
    true,
  )
  const text = rows[0].errorText ?? rows[0].description
  if (
    typeof text !== 'string'
    || text.length < 1
    || text.length > 1_000
    || text.trim() !== text
  ) {
    fail('negative_reason_invalid', true)
  }
  return { code, text }
}

function optionalParentResponseIdentity(
  transaction: Record<string, unknown>,
  parentTransactionId: string,
): void {

  for (const key of ['refTransID', 'refTransId'] as const) {
    if (!own(transaction, key)) continue
    const value = transaction[key]
    if (value === undefined || value === null || value === '') continue
    if (
      exactTransactionId(
        value,
        'response_parent_transaction_invalid',
        true,
      ) !== parentTransactionId
    ) {
      fail('response_parent_transaction_mismatch', true)
    }
  }
}

function normalizeSubmitted(input: {
  kind: TradeseaResetAuthnetReversalKind
  processorEnvironment: TradeseaResetAuthnetEnvironment
  attemptId: string
  parentTransactionId: string
  requestSha256: string
  response: unknown
}): TradeseaResetAuthnetSubmitted {
  const api = resultEnvelope(input.response, ['Ok'], true)
  if (api.envelope.refId !== input.attemptId) {
    fail('response_attempt_mismatch', true)
  }
  const transaction = api.envelope.transactionResponse
  if (!isRecord(transaction)) {
    fail('transaction_response_invalid', true)
  }
  if (transaction.responseCode !== 1 && transaction.responseCode !== '1') {
    fail('response_not_approved', true)
  }
  const responseTransactionId = exactTransactionId(
    transaction.transId,
    'response_transaction_id_invalid',
    true,
  )
  optionalParentResponseIdentity(
    transaction,
    input.parentTransactionId,
  )
  if (
    (input.kind === 'void'
      && responseTransactionId !== input.parentTransactionId)
    || (
      input.kind === 'refund'
      && responseTransactionId === input.parentTransactionId
    )
  ) {
    fail('response_transaction_identity_invalid', true)
  }
  if (
    own(transaction, 'errors')
    && transaction.errors !== undefined
    && transaction.errors !== null
  ) {
    fail('approved_response_contains_errors', true)
  }
  const responseSha256 = canonicalSha({
    contract: 'tradesea_authnet_reversal_response_v1',
    processorEnvironment: input.processorEnvironment,
    apiResultCode: api.resultCode,
    apiMessageCode: api.messageCode,
    apiMessageText: api.messageText,
    attemptId: input.attemptId,
    kind: input.kind,
    parentTransactionId: input.parentTransactionId,
    responseCode: 1,
    responseTransactionId,
  })
  return {
    disposition: 'submitted',
    kind: input.kind,
    processorEnvironment: input.processorEnvironment,
    attemptId: input.attemptId,
    parentTransactionId: input.parentTransactionId,
    responseTransactionId,
    responseCode: '1',
    requestSha256: input.requestSha256,
    responseSha256,
  }
}

function normalizeNeedsReview(input: {
  kind: TradeseaResetAuthnetReversalKind
  processorEnvironment: TradeseaResetAuthnetEnvironment
  attemptId: string
  parentTransactionId: string
  requestSha256: string
  response: unknown
}): TradeseaResetAuthnetNeedsReview {
  const api = resultEnvelope(input.response, ['Ok', 'Error'], true)
  if (api.envelope.refId !== input.attemptId) {
    fail('response_attempt_mismatch', true)
  }
  const transaction = api.envelope.transactionResponse
  if (!isRecord(transaction)) {
    fail('transaction_response_invalid', true)
  }
  const rawResponseCode = transaction.responseCode
  const responseCode =
    rawResponseCode === 2 || rawResponseCode === '2'
      ? '2'
      : rawResponseCode === 3 || rawResponseCode === '3'
        ? '3'
        : rawResponseCode === 4 || rawResponseCode === '4'
          ? '4'
          : null
  if (!responseCode) fail('response_code_invalid', true)
  if (api.resultCode === 'Error' && responseCode !== '3') {
    fail('response_envelope_conflict', true)
  }
  const responseTransactionId = responseTransactionIdOrNull(
    transaction.transId,
  )
  optionalParentResponseIdentity(
    transaction,
    input.parentTransactionId,
  )
  const reason = exactNegativeReason(transaction)
  const responseSha256 = canonicalSha({
    contract: 'tradesea_authnet_reversal_negative_response_v1',
    processorEnvironment: input.processorEnvironment,
    apiResultCode: api.resultCode,
    apiMessageCode: api.messageCode,
    apiMessageText: api.messageText,
    attemptId: input.attemptId,
    kind: input.kind,
    parentTransactionId: input.parentTransactionId,
    responseCode,
    responseTransactionId,
    reasonCode: reason.code,
    reasonText: reason.text,
  })
  const reviewReason =
    input.kind === 'void'
      ? 'void_held_for_review'
      : responseCode === '4'
        ? 'refund_held_for_review'
        : 'refund_not_approved'
  return {
    disposition: 'needs_review',
    kind: input.kind,
    processorEnvironment: input.processorEnvironment,
    attemptId: input.attemptId,
    parentTransactionId: input.parentTransactionId,
    responseCode,
    responseTransactionId,
    reasonCode: reason.code,
    reviewReason,
    requestSha256: input.requestSha256,
    responseSha256,
  }
}

function transactionResponseCode(response: unknown): '1' | '2' | '3' | '4' {
  if (!isRecord(response) || !isRecord(response.transactionResponse)) {
    fail('transaction_response_invalid', true)
  }
  const code = response.transactionResponse.responseCode
  if (code === 1 || code === '1') return '1'
  if (code === 2 || code === '2') return '2'
  if (code === 3 || code === '3') return '3'
  if (code === 4 || code === '4') return '4'
  fail('response_code_invalid', true)
}

export async function prepareTradeseaResetAuthnetReversal(input: {
  processorEnvironment: TradeseaResetAuthnetEnvironment
  attemptId: string
  parentTransactionId: string
  merchantReferenceId: string
  amountCents: number
}): Promise<TradeseaResetAuthnetPreparation> {
  const processorEnvironment = exactEnvironment(
    input.processorEnvironment,
  )
  const attemptId = exactAttemptId(input.attemptId)
  const parentTransactionId = exactTransactionId(
    input.parentTransactionId,
    'parent_transaction_id_invalid',
  )
  const merchantReferenceId = exactMerchantReferenceId(
    input.merchantReferenceId,
  )
  const amountCents = exactExpectedCents(input.amountCents)
  const authnet = configuration(processorEnvironment)
  const detailsResponse = await authnetApiEnvelope({
    configuration: authnet,
    moneyCallMayHaveCrossed: false,
    body: {
      getTransactionDetailsRequest: {
        merchantAuthentication: {
          name: authnet.name,
          transactionKey: authnet.transactionKey,
        },
        transId: parentTransactionId,
      },
    },
  })
  const parent = normalizeParentRead({
    processorEnvironment,
    parentTransactionId,
    merchantReferenceId,
    amountCents,
    transactionDetailsResponse: detailsResponse,
  })
  if (parent.decision !== 'ready') {
    return {
      disposition: parent.decision,
      processorEnvironment,
      parentTransactionId,
      merchantReferenceId,
      amountCents,
      currency: 'usd',
      parentTransactionStatus: parent.parentTransactionStatus,
      parentReadSha256: parent.parentReadSha256,
      reason: parent.reason!,
    }
  }
  const kind = parent.kind!
  const descriptor = redactedRequestDescriptor({ parent, attemptId })
  const requestSha256 = canonicalSha(descriptor)
  if (!SHA256_RE.test(requestSha256)) fail('request_sha256_invalid')
  const wireRequest = wireReversalRequest({
    configuration: authnet,
    parent,
    attemptId,
  })
  let consumed = false

  return {
    disposition: 'ready',
    kind,
    processorEnvironment,
    attemptId,
    parentTransactionId,
    merchantReferenceId,
    amountCents,
    currency: 'usd',
    parentTransactionStatus:
      parent.parentTransactionStatus as
        | 'capturedPendingSettlement'
        | 'settledSuccessfully',
    parentReadSha256: parent.parentReadSha256,
    requestSha256,
    async execute(executionInput): Promise<
      TradeseaResetAuthnetExecutionResult
    > {
      if (consumed) fail('execution_already_consumed')
      const executionIntentId = exactBoundedText(
        executionInput.intentId,
        50,
        'execution_intent_id_invalid',
      )
      const executionClaimToken = exactBoundedText(
        executionInput.claimToken,
        64,
        'execution_claim_token_invalid',
      )
      const executionClaimedBy = exactBoundedText(
        executionInput.claimedBy,
        100,
        'execution_claimed_by_invalid',
      )
      consumed = true
      const permit = await beginTradeseaResetRefundRequestPermit({
        intentId: executionIntentId,
        attemptId,
        claimToken: executionClaimToken,
        claimedBy: executionClaimedBy,
        requestSha256,
        processorEnvironment,
        kind,
        parentTransactionId,
        merchantReferenceId,
        amountCents,
        currency: 'usd',
      })
      if (!permit) {
        return {
          disposition: 'not_issued',
          kind,
          processorEnvironment,
          attemptId,
          parentTransactionId,
          requestSha256,
        }
      }
      if (
        permit.intentId !== executionIntentId
        || permit.attemptId !== attemptId
        || permit.kind !== kind
        || permit.processorEnvironment !== processorEnvironment
        || permit.parentTransactionId !== parentTransactionId
        || permit.merchantReferenceId !== merchantReferenceId
        || permit.amountCents !== amountCents
        || permit.currency !== 'usd'
        || permit.requestSha256 !== requestSha256
        || permit.claimedBy !== executionClaimedBy
      ) {
        fail('database_permit_mismatch')
      }
      const response = await authnetApiEnvelope({
        configuration: authnet,
        body: wireRequest,
        moneyCallMayHaveCrossed: true,
      })
      const responseCode = transactionResponseCode(response)
      if (responseCode === '1') {
        return normalizeSubmitted({
          kind,
          processorEnvironment,
          attemptId,
          parentTransactionId,
          requestSha256,
          response,
        })
      }
      if (
        kind === 'void'
        && (responseCode === '2' || responseCode === '3')
      ) {
        const transaction = response.transactionResponse
        if (!isRecord(transaction)) {
          fail('transaction_response_invalid', true)
        }
        optionalParentResponseIdentity(
          transaction,
          parentTransactionId,
        )
        let evidence: NormalizedAuthnetVoidRefusalEvidence
        try {
          evidence = normalizeAuthnetVoidRefusalEvidence({
            processorEnvironment,
            attemptId,
            requestSha256,
            createTransactionResponse: response,
          })
        } catch {
          fail('void_refusal_evidence_invalid', true)
        }
        return {
          disposition: 'void_not_approved',
          kind: 'void',
          processorEnvironment,
          attemptId,
          parentTransactionId,
          requestSha256,
          evidence,
        }
      }
      return normalizeNeedsReview({
        kind,
        processorEnvironment,
        attemptId,
        parentTransactionId,
        requestSha256,
        response,
      })
    },
  }
}

export async function readTradeseaResetAuthnetSettledParentEvidence(input: {
  probe: TradeseaResetVoidNoEffectProbePermit
}): Promise<NormalizedAuthnetSettledChargeEvidence> {
  const probe = input.probe
  if (
    !probe
    || !PROBE_ID_RE.test(probe.id)
    || typeof probe.intentId !== 'string'
    || probe.intentId.length < 1
    || probe.intentId.length > 50
    || probe.intentId.trim() !== probe.intentId
    || !ATTEMPT_ID_RE.test(probe.attemptId)
    || !TRANSACTION_ID_RE.test(probe.parentTransactionId)
    || !RESET_REFERENCE_RE.test(probe.merchantReferenceId)
    || !Number.isSafeInteger(probe.amountCents)
    || probe.amountCents <= 0
    || probe.amountCents > 2_147_483_647
    || probe.currency !== 'usd'
  ) {
    fail('probe_permit_invalid')
  }
  exactUtc(probe.startedAt, 'probe_permit_started_at_invalid')
  const processorEnvironment = exactEnvironment(
    probe.processorEnvironment,
  )
  const authnet = configuration(processorEnvironment)
  const detailsResponse = await authnetApiEnvelope({
    configuration: authnet,
    moneyCallMayHaveCrossed: false,
    body: {
      getTransactionDetailsRequest: {
        merchantAuthentication: {
          name: authnet.name,
          transactionKey: authnet.transactionKey,
        },
        transId: probe.parentTransactionId,
      },
    },
  })

  let evidence: NormalizedAuthnetSettledChargeEvidence
  try {
    evidence = normalizeAuthnetSettledChargeEvidence({
      processorEnvironment,
      probeId: probe.id,
      transactionDetailsResponse: detailsResponse,
    })
  } catch {
    fail('settled_parent_evidence_invalid')
  }
  if (
    evidence.probeId !== probe.id
    || evidence.processorEnvironment !== processorEnvironment
    || evidence.transactionId !== probe.parentTransactionId
    || evidence.merchantReferenceId !== probe.merchantReferenceId
    || evidence.amountCents !== probe.amountCents
    || evidence.currency !== probe.currency
  ) {
    fail('settled_parent_evidence_mismatch')
  }
  return evidence
}

export function tradeseaResetAuthnetMoneyCallMayHaveCrossed(
  error: unknown,
): boolean {
  return (
    error instanceof TradeseaResetAuthnetAdapterError
    && error.moneyCallMayHaveCrossed
  )
}
