import crypto from 'crypto'
import {
  assertPayoutMoneyAuthoritySchemaReady,
  insertWiseAudit,
  providerDiagnosticCode,
  redactProviderAuditPayload,
  ProviderAuditPersistenceError,
} from './db'

const BASE_URL = process.env.WISE_API_BASE || 'https://api.wise.com'

const TOKEN = process.env.WISE_API_TOKEN || ''
const PROFILE_ID = process.env.WISE_PROFILE_ID || ''

const PRIVATE_KEY_RAW = process.env.WISE_PRIVATE_KEY || ''

export const PER_PAYOUT_CAP_USD = 2500
export const PER_PAYOUT_NET_CAP_USD = 2250

export const PER_AFFILIATE_PAYOUT_CAP_USD = 7500

const TRADER_SHARE_ACTIVATION_ISO = '2026-06-07T18:00:00-07:00'
function isNewTierAccount(accountBasisTs: Date | string | null | undefined): boolean {
  if (!accountBasisTs) return false
  const ms = new Date(accountBasisTs).getTime()
  if (!Number.isFinite(ms)) return false
  return ms >= new Date(TRADER_SHARE_ACTIVATION_ISO).getTime()
}
export function traderSharePctForAccount(accountCreatedAt: Date | string | null | undefined): number {
  return isNewTierAccount(accountCreatedAt) ? 0.9 : 0.8
}

const MAX_PAYOUT_GROSS_BY_SIZE: Record<number, number> = {
  25000: 1000,
  50000: 1500,
  100000: 2000,
  150000: 2500,
}

const UNKNOWN_SIZE_MAX_PAYOUT_GROSS = MAX_PAYOUT_GROSS_BY_SIZE[25000]

const GEN2_FLAT_CAP_USD = 2000

export function generationForAccount(input: {
  accountStyle?: string | null
  accountBasisTs?: Date | string | null
  legacyMigrationBonus?: boolean | null
}): 1 | 2 | 3 {
  if (input.accountStyle === 'street') return 3
  if (input.legacyMigrationBonus) return 1
  if (!isNewTierAccount(input.accountBasisTs)) return 1
  return isGen2LockedCohort(input.accountBasisTs) ? 2 : 3
}

const GEN2_CAP_LOCK_END_ISO = '2026-06-23T00:00:00-07:00'
function isGen2LockedCohort(basisTs: Date | string | null | undefined): boolean {
  if (!basisTs) return false
  const t = new Date(basisTs).getTime()
  return Number.isFinite(t) && t < new Date(GEN2_CAP_LOCK_END_ISO).getTime()
}
export function maxPayoutGrossForAccount(
  accountSize: number | null | undefined,
  generation?: 1 | 2 | 3,
  accountBasisTs?: Date | string | null,
): number {
  const size = Number(accountSize)
  const perSize = Number.isFinite(size)
    ? MAX_PAYOUT_GROSS_BY_SIZE[size] ?? UNKNOWN_SIZE_MAX_PAYOUT_GROSS
    : UNKNOWN_SIZE_MAX_PAYOUT_GROSS
  if (generation === 2 && isGen2LockedCohort(accountBasisTs)) {
    return Math.max(perSize, GEN2_FLAT_CAP_USD)
  }
  return perSize
}
export function maxPayoutNetForAccount(
  accountSize: number | null | undefined,
  accountCreatedAt: Date | string | null | undefined,
  generation?: 1 | 2 | 3,
): number {
  return Math.round(maxPayoutGrossForAccount(accountSize, generation, accountCreatedAt) * traderSharePctForAccount(accountCreatedAt))
}

export const SUPPORTED_TARGET_CURRENCIES = new Set([
  'USD', 'EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'CHF', 'SGD', 'HKD', 'JPY',
  'SEK', 'NOK', 'DKK', 'PLN', 'AED', 'ZAR', 'BRL', 'MXN', 'INR',
])

export function isWiseWriteConfigured(): boolean {
  return !!TOKEN && !!PROFILE_ID && !!PRIVATE_KEY_RAW
}

export class WiseWriteError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public responseBody?: any,
  ) {
    super(message)
    this.name = 'WiseWriteError'
  }
}

function wiseProviderFailure(operation: string, status: number, data: any): WiseWriteError {
  const code = providerDiagnosticCode(data)
  return new WiseWriteError(
    `${operation} failed: Wise HTTP ${status}${code ? ` code=${code}` : ''}`,
    status,
    redactProviderAuditPayload(data),
  )
}

interface WiseFetchOptions {
  method: 'GET' | 'POST' | 'PUT'
  path: string
  body?: any

