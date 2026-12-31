import { claimPayoutCustomerNotice, recordPayoutEvent } from '@/lib/db'
import type { PayoutEventActorKind, PayoutEventVisibility } from '@/lib/db'

export const STATUS_TO_STAGE: Record<string, string> = {
  pending: 'requested',
  pending_review: 'under_review',
  awaiting_kyc: 'under_review',
  approved: 'approved',
  processing: 'processing',
  paid: 'paid',
  completed: 'paid',
  rejected: 'rejected',
  failed: 'rejected',
}

export const STAGE_MESSAGE: Record<string, string> = {
  requested: 'We received your payout request.',
  under_review: 'Your payout is completing automated checks.',
  approved: 'Payout approved. Preparing your transfer.',
  processing: 'Your transfer is on its way to your bank.',
  paid: 'Your payout has been sent.',
  rejected: 'Your payout was not approved.',
}

export function stageForStatus(status: string | null | undefined): string | null {
  return STATUS_TO_STAGE[String(status ?? '').toLowerCase()] ?? null
}

export interface RecordTransitionOpts {
  actor?: string
  actorKind?: PayoutEventActorKind
  visibility?: PayoutEventVisibility

  message?: string | null

  stage?: string | null
  payload?: any

  dedupeKey?: string | null
}

export async function recordPayoutTransition(
  payoutId: string,
  fromStatus: string | null,
  toStatus: string,
  opts: RecordTransitionOpts = {},
): Promise<void> {
  const stage = opts.stage ?? stageForStatus(toStatus)
  const message = opts.message ?? (stage ? STAGE_MESSAGE[stage] ?? null : null)
  await recordPayoutEvent({
    payoutRequestId: payoutId,
    eventType: 'status_change',
    stage,
    fromStatus,
    toStatus,
    actor: opts.actor ?? 'system',
    actorKind: opts.actorKind ?? 'system',
    visibility: opts.visibility ?? 'trader',
    message,
    payload: opts.payload ?? {},
    dedupeKey: opts.dedupeKey ?? null,
  }).catch(() => {})
}

export async function claimStageEmail(payoutId: string, stage: string): Promise<boolean> {

  if (stage === 'approved' || stage === 'rejected_generic') return false

  const protectedStatus = {
    paid: 'paid',
    processing: 'approved',
  }[stage] as 'approved' | 'paid' | undefined
  if (protectedStatus) {
    return claimPayoutCustomerNotice(
      payoutId,
      stage as 'paid' | 'processing',
      protectedStatus,
    )
  }
  try {
    const res = await recordPayoutEvent({
      payoutRequestId: payoutId,
      eventType: 'email',
      stage,
      actor: 'system',
      actorKind: 'system',
      visibility: 'internal',
      message: `stage email: ${stage}`,
      dedupeKey: `${payoutId}:email:${stage}`,
    })
    return res.inserted
  } catch {
    return false
  }
}
