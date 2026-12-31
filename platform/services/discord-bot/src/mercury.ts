import {
  assertPayoutMoneyAuthoritySchemaReady,
  insertMercuryAudit,
  providerDiagnosticCode,
  redactProviderAuditPayload,
  ProviderAuditPersistenceError,
} from './db'

const BASE_URL = 'https://backend.mercury.com/api/v1'

const TOKEN = process.env.MERCURY_WRITE_API_TOKEN || ''
const PAYOUT_ACCOUNT_ID = process.env.MERCURY_PAYOUT_ACCOUNT_ID || ''

export const PER_PAYOUT_CAP_USD = 2500
export const PER_PAYOUT_NET_CAP_USD = 2250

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

export const PER_AFFILIATE_PAYOUT_CAP_USD = 7500

export function isMercuryWriteConfigured(): boolean {
  return !!TOKEN && !!PAYOUT_ACCOUNT_ID
}

export class MercuryWriteError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public responseBody?: any,
  ) {
    super(message)
    this.name = 'MercuryWriteError'
  }
}

interface MercuryFetchOptions {
  method: 'GET' | 'POST'
  path: string
  body?: any

  payoutRequestId: string
  initiatedVia: string
  moneyRecordKind?: 'payout_request' | 'affiliate_payout'
}

