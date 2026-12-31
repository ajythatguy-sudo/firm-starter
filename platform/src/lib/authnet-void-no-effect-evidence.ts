import crypto from 'node:crypto'

export type AuthnetVoidNoEffectEnvironment = 'sandbox' | 'production'

export interface NormalizedAuthnetVoidRefusalEvidence {
  id: string
  processorEnvironment: AuthnetVoidNoEffectEnvironment
  source: 'authnet_sync'
  eventType: 'authnet.sync.void.not_approved'
  attemptId: string
  requestSha256: string
  responseCode: '2' | '3'
  responseTransactionId: string | null
  reasonCode: string
  responseSha256: string
  evidence: Record<string, never>
}

export interface NormalizedAuthnetSettledChargeEvidence {
  id: string
  probeId: string
  processorEnvironment: AuthnetVoidNoEffectEnvironment
  source: 'authnet_reporting'
  eventType: 'authnet.reporting.parent.settled'
  transactionId: string
  merchantReferenceId: string
  transactionType: 'authCaptureTransaction'
  transactionStatus: 'settledSuccessfully'
  responseCode: 1
  amountCents: number
  currency: 'usd'
  batchId: string
  batchSettlementTime: string
  payloadSha256: string
  evidence: Record<string, never>
}

type VoidRefusalInput = {
  processorEnvironment: AuthnetVoidNoEffectEnvironment
  attemptId: string
  requestSha256: string
  createTransactionResponse: unknown
}

type SettledChargeInput = {
  processorEnvironment: AuthnetVoidNoEffectEnvironment
  probeId: string
  transactionDetailsResponse: unknown
}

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

function fail(code: string): never {
  throw new Error(`authnet_void_no_effect:${code}`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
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
): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    fail(code)
  }
  return value
}

function exactEnvironment(
  value: unknown,
): AuthnetVoidNoEffectEnvironment {
  if (value !== 'sandbox' && value !== 'production') {
    fail('environment_invalid')
  }
  return value
}