  payoutRequestId: string
  initiatedVia: string
  moneyRecordKind?: 'payout_request' | 'affiliate_payout'

  scaProtected?: boolean
}

interface WiseFetchResult {
  status: number
  data: any
  scaChallenged: boolean
}

async function wiseFetch(opts: WiseFetchOptions): Promise<WiseFetchResult> {
  if (!TOKEN) throw new WiseWriteError('WISE_API_TOKEN not configured', 0)
  if (opts.scaProtected && !PRIVATE_KEY_RAW) {
    throw new WiseWriteError('WISE_PRIVATE_KEY not configured (required for SCA-protected endpoints)', 0)
  }

  await assertPayoutMoneyAuthoritySchemaReady()
  if (opts.moneyRecordKind === 'affiliate_payout' && opts.method !== 'GET') {
    try {
      await insertWiseAudit({
        payoutRequestId: opts.payoutRequestId,
        moneyRecordKind: 'affiliate_payout',
        endpoint: `INTENT ${opts.method} ${opts.path}`,
        requestBody: opts.body ?? null,
        responseStatus: null,
        responseBody: { phase: 'before_provider' },
        initiatedVia: opts.initiatedVia,
      })
    } catch (error) {
      throw new ProviderAuditPersistenceError('before_provider', 'wise', error)
    }
  }

  const url = `${BASE_URL}${opts.path}`
  const baseHeaders: Record<string, string> = {
    'Authorization': `Bearer ${TOKEN}`,
    'Content-Type': 'application/json',
    'Accept': 'application/json',
  }
  const init: RequestInit = {
    method: opts.method,
    headers: baseHeaders,
    signal: AbortSignal.timeout(30_000),
  }
  if (opts.body !== undefined) {
    init.body = JSON.stringify(opts.body)
  }

  let res = await fetch(url, init)
  let scaChallenged = false

  if (opts.scaProtected && res.status === 403) {
    const ott = res.headers.get('x-2fa-approval')
    const approvalResult = res.headers.get('x-2fa-approval-result')
    if (ott && approvalResult !== 'COMPLETED') {
      scaChallenged = true
      const signature = signOtt(ott)
      const signedHeaders: Record<string, string> = {
        ...baseHeaders,
        'X-Signature': signature,
        'X-2FA-Approval': ott,
      }
      res = await fetch(url, {
        method: opts.method,
        headers: signedHeaders,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(30_000),
      })
    }
  }

  const text = await res.text()
  let data: any
  try { data = JSON.parse(text) } catch { data = text }

  if (res.status < 200 || res.status >= 300) {
    const code = providerDiagnosticCode(data)
    console.error(
      `[wise] ${opts.method} ${opts.path} returned HTTP ${res.status}; ` +
      `SCA challenged=${scaChallenged}` + (code ? `; code=${code}` : ''),
    )
  }

  try {
    await insertWiseAudit({
      payoutRequestId: opts.payoutRequestId,
      moneyRecordKind: opts.moneyRecordKind,
      endpoint: `${opts.method} ${opts.path}`,
      requestBody: opts.body ?? null,
      responseStatus: res.status,
      responseBody: data,
      wiseTransferId:
        typeof data === 'object' && data?.id && opts.path.includes('/transfers') && !opts.path.includes('/payments')
          ? String(data.id) : null,
      wiseRecipientId:
        typeof data === 'object' && data?.id && opts.path === '/v1/accounts'
          ? String(data.id) : null,
      wiseQuoteId:
        typeof data === 'object' && data?.id && opts.path.includes('/quotes')
          ? String(data.id) : null,
      scaChallenged,
      initiatedVia: opts.initiatedVia,
    })
  } catch (error) {
    throw new ProviderAuditPersistenceError('after_provider', 'wise', error)
  }

  return { status: res.status, data, scaChallenged }
}

function signOtt(ott: string): string {
  if (!PRIVATE_KEY_RAW) {
    throw new WiseWriteError('Cannot sign SCA challenge — WISE_PRIVATE_KEY not set', 0)
  }

  const pem = PRIVATE_KEY_RAW.includes('\\n')
    ? PRIVATE_KEY_RAW.replace(/\\n/g, '\n')
    : PRIVATE_KEY_RAW
  const signer = crypto.createSign('RSA-SHA256')
  signer.update(ott, 'utf8')
  signer.end()
  return signer.sign(pem).toString('base64')
}

export interface CreateQuoteInput {
  sourceCurrency: string
  targetCurrency: string
  sourceAmount: number
  payoutRequestId: string
  initiatedVia: string
  moneyRecordKind?: 'payout_request' | 'affiliate_payout'
}

