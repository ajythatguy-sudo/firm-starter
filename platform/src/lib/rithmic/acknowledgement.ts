import {
  getUserById,
  markTradeseaCycleResetBatchCompleted,
  markTradeseaCycleResetBatchFailed,
  markTradeseaCycleResetBatchNeedsReview,
  updateUser,
  type RithmicBatchOp,
  type RithmicBatchQueueRow,
} from '@/lib/db'
import { decryptRithmicPassword } from '@/lib/rithmic-password-crypto'
import {
  applyTradeseaPaidResetAcknowledgement,
  applyTradeseaPaidResetReview,
  applyTradeseaPaidResetWholeFileFailure,
} from '@/lib/tradesea-reset-purchase'

export type RithmicAcknowledgementHandlerKind = 'grant' | 'non_grant'
export const ADMIN_FULL_RESET_PROJECTION_KIND =
  'admin_full_eval_reset_ack_only_v2' as const

export const RITHMIC_ACKNOWLEDGEMENT_HANDLERS = {
  grant_account: 'grant',
  reset_account: 'non_grant',
  disable_account: 'non_grant',
  enable_account: 'non_grant',
  modify_account_status: 'non_grant',
  reset_password: 'non_grant',
  set_user_status: 'non_grant',
  set_liq_only: 'non_grant',
  equity_run: 'non_grant',
  full_eval_reset: 'non_grant',
  paid_reset: 'non_grant',
  set_rms_account: 'non_grant',
  set_rms_product: 'non_grant',
  set_user_exchange_entitlements: 'non_grant',
  force_pass: 'non_grant',
  force_fail: 'non_grant',
  tradesea_refund_disable: 'non_grant',
  reset_cycle_anchor: 'non_grant',
  chargeback_ban_disable: 'non_grant',
  eval_expiry_disable: 'non_grant',
} as const satisfies Record<RithmicBatchOp, RithmicAcknowledgementHandlerKind>

export function resolveRithmicAcknowledgementHandler(
  opType: string,
): RithmicAcknowledgementHandlerKind | null {
  if (!Object.prototype.hasOwnProperty.call(RITHMIC_ACKNOWLEDGEMENT_HANDLERS, opType)) {
    return null
  }
  return RITHMIC_ACKNOWLEDGEMENT_HANDLERS[
    opType as keyof typeof RITHMIC_ACKNOWLEDGEMENT_HANDLERS
  ]
}

interface AdminFullResetProjection {
  kind: typeof ADMIN_FULL_RESET_PROJECTION_KIND
  reference: string
  accountId: string
  externalAccountId: string
  expectedStatus: string
  expectedResetCount: number
  expectedUpdatedAt: string
}

function adminFullResetProjection(
  batch: RithmicBatchQueueRow,
): AdminFullResetProjection | null {
  if (batch.opType !== 'full_eval_reset') return null
  const payload = batch.payloadJson as Record<string, unknown> | null
  const raw = payload?.acknowledgementProjection
  if (raw == null) {

    return null
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(
      `Admin full-reset batch ${batch.id} has an invalid projection envelope`,
    )
  }
  const projection = raw as Record<string, unknown>
  if (projection.kind !== ADMIN_FULL_RESET_PROJECTION_KIND) {
    throw new Error(
      `Admin full-reset batch ${batch.id} has an unknown projection kind`,
    )
  }

  const reference =
    typeof projection.reference === 'string'
      ? projection.reference.trim()
      : ''
  const accountId =
    typeof projection.accountId === 'string'
      ? projection.accountId
      : ''
  const externalAccountId =
    typeof projection.externalAccountId === 'string'
      ? projection.externalAccountId
      : ''
  const expectedStatus =
    typeof projection.expectedStatus === 'string'
      ? projection.expectedStatus
      : ''
  const expectedResetCount = Number(projection.expectedResetCount)
  const expectedUpdatedAt =
    typeof projection.expectedUpdatedAt === 'string'
      ? projection.expectedUpdatedAt
      : ''

  if (
    !reference ||
    !accountId ||
    batch.accountId !== accountId ||
    !externalAccountId ||
    payload?.externalAccountId !== externalAccountId ||
    !expectedStatus ||
    !Number.isInteger(expectedResetCount) ||
    expectedResetCount < 0 ||
    !expectedUpdatedAt ||
    !Number.isFinite(Date.parse(expectedUpdatedAt))
  ) {
    throw new Error(
      `Admin full-reset batch ${batch.id} failed its projection references`,
    )
  }

  return {
    kind: ADMIN_FULL_RESET_PROJECTION_KIND,
    reference,
    accountId,
    externalAccountId,
    expectedStatus,
    expectedResetCount,
    expectedUpdatedAt,
  }
}

