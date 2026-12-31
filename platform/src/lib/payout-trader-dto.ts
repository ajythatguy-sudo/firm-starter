import { payoutSlaDueAt } from '@/lib/accountRules'

export interface TraderPayoutDto {
  id: string
  accountId: string
  amount: number
  status: string
  paymentMethod: string | null
  tradingDays: number
  winningDays: number
  reviewedAt: string | null
  paidAt: string | null
  createdAt: string
  updatedAt: string
  mercurySendStatus: string | null
  wiseSendStatus: string | null
  resolutionState: 'system_correction' | null

  denialMessage: string | null

  slaDueAt: string | null
}

const TRADER_VISIBLE_PAYOUT_STATUSES = new Set([
  'pending',
  'pending_review',
  'awaiting_kyc',
  'approved',
  'processing',
  'paid',
  'completed',
  'rejected',
])

const TRADER_VISIBLE_PAYMENT_METHODS = new Set([
  'ach',
  'wire',
  'wise',
  'international_wire',
  'bank',
])

const TRADER_VISIBLE_MERCURY_STATES = new Set([
  'proposing',
  'proposing_v2',
  'executing',
  'pendingapproval',
  'filed',
  'approved',
])

const TRADER_VISIBLE_WISE_STATES = new Set([
  'proposing',
  'proposing_v2',
  'executing',
  'incoming_payment_waiting',
  'incoming_payment_initiated',
  'processing',
  'funds_converted',
  'bounced_back',
  'unknown',
  'outgoing_payment_sent',
])

function finiteNumber(value: unknown): number {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

function nullableIso(value: unknown): string | null {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    return null
  }
  return new Date(value).toISOString()
}

function requiredIso(value: unknown): string {
  return nullableIso(value) ?? new Date(0).toISOString()
}

const EVALUATOR_DENY_DECISIONS = new Set(['DENY', 'DENY_AND_TERMINATE'])

function isEvaluatorDenyVerdict(value: unknown): boolean {
  return EVALUATOR_DENY_DECISIONS.has(String(value ?? '').trim().toUpperCase())
}

function traderText(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : ''
  return text ? text : null
}

function visibleEnum(value: unknown, allowed: Set<string>): string | null {
  const normalized = String(value ?? '').trim().toLowerCase()
  return allowed.has(normalized) ? normalized : null
}

export function toTraderPayoutDto(payout: Record<string, any>): TraderPayoutDto {
  const status = visibleEnum(payout.status, TRADER_VISIBLE_PAYOUT_STATUSES)
  const resolutionState =
    String(payout.aiEvalStatus ?? '').trim().toLowerCase() === 'remediation'
      ? 'system_correction' as const
      : null

  const publicStatus = resolutionState === 'system_correction'
    ? 'pending'
    : status ?? 'pending'
  return {
    id: String(payout.id ?? ''),
    accountId: String(payout.accountId ?? ''),
    amount: finiteNumber(payout.amount),
    status: publicStatus,
    paymentMethod: visibleEnum(
      payout.paymentMethod,
      TRADER_VISIBLE_PAYMENT_METHODS,
    ),
    tradingDays: Math.max(0, Math.trunc(finiteNumber(payout.tradingDays))),
    winningDays: Math.max(0, Math.trunc(finiteNumber(payout.winningDays))),
    reviewedAt: nullableIso(payout.reviewedAt),
    paidAt: nullableIso(payout.paidAt),
    createdAt: requiredIso(payout.createdAt),
    updatedAt: requiredIso(payout.updatedAt),
    mercurySendStatus: visibleEnum(
      payout.mercurySendStatus,
      TRADER_VISIBLE_MERCURY_STATES,
    ),
    wiseSendStatus: visibleEnum(
      payout.wiseSendStatus,
      TRADER_VISIBLE_WISE_STATES,
    ),
    resolutionState,
    denialMessage: publicStatus === 'rejected' && isEvaluatorDenyVerdict(payout.aiEvalDecision)
      ? traderText(payout.aiEvalMessage)
      : null,
    slaDueAt: publicStatus === 'rejected'
      ? null
      : payoutSlaDueAt(nullableIso(payout.reviewedAt)),
  }
}