export interface CreatedQuote {
  id: string
  rate: number
  fee: number
  targetAmount: number
}

export async function createQuote(input: CreateQuoteInput): Promise<CreatedQuote> {
  if (!PROFILE_ID) throw new WiseWriteError('WISE_PROFILE_ID not configured', 0)

  const src = input.sourceCurrency.toUpperCase()
  const tgt = input.targetCurrency.toUpperCase()
  if (!SUPPORTED_TARGET_CURRENCIES.has(tgt)) {
    throw new WiseWriteError(`Unsupported target currency ${tgt}`, 0)
  }
  if (!Number.isFinite(input.sourceAmount) || input.sourceAmount <= 0) {
    throw new WiseWriteError(`Invalid sourceAmount ${input.sourceAmount}`, 0)
  }

  const body = {
    sourceCurrency: src,
    targetCurrency: tgt,
    sourceAmount: input.sourceAmount,
    payOut: 'BALANCE',
    preferredPayIn: 'BALANCE',
  }

  const { status, data } = await wiseFetch({
    method: 'POST',
    path: `/v3/profiles/${encodeURIComponent(PROFILE_ID)}/quotes`,
    body,
    payoutRequestId: input.payoutRequestId,
    initiatedVia: input.initiatedVia,
    moneyRecordKind: input.moneyRecordKind,
  })

  if (status < 200 || status >= 300 || !data?.id) {
    throw wiseProviderFailure('createQuote', status, data)
  }

  let fee = Number(data.fee?.total ?? 0)
  let targetAmount = Number(data.targetAmount ?? 0)
  if (Array.isArray(data.paymentOptions) && data.paymentOptions.length > 0) {
    const opt = data.paymentOptions.find((o: any) => o.payIn === 'BALANCE' && o.payOut === 'BALANCE')
      ?? data.paymentOptions[0]
    fee = Number(opt.fee?.total ?? fee)
    targetAmount = Number(opt.targetAmount ?? targetAmount)
  }

  return {
    id: String(data.id),
    rate: Number(data.rate ?? 0),
    fee,
    targetAmount,
  }
}

export interface CreateEmailRecipientInput {
  accountHolderName: string
  email: string
  currency: string
  payoutRequestId: string
  initiatedVia: string
  moneyRecordKind?: 'payout_request' | 'affiliate_payout'
}

export interface CreatedRecipient {
  id: string
  type: string
  email: string
  name: string
}

export async function createEmailRecipient(input: CreateEmailRecipientInput): Promise<CreatedRecipient> {
  if (!PROFILE_ID) throw new WiseWriteError('WISE_PROFILE_ID not configured', 0)

  const currency = input.currency.toUpperCase()
  if (!SUPPORTED_TARGET_CURRENCIES.has(currency)) {
    throw new WiseWriteError(`Unsupported recipient currency ${currency}`, 0)
  }
  if (!input.email.includes('@')) {
    throw new WiseWriteError(`Invalid email ${input.email}`, 0)
  }

  const accountHolderName = (input.accountHolderName ?? '').trim()
  if (!accountHolderName) {
    throw new WiseWriteError('accountHolderName is required and cannot be empty for a Wise email recipient', 0)
  }

  const body = {
    currency,
    type: 'email',
    profile: Number(PROFILE_ID) || PROFILE_ID,
    accountHolderName,
    ownedByCustomer: false,
    details: {
      email: input.email.toLowerCase(),
      legalType: 'PRIVATE',
    },
  }

  const { status, data } = await wiseFetch({
    method: 'POST',
    path: '/v1/accounts',
    body,
    payoutRequestId: input.payoutRequestId,
    initiatedVia: input.initiatedVia,
    moneyRecordKind: input.moneyRecordKind,
  })

  if (status < 200 || status >= 300 || !data?.id) {
    throw wiseProviderFailure('createEmailRecipient', status, data)
  }

  return {
    id: String(data.id),
    type: String(data.type ?? 'email'),
    email: String(data.details?.email ?? input.email),
    name: String(data.accountHolderName ?? accountHolderName),
  }
}

export interface CreateTransferInput {
  recipientId: string
  quoteId: string
  payoutRequestId: string

  idempotencyKey?: string
  reference?: string
  initiatedVia: string
  moneyRecordKind?: 'payout_request' | 'affiliate_payout'
}

export interface CreatedTransfer {
  id: string
  status: string
  rate: number
  reference: string | null
}

