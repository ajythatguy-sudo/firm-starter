import { getAccountById } from '@/lib/db'
import {
  shipAdminOp,
  type AdminOpShipResult,
} from '@/lib/rithmic/admin-ops'
import {
  getTradeseaResetPurchaseIntent,
  markTradeseaResetBatchNotDispatched,
  markTradeseaResetPreBindNotDispatched,
  markTradeseaResetBatchSubmitted,
  markTradeseaResetBatchUnknown,
  paidResetAcknowledgementProjection,
  TradeseaResetPurchaseError,
  type TradeseaResetPurchaseIntent,
} from '@/lib/tradesea-reset-purchase'
import { buildTradeseaResetPlan } from '@/lib/tradesea-reset-plan'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export interface TradeseaResetDispatchResult {
  intent: TradeseaResetPurchaseIntent
  transport: AdminOpShipResult
}

export async function dispatchTradeseaResetPurchase(
  intentId: string,
): Promise<TradeseaResetDispatchResult> {
  const intent = await getTradeseaResetPurchaseIntent(intentId)
  if (
    !intent
    || !['captured', 'vendor_retryable'].includes(intent.state)
    || !intent.authnetTransId
  ) {
    throw new TradeseaResetPurchaseError(
      'state_conflict',
      'Only an exact captured TradeSea reset intent can be dispatched.',
    )
  }

  const account = await getAccountById(intent.accountId)
  if (!account || account.userId !== intent.userId) {
    throw new TradeseaResetPurchaseError(
      'state_conflict',
      'The TradeSea reset account owner binding no longer matches.',
    )
  }
  const provider = resolveStoredAccountProvider(account)
  if (
    provider.kind === 'invalid'
    || provider.provider !== 'tradesea'
    || account.externalAccountId !== intent.externalAccountId
  ) {
    throw new TradeseaResetPurchaseError(
      'state_conflict',
      'The TradeSea reset provider binding no longer matches.',
    )
  }

  const plan = buildTradeseaResetPlan({
    ibId: process.env.RITHMIC_IB_ID || '',
    externalAccountId: intent.externalAccountId,
    accountSize: intent.accountSize,
    accountType: intent.accountType,
    billingStyle: intent.billingStyle,
    accountStyle: intent.accountStyle,
    createdAt: intent.accountCreatedAt,
  })
  if (
    plan.version !== intent.resetPlanVersion
    || plan.sha256 !== intent.resetPlanSha256
    || plan.csvSha256 !== intent.resetPlanCsvSha256
  ) {
    throw new TradeseaResetPurchaseError(
      'intent_collision',
      'The current reset recipe does not match the captured immutable plan.',
    )
  }

  const transport = await shipAdminOp({
    releaseCapability: 'reset_purchase',
    account,
    opType: 'paid_reset',
    ops: plan.ops,
    payload: {
      resetPlan: intent.resetPlanJson,
      acknowledgementProjection: paidResetAcknowledgementProjection(intent),
    },
    resetPurchaseReservation: {
      intentId: intent.id,
      expectedPlanSha256: plan.sha256,
      expectedCsvSha256: plan.csvSha256,
    },
  })

  if (transport.ok && transport.outcome === 'submitted') {
    const stamped = await markTradeseaResetBatchSubmitted({
      intentId: intent.id,
      batchId: transport.batchId,
      filename: transport.filename,
    })
    if (!stamped) {

      await markTradeseaResetBatchUnknown({
        intentId: intent.id,
        batchId: transport.batchId,
        error:
          'SFTP submitted but the reset intent submitted stamp was refused.',
      }).catch(() => false)
    }
  } else if (transport.outcome === 'unknown_outcome') {
    await markTradeseaResetBatchUnknown({
      intentId: intent.id,
      batchId: transport.batchId,
      error: transport.error || 'Rithmic reset dispatch outcome is unknown.',
    }).catch(() => false)
  } else if (
    transport.outcome === 'not_dispatched'
    && transport.transportProof?.contract === 'rithmic_sftp_not_dispatched_v1'
    && transport.transportProof.renameAttempted === false
  ) {
    const boundRecovery = await markTradeseaResetBatchNotDispatched({
      intentId: intent.id,
      transportProof: transport.transportProof,
      error: transport.error || 'Rithmic reset was proven not dispatched.',
    }).catch(() => null)
    if (!boundRecovery && transport.transportProof) {
      await markTradeseaResetPreBindNotDispatched({
        intentId: intent.id,
        transportProof: transport.transportProof,
        error:
          transport.error || 'Rithmic reset was proven not dispatched.',
      }).catch(() => false)
    }
  }

  const current = await getTradeseaResetPurchaseIntent(intent.id)
  if (!current) {
    throw new TradeseaResetPurchaseError(
      'state_conflict',
      'The TradeSea reset intent disappeared after dispatch.',
    )
  }
  return { intent: current, transport }
}
