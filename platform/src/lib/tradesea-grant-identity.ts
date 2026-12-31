import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export type TradeseaFundedGrantReleaseCapability =
  | 'activation_purchase'
  | 'funded_auto_grant'
  | 'admin_expansive_write'

export interface TradeseaFundedGrantIdentity {
  evalAccountId: string
  accountSize: 25_000 | 50_000 | 100_000 | 150_000
  billingStyle: 'standard' | 'activation' | 'instant'
  accountStyle: 'track' | 'street'
  releaseCapability: TradeseaFundedGrantReleaseCapability
  externalUserId?: string | null
  activationInvoiceId?: string | null
  activationOrderId?: string | null
  activationPaymentId?: string | null
}

export interface TradeseaFundedAccountIdentity
  extends Omit<TradeseaFundedGrantIdentity, 'releaseCapability'> {
  userId: string
}

const SIZE_KEYS: Record<TradeseaFundedGrantIdentity['accountSize'], string> = {
  25_000: '25k',
  50_000: '50k',
  100_000: '100k',
  150_000: '150k',
}

const MATERIALIZED_LIVE_FUNDED_STATUSES = new Set([
  'active',
  'awaiting_agreement',
  'waiting_slot',
])

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function isExactTradeseaFundedGrantPayload(
  payload: unknown,
  expected: TradeseaFundedGrantIdentity,
): boolean {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return false
  }

  const candidate = payload as Record<string, unknown>
  const expectedExternalUserId = expected.externalUserId?.trim()
  const expectedActivationInvoiceId =
    expected.activationInvoiceId?.trim()
  const expectedActivationOrderId =
    expected.activationOrderId?.trim()
  const expectedActivationPaymentId =
    expected.activationPaymentId?.trim()

  return (
    candidate.accountType === 'funded'
    && candidate.evalAccountId === expected.evalAccountId
    && candidate.accountSize === expected.accountSize
    && candidate.sizeKey === SIZE_KEYS[expected.accountSize]
    && candidate.billingStyle === expected.billingStyle
    && candidate.accountStyle === expected.accountStyle
    && candidate.releaseCapability === expected.releaseCapability
    && isNonEmptyString(candidate.externalUserId)
    && (
      !expectedExternalUserId
      || candidate.externalUserId === expectedExternalUserId
    )
    && (
      !expectedActivationInvoiceId
      || candidate.activationInvoiceId === expectedActivationInvoiceId
    )
    && (
      !expectedActivationOrderId
      || candidate.activationOrderId === expectedActivationOrderId
    )
    && (
      !expectedActivationPaymentId
      || candidate.activationPaymentId === expectedActivationPaymentId
    )
    && isNonEmptyString(candidate.externalAccountId)
    && isNonEmptyString(candidate.filename)
  )
}

export function isExactTradeseaFundedAccount(
  account: unknown,
  expected: TradeseaFundedAccountIdentity,
): boolean {
  if (!account || typeof account !== 'object' || Array.isArray(account)) {
    return false
  }
  const candidate = account as Record<string, unknown>
  const provider = resolveStoredAccountProvider(candidate)
  const expectedExternalUserId = expected.externalUserId?.trim()

  return (
    provider.kind === 'resolved'
    && provider.provider === 'tradesea'
    && candidate.userId === expected.userId
    && candidate.accountType === 'funded'
    && candidate.fundedEvalAccountId === expected.evalAccountId
    && candidate.accountSize === expected.accountSize
    && candidate.billingStyle === expected.billingStyle
    && candidate.accountStyle === expected.accountStyle
    && isNonEmptyString(candidate.externalUserId)
    && (
      !expectedExternalUserId
      || candidate.externalUserId === expectedExternalUserId
    )
    && isNonEmptyString(candidate.externalAccountId)
  )
}

export function isExactMaterializedTradeseaFundedAccount(
  account: unknown,
  expected: TradeseaFundedAccountIdentity,
): boolean {
  if (!isExactTradeseaFundedAccount(account, expected)) return false
  const candidate = account as Record<string, unknown>
  const status =
    typeof candidate.status === 'string'
      ? candidate.status.trim().toLowerCase()
      : ''
  return (
    candidate.provisioningStatus === 'completed'
    && MATERIALIZED_LIVE_FUNDED_STATUSES.has(status)
  )
}