function exactUtc(value: unknown, code: string): string {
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

function exactUsdCents(value: unknown, code: string): number {
  if (typeof value !== 'string' && typeof value !== 'number') {
    fail(code)
  }
  if (typeof value === 'number' && !Number.isFinite(value)) fail(code)
  const text = typeof value === 'number' ? String(value) : value
  const match = DECIMAL_RE.exec(text)
  if (!match) fail(code)
  const fraction = (match[2] ?? '').padEnd(4, '0')
  if (fraction.slice(2) !== '00') fail(`${code}_fractional_cent`)
  const cents =
    (BigInt(match[1]) * BigInt(100))
    + BigInt(fraction.slice(0, 2) || '0')
  if (cents <= 0 || cents > MAX_POSTGRES_INTEGER_CENTS) fail(code)
  return Number(cents)
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex')
}

function canonicalDigest(value: Record<string, unknown>): string {
  return sha256(JSON.stringify(value))
}

function exactResultEnvelope(
  input: unknown,
  allowedResultCodes: readonly ('Ok' | 'Error')[],
): {
  envelope: Record<string, unknown>
  resultCode: 'Ok' | 'Error'
  messageCode: string
  messageText: string
} {
  if (!isRecord(input)) fail('response_envelope_invalid')
  const messages = input.messages
  const resultCode = isRecord(messages)
    ? messages.resultCode
    : undefined
  if (
    !isRecord(messages)
    || (resultCode !== 'Ok' && resultCode !== 'Error')
    || !allowedResultCodes.includes(resultCode)
  ) {
    fail('response_envelope_not_ok')
  }
  const rows = messages.message
  if (!Array.isArray(rows) || rows.length !== 1 || !isRecord(rows[0])) {
    fail('response_envelope_message_invalid')
  }
  const messageCode = exactString(
    rows[0].code,
    API_MESSAGE_CODE_RE,
    'response_envelope_message_code_invalid',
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
    fail('response_envelope_message_invalid')
  }
  return {
    envelope: input,
    resultCode,
    messageCode,
    messageText,
  }
}

function normalizeResponseTransactionId(value: unknown): string | null {
  if (value === undefined || value === null || value === '' || value === '0') {
    return null
  }
  if (value === 0) return null

  return exactString(
    value,
    TRANSACTION_ID_RE,
    'response_transaction_id_invalid',
  )
}

function exactRefusalResponseCode(
  value: unknown,
): '2' | '3' {
  if (value === 2 || value === '2') return '2'
  if (value === 3 || value === '3') return '3'
  fail('response_not_definitive_refusal')
}

function exactNegativeReason(
  transaction: Record<string, unknown>,
): {
  code: string
  text: string
} {
  const errors = transaction.errors
  const messages = transaction.messages
  if (errors !== undefined && messages !== undefined) {
    fail('negative_reason_ambiguous')
  }
  const rows = errors ?? messages
  if (!Array.isArray(rows) || rows.length !== 1 || !isRecord(rows[0])) {
    fail('negative_reason_invalid')
  }
  const code = exactString(
    rows[0].errorCode ?? rows[0].code,
    REASON_CODE_RE,
    'negative_reason_code_invalid',
  )
  const text = rows[0].errorText ?? rows[0].description
  if (
    typeof text !== 'string'
    || text.length < 1
    || text.length > 1_000
    || text.trim() !== text
  ) {
    fail('negative_reason_text_invalid')
  }
  return { code, text }
}

export function deriveAuthnetVoidRefusalEvidenceId(
  input: Omit<
    NormalizedAuthnetVoidRefusalEvidence,
    'id' | 'evidence'
  >,
): string {
  return `anvrsp_${canonicalDigest({
    version: 1,
    processorEnvironment: input.processorEnvironment,
    source: input.source,
    eventType: input.eventType,
    attemptId: input.attemptId,
    requestSha256: input.requestSha256,
    responseCode: input.responseCode,
    responseTransactionId: input.responseTransactionId,
    reasonCode: input.reasonCode,
    responseSha256: input.responseSha256,
  })}`
}

export function normalizeAuthnetVoidRefusalEvidence(
  input: VoidRefusalInput,
): NormalizedAuthnetVoidRefusalEvidence {
  const processorEnvironment = exactEnvironment(
    input.processorEnvironment,
  )
  const attemptId = exactString(
    input.attemptId,
    ATTEMPT_ID_RE,
    'attempt_id_invalid',
  )
  const requestSha256 = exactString(
    input.requestSha256,
    SHA256_RE,
    'request_sha256_invalid',
  )

  const apiResult = exactResultEnvelope(
    input.createTransactionResponse,
    ['Ok', 'Error'],
  )
  const envelope = apiResult.envelope
  if (envelope.refId !== attemptId) fail('response_reference_mismatch')
  const transaction = envelope.transactionResponse
  if (!isRecord(transaction)) fail('transaction_response_invalid')
  const responseCode = exactRefusalResponseCode(
    transaction.responseCode,
  )
  if (apiResult.resultCode === 'Error' && responseCode !== '3') {
    fail('response_envelope_conflicts_with_refusal')
  }
  const responseTransactionId = normalizeResponseTransactionId(
    transaction.transId,
  )
  const reason = exactNegativeReason(transaction)
  const responseSha256 = canonicalDigest({
    version: 1,
    apiResultCode: apiResult.resultCode,
    apiMessageCode: apiResult.messageCode,
    apiMessageText: apiResult.messageText,
    refId: attemptId,
    responseCode,
    responseTransactionId,
    reasonCode: reason.code,
    reasonText: reason.text,
  })
  const withoutId = {
    processorEnvironment,
    source: 'authnet_sync' as const,
    eventType: 'authnet.sync.void.not_approved' as const,
    attemptId,
    requestSha256,
    responseCode,
    responseTransactionId,
    reasonCode: reason.code,
    responseSha256,
  }
  return {
    id: deriveAuthnetVoidRefusalEvidenceId(withoutId),
    ...withoutId,
    evidence: {},
  }
}

export function deriveAuthnetSettledChargeEvidenceId(
  input: Omit<
    NormalizedAuthnetSettledChargeEvidence,
    'id' | 'evidence'
  >,
): string {
  return `anstl_${canonicalDigest({
    version: 1,
    probeId: input.probeId,
    processorEnvironment: input.processorEnvironment,
    source: input.source,
    eventType: input.eventType,
    transactionId: input.transactionId,
    merchantReferenceId: input.merchantReferenceId,
    transactionType: input.transactionType,
    transactionStatus: input.transactionStatus,
    responseCode: input.responseCode,
    amountCents: input.amountCents,
    currency: input.currency,
    batchId: input.batchId,
    batchSettlementTime: input.batchSettlementTime,
    payloadSha256: input.payloadSha256,
  })}`
}

export function normalizeAuthnetSettledChargeEvidence(
  input: SettledChargeInput,
): NormalizedAuthnetSettledChargeEvidence {
  const processorEnvironment = exactEnvironment(
    input.processorEnvironment,
  )
  const probeId = exactString(
    input.probeId,
    PROBE_ID_RE,
    'probe_id_invalid',
  )
  const apiResult = exactResultEnvelope(
    input.transactionDetailsResponse,
    ['Ok'],
  )
  const envelope = apiResult.envelope
  const transaction = envelope.transaction
  if (!isRecord(transaction)) fail('transaction_details_invalid')
  const transactionId = exactString(
    transaction.transId,
    TRANSACTION_ID_RE,
    'transaction_id_invalid',
  )
  if (transaction.transactionType !== 'authCaptureTransaction') {
    fail('transaction_type_invalid')
  }
  if (transaction.transactionStatus !== 'settledSuccessfully') {
    fail('transaction_not_settled')
  }
  if (transaction.responseCode !== 1 && transaction.responseCode !== '1') {
    fail('transaction_response_not_approved')
  }
  const order = transaction.order
  if (!isRecord(order)) fail('transaction_order_invalid')
  const merchantReferenceId = exactString(
    order.invoiceNumber,
    RESET_REFERENCE_RE,
    'merchant_reference_id_invalid',
  )
  const authAmountCents = exactUsdCents(
    transaction.authAmount,
    'auth_amount_invalid',
  )
  const settleAmountCents = exactUsdCents(
    transaction.settleAmount,
    'settle_amount_invalid',
  )
  if (authAmountCents !== settleAmountCents) {
    fail('amount_fields_conflict')
  }
  if (
    own(transaction, 'currencyCode')
    && transaction.currencyCode !== 'USD'
  ) {
    fail('currency_invalid')
  }
  const batch = transaction.batch
  if (!isRecord(batch) || batch.settlementState !== 'settledSuccessfully') {
    fail('settled_batch_invalid')
  }
  const batchId = exactString(
    batch.batchId,
    TRANSACTION_ID_RE,
    'batch_id_invalid',
  )
  const batchSettlementTime = exactUtc(
    batch.settlementTimeUTC,
    'batch_settlement_time_invalid',
  )
  const payloadSha256 = canonicalDigest({
    version: 1,
    apiResultCode: apiResult.resultCode,
    apiMessageCode: apiResult.messageCode,
    apiMessageText: apiResult.messageText,
    transactionId,
    merchantReferenceId,
    transactionType: 'authCaptureTransaction',
    transactionStatus: 'settledSuccessfully',
    responseCode: 1,
    amountCents: authAmountCents,
    currency: 'usd',
    batchId,
    batchSettlementTime,
  })
  const withoutId = {
    probeId,
    processorEnvironment,
    source: 'authnet_reporting' as const,
    eventType: 'authnet.reporting.parent.settled' as const,
    transactionId,
    merchantReferenceId,
    transactionType: 'authCaptureTransaction' as const,
    transactionStatus: 'settledSuccessfully' as const,
    responseCode: 1 as const,
    amountCents: authAmountCents,
    currency: 'usd' as const,
    batchId,
    batchSettlementTime,
    payloadSha256,
  }
  return {
    id: deriveAuthnetSettledChargeEvidenceId(withoutId),
    ...withoutId,
    evidence: {},
  }
}
