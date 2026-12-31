import {
  canonicalPayoutJson,
  validatePayoutPaymentTermsBinding,
  validatePayoutPaymentTermsShape,
} from './payout-dispatch-terms'
import { PAYOUT_EVIDENCE_SCHEMA_VERSION } from './payout-evaluator-revision'

export const PAYOUT_VERDICT_BINDING_VERSION = PAYOUT_EVIDENCE_SCHEMA_VERSION

export const PAYOUT_RULE_IDS = [
  'min_trading_days',
  'min_winning_days',
  'payout_cap',
  'profit_share_limit',
  'open_positions',
  'contracted_holds',
  'mae_limit',
  'consistency',
  'profit_concentration',
  'doubling_down',
  'over_trading',
  'bot_like_execution',
  'scheduled_event_pre_positioning',
  'cross_account_hedge',

  'conduct_combination',

  'repeat_conduct',
  'fraud_confirmed',
  'kyc_unverified',
  'funded_account_cap',

  'marketing_account',
] as const

export type PayoutRuleId = typeof PAYOUT_RULE_IDS[number]

const RULE_ID_SET = new Set<string>(PAYOUT_RULE_IDS)

export function isPayoutRuleId(value: unknown): value is PayoutRuleId {
  return typeof value === 'string' && RULE_ID_SET.has(value)
}

export type PayoutVerdictProvider = 'wealthcharts' | 'volumetrica'

export type PayoutVerdictDecision = 'APPROVE' | 'DENY'

export interface PayoutVerdictRunStamp {
  payout_id: string
  user_id: string
  account_id: string
  request_created_at: string
  provider: PayoutVerdictProvider
  evaluator_rev: string
  eval_generation: number
}

export interface PayoutVerdictBinding {
  v: typeof PAYOUT_VERDICT_BINDING_VERSION
  run: PayoutVerdictRunStamp
  adjudication: {
    decision: PayoutVerdictDecision
    reason_code: string | null

    failed_rules: string[]
    authority: 'server_deterministic'
  }

  payment_terms?: unknown
}

export type PayoutVerdictBindingValidation =
  | { ok: true; binding: PayoutVerdictBinding }
  | { ok: false; reason: string }