function cycleResetReference(batch: RithmicBatchQueueRow): {
  payoutId: string
  generation: number
  batchId: string
} {
  const payload = batch.payloadJson as Record<string, unknown> | null
  const payoutId =
    typeof payload?.payoutId === 'string'
      ? payload.payoutId
      : ''
  const generation = Number(payload?.resetGeneration)
  if (!payoutId || !Number.isInteger(generation) || generation <= 0) {
    throw new Error(
      `Cycle-reset batch ${batch.id} has an invalid payout reference`,
    )
  }
  return { payoutId, generation, batchId: batch.id }
}

export async function applyRithmicNonGrantAcknowledgement(
  batch: RithmicBatchQueueRow,
): Promise<void> {
  if (batch.opType === 'paid_reset') {
    await applyTradeseaPaidResetAcknowledgement(batch)
    return
  }

  if (batch.opType === 'full_eval_reset') {

    adminFullResetProjection(batch)
    return
  }

  if (batch.opType === 'reset_cycle_anchor') {
    const applied = await markTradeseaCycleResetBatchCompleted(
      cycleResetReference(batch),
    )
    if (!applied) {
      throw new Error(
        `Cycle-reset payout projection refused for batch ${batch.id}`,
      )
    }
    return
  }

  if (batch.opType === 'reset_password') {
    const payload = batch.payloadJson as Record<string, unknown> | null
    const userId = batch.userId || ''
    const credentialUserId =
      typeof payload?.credentialUserId === 'string'
        ? payload.credentialUserId
        : ''
    if (!userId || credentialUserId !== userId) {
      throw new Error(
        `Password-reset batch ${batch.id} has an invalid user reference`,
      )
    }
    const password = decryptRithmicPassword(
      typeof payload?.encryptedPassword === 'string'
        ? payload.encryptedPassword
        : null,
    )
    if (!password) {
      throw new Error(
        `Password-reset batch ${batch.id} has no decryptable pending secret`,
      )
    }
    const user = await getUserById(userId)
    if (!user || !user.rithmicUserId) {
      throw new Error(
        `Password-reset batch ${batch.id} cannot resolve its Rithmic user`,
      )
    }
    if (
      typeof payload?.externalUserId !== 'string' ||
      payload.externalUserId !== user.rithmicUserId
    ) {
      throw new Error(
        `Password-reset batch ${batch.id} targets a different Rithmic user`,
      )
    }
    await updateUser(userId, { rithmicPassword: password } as any)
    try {
      const { sendTradeseaCredentialsEmail } = await import('@/lib/email')
      await sendTradeseaCredentialsEmail(
        user.email,
        user.name,
        user.rithmicUserId,
        password,
      )
    } catch (error: any) {
      console.error("[rithmic-ack] password reset email failed [rithmic/acknowledgement.ts:228]"
      )
    }
  }
}

export async function applyRithmicReviewProjection(
  batch: RithmicBatchQueueRow,
  error: string,
): Promise<void> {
  if (batch.opType === 'paid_reset') {
    await applyTradeseaPaidResetReview(batch, error)
    return
  }
  if (batch.opType !== 'reset_cycle_anchor') return
  const applied = await markTradeseaCycleResetBatchNeedsReview({
    ...cycleResetReference(batch),
    error,
  })
  if (!applied) {
    throw new Error(
      `Cycle-reset review projection refused for batch ${batch.id}`,
    )
  }
}

export async function applyRithmicWholeFileFailureProjection(
  batch: RithmicBatchQueueRow,
  error: string,
): Promise<void> {
  if (batch.opType === 'paid_reset') {
    await applyTradeseaPaidResetWholeFileFailure(batch, error)
    return
  }
  if (batch.opType !== 'reset_cycle_anchor') return
  const applied = await markTradeseaCycleResetBatchFailed({
    ...cycleResetReference(batch),
    error,
  })
  if (!applied) {
    throw new Error(
      `Cycle-reset failure projection refused for batch ${batch.id}`,
    )
  }
}
