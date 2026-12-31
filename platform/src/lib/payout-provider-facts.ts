export const DEEPCHARTS_INTRINSIC_ORDER_GAP_REASONS = [
  'same_instant_entry_and_exit_order_unprovable',
  'same_instant_multi_leg_order_unprovable',
] as const

export type DeepchartsIntrinsicOrderGapReason =
  typeof DEEPCHARTS_INTRINSIC_ORDER_GAP_REASONS[number]

const INTRINSIC_ORDER_GAP_REASONS = new Set<string>(
  DEEPCHARTS_INTRINSIC_ORDER_GAP_REASONS,
)

export function isDeepchartsIntrinsicOrderGapReason(
  value: unknown,
): value is DeepchartsIntrinsicOrderGapReason {
  return typeof value === 'string' && INTRINSIC_ORDER_GAP_REASONS.has(value)
}

export interface DeepchartsIntrinsicOrderGap {
  logical_position_id: string
  source_trade_ids: string[]
  primary_adapter_reason: string
  group_deficit_adapter_reason: string | null
  position_upper_bound_unavailable: boolean
}

export interface DeepchartsLegacyProvenanceAttestation {
  v: 1
  attestedAt: string
  attestedBy: 'evaluator'
  capturedBeforeRequest: true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function parseDeepchartsLegacyProvenanceAttestation(
  value: unknown,
): DeepchartsLegacyProvenanceAttestation | null {
  if (!isRecord(value)) return null
  if (
    value.v !== 1
    || value.attestedBy !== 'evaluator'
    || value.capturedBeforeRequest !== true

    || 'resetFiredInference' in value
    || typeof value.attestedAt !== 'string'
    || !Number.isFinite(Date.parse(value.attestedAt))
  ) {
    return null
  }
  return value as unknown as DeepchartsLegacyProvenanceAttestation
}

export interface WealthchartsLegacyRiskResetAudit {
  observedAt: string
  currentPayoutId: string
  currentUserId: string
  currentAccountId: string
  currentCreatedAt: string
  accountCreatedAt: string
  priorPayout: {
    id: string
    status: string
    createdAt: string
    paidAt: string | null
    wcRiskResetStatus: string | null
    wcRiskResetSubmittedAt: string | null
  } | null
}

function canonicalIso(value: unknown): string | null {
  const ms = Date.parse(String(value ?? ''))
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

export function wealthchartsLegacyRiskResetAuditProvesSubmitted(input: {
  audit: WealthchartsLegacyRiskResetAudit | null
  payoutId: string
  userId: string
  accountId: string
  payoutCreatedAt: string
}): boolean {
  const audit = input.audit
  const prior = audit?.priorPayout
  const currentCreatedAt = canonicalIso(audit?.currentCreatedAt)
  const priorCreatedAt = canonicalIso(prior?.createdAt)
  const submittedAt = canonicalIso(prior?.wcRiskResetSubmittedAt)
  const payoutCreatedAt = canonicalIso(input.payoutCreatedAt)
  return !!(
    audit
    && prior
    && payoutCreatedAt
    && currentCreatedAt === payoutCreatedAt
    && audit.currentPayoutId === input.payoutId
    && audit.currentUserId === input.userId
    && audit.currentAccountId === input.accountId
    && prior.wcRiskResetStatus === 'submitted'
    && priorCreatedAt
    && submittedAt
    && Date.parse(priorCreatedAt) < Date.parse(payoutCreatedAt)
    && Date.parse(priorCreatedAt) <= Date.parse(submittedAt)
    && Date.parse(submittedAt) <= Date.parse(payoutCreatedAt)
  )
}