async function mercuryFetch(opts: MercuryFetchOptions): Promise<{
  status: number
  data: any
}> {
  if (!TOKEN) throw new MercuryWriteError('MERCURY_WRITE_API_TOKEN not configured', 0)

  await assertPayoutMoneyAuthoritySchemaReady()
  if (opts.moneyRecordKind === 'affiliate_payout' && opts.method === 'POST') {
    try {
      await insertMercuryAudit({
        payoutRequestId: opts.payoutRequestId,
        moneyRecordKind: 'affiliate_payout',
        endpoint: `INTENT ${opts.method} ${opts.path}`,
        requestBody: opts.body ?? null,
        responseStatus: null,
        responseBody: { phase: 'before_provider' },
        initiatedVia: opts.initiatedVia,
      })
    } catch (error) {
      throw new ProviderAuditPersistenceError('before_provider', 'mercury', error)
    }
  }

  const url = `${BASE_URL}${opts.path}`
  const init: RequestInit = {
    method: opts.method,
    headers: {
      'Authorization': `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    },
    signal: AbortSignal.timeout(30_000),
  }
  if (opts.body !== undefined) {
    init.body = JSON.stringify(opts.body)
  }

  const res = await fetch(url, init)
  const text = await res.text()
  let data: any
  try { data = JSON.parse(text) } catch { data = text }

  if (res.status < 200 || res.status >= 300) {
    const code = providerDiagnosticCode(data)
    console.error(
      `[mercury] ${opts.method} ${opts.path} returned HTTP ${res.status}` +
      (code ? ` (code=${code})` : ''),
    )
  }

  try {
    await insertMercuryAudit({
      payoutRequestId: opts.payoutRequestId,
      moneyRecordKind: opts.moneyRecordKind,
      endpoint: `${opts.method} ${opts.path}`,
      requestBody: opts.body ?? null,
      responseStatus: res.status,
      responseBody: data,
      mercuryRequestId:
        typeof data === 'object' && (data?.requestId || data?.id)
          && opts.path.includes('/transactions')
          ? String(data.requestId ?? data.id)
          : null,
      mercuryRecipientId:
        typeof data === 'object' && data?.id && opts.path === '/recipients' ? String(data.id) : null,
      initiatedVia: opts.initiatedVia,
    })
  } catch (error) {
    throw new ProviderAuditPersistenceError('after_provider', 'mercury', error)
  }

  return { status: res.status, data }
}

export type ElectronicAccountType =
  | 'personalChecking'
  | 'personalSavings'
  | 'businessChecking'
  | 'businessSavings'

interface CreateRecipientCommon {
  name: string
  emails: string[]

  routingNumber?: string
  accountNumber?: string
  address: {
    address1: string
    address2?: string | null
    city: string
    region: string
    postalCode: string
    country?: string
  }

  payoutRequestId: string
  initiatedVia: string
  moneyRecordKind?: 'payout_request' | 'affiliate_payout'
}

export interface InternationalWireFields {
  swiftCode: string
  iban?: string
  bankName: string
  bankCityState: string
  bankCountry: string
}

export type CreateRecipientInput =
  | (CreateRecipientCommon & { paymentMethod: 'ach'; electronicAccountType: ElectronicAccountType })
  | (CreateRecipientCommon & { paymentMethod: 'wire'; electronicAccountType?: never })
  | (CreateRecipientCommon & { paymentMethod: 'international_wire'; intl: InternationalWireFields; electronicAccountType?: never })

export interface CreatedRecipient {
  id: string
  status: string
  name: string
  emails: string[]
}

export async function createRecipient(input: CreateRecipientInput): Promise<CreatedRecipient> {
  const body: any = {
    name: input.name,
    emails: input.emails,
  }

  const address: {
    address1: string
    address2?: string
    city: string
    region: string
    postalCode: string
    country: string
  } = {
    address1: input.address.address1,
    city: input.address.city,
    region: input.address.region,
    postalCode: input.address.postalCode,
    country: input.address.country ?? 'US',
  }
  if (input.address.address2) {
    address.address2 = input.address.address2
  }

  if (input.paymentMethod === 'ach') {

    if (!input.electronicAccountType) {
      throw new MercuryWriteError('electronicAccountType is required for ACH', 0)
    }
    if (!input.accountNumber || !input.routingNumber) {
      throw new MercuryWriteError('accountNumber and routingNumber required for ACH', 0)
    }
    body.electronicRoutingInfo = {
      accountNumber: input.accountNumber,
      routingNumber: input.routingNumber,
      electronicAccountType: input.electronicAccountType,
      address,
    }
  } else if (input.paymentMethod === 'wire') {
    if (!input.accountNumber || !input.routingNumber) {
      throw new MercuryWriteError('accountNumber and routingNumber required for domestic wire', 0)
    }
    body.domesticWireRoutingInfo = {
      accountNumber: input.accountNumber,
      routingNumber: input.routingNumber,
      address,
    }
  } else {

    if (!input.intl.swiftCode) {
      throw new MercuryWriteError('swiftCode required for international wire', 0)
    }
    if (!input.intl.iban && !input.accountNumber) {
      throw new MercuryWriteError('Either iban or accountNumber required for international wire', 0)
    }

    const iban = input.intl.iban ? input.intl.iban.toUpperCase().replace(/\s+/g, '') : null
    body.internationalWireRoutingInfo = {
      swiftCode: input.intl.swiftCode.toUpperCase(),
      ...(iban ? { iban } : { accountNumber: input.accountNumber }),
      bankDetails: {
        bankName: input.intl.bankName,
        bankCityState: input.intl.bankCityState,
        bankCountry: input.intl.bankCountry.toUpperCase(),
      },
      address,
    }
  }

  const { status, data } = await mercuryFetch({
    method: 'POST',
    path: '/recipients',
    body,
    payoutRequestId: input.payoutRequestId,
    initiatedVia: input.initiatedVia,
    moneyRecordKind: input.moneyRecordKind,
  })

  if (status < 200 || status >= 300 || !data?.id) {
    const code = providerDiagnosticCode(data)
    throw new MercuryWriteError(
      `createRecipient failed: Mercury HTTP ${status}${code ? ` code=${code}` : ''}`,
      status,
      redactProviderAuditPayload(data),
    )
  }

  return {
    id: String(data.id),
    status: String(data.status ?? 'unknown'),
    name: String(data.name ?? input.name),
    emails: Array.isArray(data.emails) ? data.emails : input.emails,
  }
}

export interface RequestSendMoneyInput {
  recipientId: string
  amount: number
  paymentMethod: 'ach' | 'check' | 'domesticWire' | 'internationalWire'

  payoutRequestId: string

  idempotencyKey?: string
  externalMemo?: string
  note?: string
  initiatedVia: string

  kind?: 'trader' | 'affiliate'
}

export interface SendMoneyRequestResult {
  requestId: string
  status: 'pendingApproval' | 'approved' | 'rejected' | 'cancelled'
  amount: number
  recipientId: string
  accountId: string
  paymentMethod: string
}

export async function requestSendMoney(input: RequestSendMoneyInput): Promise<SendMoneyRequestResult> {
  if (!PAYOUT_ACCOUNT_ID) {
    throw new MercuryWriteError('MERCURY_PAYOUT_ACCOUNT_ID not configured', 0)
  }
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    throw new MercuryWriteError(`Invalid amount ${input.amount}`, 0)
  }

  const cap = input.kind === 'affiliate' ? PER_AFFILIATE_PAYOUT_CAP_USD : PER_PAYOUT_NET_CAP_USD
  if (input.amount > cap) {
    throw new MercuryWriteError(
      `Amount ${input.amount} exceeds hardcoded ${input.kind === 'affiliate' ? 'affiliate' : 'net'} per-payout cap of $${cap}`,
      0,
    )
  }

  const body = {
    recipientId: input.recipientId,
    amount: input.amount,
    paymentMethod: input.paymentMethod,
    idempotencyKey: input.idempotencyKey ?? input.payoutRequestId,
    externalMemo: input.externalMemo,
    note: input.note,
  }

  const { status, data } = await mercuryFetch({
    method: 'POST',
    path: `/account/${encodeURIComponent(PAYOUT_ACCOUNT_ID)}/transactions`,
    body,
    payoutRequestId: input.payoutRequestId,
    initiatedVia: input.initiatedVia,
    moneyRecordKind:
      input.kind === 'affiliate' ? 'affiliate_payout' : 'payout_request',
  })

  if (status !== 200 && status !== 409) {
    const code = providerDiagnosticCode(data)
    throw new MercuryWriteError(
      `requestSendMoney failed: Mercury HTTP ${status}${code ? ` code=${code}` : ''}`,
      status,
      redactProviderAuditPayload(data),
    )
  }

  if (!data?.id && !data?.requestId) {
    throw new MercuryWriteError(
      'No id in Mercury POST /transactions response',
      status,
      redactProviderAuditPayload(data),
    )
  }

  const rawStatus = String(data.status ?? 'pending').toLowerCase()
  const normalizedStatus: 'pendingApproval' | 'approved' | 'rejected' | 'cancelled' =
      rawStatus === 'sent'             ? 'approved'
    : rawStatus === 'failed'           ? 'rejected'
    : rawStatus === 'cancelled'        ? 'cancelled'
    : rawStatus === 'pendingapproval'  ? 'pendingApproval'
    : rawStatus === 'pending'          ? 'pendingApproval'
    : 'pendingApproval'

  return {
    requestId: String(data.id ?? data.requestId),
    status: normalizedStatus,
    amount: Number(data.amount ?? input.amount),
    recipientId: String(data.recipientId ?? data.counterpartyId ?? input.recipientId),
    accountId: String(data.accountId ?? PAYOUT_ACCOUNT_ID),
    paymentMethod: String(data.paymentMethod ?? input.paymentMethod),
  }
}

export async function getSendMoneyRequestByIdempotency(
  payoutRequestId: string,
  paymentMethod: 'ach' | 'check' | 'domesticWire',
  recipientId: string,
  amount: number,
): Promise<SendMoneyRequestResult> {
  return requestSendMoney({
    recipientId,
    amount,
    paymentMethod,
    payoutRequestId,
    initiatedVia: 'cron_poll',
  })
}
