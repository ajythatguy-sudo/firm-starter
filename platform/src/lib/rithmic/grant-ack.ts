import type { Account, RithmicBatchQueueRow } from '@/lib/db'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'
import { isActivationBilling } from '@/lib/accountRules'
import type {
  TradeseaFundedAccountIdentity,
} from '@/lib/tradesea-grant-identity'

export interface TradeseaGrantAcknowledgementIdentity {
  userId: string
  externalAccountId: string
  externalUserId: string
}

const CLOSED_GRANT_ACCOUNT_STATUSES = new Set([
  'breached',
  'cancelled',
  'disabled',
  'expired',
  'failed',
  'failed_terminal',
  'inactive',
  'provisioning_failed',
  'refunded',
  'terminal',
  'upgraded',
])

const ADVANCED_GRANT_ACCOUNT_STATUSES = new Set([
  'awaiting_activation',
  'passed',
  'pending_activation',
])

export function requireTradeseaGrantAcknowledgementIdentity(
  batch: Pick<RithmicBatchQueueRow, 'id' | 'userId' | 'payloadJson'>,
): TradeseaGrantAcknowledgementIdentity {
  const userId = typeof batch.userId === 'string' ? batch.userId.trim() : ''
  const externalAccountId =
    typeof batch.payloadJson?.externalAccountId === 'string'
      ? batch.payloadJson.externalAccountId.trim()
      : ''
  const externalUserId =
    typeof batch.payloadJson?.externalUserId === 'string'
      ? batch.payloadJson.externalUserId.trim()
      : ''

  if (!userId) {
    throw new Error(`batch ${batch.id} has no user_id — cannot complete`)
  }
  if (!externalAccountId) {
    throw new Error(
      `grant acknowledgement quarantined: batch ${batch.id} has an empty externalAccountId`,
    )
  }
  if (!externalUserId) {
    throw new Error(
      `grant acknowledgement quarantined: batch ${batch.id} has an empty externalUserId`,
    )
  }

  return { userId, externalAccountId, externalUserId }
}

export function assertTradeseaGrantAccountMatchesBatch(
  account: Account,
  batch: Pick<RithmicBatchQueueRow, 'id' | 'accountId'>,
  identity: TradeseaGrantAcknowledgementIdentity,
): void {
  const provider = resolveStoredAccountProvider(account)
  if (provider.kind !== 'resolved' || provider.provider !== 'tradesea') {
    throw new Error(
      `grant acknowledgement quarantined: account ${account.id} is not unambiguously attributed to TradeSea`,
    )
  }

  if (account.userId !== identity.userId) {
    throw new Error(
      `grant acknowledgement quarantined: account ${account.id} belongs to a different user`,
    )
  }

  if (
    typeof account.externalAccountId !== 'string'
    || account.externalAccountId.trim() !== identity.externalAccountId
  ) {
    throw new Error(
      `grant acknowledgement quarantined: account ${account.id} externalAccountId does not match batch ${batch.id}`,
    )
  }

  if (
    typeof account.externalUserId !== 'string'
    || account.externalUserId.trim() !== identity.externalUserId
  ) {
    throw new Error(
      `grant acknowledgement quarantined: account ${account.id} externalUserId does not match batch ${batch.id}`,
    )
  }

  if (batch.accountId && batch.accountId !== account.id) {
    throw new Error(
      `grant acknowledgement quarantined: batch ${batch.id} points at a different local account`,
    )
  }
}

export function blocksTradeseaGrantAccountSideEffects(
  account: Pick<Account, 'status'>,
): boolean {
  const status =
    typeof account.status === 'string' ? account.status.trim().toLowerCase() : ''
  return !status
    || CLOSED_GRANT_ACCOUNT_STATUSES.has(status)
    || ADVANCED_GRANT_ACCOUNT_STATUSES.has(status)
}

export function assertTradeseaFundedEvalMatchesBatch(
  evalAccount: Account,
  identity: TradeseaGrantAcknowledgementIdentity,
  evalAccountId: string,
): void {
  const provider = resolveStoredAccountProvider(evalAccount)
  if (
    evalAccount.id !== evalAccountId
    || provider.kind !== 'resolved'
    || provider.provider !== 'tradesea'
    || evalAccount.userId !== identity.userId
    || evalAccount.accountType !== 'evaluation'
  ) {
    throw new Error(
      `grant acknowledgement quarantined: funded eval lineage ${evalAccountId} does not match the TradeSea batch owner`,
    )
  }
}

const FUNDED_EVAL_GRANT_CAPABILITIES = new Set([
  'activation_purchase',
  'funded_auto_grant',
  'admin_expansive_write',
])

export function requireTradeseaFundedGrantContract(
  evalAccount: Account,
  batch: Pick<RithmicBatchQueueRow, 'id' | 'payloadJson'>,
  identity: TradeseaGrantAcknowledgementIdentity,
  evalAccountId: string,
  persistedCapability: string,
): TradeseaFundedAccountIdentity {
  assertTradeseaFundedEvalMatchesBatch(
    evalAccount,
    identity,
    evalAccountId,
  )

  const payload = batch.payloadJson || {}
  const payloadEvalAccountId =
    typeof payload.evalAccountId === 'string'
      ? payload.evalAccountId.trim()
      : ''
  const payloadAccountSize = Number(payload.accountSize)
  const evalAccountSize = Number(evalAccount.accountSize)
  const payloadBillingStyle =
    typeof payload.billingStyle === 'string'
      ? payload.billingStyle
      : ''
  const evalBillingStyle = isActivationBilling(evalAccount.billingStyle)
    ? 'activation'
    : typeof evalAccount.billingStyle === 'string'
        && evalAccount.billingStyle.trim()
      ? evalAccount.billingStyle.trim().toLowerCase()
      : 'standard'
  const payloadAccountStyle =
    payload.accountStyle === 'street'
      ? 'street'
      : payload.accountStyle === 'track'
        ? 'track'
        : null
  const evalAccountStyle =
    evalAccount.accountStyle === 'street' ? 'street' : 'track'
  const evalExternalUserId =
    typeof evalAccount.externalUserId === 'string'
      ? evalAccount.externalUserId.trim()
      : ''

  if (
    !FUNDED_EVAL_GRANT_CAPABILITIES.has(persistedCapability)
    || payload.accountType !== 'funded'
    || payloadEvalAccountId !== evalAccountId
    || payloadAccountSize !== evalAccountSize
    || ![25_000, 50_000, 100_000, 150_000].includes(
      payloadAccountSize,
    )
    || payloadBillingStyle !== evalBillingStyle
    || !['standard', 'activation', 'instant'].includes(
      payloadBillingStyle,
    )
    || payloadAccountStyle !== evalAccountStyle
    || !evalExternalUserId
    || evalExternalUserId !== identity.externalUserId
    || (
      persistedCapability === 'activation_purchase'
      && evalBillingStyle !== 'activation'
    )
    || (
      persistedCapability === 'funded_auto_grant'
      && evalBillingStyle === 'activation'
    )
  ) {
    throw new Error(
      `grant acknowledgement quarantined: funded contract for eval ${evalAccountId} does not exactly match batch ${batch.id}`,
    )
  }

  return {
    userId: identity.userId,
    evalAccountId,
    accountSize:
      payloadAccountSize as TradeseaFundedAccountIdentity['accountSize'],
    billingStyle:
      payloadBillingStyle as TradeseaFundedAccountIdentity['billingStyle'],
    accountStyle: payloadAccountStyle,
    externalUserId: identity.externalUserId,
  }
}