export interface PayoutVerdictRecord {
  id: unknown
  userId: unknown
  accountId: unknown
  createdAt: unknown
  amount?: unknown
  paymentMethod?: unknown
  paymentDetails?: unknown
  tosAckVersion?: unknown
  tosAckSha256?: unknown
  tosAckSnapshot?: unknown
  provider?: unknown
  tradeDataSnapshot?: unknown
  status?: unknown
  aiEvalStatus?: unknown
  aiEvalDecision?: unknown
  aiEvalReasonCode?: unknown
  aiEvalGeneration?: unknown
  aiEvalEvidence?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function instantMs(value: unknown): number {
  if (value instanceof Date) return value.getTime()
  return Date.parse(String(value ?? ''))
}

function sameInstant(left: unknown, right: unknown): boolean {
  const leftMs = instantMs(left)
  const rightMs = instantMs(right)
  return Number.isFinite(leftMs) && Number.isFinite(rightMs) && leftMs === rightMs
}

export function canonicalVerdictProvider(value: unknown): PayoutVerdictProvider | null {
  const provider = String(value ?? '').trim().toLowerCase()
  return provider === 'wealthcharts' || provider === 'volumetrica' ? provider : null
}

export function resolveVerdictProvider(input: {
  provider?: unknown
  tradeDataSnapshot?: unknown
}): { ok: true; provider: PayoutVerdictProvider } | { ok: false; reason: string } {
  const snapshot = isRecord(input.tradeDataSnapshot) ? input.tradeDataSnapshot : null
  const rowProvider = input.provider == null ? null : canonicalVerdictProvider(input.provider)
  const snapProvider = snapshot?.provider == null
    ? null
    : canonicalVerdictProvider(snapshot.provider)

  if (input.provider != null && rowProvider === null) {
    return { ok: false, reason: 'provider is unsupported' }
  }
  if (snapshot?.provider != null && snapProvider === null) {
    return { ok: false, reason: 'snapshot provider is unsupported' }
  }
  if (rowProvider !== null && snapProvider !== null && rowProvider !== snapProvider) {
    return { ok: false, reason: 'provider attribution is conflicted' }
  }
  const provider = snapProvider ?? rowProvider
  if (provider == null) {
    return { ok: false, reason: 'provider attribution is missing' }
  }
  return { ok: true, provider }
}

export function buildPayoutVerdictBinding(input: {
  payoutId: string
  userId: string
  accountId: string
  requestCreatedAt: string
  provider: PayoutVerdictProvider
  evaluatorRevision: string
  evalGeneration: number
  decision: PayoutVerdictDecision
  reasonCode?: string | null
  failedRules?: readonly string[]
  paymentTerms?: unknown
}): PayoutVerdictBinding | null {
  const requestMs = Date.parse(input.requestCreatedAt)
  if (!Number.isFinite(requestMs)) return null
  if (!Number.isInteger(input.evalGeneration) || input.evalGeneration < 1) return null
  if (!input.payoutId || !input.userId || !input.accountId) return null
  if (!input.evaluatorRevision) return null

  const failedRules = Array.from(new Set((input.failedRules ?? []).filter(isPayoutRuleId)))

  if (input.decision === 'DENY' && failedRules.length === 0) return null
  return {
    v: PAYOUT_VERDICT_BINDING_VERSION,
    run: {
      payout_id: input.payoutId,
      user_id: input.userId,
      account_id: input.accountId,
      request_created_at: new Date(requestMs).toISOString(),
      provider: input.provider,
      evaluator_rev: input.evaluatorRevision,
      eval_generation: input.evalGeneration,
    },
    adjudication: {
      decision: input.decision,
      reason_code: input.reasonCode ?? null,
      failed_rules: failedRules,
      authority: 'server_deterministic',
    },
    ...(input.paymentTerms === undefined ? {} : { payment_terms: input.paymentTerms }),
  }
}

export function validatePayoutVerdictBinding(input: {
  evidence: unknown
  expectedDecision: PayoutVerdictDecision
  expectedPayoutId: string
  expectedUserId: string
  expectedAccountId: string
  expectedRequestCreatedAt: unknown
  expectedProvider: PayoutVerdictProvider
  expectedEvaluatorRevision: string
  expectedEvalGeneration: number
}): PayoutVerdictBindingValidation {
  if (!isRecord(input.evidence)) {
    return { ok: false, reason: 'verdict binding is missing or malformed' }
  }
  if (input.evidence.v !== PAYOUT_VERDICT_BINDING_VERSION) {
    return { ok: false, reason: 'verdict binding version is stale' }
  }
  const run = input.evidence.run
  if (!isRecord(run)) {
    return { ok: false, reason: 'verdict binding run stamp is missing' }
  }
  if (run.payout_id !== input.expectedPayoutId) {
    return { ok: false, reason: 'verdict binding belongs to another payout' }
  }
  if (run.user_id !== input.expectedUserId) {
    return { ok: false, reason: 'verdict binding belongs to another user' }
  }
  if (run.account_id !== input.expectedAccountId) {
    return { ok: false, reason: 'verdict binding belongs to another account' }
  }
  if (!sameInstant(run.request_created_at, input.expectedRequestCreatedAt)) {
    return { ok: false, reason: 'verdict binding request boundary changed' }
  }
  if (run.provider !== input.expectedProvider) {
    return { ok: false, reason: 'verdict binding provider attribution changed' }
  }
  if (run.evaluator_rev !== input.expectedEvaluatorRevision) {
    return { ok: false, reason: 'verdict binding evaluator revision is stale' }
  }
  if (
    !Number.isInteger(input.expectedEvalGeneration)
    || input.expectedEvalGeneration < 1
    || run.eval_generation !== input.expectedEvalGeneration
  ) {
    return { ok: false, reason: 'verdict binding generation is stale' }
  }
  const adjudication = input.evidence.adjudication
  if (!isRecord(adjudication) || adjudication.authority !== 'server_deterministic') {
    return { ok: false, reason: 'verdict binding has no server-owned adjudication' }
  }
  if (adjudication.decision !== input.expectedDecision) {
    return {
      ok: false,
      reason: `verdict binding does not authorize ${input.expectedDecision}`,
    }
  }

  const failedRules = Array.isArray(adjudication.failed_rules)
    ? adjudication.failed_rules.filter(isPayoutRuleId)
    : []
  if (input.expectedDecision === 'DENY' && failedRules.length === 0) {
    return { ok: false, reason: 'verdict binding names no failed rule' }
  }
  return {
    ok: true,
    binding: {
      v: PAYOUT_VERDICT_BINDING_VERSION,
      run: {
        payout_id: run.payout_id as string,
        user_id: run.user_id as string,
        account_id: run.account_id as string,
        request_created_at: run.request_created_at as string,
        provider: run.provider as PayoutVerdictProvider,
        evaluator_rev: run.evaluator_rev as string,
        eval_generation: run.eval_generation as number,
      },
      adjudication: {
        decision: input.expectedDecision,
        reason_code: typeof adjudication.reason_code === 'string'
          ? adjudication.reason_code
          : null,
        failed_rules: failedRules,
        authority: 'server_deterministic',
      },
      ...(input.evidence.payment_terms === undefined
        ? {}
        : { payment_terms: input.evidence.payment_terms }),
    },
  }
}

export function validatePayoutApprovalRecord(input: {
  payout: PayoutVerdictRecord
  expectedEvaluatorRevision: string
  allowedStatuses: readonly string[]
}): PayoutVerdictBindingValidation {
  const payoutId = String(input.payout.id ?? '').trim()
  const userId = String(input.payout.userId ?? '').trim()
  const accountId = String(input.payout.accountId ?? '').trim()
  if (!payoutId || !userId || !accountId) {
    return { ok: false, reason: 'payout approval identity binding is missing' }
  }
  if (!Number.isFinite(Date.parse(String(input.payout.createdAt ?? '')))) {
    return { ok: false, reason: 'payout approval request timestamp is malformed' }
  }
  const snapshot = isRecord(input.payout.tradeDataSnapshot)
    ? input.payout.tradeDataSnapshot
    : null
  if (
    snapshot?.databaseAccountId != null
    && String(snapshot.databaseAccountId).trim() !== accountId
  ) {
    return { ok: false, reason: 'payout snapshot account identity conflicts with the payout row' }
  }
  const providerResolution = resolveVerdictProvider(input.payout)
  if (!providerResolution.ok) {
    return { ok: false, reason: `payout approval ${providerResolution.reason}` }
  }

  const allowedStatuses = new Set(
    input.allowedStatuses.map(status => String(status).trim().toLowerCase()),
  )
  const status = String(input.payout.status ?? '').trim().toLowerCase()
  if (!allowedStatuses.has(status)) {
    return {
      ok: false,
      reason: `payout status '${status || '(missing)'}' is not eligible for this approval artifact`,
    }
  }
  if (String(input.payout.aiEvalStatus ?? '').trim().toLowerCase() !== 'complete') {
    return { ok: false, reason: 'payout evaluator result is not complete' }
  }
  if (String(input.payout.aiEvalDecision ?? '').trim().toUpperCase() !== 'APPROVE') {
    return { ok: false, reason: 'payout row has no canonical APPROVE decision' }
  }
  if (
    String(input.payout.aiEvalReasonCode ?? '').trim().toLowerCase() === 'fraud_confirmed'
  ) {
    return { ok: false, reason: 'confirmed-fraud payout cannot emit an approval artifact' }
  }
  const evalGeneration = Number(input.payout.aiEvalGeneration)
  if (!Number.isInteger(evalGeneration) || evalGeneration < 1) {
    return { ok: false, reason: 'payout evaluator generation is missing or malformed' }
  }

  const binding = validatePayoutVerdictBinding({
    evidence: input.payout.aiEvalEvidence,
    expectedDecision: 'APPROVE',
    expectedPayoutId: payoutId,
    expectedUserId: userId,
    expectedAccountId: accountId,
    expectedRequestCreatedAt: input.payout.createdAt,
    expectedProvider: providerResolution.provider,
    expectedEvaluatorRevision: input.expectedEvaluatorRevision,
    expectedEvalGeneration: evalGeneration,
  })
  if (!binding.ok) return binding

  const paymentTerms = validatePayoutPaymentTermsBinding({
    value: snapshot?.payoutPaymentTerms,
    payoutId,
    accountId,
    requestCreatedAt: input.payout.createdAt,
    grossAmountUsd: input.payout.amount,
    paymentMethod: input.payout.paymentMethod,
    paymentDetails: input.payout.paymentDetails,
    tradeDataSnapshot: snapshot,
    payoutTosVersion: input.payout.tosAckVersion,
    payoutTosSha256: input.payout.tosAckSha256,
    payoutTosSnapshot: input.payout.tosAckSnapshot,
  })
  if (!paymentTerms.ok) {
    return { ok: false, reason: `approval payment terms are invalid: ${paymentTerms.reason}` }
  }
  const storedTerms = validatePayoutPaymentTermsShape(binding.binding.payment_terms)
  if (
    !storedTerms.ok
    || canonicalPayoutJson(storedTerms.terms) !== canonicalPayoutJson(paymentTerms.terms)
  ) {
    return {
      ok: false,
      reason: 'approval binding payment terms do not exactly match the request-time contract',
    }
  }

  return binding
}

export function validatePayoutDenialBinding(input: {
  evidence: unknown
  expectedPayoutId: string
  expectedUserId: string
  expectedAccountId: string
  expectedRequestCreatedAt: unknown
  expectedProvider: PayoutVerdictProvider
  expectedEvaluatorRevision: string
  expectedEvalGeneration: number
}): PayoutVerdictBindingValidation {
  return validatePayoutVerdictBinding({ ...input, expectedDecision: 'DENY' })
}