export async function createTransfer(input: CreateTransferInput): Promise<CreatedTransfer> {
  if (!input.recipientId) throw new WiseWriteError('recipientId required', 0)
  if (!input.quoteId) throw new WiseWriteError('quoteId required', 0)
  if (!input.payoutRequestId) throw new WiseWriteError('payoutRequestId required for idempotency', 0)

  const customerTransactionId = stableUuidFromPayoutId(
    input.idempotencyKey ?? input.payoutRequestId,
  )

  const reference = (input.reference ?? `Pilot payout`).slice(0, 35)

  const body = {
    targetAccount: Number(input.recipientId),
    quoteUuid: input.quoteId,
    customerTransactionId,
    details: {
      reference,
      transferPurpose: 'verification.transfers.purpose.pay.bills',
      sourceOfFunds: 'verification.source.of.funds.other',
    },
  }

  const { status, data } = await wiseFetch({
    method: 'POST',
    path: '/v1/transfers',
    body,
    payoutRequestId: input.payoutRequestId,
    initiatedVia: input.initiatedVia,
    moneyRecordKind: input.moneyRecordKind,
  })

  const acceptedOrIdempotentReplay =
    (status >= 200 && status < 300) || status === 409
  if (!acceptedOrIdempotentReplay || !data?.id) {
    throw wiseProviderFailure('createTransfer', status, data)
  }

  return {
    id: String(data.id),
    status: String(data.status ?? 'incoming_payment_waiting'),
    rate: Number(data.rate ?? 0),
    reference: data.reference ? String(data.reference) : null,
  }
}

export interface FundTransferInput {
  transferId: string
  payoutRequestId: string
  initiatedVia: string
  moneyRecordKind?: 'payout_request' | 'affiliate_payout'
}

export interface FundTransferResult {
  type: string
  status: string
  errorCode?: string | null
  scaChallenged: boolean
}

export async function fundTransfer(input: FundTransferInput): Promise<FundTransferResult> {
  if (!PROFILE_ID) throw new WiseWriteError('WISE_PROFILE_ID not configured', 0)
  if (!input.transferId) throw new WiseWriteError('transferId required', 0)

  const body = { type: 'BALANCE' }

  const { status, data, scaChallenged } = await wiseFetch({
    method: 'POST',
    path: `/v3/profiles/${encodeURIComponent(PROFILE_ID)}/transfers/${encodeURIComponent(input.transferId)}/payments`,
    body,
    payoutRequestId: input.payoutRequestId,
    initiatedVia: input.initiatedVia,
    moneyRecordKind: input.moneyRecordKind,
    scaProtected: true,
  })

  if (status < 200 || status >= 300) {
    throw wiseProviderFailure('fundTransfer', status, data)
  }

  const fundStatus = String(data?.status ?? 'unknown').toUpperCase()
  if (fundStatus !== 'COMPLETED') {
    throw wiseProviderFailure('fundTransfer non-COMPLETED', status, data)
  }

  return {
    type: String(data.type ?? 'BALANCE'),
    status: fundStatus,
    errorCode: data?.errorCode ?? null,
    scaChallenged,
  }
}

export interface TransferStatus {
  id: string
  status: string
  sourceCurrency: string
  targetCurrency: string
  sourceValue: number
  targetValue: number
}

export async function getTransferStatus(
  transferId: string,
  payoutRequestId: string,
  moneyRecordKind: 'payout_request' | 'affiliate_payout' = 'payout_request',
): Promise<TransferStatus> {
  const { status, data } = await wiseFetch({
    method: 'GET',
    path: `/v1/transfers/${encodeURIComponent(transferId)}`,
    payoutRequestId,
    initiatedVia: 'cron_poll',
    moneyRecordKind,
  })

  if (status < 200 || status >= 300 || !data?.id) {
    throw wiseProviderFailure('getTransferStatus', status, data)
  }

  return {
    id: String(data.id),
    status: String(data.status ?? 'unknown'),
    sourceCurrency: String(data.sourceCurrency ?? ''),
    targetCurrency: String(data.targetCurrency ?? ''),
    sourceValue: Number(data.sourceValue ?? 0),
    targetValue: Number(data.targetValue ?? 0),
  }
}

function stableUuidFromPayoutId(payoutId: string): string {
  const digest = crypto.createHash('sha256').update(payoutId, 'utf8').digest()
  const bytes = Buffer.from(digest.subarray(0, 16))

  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export function isTerminalWiseStatus(status: string): boolean {
  return [
    'outgoing_payment_sent',
    'cancelled',
    'funds_refunded',
    'charged_back',
  ].includes(status)
}

export function isPaidWiseStatus(status: string): boolean {
  return status === 'outgoing_payment_sent'
}
