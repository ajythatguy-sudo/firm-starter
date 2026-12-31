import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById, getPayoutRequestById, getAccountById, getLatestAccountAgreement,
  claimPayoutForManualAiEval, setPayoutAiEvalResult, setPayoutAiEvalPending, setPayoutAiEvalFailure,
  getAccountStatistics, getCycleAnchorIsoBefore,
  consumeConductWaiversForPayout,
  userHasChargebackOrFraudFlag,
  getAcceptedPayoutCoverageAdjudications, type PayoutCoverageAdjudicationRow,
  getFreshVerifiedWealthchartsStreamCursor,
  attestLegacyDeepchartsProvenance,
  getPayoutProviderProofContractActivatedAt,
} from '@/lib/db'
import type { MaeReconstructionRunResult } from '@/lib/mae-reconstruction-run'
import type { PositionMaeReconstruction } from '@/lib/mae-reconstruction'
import { maeReconstructionLlmPayload } from '@/lib/mae-llm-payload'
import { applyRepeatConductLedger, commitFirstOffenseConductWarning, finalizeConfirmedFraudDenial, isConfirmedFraudAutoFinalizeEnabled, payoutConductMetricForPersistence } from '@/lib/payout-ai-pipeline'
import { verifyBearerSecret } from '@/lib/cron-auth'
import { PAYOUT_EVALUATOR_REVISION, PAYOUT_EVIDENCE_SCHEMA_VERSION } from '@/lib/payout-evaluator-revision'
import { type PayoutRuleId } from '@/lib/payout-verdict-binding'
import { conductRuleOutcome } from '@/lib/payout-conduct-rule-outcome'
import {
  resolvePayoutRulesVerdict,
  conductSeverityFails,
  payoutRuleKind,
  type PayoutRuleOutcome,
  type PayoutHoldReason,
} from '@/lib/payout-rules-verdict'
import { buildServerOwnedPayoutDenialMessage, payoutRuleTraderLabel, type FailedPayoutRule } from '@/lib/payout-trader-message'
import { describeConductCombination, describeConductRuleForTrader } from '@/lib/payout-conduct-evidence'
import { computeCycleDayCount } from '@/lib/payout-day-count'
import { isIdenfyVerified } from '@/lib/kyc'
import {
  approvalPrerequisiteHoldForVerdict,
  evaluatePayoutApprovalPrerequisites,
} from '@/lib/payout-approval-prerequisites'

const CONDUCT_FLAG_TRADER_LABELS: Record<string, string> = {
  excessive_single_trade_risk: 'excessive single-trade risk',
  doubling_down: 'doubling down after a loss',
  scheduled_event_pre_positioning: 'scheduled-event pre-positioning',
  over_trading: 'over-trading',
  bot_like_execution: 'bot-like execution',
  cross_account_hedging: 'cross-account hedging',
  profit_concentration: 'profit concentration',
  consistency: 'single-day consistency',
}
import { buildDeepchartsEvaluationCoverage, buildTradeseaEvaluationCoverage, buildWealthchartsEvaluationCoverage, deepchartsMaeCoverage, type ProviderEvaluationCoverage, type PayoutEvaluationProvider } from '@/lib/payout-provider-eval-policy'
import { assessDeepchartsDrawdownStatus, boundProviderRecordsToCycle, compareRedisStreamIds, deepchartsMaeBreachApplies, inspectWealthchartsThresholdFrame, maxRedisStreamId, providerContractedHoldEvidenceComplete, resolveProviderOpenPositionEvidence, summarizeProviderCyclePnl, validateDeepchartsConductRows } from '@/lib/payout-provider-evidence'
import { PAYOUT_RULES, getAccountRules, classifyGeneration, accountMaxPayoutGross, maeDenyPct as resolveMaeDenyPct, streetAccountUsesEodDrawdown, LEGACY_MIGRATION_BONUS_ORDER_REF, type AccountStyle } from '@/lib/accountRules'
import {
  PAYOUT_CAP_BASIS_COVERAGE_TOKEN,
  evaluateSignedAgreementInvariantPayoutCap,
  evaluateRequestBoundPayoutCap,
} from '@/lib/payout-cap-proof'
import * as volumetrica from '@/lib/volumetrica'
import { normalizeTradeRow, countTradingAndWinningDays, countWinningDaysFromTrades } from '@/lib/volumetrica'
import { rateLimit } from '@/lib/rate-limit'
import { loadBotConfig } from '@/lib/claude-config'
import { reserveBudget, commitSpend, releaseBudget, centsForUsage } from '@/lib/cost-tracker'
import Anthropic from '@anthropic-ai/sdk'
import { analyzeConduct, analyzeExcessiveSingleTradeRisk, analyzeScheduledEventTrades, applyPowerupExemptions, computeConductRollup, verdictFromConduct, CONSISTENCY_PCT, type ComplianceVerdict, type PositionInterval } from '@/lib/payout-conduct-checks'
import { assembleSiblingPositionIntervals, fillsToPositionIntervals, walkEndForFills, resolveEvalTimeWcSiblingBoundary, resolveFrozenWcSiblingBoundary, FILL_WINDOW_READER_LIMIT, WC_FILL_WINDOW_READER_LIMIT, type SiblingFetchResult, type SiblingScanEvidenceReceipt } from '@/lib/cross-account-positions'
import { runIntegrityChecks } from '@/lib/payout-integrity-checks'
import { getPowerup, activePowerupsForPayout } from '@/lib/powerups'
import { redactPiiDeep } from '@/lib/pii-redactor'
import { sessionDateOf } from '@/lib/cme-sessions'
import {
  CONFIRMED_FRAUD_CUSTOMER_MESSAGE,
  classifyPayoutFraud,
  type PayoutFraudDisposition,
} from '@/lib/payout-fraud-disposition'
import { mapDeepchartsMaeToLogicalPositions, scanDeepchartsTradeHistoryMae, type DeepchartsMaeMappingResult, type DeepchartsMaeScanResult } from '@/lib/deepcharts-mae-scanner'
import { scanWealthchartsTradeHistoryMae, type WealthchartsMaeCycleSummary } from '@/lib/wealthcharts-mae-scanner'
import { scanWealthchartsProviderTradeIntervals, type WealthchartsTradeIntervalScan } from '@/lib/wealthcharts-trade-history-scanner'
import { resolveWealthchartsEvidenceWindow, type WealthchartsEvidenceWindowSource, type WealthchartsRiskResetPolicyStatus } from '@/lib/wealthcharts-evidence-window'
import { proveWealthchartsPreWatermarkContinuity } from '@/lib/wc-pre-watermark-continuity'
import { payoutSnapshotAccountIdentityConflicts } from '@/lib/payout-provider-context'
import { guardPayoutModelJudgment } from '@/lib/payout-model-flag-policy'

import {
  parseDeepchartsLegacyProvenanceAttestation,
  isDeepchartsIntrinsicOrderGapReason,
  type DeepchartsLegacyProvenanceAttestation,
  type DeepchartsIntrinsicOrderGap,
} from '@/lib/payout-provider-facts'

export const dynamic = 'force-dynamic'

export const maxDuration = 300

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY
const anthropic = ANTHROPIC_API_KEY ? new Anthropic({ apiKey: ANTHROPIC_API_KEY }) : null

const EVAL_RATE_LIMIT = {
  maxRequests: 30,
  windowMs: 15 * 60 * 1000,
  message: 'Too many compliance evaluations. Try again in 15 minutes.',
}

const MIN_WIN_DAY_PNL = 130
const MIN_TRADING_DAYS = 8
const MIN_WINNING_DAYS = 6

const PAYOUT_EVAL_ESTIMATE_CENTS = 150

const PAYOUT_EVAL_EFFORT: 'low' | 'medium' | 'high' = 'high'

interface CheckResult {
  passed: boolean
  [key: string]: any
}

interface EvalReport {

  decision: ComplianceVerdict | 'FLAG_FOR_REVIEW'
  account_id: string
  payout_amount: number
  checks: {
    min_trading_days: CheckResult
    min_winning_days: CheckResult
    min_profit_per_win: CheckResult
    payout_cap: CheckResult
    profit_share_limit: CheckResult
    open_positions: CheckResult
    contracted_holds: CheckResult
  }

  approval_prerequisites?: ReturnType<typeof evaluatePayoutApprovalPrerequisites>['checks']
  informational: {

    holds_ban_applies: boolean
    overnight_holds: { count: number; samples: any[] }
    weekend_holds: { count: number; samples: any[] }
  }

  conduct_flags?: any

  deterministic_verdict?: ComplianceVerdict

  adjudication?: {
    decision: ComplianceVerdict
    reason_code: string | null
    failed_rules: PayoutRuleId[]
    authority: 'server_deterministic'
  }

  failed_rule_ids?: PayoutRuleId[]

  review_reason?: 'fraud' | 'data_unverifiable' | 'tradesea' | 'wealthcharts' | 'integrity'

  reason_code?: string | null

  fraud_disposition?: PayoutFraudDisposition
  gambling_flags: Array<{
    severity: 'severe' | 'moderate'
    type: string
    detail: string
    rule_key?: string
  }>

  review_only_model_flags?: Array<{
    severity: 'severe' | 'moderate'
    type: string
    detail: string
    rule_key?: string
  }>
  violations_summary: string
  recommended_message_to_trader: string

  _llm_unavailable?: boolean
  provider_data_coverage?: ProviderEvaluationCoverage

  evidence_receipts?: Record<string, unknown>
}

function toChicagoParts(epoch: number) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
    weekday: 'short',
  })
  const parts = fmt.formatToParts(new Date(epoch))
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? ''
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: parseInt(get('hour'), 10),
    minute: parseInt(get('minute'), 10),
    weekday: get('weekday'),
    iso: `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')} CT`,
  }
}

function chicagoSessionDate(epoch: number): string {
  return sessionDateOf(epoch).sessionDate
}

function epochOf(t: any): number | null {

  if (t == null) return null
  if (typeof t === 'number') return t < 1e12 ? t * 1000 : t
  if (typeof t === 'string') {
    const ms = Date.parse(t)
    return Number.isFinite(ms) ? ms : null
  }
  return null
}

export async function POST(
  request: NextRequest,
  { params }: { params: { payoutId: string } }
) {

  const requestStartedAtMs = Date.now()
  let maeBarsBudget: import('@/lib/mae-bars-adapter').BarsBudget | null = null
  let claimedEvalGeneration: number | null = null
  try {

    const isCronCall = verifyBearerSecret(request, process.env.CRON_SECRET)

    const evalCallerRaw = request.nextUrl.searchParams.get('caller') ?? ''
    const evalCaller = /^[a-z0-9_-]{1,32}$/.test(evalCallerRaw) ? evalCallerRaw : null
    let adminUserId: string | null = null

    if (!isCronCall) {
      const token = request.cookies.get('token')?.value
      if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

      const payload = verifyToken(token)
      if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

      const admin = await getUserById(payload.userId)
      if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin only' }, { status: 403 })
      adminUserId = payload.userId

      const rl = await rateLimit(request, EVAL_RATE_LIMIT, payload.userId)
      if (rl) return rl
    }

    const currentPayout = await getPayoutRequestById(params.payoutId)
    if (!currentPayout) return NextResponse.json({ error: 'Payout not found' }, { status: 404 })

    if (!currentPayout.tradeDataSnapshot) {
      return NextResponse.json(
        {
          error: 'The immutable payout snapshot is unavailable. No compliance verdict or payment action was taken.',
          code: 'payout_snapshot_unavailable',

          recovery: 'system_owned_legacy_remediation',
        },
        { status: 422 },
      )
    }

    const persistRequested = request.nextUrl.searchParams.get('persist') === '1'
    const payout = (isCronCall && !persistRequested)
      ? (currentPayout.aiEvalStatus === 'running' ? currentPayout : null)
      : await claimPayoutForManualAiEval(params.payoutId)
    if (!payout) {
      return NextResponse.json({
        error: 'Compliance Eval could not claim this payout. Another evaluation or payment action is active, or the payout must be explicitly requeued first. Refresh and retry.',
        gate: 'compliance_eval_claim_conflict',
      }, { status: 409 })
    }
    claimedEvalGeneration = Number(payout.aiEvalGeneration)

    let providerProofContractActivatedAt: string | null = null
    try {
      providerProofContractActivatedAt =
        await getPayoutProviderProofContractActivatedAt()
    } catch (err: any) {

      console.warn(
        '[PayoutEval] provider proof-contract activation unavailable (legacy evidence stays pending):',
        err?.message,
      )
    }

    const account = await getAccountById(payout.accountId)
    const immutableProvider = String(payout.tradeDataSnapshot?.provider ?? '').toLowerCase()
    const providerFromSnapshot: PayoutEvaluationProvider | null =
      immutableProvider === 'wealthcharts' || immutableProvider === 'tradesea' || immutableProvider === 'volumetrica'
        ? immutableProvider
        : null
    const persistedProvider = String(payout.provider ?? '').toLowerCase()
    const providerFromPayout: PayoutEvaluationProvider | null =
      persistedProvider === 'wealthcharts' || persistedProvider === 'tradesea' || persistedProvider === 'volumetrica'
        ? persistedProvider
        : null

    const accountProvider: PayoutEvaluationProvider = providerFromSnapshot ?? providerFromPayout ?? (
      account?.provider === 'wealthcharts'
        ? 'wealthcharts'
        : account?.provider === 'tradesea'
          ? 'tradesea'
          : 'volumetrica'
    )
    const isTradesea = accountProvider === 'tradesea'
    const isWealthcharts = accountProvider === 'wealthcharts'
    const isFillProvider = isTradesea || isWealthcharts
    const immutableProviderConflict = providerFromSnapshot != null
      && providerFromPayout != null
      && providerFromSnapshot !== providerFromPayout
    const snapshotDatabaseAccountId = String(
      payout.tradeDataSnapshot?.databaseAccountId ?? '',
    ).trim()
    const immutableAccountIdentityConflict = payoutSnapshotAccountIdentityConflicts({
      payoutAccountId: payout.accountId,
      snapshotDatabaseAccountId,
    })
    const snapshotExternalAccountId = String(payout.tradeDataSnapshot?.accountId ?? '').trim()
    const providerExternalAccountId = isFillProvider
      ? snapshotExternalAccountId || String(account?.externalAccountId ?? '').trim()
      : ''
    const deepchartsExternalAccountId = accountProvider === 'volumetrica'
      ? snapshotExternalAccountId || String(account?.volumetricaAccountId ?? '').trim()
      : ''
    let wealthchartsEvidenceEndCursor = isWealthcharts
      ? String(
          payout.tradeDataSnapshot?.wealthchartsEvidenceWindow?.endInclusive
          ?? payout.tradeDataSnapshot?.wealthchartsEvidenceEndCursor
          ?? '',
        ).trim() || null
      : null
    let wealthchartsEvidenceStartCursor = isWealthcharts
      ? String(payout.tradeDataSnapshot?.wealthchartsEvidenceWindow?.startExclusive ?? '').trim() || null
      : null

    let wealthchartsIngestPrefixVerified = !isWealthcharts
      || payout.tradeDataSnapshot?.wealthchartsEvidenceWindow?.ingestPrefixVerified === true
    let wealthchartsEvidenceWindowSource: WealthchartsEvidenceWindowSource = isWealthcharts
      ? 'unverified'
      : 'frozen_verified'
    let wealthchartsEvidenceWindowFailureReason: string | null = null
    let wealthchartsRetainedFirstCursorAtProof: string | null = null
    let wealthchartsQuarantineGapCount: number | null = isWealthcharts ? null : 0
    const frozenRuleContext = payout.tradeDataSnapshot?.ruleContext
      && typeof payout.tradeDataSnapshot.ruleContext === 'object'
      ? payout.tradeDataSnapshot.ruleContext
      : null
    let payoutCapCheck = evaluateRequestBoundPayoutCap({
      snapshot: payout.tradeDataSnapshot,
      expectedAccountId: payout.accountId,
      expectedRequestAmountUsd: Number(payout.amount),
      expectedRequestCreatedAt: payout.createdAt,
    })

    let agreementLookupFailed = false
    const agreementLookupOpts = {
      acceptedAtOrBefore: payout.createdAt,
      throwOnError: true,
    } as const
    let latestAgreement = await getLatestAccountAgreement(
      payout.accountId,
      agreementLookupOpts,
    ).catch((err) => {
      console.error('[payout-eval] agreement lookup failed (funded id):', err)
      agreementLookupFailed = true
      return null
    })

    const frozenRuleValue = (key: string, legacyFallback: any): any =>
      frozenRuleContext && Object.prototype.hasOwnProperty.call(frozenRuleContext, key)
        ? frozenRuleContext[key]
        : legacyFallback
    const immutableAccountCreatedAt = frozenRuleValue(
      'accountCreatedAt',
      payout.tradeDataSnapshot?.accountCreatedAt ?? account?.createdAt ?? null,
    ) ?? null
    const immutableSplitBasisAt = frozenRuleValue(
      'splitBasisAt',
      account?.splitBasisAt ?? immutableAccountCreatedAt,
    )
    const immutablePowerups = frozenRuleValue('powerups', account?.powerups ?? {}) ?? {}
    const immutableIsMarketing = Boolean(frozenRuleValue('isMarketing', account?.isMarketing ?? false))
    const accountSize = Number(
      frozenRuleValue(
        'accountSize',

        payout.tradeDataSnapshot.account?.startBalance
          ?? account?.accountSize
          ?? Number.NaN,
      ),
    )
    const immutableInitialBalance = Number(frozenRuleValue(
      'initialBalance',
      payout.tradeDataSnapshot.account?.initialBalance ?? accountSize,
    ))
    const immutableFundedEvalAccountId = frozenRuleValue(
      'fundedEvalAccountId',
      account?.fundedEvalAccountId ?? null,
    ) ?? null
    if (!latestAgreement && immutableFundedEvalAccountId) {
      latestAgreement = await getLatestAccountAgreement(
        immutableFundedEvalAccountId,
        agreementLookupOpts,
      ).catch((err) => {
        console.error('[payout-eval] agreement lookup failed (eval-lineage id):', err)
        agreementLookupFailed = true
        return null
      })
    }
    if (payoutCapCheck.verifiable !== true && latestAgreement) {
      const recoveredCap = evaluateSignedAgreementInvariantPayoutCap({
        expectedAccountId: payout.accountId,
        expectedRequestAmountUsd: Number(payout.amount),
        expectedRequestCreatedAt: payout.createdAt,
        agreement: {
          accountId: latestAgreement.accountId,
          agreementId: latestAgreement.id,
          acceptedAt: latestAgreement.acceptedAt,
          accountSize: latestAgreement.accountSize,
          signatureMatchedHolder: latestAgreement.signatureMatchedHolder,
        },
      })
      if (recoveredCap.verifiable === true) payoutCapCheck = recoveredCap
    }

    const accountStyle: AccountStyle = frozenRuleValue('accountStyle', account?.accountStyle) === 'street'
      ? 'street'
      : 'track'

    const isFundedAccount = frozenRuleValue('accountType', account?.accountType) === 'funded'

    const generation = classifyGeneration({
      accountStyle,
      splitBasisAt: immutableSplitBasisAt,
      legacyMigrationBonus: immutablePowerups?.profit_bonus?.orderRef === LEGACY_MIGRATION_BONUS_ORDER_REF,
    })

    const maeDenyPct = resolveMaeDenyPct(accountStyle, generation, immutableAccountCreatedAt)

    const billingStyle = frozenRuleValue('billingStyle', account?.billingStyle ?? undefined) ?? undefined
    const consistencyApplies =
      isFundedAccount && accountStyle === 'street'

    const consistencyEffectiveIso = frozenRuleValue(
      'streetRulesEffectiveAt',
      account?.streetRulesEffectiveAt ?? immutableAccountCreatedAt,
    ) ?? immutableAccountCreatedAt

    const drawdownLimit = getAccountRules(accountSize as number, accountStyle).maxDrawdown

    const emptySymbolMap = new Map<number, string>()
    const rawTrades: any[] = payout.tradeDataSnapshot.trades || []

    let deepchartsMaeHistoryRows: any[] = rawTrades

    let deepchartsTradeHistoryFetchSucceeded =
      payout.tradeDataSnapshot?.tradesFetchSucceeded === true
      || (payout.tradeDataSnapshot?.tradesFetchSucceeded == null && rawTrades.length > 0)
    let deepchartsTradeHistoryTruncated = payout.tradeDataSnapshot?.tradesTruncated === true
    let deepchartsTradeHistoryStartBoundaryVerified = false
    let deepchartsCycleTradeRecordCount = 0
    let deepchartsInvalidTradeTimestampCount = 0
    let deepchartsInexactTradeTimestampCount = 0
    let deepchartsConductQuality = validateDeepchartsConductRows<any>([])
    let deepchartsMaeMapping: DeepchartsMaeMappingResult | null = null

    let deepchartsGroupMaeApplied = 0

    let deepchartsMddRefused = 0
    let deepchartsMddAmbiguous = 0
    let deepchartsMddFloorApplied = 0

    let deepchartsMaeReconstruction: MaeReconstructionRunResult | null = null
    let deepchartsMaeReconstructionSkips: Array<{ providerTradeId: string; reason: string }> = []
    let deepchartsMaeReconstructionMode: 'off' | 'shadow' | 'enforcing' = 'off'

    const deepchartsMaeStructurallyExhaustedPositions = new Set<object>()
    const deepchartsMaeRetryablePositions = new Set<object>()
    const deepchartsMaeIntrinsicOrderGapByPosition =
      new Map<object, DeepchartsIntrinsicOrderGap>()
    let deepchartsMaeGroupBarsFailureCount = 0
    let deepchartsMaeInternalRecoveryFailure = false
    let deepchartsLegacyProvenanceAttestation:
      DeepchartsLegacyProvenanceAttestation | null =
      parseDeepchartsLegacyProvenanceAttestation(
        payout.tradeDataSnapshot?.deepchartsProvenanceAttestation,
      )
    const deepchartsResetWasLegacyInferred =
      (payout.tradeDataSnapshot?.deepchartsProvenanceAttestation as any)
        ?.resetFiredInference != null
    const deepchartsDurableResetConfirmed =
      payout.volResetFired === true
      && payout.volResetState === 'verified'
      && Number.isFinite(Date.parse(String(payout.volResetAt ?? '')))
      && !deepchartsResetWasLegacyInferred
    const deepchartsLegacyResetFlagAmbiguous =
      payout.volResetFired === true && !deepchartsDurableResetConfirmed

    let deepchartsReconstructionApplied = 0
    if (accountProvider === 'volumetrica') {
      try {
        const { loadBotConfig } = await import('@/lib/claude-config')
        const m = (loadBotConfig().botPolicy as any).mae_reconstruction_mode
        deepchartsMaeReconstructionMode = m === 'enforcing' ? 'enforcing' : m === 'shadow' ? 'shadow' : 'off'
      } catch { deepchartsMaeReconstructionMode = 'off' }
    }
    let deepchartsDrawdownStatusEvidence = assessDeepchartsDrawdownStatus({
      accountFetchSucceeded: accountProvider === 'volumetrica'
        && payout.tradeDataSnapshot?.accountFetchSucceeded === true,
      providerStatus: payout.tradeDataSnapshot?.account?.status
        ?? payout.tradeDataSnapshot?.account?.Status,
    })
    let trades = rawTrades.map(t => normalizeTradeRow(t, emptySymbolMap))
    let tradesSource: 'live_volumetrica' | 'request_snapshot' | 'tradesea_fills' | 'wealthcharts_fills' = 'request_snapshot'

    const startBalance = Number(
      payout.tradeDataSnapshot.account?.startBalance
      ?? payout.tradeDataSnapshot.account?.initialBalance
      ?? accountSize
      ?? 0,
    )

    let dailySnapshots: any[] = payout.tradeDataSnapshot.dailySnapshots || []
    let snapshotSource: 'live_volumetrica' | 'request_snapshot' | 'wealthcharts_snapshots' = 'request_snapshot'
    let cycleStartDt: string | undefined = undefined

    let cycleStartIso: string | undefined = undefined

    const storedCycleStartIso = String(payout.tradeDataSnapshot?.cycleStartIso ?? '').trim()
    const storedCycleStartMs = Date.parse(storedCycleStartIso)
    const payoutCreatedMs = Date.parse(payout.createdAt)
    const immutableCycleStartIso = Number.isFinite(storedCycleStartMs)
      && Number.isFinite(payoutCreatedMs)
      && storedCycleStartMs <= payoutCreatedMs
      ? new Date(storedCycleStartMs).toISOString()
      : null
    const evalAnchorIso = immutableCycleStartIso ?? await getCycleAnchorIsoBefore(
      { id: payout.accountId, createdAt: immutableAccountCreatedAt ?? undefined },
      payout.createdAt,
      { strict: true },
    ).catch(() => null)
    cycleStartIso = evalAnchorIso ?? undefined
    cycleStartDt = evalAnchorIso
      ? new Date(evalAnchorIso).toISOString().split('T')[0]
      : undefined
    if (accountProvider === 'volumetrica') {
      const requestedHistoryStartMs = Date.parse(String(
        payout.tradeDataSnapshot?.tradeHistoryStartIso ?? '',
      ))
      const cycleStartMs = Date.parse(String(cycleStartIso ?? ''))
      deepchartsTradeHistoryStartBoundaryVerified =
        payout.tradeDataSnapshot?.tradeHistoryStartBoundaryVerified === true
        && Number.isFinite(requestedHistoryStartMs)
        && Number.isFinite(cycleStartMs)
        && requestedHistoryStartMs <= cycleStartMs
    }

    const frozenWindowSaysFirstCycle = isWealthcharts
      && payout.tradeDataSnapshot?.wealthchartsEvidenceWindow?.startProof != null
      && String(payout.tradeDataSnapshot?.wealthchartsEvidenceWindow?.startExclusive ?? '').trim() === ''
    const wealthchartsFirstCycle = isWealthcharts
      && (frozenWindowSaysFirstCycle
        || (!!cycleStartIso
          && !!immutableAccountCreatedAt
          && Math.abs(Date.parse(cycleStartIso) - Date.parse(immutableAccountCreatedAt)) < 1_000))
    let wealthchartsStartBoundaryVerified = !isWealthcharts
      || payout.tradeDataSnapshot?.wealthchartsEvidenceWindow?.startVerified === true

    let wealthchartsRiskResetVerified = !isWealthcharts
      || (wealthchartsFirstCycle && wealthchartsStartBoundaryVerified)
      || (
        payout.tradeDataSnapshot?.wealthchartsEvidenceWindow?.riskResetPolicyVersion === 2
        && payout.tradeDataSnapshot?.wealthchartsEvidenceWindow?.riskResetPolicyStatus === 'provider_confirmed'
        && payout.tradeDataSnapshot?.wealthchartsEvidenceWindow?.riskResetVerified === true
      )
    let wealthchartsRiskResetPolicyStatus: WealthchartsRiskResetPolicyStatus = !isWealthcharts
      || wealthchartsFirstCycle
      ? 'first_cycle_not_required'
      : 'unverified'
    let wealthchartsRiskResetPolicySatisfied = !isWealthcharts || wealthchartsFirstCycle
    if (isWealthcharts && providerExternalAccountId) {
      const {
        getFreshVerifiedWealthchartsStreamCursor,
        getWealthchartsAccountIngestLowerBound,
        getWealthchartsUnresolvedQuarantineGapCount,
        getWealthchartsAccountEvidenceCheckpoint,
      } = await import('@/lib/db')
      const [currentVerifiedPrefix, accountIngestLowerBound, accountCheckpoint] = await Promise.all([
        getFreshVerifiedWealthchartsStreamCursor().catch((err: any) => {
          console.warn('[PayoutEval] WealthCharts current prefix lookup failed:', err?.message || err)
          return null
        }),
        wealthchartsFirstCycle
          ? getWealthchartsAccountIngestLowerBound(providerExternalAccountId).catch((err: any) => {
              console.warn('[PayoutEval] WealthCharts account-added proof lookup failed:', err?.message || err)
              return null
            })
          : Promise.resolve(null),

        getWealthchartsAccountEvidenceCheckpoint(providerExternalAccountId).catch((err: any) => {
          console.warn('[PayoutEval] WealthCharts evidence checkpoint lookup failed:', err?.message || err)
          return null
        }),
      ])
      const evidenceWindowInput = {
        frozenWindow: payout.tradeDataSnapshot?.wealthchartsEvidenceWindow,
        legacyEndCursor: payout.tradeDataSnapshot?.wealthchartsEvidenceEndCursor,
        requestCreatedAt: String(payout.createdAt ?? ''),
        firstCycle: wealthchartsFirstCycle,
        currentVerifiedPrefix,
        accountIngestLowerBound,
        accountCheckpoint,
      }
      let resolvedEvidenceWindow = resolveWealthchartsEvidenceWindow(evidenceWindowInput)

      if (
        resolvedEvidenceWindow.failureReason === 'frozen_retention_starts_after_cycle'
        || resolvedEvidenceWindow.failureReason === 'frozen_retention_floor_missing'
      ) {
        const rescueProof = await proveWealthchartsPreWatermarkContinuity({
          externalAccountId: providerExternalAccountId,
          frozenWindow: payout.tradeDataSnapshot?.wealthchartsEvidenceWindow,
          accountSize,
          label: `PayoutEval ${payout.id}`,
        })
        if (rescueProof?.proven) {
          resolvedEvidenceWindow = resolveWealthchartsEvidenceWindow({
            ...evidenceWindowInput,
            independentLedgerProof: rescueProof,
          })
        }
      }
      wealthchartsEvidenceStartCursor = resolvedEvidenceWindow.startExclusive
      wealthchartsEvidenceEndCursor = resolvedEvidenceWindow.endInclusive
      wealthchartsRetainedFirstCursorAtProof = resolvedEvidenceWindow.retainedFirstCursorAtProof
      wealthchartsStartBoundaryVerified = resolvedEvidenceWindow.startVerified
      wealthchartsIngestPrefixVerified = resolvedEvidenceWindow.ingestPrefixVerified
      wealthchartsRiskResetVerified = resolvedEvidenceWindow.riskResetVerified
      wealthchartsRiskResetPolicyStatus = resolvedEvidenceWindow.riskResetPolicyStatus
      wealthchartsRiskResetPolicySatisfied = resolvedEvidenceWindow.riskResetPolicySatisfied
      wealthchartsEvidenceWindowSource = resolvedEvidenceWindow.source
      wealthchartsEvidenceWindowFailureReason = resolvedEvidenceWindow.failureReason

      if (
        resolvedEvidenceWindow.startVerified
        && resolvedEvidenceWindow.ingestPrefixVerified
        && (
          payout.tradeDataSnapshot?.wealthchartsEvidenceWindow?.startVerified
            !== true
          || (
            wealthchartsRiskResetPolicySatisfied
            && payout.tradeDataSnapshot?.wealthchartsEvidenceWindow
              ?.riskResetPolicySatisfied !== true
          )
        )
      ) {
        try {
          const { persistWealthchartsEvidenceWindowProof } = await import('@/lib/db')
          await persistWealthchartsEvidenceWindowProof(payout.id, {
            startExclusive: resolvedEvidenceWindow.startExclusive,
            endInclusive: resolvedEvidenceWindow.endInclusive,
            startVerified: true,
            ingestPrefixVerified: true,
            riskResetPolicyVersion: resolvedEvidenceWindow.riskResetPolicyVersion,
            riskResetPolicyStatus: wealthchartsRiskResetPolicyStatus,
            riskResetPolicySatisfied: wealthchartsRiskResetPolicySatisfied,
            riskResetVerified: wealthchartsRiskResetVerified === true,
            retainedFirstCursorAtFreeze: resolvedEvidenceWindow.retainedFirstCursorAtProof,
            continuityFloorCursorAtFreeze: resolvedEvidenceWindow.retainedFirstCursorAtProof,
            startProof: payout.tradeDataSnapshot?.wealthchartsEvidenceWindow?.startProof ?? null,
            recoveredAt: new Date().toISOString(),
            recoveredSource: resolvedEvidenceWindow.source,
          })
        } catch (persistErr: any) {
          console.warn('[PayoutEval] evidence-window proof persist failed (non-fatal):', persistErr?.message)
        }
      }

      if (
        wealthchartsEvidenceStartCursor
        && wealthchartsEvidenceEndCursor
        && wealthchartsStartBoundaryVerified
        && wealthchartsIngestPrefixVerified
      ) {
        try {
          wealthchartsQuarantineGapCount = await getWealthchartsUnresolvedQuarantineGapCount(
            providerExternalAccountId,
            wealthchartsEvidenceStartCursor,
            wealthchartsEvidenceEndCursor,
          )
          if (wealthchartsQuarantineGapCount > 0) {
            wealthchartsIngestPrefixVerified = false
            wealthchartsEvidenceWindowFailureReason = 'unresolved_account_stream_gap'
          }
        } catch (err: any) {
          wealthchartsQuarantineGapCount = null
          wealthchartsIngestPrefixVerified = false
          wealthchartsEvidenceWindowFailureReason = 'quarantine_gap_lookup_failed'
          console.warn('[PayoutEval] WealthCharts quarantine-gap lookup failed:', err?.message || err)
        }
      }
    }

    const legacyDeepchartsPayoutCreatedAtMs =
      Date.parse(String(payout.createdAt ?? ''))
    const legacyDeepchartsSnapshotCapturedAtMs =
      Date.parse(String((payout.tradeDataSnapshot as any)?.capturedAt ?? ''))
    const providerProofContractActivatedAtMs = Date.parse(
      String(providerProofContractActivatedAt ?? ''),
    )
    const legacyDeepchartsRequestPredatesProofContract =
      Number.isFinite(legacyDeepchartsPayoutCreatedAtMs)
      && Number.isFinite(providerProofContractActivatedAtMs)
      && legacyDeepchartsPayoutCreatedAtMs
        < providerProofContractActivatedAtMs
      && (payout.tradeDataSnapshot as any)?.evidenceContractVersion == null
    const legacyDeepchartsCaptureWindowValid =
      Number.isFinite(legacyDeepchartsPayoutCreatedAtMs)
      && Number.isFinite(legacyDeepchartsSnapshotCapturedAtMs)
      && legacyDeepchartsSnapshotCapturedAtMs
        >= legacyDeepchartsPayoutCreatedAtMs - 60 * 60_000
      && legacyDeepchartsSnapshotCapturedAtMs
        <= legacyDeepchartsPayoutCreatedAtMs + 60_000
    if (!isFillProvider
      && payout.tradeDataSnapshot
      && (payout.tradeDataSnapshot as any).provider == null
      && legacyDeepchartsRequestPredatesProofContract
      && legacyDeepchartsCaptureWindowValid
      && !deepchartsLegacyResetFlagAmbiguous) {
      try {
        const snap: any = payout.tradeDataSnapshot
        const legacyAttestation = {
          v: 1,
          attestedAt: new Date().toISOString(),
          attestedBy: 'evaluator',
          capturedBeforeRequest: true,
          snapshotAccountId: snap.accountId ?? null,
          snapshotDatabaseAccountId: snap.databaseAccountId ?? null,
          arraysPresent: {
            account: snap.account != null,
            trades: Array.isArray(snap.trades) && snap.trades.length > 0,
            dailySnapshots: Array.isArray(snap.dailySnapshots) && snap.dailySnapshots.length > 0,
          },
        }
        const stamped = await attestLegacyDeepchartsProvenance(
          payout.id,
          legacyAttestation,
        )
        if (stamped.attestationStamped) {
          deepchartsLegacyProvenanceAttestation =
            parseDeepchartsLegacyProvenanceAttestation(legacyAttestation)
        }
      } catch (err: any) {
        console.warn('[PayoutEval] DC legacy provenance attestation failed (non-fatal):', err?.message)
      }
    }

    if (
      accountProvider === 'volumetrica'
      && !deepchartsDrawdownStatusEvidence.complete
      && (payout.tradeDataSnapshot as any)?.provider == null
      && legacyDeepchartsRequestPredatesProofContract
      && legacyDeepchartsCaptureWindowValid
    ) {
      deepchartsDrawdownStatusEvidence = assessDeepchartsDrawdownStatus({
        accountFetchSucceeded: true,
        providerStatus: payout.tradeDataSnapshot?.account?.status
          ?? payout.tradeDataSnapshot?.account?.Status,
      })
    }

    try {
      if (!isFillProvider && deepchartsExternalAccountId) {

        if (!deepchartsDurableResetConfirmed) {
          const live = await volumetrica.getAccountDailySnapshots(deepchartsExternalAccountId, cycleStartDt)

          const capturedSnapshotCount = Array.isArray(dailySnapshots) ? dailySnapshots.length : 0
          if (live.success && Array.isArray(live.data) && live.data.length > 0
            && live.data.length >= capturedSnapshotCount) {
            dailySnapshots = live.data
            snapshotSource = 'live_volumetrica'
          }
        }

        const tradeStartDt = cycleStartDt
          ?? new Date(Date.now() - 90 * 86400000).toISOString().split('T')[0]

        const tradeEndIso = payout.createdAt
          ? new Date(payout.createdAt).toISOString()
          : new Date().toISOString()

        if (!deepchartsDurableResetConfirmed) {
          const liveTrades = await volumetrica.getHistoricalTrades(
            deepchartsExternalAccountId,
            tradeStartDt,
            tradeEndIso,
          )
          const capturedCycleTradeCount = boundProviderRecordsToCycle({
            records: rawTrades,
            cycleStartIso,
            cycleEndIso: tradeEndIso,
            closedAt: (row: any) => normalizeTradeRow(row, emptySymbolMap).closedAt,
            timestampExact: (row: any) =>
              normalizeTradeRow(row, emptySymbolMap).closedAtPrecision === 'exact',
          }).records.length
          const liveCycleTradeCount = liveTrades.success && Array.isArray(liveTrades.data)
            ? boundProviderRecordsToCycle({
                records: liveTrades.data,
                cycleStartIso,
                cycleEndIso: tradeEndIso,
                closedAt: (row: any) => normalizeTradeRow(row, emptySymbolMap).closedAt,
                timestampExact: (row: any) =>
                  normalizeTradeRow(row, emptySymbolMap).closedAtPrecision === 'exact',
              }).records.length
            : 0
          if (
            liveTrades.success
            && Array.isArray(liveTrades.data)
            && liveCycleTradeCount >= capturedCycleTradeCount
          ) {
            deepchartsMaeHistoryRows = liveTrades.data
            deepchartsTradeHistoryFetchSucceeded = true
            deepchartsTradeHistoryTruncated = false
            deepchartsTradeHistoryStartBoundaryVerified = !!cycleStartIso
            trades = liveTrades.data.map(t => normalizeTradeRow(t, emptySymbolMap))
            tradesSource = 'live_volumetrica'
          }
        }
      }
    } catch (err: any) {
      console.warn('[PayoutEval] live re-fetch failed, falling back to request snapshot:', err?.message)
    }

    let evalIntervalsOverride: PositionInterval[] | null = null
    let providerFillFetchSucceeded = !isFillProvider
    let providerFillsTruncated = false
    let providerRawFillCount = 0
    let providerCycleFillCount = 0
    let providerNormalizedTradeCount = 0
    let providerCycleNetPnlCents: number | null = null
    let providerCyclePnlComplete = false
    let providerFillQualityComplete = !isFillProvider
    let providerPairingComplete = !isFillProvider
    let providerNormalizationCoverage: any = null
    let providerLatestFillAt: string | null = null
    let providerLatestFillRedisId: string | null = null
    let tradeseaIngestBoundaryVerified = !isTradesea
    let tradeseaIngestWatermark: {
      sourceFilename: string
      dumpMtime: string
      ingestedAt: string
    } | null = null
    let tradeseaMaeTrades: import('@/lib/tradesea-trade-normalize').NormalizedTradeRow[] = []
    let wealthchartsMaeFills: any[] = []
    let wealthchartsMaeScan: WealthchartsMaeCycleSummary | null = null
    let wealthchartsTradeIntervalScan: WealthchartsTradeIntervalScan | null = null
    let deepchartsMaeScan: DeepchartsMaeScanResult | null = null
    let deepchartsCycleMaeRows: any[] = []
    let providerEquitySnapshots: Array<{
      redisMessageId: string | null
      observedAt: string
      balance: number
      equity: number | null
      peakBalance: number | null
      dailyPnl: number | null
      openPositionCount: number | null
      liquidationThreshold: number | null
      providerPayloadPresent: boolean
    }> = []
    let providerSnapshotFetchSucceeded = !isWealthcharts
    let providerSnapshotsTruncated = false
    let providerSnapshotCoversLatestFill = !isWealthcharts
    const evalWindowEndIso = payout.createdAt
      ? new Date(payout.createdAt).toISOString()
      : new Date().toISOString()
    const evalWindowStartIso = cycleStartIso ?? new Date(Date.now() - 90 * 86400000).toISOString()
    const exactEvalCycleBoundaryValid = !!cycleStartIso
      && Number.isFinite(Date.parse(cycleStartIso))
      && Number.isFinite(Date.parse(evalWindowEndIso))
      && Date.parse(cycleStartIso) <= Date.parse(evalWindowEndIso)
    const evalFillLookbackIso = new Date(new Date(evalWindowStartIso).getTime() - 3 * 86400000).toISOString()

    if (isWealthcharts && wealthchartsQuarantineGapCount == null && providerExternalAccountId) {
      try {
        const { getWealthchartsUnresolvedQuarantineGapCountInWindow } = await import('@/lib/db')
        wealthchartsQuarantineGapCount = await getWealthchartsUnresolvedQuarantineGapCountInWindow(
          providerExternalAccountId, evalWindowStartIso, evalWindowEndIso,
        )
        console.log(`[PayoutEval ${payout.id}] WC quarantine gaps (time-bounded):`
          + ` ${wealthchartsQuarantineGapCount}`)
      } catch (err: any) {
        console.warn('[PayoutEval] WC time-bounded quarantine lookup failed:', err?.message)
      }
    }

    if (isTradesea && providerExternalAccountId) {
      try {
        const {
          getLatestTradeseaFillsIngestWatermark,
          getTradeseaFillsInWindow,
        } = await import('@/lib/db')
        const { normalizeTradeseaFillsWithCoverage } = await import('@/lib/tradesea-trade-normalize')

        const [windowFills, cleanWatermark] = await Promise.all([
          getTradeseaFillsInWindow(
            providerExternalAccountId,
            evalFillLookbackIso,
            evalWindowEndIso,
          ),
          getLatestTradeseaFillsIngestWatermark(),
        ])
        providerFillFetchSucceeded = true
        tradeseaIngestWatermark = cleanWatermark
          ? {
              sourceFilename: cleanWatermark.sourceFilename,
              dumpMtime: cleanWatermark.dumpMtime,
              ingestedAt: cleanWatermark.ingestedAt,
            }
          : null
        tradeseaIngestBoundaryVerified =
          cleanWatermark != null
          && Number.isFinite(Date.parse(cleanWatermark.dumpMtime))
          && Date.parse(cleanWatermark.dumpMtime) >= Date.parse(evalWindowEndIso)
        providerRawFillCount = windowFills.length
        providerLatestFillAt = windowFills.at(-1)?.fillTime ?? null
        if (windowFills.length >= FILL_WINDOW_READER_LIMIT) {
          providerFillsTruncated = true
          console.warn(`[PayoutEval] Tradesea window fills hit reader LIMIT (${FILL_WINDOW_READER_LIMIT}) for ${providerExternalAccountId} — conduct set may still be truncated`)
        }

        const cycleStartMs = new Date(evalWindowStartIso).getTime()
        const inCycleFills = windowFills.filter(f => new Date(f.fillTime).getTime() >= cycleStartMs)
        const cyclePnl = summarizeProviderCyclePnl(inCycleFills)
        providerCycleFillCount = cyclePnl.fillCount
        providerCyclePnlComplete = cyclePnl.complete
        providerCycleNetPnlCents = cyclePnl.totalNetPnlCents
        const normalization = normalizeTradeseaFillsWithCoverage(inCycleFills)
        const windowFillQuality = normalizeTradeseaFillsWithCoverage(windowFills).coverage.fillQuality
        const normalized = normalization.trades
        tradeseaMaeTrades = normalized
        providerNormalizationCoverage = normalization.coverage
        providerFillQualityComplete = normalization.coverage.fillQuality.complete && windowFillQuality.complete
        providerPairingComplete = normalization.coverage.pairing.complete
        providerNormalizedTradeCount = normalized.length
        trades = normalized as any
        tradesSource = 'tradesea_fills'
        if (normalized.length > 0) {
          console.log(`[PayoutEval] Tradesea normalize: ${inCycleFills.length} in-cycle fills (${windowFills.length} incl. lookback) → ${normalized.length} synthetic trade rows`)
        }
        evalIntervalsOverride = fillsToPositionIntervals(
          payout.accountId,
          windowFills,
          walkEndForFills(windowFills, evalWindowEndIso),
        )
      } catch (err: any) {
        console.warn('[PayoutEval] Tradesea fills fetch/normalize failed, leaving trades empty:', err?.message)
      }
    }

    if (isWealthcharts && providerExternalAccountId) {
      const {
        getWealthchartsFillsInWindow,
        getWealthchartsEvaluationSnapshots,
      } = await import('@/lib/db')
      const { normalizeWealthchartsExactConductWithCoverage } = await import('@/lib/wealthcharts-trade-normalize')

      try {
        const snapshotWindow = await getWealthchartsEvaluationSnapshots(
          providerExternalAccountId,
          evalWindowStartIso,
          evalWindowEndIso,
          undefined,
          {
            startExclusiveCursor: wealthchartsEvidenceStartCursor,
            endInclusiveCursor: wealthchartsEvidenceEndCursor,
          },
        )
        providerSnapshotFetchSucceeded = true
        providerSnapshotsTruncated = snapshotWindow.truncated
        providerEquitySnapshots = snapshotWindow.snapshots
        snapshotSource = 'wealthcharts_snapshots'
      } catch (err: any) {
        console.warn('[PayoutEval] WealthCharts balance/open-position snapshot fetch failed:', err?.message)
      }

      try {

        const wealthchartsFillReadStartIso = wealthchartsEvidenceStartCursor
          && wealthchartsStartBoundaryVerified
          ? '1970-01-01T00:00:00.000Z'
          : evalFillLookbackIso
        const windowFills = await getWealthchartsFillsInWindow(
          providerExternalAccountId,
          wealthchartsFillReadStartIso,
          evalWindowEndIso,
          {
            startExclusiveCursor: wealthchartsEvidenceStartCursor,
            endInclusiveCursor: wealthchartsEvidenceEndCursor,
          },
        )
        wealthchartsTradeIntervalScan = scanWealthchartsProviderTradeIntervals(
          payout.accountId,
          windowFills,
        )

        const movementFills = windowFills.map(fill => ({
          ...fill,
          providerTradeId: fill.providerTradeId,
          side: fill.movementType,
          quantity: fill.movementQuantity,
        }))
        wealthchartsMaeFills = movementFills
        providerFillFetchSucceeded = true
        providerRawFillCount = windowFills.length
        providerLatestFillAt = windowFills.at(-1)?.fillTime ?? null
        providerLatestFillRedisId = maxRedisStreamId(windowFills.map(fill => fill.redisMessageId))
        if (windowFills.length >= WC_FILL_WINDOW_READER_LIMIT) {
          providerFillsTruncated = true
          console.warn(`[PayoutEval] WealthCharts window fills hit reader LIMIT (${WC_FILL_WINDOW_READER_LIMIT}) for ${providerExternalAccountId} — conduct set may still be truncated`)
        }

        const cycleStartMs = new Date(evalWindowStartIso).getTime()
        const inCycleFills = windowFills.filter(f => new Date(f.fillTime).getTime() >= cycleStartMs)
        const cyclePnl = summarizeProviderCyclePnl(inCycleFills)
        providerCycleFillCount = cyclePnl.fillCount
        providerCyclePnlComplete = cyclePnl.complete
        providerCycleNetPnlCents = cyclePnl.totalNetPnlCents

        const normalization = normalizeWealthchartsExactConductWithCoverage({
          fills: windowFills,
          lifecycleScan: wealthchartsTradeIntervalScan,
          cycleStartIso: evalWindowStartIso,
          cycleEndIso: evalWindowEndIso,
        })
        const normalized = normalization.trades
        providerNormalizationCoverage = normalization.coverage
        providerFillQualityComplete = normalization.coverage.fillQuality.complete
        providerPairingComplete = normalization.coverage.pairing.complete
          && wealthchartsTradeIntervalScan.complete
        providerNormalizedTradeCount = normalized.length
        trades = normalized as any
        tradesSource = 'wealthcharts_fills'
        if (normalized.length > 0) {
          console.log(`[PayoutEval] WealthCharts exact UUID normalize: ${inCycleFills.length} in-cycle fills (${windowFills.length} incl. lookback) → ${normalized.length} provider lifecycle rows`)
        }

        evalIntervalsOverride = wealthchartsTradeIntervalScan.intervals
      } catch (err: any) {
        console.warn('[PayoutEval] WealthCharts fills fetch/normalize failed, leaving trades empty:', err?.message)
      }

      const requestSnapshot = [...providerEquitySnapshots]
        .reverse()
        .find(snapshot => snapshot.providerPayloadPresent) ?? null
      const requestSnapshotMs = requestSnapshot ? Date.parse(requestSnapshot.observedAt) : NaN
      const latestFillMs = providerLatestFillAt ? Date.parse(providerLatestFillAt) : NaN
      const cursorCoverage = compareRedisStreamIds(
        requestSnapshot?.redisMessageId,
        providerLatestFillRedisId,
      )

      const snapshotCoversFills = providerLatestFillRedisId == null
        ? true
        : cursorCoverage != null
          ? cursorCoverage >= 0
          : Number.isFinite(requestSnapshotMs) && Number.isFinite(latestFillMs)
            ? requestSnapshotMs > latestFillMs
            : false
      providerSnapshotCoversLatestFill = snapshotCoversFills

    }

    let tradingDays = 0
    let winningDays = 0
    let lowProfitDays: Array<{ date: string; netPnl: number }> = []

    const cycleEndIso = payout.createdAt ? new Date(payout.createdAt).toISOString() : undefined

    const providerDayCount = isFillProvider
      ? countWinningDaysFromTrades(
          trades,
          PAYOUT_RULES.MIN_WINNING_DAY_PNL,
          cycleStartDt,
          cycleStartIso,
          cycleEndIso,
        )
      : null
    const dayCount: {
      tradingDays: number
      winningDays: number
      source: string
      tradeCount: number
      trades: any[]
    } = providerDayCount
      ? {
          tradingDays: providerDayCount.tradingDays,
          winningDays: providerDayCount.winningDays,
          source: tradesSource,
          tradeCount: trades.length,
          trades,
        }
      : await computeCycleDayCount({
          accountId: payout.accountId,
          volAccountId: deepchartsExternalAccountId || null,
          cycleStartDt,
          cycleStartIso,
          winningPnlMin: PAYOUT_RULES.MIN_WINNING_DAY_PNL,

          cycleEndIso,
        }).catch((err: any) => {
          console.warn('[PayoutEval] computeCycleDayCount failed:', err?.message)
          return { tradingDays: 0, winningDays: 0, source: 'empty', tradeCount: 0, trades: [] }
        })

    const normalizedTradeBounds = boundProviderRecordsToCycle({
      records: trades,
      cycleStartIso: evalWindowStartIso,
      cycleEndIso: evalWindowEndIso,
      closedAt: (trade: any) => trade?.closedAt ?? trade?.closed_at ?? null,
      timestampExact: accountProvider === 'volumetrica'
        ? (trade: any) => trade?.closedAtPrecision === 'exact'
        : undefined,
    })
    trades = normalizedTradeBounds.records
    if (accountProvider === 'volumetrica') {
      const rawTradeBounds = boundProviderRecordsToCycle({
        records: deepchartsMaeHistoryRows,
        cycleStartIso: evalWindowStartIso,
        cycleEndIso: evalWindowEndIso,
        closedAt: (row: any) => normalizeTradeRow(row, emptySymbolMap).closedAt,
        timestampExact: (row: any) =>
          normalizeTradeRow(row, emptySymbolMap).closedAtPrecision === 'exact',
      })
      deepchartsCycleMaeRows = rawTradeBounds.records
      deepchartsCycleTradeRecordCount = rawTradeBounds.records.length
      deepchartsInvalidTradeTimestampCount = rawTradeBounds.invalidTimestampCount
      deepchartsInexactTradeTimestampCount = rawTradeBounds.inexactTimestampCount

      deepchartsConductQuality = validateDeepchartsConductRows(trades)
      trades = deepchartsConductQuality.validRows
      deepchartsInvalidTradeTimestampCount += deepchartsConductQuality.invalidTimestampCount
      deepchartsInexactTradeTimestampCount += deepchartsConductQuality.inexactTimestampCount
    }

    const localStats = await getAccountStatistics(payout.accountId, cycleStartIso).catch(() => null)
    let volAccountInfo: any = null
    try {
      if (!isFillProvider && deepchartsExternalAccountId) {
        const r = await volumetrica.getAccount(deepchartsExternalAccountId)
        if (r.success) volAccountInfo = r.data
      }
    } catch {   }
    const isReasonableDayCount = (v: any) => typeof v === 'number' && v >= 0 && v < 500
    const volTradingDays: number | null = isReasonableDayCount(volAccountInfo?.tradingDays) ? volAccountInfo.tradingDays : null
    const volWinningDays: number | null = isReasonableDayCount(volAccountInfo?.winningDays) ? volAccountInfo.winningDays : null
    const hasPayoutAnchor = !!cycleStartDt

    const tradeAggTradingDays: number | null = dayCount.tradingDays
    const tradeAggWinningDays: number | null = dayCount.winningDays

    if (dayCount.tradeCount > 0 || dayCount.tradingDays > 0) {
      tradingDays = dayCount.tradingDays
      winningDays = dayCount.winningDays
    } else if (dailySnapshots.length > 0) {
      const counts = countTradingAndWinningDays(dailySnapshots, MIN_WIN_DAY_PNL, cycleStartDt)
      tradingDays = counts.tradingDays
      winningDays = counts.winningDays
    }

    if (providerDayCount) {
      lowProfitDays = Object.entries(providerDayCount.dailyTotals)
        .filter(([, pnl]) => pnl > 0 && Math.round(pnl * 100) < Math.round(MIN_WIN_DAY_PNL * 100))
        .map(([date, netPnl]) => ({ date, netPnl: Math.round(netPnl * 100) / 100 }))
    } else if (dailySnapshots.length > 0) {

      for (const s of dailySnapshots) {
        const intraday = Number(s?.intradayNumberOfTrades ?? s?.IntradayNumberOfTrades ?? 0) || 0

        if (intraday <= 0 && (s?.intradayNumberOfTrades != null || s?.IntradayNumberOfTrades != null)) {
          continue
        }
        const dailyPnl = Number(
          s?.dailyPL ?? s?.DailyPL ?? s?.dailyNetPL ?? s?.DailyNetPL
          ?? s?.netPnl ?? s?.NetPnl ?? s?.pnl ?? s?.Pnl
          ?? s?.realizedPnl ?? s?.RealizedPnl ?? 0,
        )
        if (dailyPnl > 0 && Math.round(dailyPnl * 100) < Math.round(MIN_WIN_DAY_PNL * 100)) {
          const date = String(s?.date ?? s?.Date ?? s?.snapshotDate ?? s?.SnapshotDate ?? '')
          lowProfitDays.push({ date, netPnl: Math.round(dailyPnl * 100) / 100 })
        }
      }
    } else {

      const dailyNet: Record<string, number> = {}
      for (const t of trades) {
        const epoch = epochOf(t.closedAt)
        const pnl = t.netPnl ?? t.pnl ?? 0
        if (epoch == null) continue
        const { date } = toChicagoParts(epoch)
        dailyNet[date] = (dailyNet[date] || 0) + Number(pnl || 0)
      }
      const dayKeys = Object.keys(dailyNet).sort()
      tradingDays = dayKeys.length
      winningDays = dayKeys.filter(d => dailyNet[d] >= MIN_WIN_DAY_PNL).length
      lowProfitDays = dayKeys
        .filter(d => dailyNet[d] > 0 && dailyNet[d] < MIN_WIN_DAY_PNL)
        .map(d => ({ date: d, netPnl: Math.round(dailyNet[d] * 100) / 100 }))
    }

    const deepchartsOpenPositionDataComplete = accountProvider !== 'volumetrica'
      || (
        payout.tradeDataSnapshot?.accountFetchSucceeded === true
        && payout.tradeDataSnapshot?.account?.positionsFieldPresent === true
        && Array.isArray(payout.tradeDataSnapshot?.account?.positions)
      )
    const rawPositions: any[] = Array.isArray(payout.tradeDataSnapshot.account?.positions)
      ? payout.tradeDataSnapshot.account.positions
      : []
    const snapshotOpenPositions: any[] = rawPositions.filter((p: any) => {
      const q = Number(p?.quantity ?? p?.Quantity ?? 0)
      return Number.isFinite(q) && q !== 0
    })
    if (isWealthcharts && providerExternalAccountId && wealthchartsMaeFills.length > 0) {
      wealthchartsMaeScan = scanWealthchartsTradeHistoryMae({
        accountId: providerExternalAccountId,
        fills: wealthchartsMaeFills,
        thresholdDollars: drawdownLimit * (maeDenyPct / 100),
      })
    }

    const wealthchartsExecutionOrderUnambiguous = !isWealthcharts || (
      wealthchartsTradeIntervalScan != null
      && !wealthchartsTradeIntervalScan.issues.some(
        issue => issue.code === 'ambiguous_same_time_order',
      )
    )

    let wcLedgerCompleteness: import('@/lib/wc-ledger-completeness').WcLedgerCompletenessResult | null = null

    if (isWealthcharts && providerExternalAccountId) {
      try {
        const { proveWealthchartsLedgerCompleteness } = await import('@/lib/wc-ledger-completeness')
        const {
          getWealthchartsDismissedQuarantineCount,
          getWealthchartsSnapshotAtOrBeforeCursor,
          getWealthchartsDeclaredBalanceMutations,
        } = await import('@/lib/db')

        const anchorSnap = wealthchartsEvidenceStartCursor
          ? await getWealthchartsSnapshotAtOrBeforeCursor(providerExternalAccountId, wealthchartsEvidenceStartCursor).catch(() => null)
          : null
        const anchorBalance = anchorSnap?.balance != null ? Number(anchorSnap.balance) : null
        const dismissed = await getWealthchartsDismissedQuarantineCount(
          providerExternalAccountId, evalWindowStartIso, evalWindowEndIso).catch(() => null)

        const declaredMutations = await getWealthchartsDeclaredBalanceMutations(
          providerExternalAccountId, evalWindowStartIso, evalWindowEndIso).catch(() => [])
        wcLedgerCompleteness = proveWealthchartsLedgerCompleteness({
          anchorBalance,
          frames: providerEquitySnapshots.map(s => ({
            observedAt: s.observedAt,
            balance: s.balance ?? null,
            providerPayloadPresent: s.providerPayloadPresent === true,
          })),
          movements: (wealthchartsMaeFills as any[]).map(f => ({
            fillTime: f.fillTime,
            movementType: f.movementType ?? f.side ?? null,
            netPnl: f.netPnl ?? null,
          })),
          dismissedQuarantineCount: dismissed,
          unresolvedQuarantineCount: wealthchartsQuarantineGapCount,
          declaredMutations,
          knownStartingBalance: Number.isFinite(accountSize) ? Number(accountSize) : null,
        })
        console.log(`[PayoutEval ${payout.id}] WC ledger completeness: `
          + `${wcLedgerCompleteness.proven ? 'PROVEN' : 'not proven (' + wcLedgerCompleteness.reason + ')'}`
          + ` over ${wcLedgerCompleteness.framesUsed} frames`
          + (wcLedgerCompleteness.declaredMutationsApplied > 0
            ? `; ${wcLedgerCompleteness.declaredMutationsApplied} vendor-declared mutation(s)`
              + ` moved $${wcLedgerCompleteness.vendorDeclaredDeltaUsd.toFixed(2)} out-of-band`
            : ''))
      } catch (err: any) {
        console.error(`[PayoutEval ${payout.id}] WC ledger completeness failed (coverage unchanged):`, err?.message)
      }
    }

    const wcRealizedLedgerProven = wcLedgerCompleteness?.proven === true

    const wealthchartsFillLedgerVerified = isWealthcharts
      && wealthchartsIngestPrefixVerified
      && wealthchartsStartBoundaryVerified
      && providerFillFetchSucceeded
      && !providerFillsTruncated
      && providerFillQualityComplete
      && wealthchartsExecutionOrderUnambiguous
      && wealthchartsTradeIntervalScan?.complete === true
      && evalIntervalsOverride != null

    const tradeseaFillLedgerVerified = isTradesea
      && !!cycleStartIso
      && tradeseaIngestBoundaryVerified
      && providerFillFetchSucceeded
      && !providerFillsTruncated
      && providerFillQualityComplete
      && evalIntervalsOverride != null

    const verifiedWealthchartsOpenIntervals: PositionInterval[] = wealthchartsFillLedgerVerified
      ? (wealthchartsTradeIntervalScan?.openPositions ?? []).map(position => ({
          ...position,
          closedAt: evalWindowEndIso,
        }))
      : []
    if (isWealthcharts && evalIntervalsOverride != null) {
      evalIntervalsOverride = [
        ...evalIntervalsOverride,
        ...verifiedWealthchartsOpenIntervals,
      ]
    }

    const reconstructedProviderOpenPositions = isWealthcharts
      ? verifiedWealthchartsOpenIntervals
      : isFillProvider && evalIntervalsOverride
        ? evalIntervalsOverride.filter((p) => {
            const closed = epochOf(p.closedAt)
            const boundary = epochOf(evalWindowEndIso)
            return closed != null && boundary != null && closed === boundary
          })
        : []
    const providerOpenEvidence = isFillProvider
      ? resolveProviderOpenPositionEvidence({
          reconstructedResidualCount: reconstructedProviderOpenPositions.length,
          fillLedgerVerified: isWealthcharts
            ? wealthchartsFillLedgerVerified
            : tradeseaFillLedgerVerified,
        })
      : null
    if (providerOpenEvidence?.residualContradictsVerifiedFlat) {
      providerPairingComplete = false
    }
    const openCount = isFillProvider
      ? providerOpenEvidence?.count ?? 0
      : snapshotOpenPositions.length

    const overnightViolations: Array<{ tradeId: any; symbol: string | null; openedAt: string; closedAt: string }> = []
    const weekendViolations: Array<{ tradeId: any; symbol: string | null; openedAt: string; closedAt: string }> = []

    const holdWindowStartMs = Date.parse(evalWindowStartIso)
    const holdWindowEndMs = Date.parse(evalWindowEndIso)
    const holdRows: any[] = (evalIntervalsOverride ?? trades).filter((t: any) => {
      const opened = epochOf(t.openedAt)
      const closed = epochOf(t.closedAt)
      if (opened == null || closed == null) return false

      if (providerOpenEvidence?.residualContradictsVerifiedFlat && closed === holdWindowEndMs) {
        return false
      }

      return closed > holdWindowStartMs && opened < holdWindowEndMs
    })
    for (const t of holdRows) {
      const exitEpoch = epochOf(t.closedAt)
      const entryEpoch = epochOf(t.openedAt)
      const rowId = t.tradeId ?? t.positionId ?? t.accountId ?? null
      if (entryEpoch != null && exitEpoch != null
          && chicagoSessionDate(entryEpoch) !== chicagoSessionDate(exitEpoch)) {
        overnightViolations.push({
          tradeId: rowId, symbol: t.symbol,
          openedAt: toChicagoParts(entryEpoch).iso, closedAt: toChicagoParts(exitEpoch).iso,
        })
      }
      if (entryEpoch != null && exitEpoch != null) {

        const entryCT = toChicagoParts(entryEpoch)
        const exitCT = toChicagoParts(exitEpoch)
        const dayOrder = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
        const eIdx = dayOrder.indexOf(entryCT.weekday)
        const xIdx = dayOrder.indexOf(exitCT.weekday)
        const spans = (eIdx <= 5 && (xIdx === 6 || xIdx === 0 || (xIdx > eIdx + 1 && eIdx <= 5)))
          || (entryCT.date !== exitCT.date && (entryCT.weekday === 'Fri' && (exitCT.weekday === 'Sat' || exitCT.weekday === 'Sun' || exitCT.weekday === 'Mon')))
        if (spans && entryCT.date !== exitCT.date) {
          weekendViolations.push({ tradeId: rowId, symbol: t.symbol, openedAt: entryCT.iso, closedAt: exitCT.iso })
        }
      }
    }

    const frozenSubmitCounts = (payout.tradeDataSnapshot as any)?.submitDayCounts
    const columnsUnpoisoned = payout.aiEvalEvaluatedAt == null
    const submitTradingDays = Number.isFinite(Number(frozenSubmitCounts?.tradingDays))
      ? Number(frozenSubmitCounts.tradingDays)
      : (columnsUnpoisoned ? Number(payout.tradingDays ?? 0) : 0)
    const submitWinningDays = Number.isFinite(Number(frozenSubmitCounts?.winningDays))
      ? Number(frozenSubmitCounts.winningDays)
      : (columnsUnpoisoned ? Number(payout.winningDays ?? 0) : 0)
    if (submitTradingDays > tradingDays || submitWinningDays > winningDays) {
      console.log(`[PayoutEval ${payout.id}] honoring submit-time Gate-1 day-counts (authoritative, source=${frozenSubmitCounts ? 'frozen-snapshot' : 'pre-eval columns'}): eval TD=${tradingDays} WD=${winningDays} → submit TD=${submitTradingDays} WD=${submitWinningDays}`)
      tradingDays = Math.max(tradingDays, submitTradingDays)
      winningDays = Math.max(winningDays, submitWinningDays)
    }

    const requestBalanceRaw = payout.tradeDataSnapshot.account?.balance ?? payout.tradeDataSnapshot.account?.Balance
    const requestInitialBalanceRaw = immutableInitialBalance
    const requestBalance = Number(requestBalanceRaw)
    const requestInitialBalance = Number(requestInitialBalanceRaw)
    const hasRequestBalance = Number.isFinite(requestBalance) && Number.isFinite(requestInitialBalance)

    const fillCycleProfitVerifiable = isFillProvider
      && (!isWealthcharts || wealthchartsIngestPrefixVerified || wcRealizedLedgerProven)
      && (!isTradesea || tradeseaFillLedgerVerified)
      && providerFillFetchSucceeded
      && !providerFillsTruncated
      && !!cycleStartIso
      && providerCyclePnlComplete
      && providerCycleNetPnlCents != null
      && (!isWealthcharts || wealthchartsFillLedgerVerified || wcRealizedLedgerProven)

    const frozenCycleProfitCentsRaw = Number(payout.tradeDataSnapshot?.cycleNetPnlCents)
    const frozenCycleProfitUsable = isFillProvider

      && payout.tradeDataSnapshot?.profitBasis === 'request_bounded_cycle_fills'

      && payout.tradeDataSnapshot?.cycleFillWindowTruncated !== true
      && Number.isFinite(frozenCycleProfitCentsRaw)
    const evalCycleProfitCents = isFillProvider
      ? (fillCycleProfitVerifiable ? providerCycleNetPnlCents : null)
      : (hasRequestBalance ? Math.round((requestBalance - requestInitialBalance) * 100) : null)
    const cycleProfitSource: 'eval_recompute' | 'frozen_submit_snapshot' | null =
      evalCycleProfitCents != null
        ? 'eval_recompute'
        : frozenCycleProfitUsable
          ? 'frozen_submit_snapshot'
          : null
    const verifiedCycleProfitCents = cycleProfitSource === 'eval_recompute'
      ? evalCycleProfitCents
      : cycleProfitSource === 'frozen_submit_snapshot'
        ? frozenCycleProfitCentsRaw
        : null
    const allowedProfitShareCents = verifiedCycleProfitCents != null
      ? Math.max(0, Math.floor(verifiedCycleProfitCents * 0.5))
      : null
    const submitProfitVerified = payout.tradeDataSnapshot.pnlVerified === true
    const profitShareVerifiable = isFillProvider
      ? (fillCycleProfitVerifiable || cycleProfitSource === 'frozen_submit_snapshot')
      : submitProfitVerified || allowedProfitShareCents != null
    const profitSharePassed = isFillProvider
      ? allowedProfitShareCents != null && Math.round(Number(payout.amount) * 100) <= allowedProfitShareCents
      : submitProfitVerified
        || (allowedProfitShareCents != null && Math.round(Number(payout.amount) * 100) <= allowedProfitShareCents)
    if (cycleProfitSource === 'frozen_submit_snapshot') {
      console.log(
        `[PayoutEval ${payout.id}] cycle P&L not re-derivable at eval time; honoring the frozen submit-time figure `
        + `(${frozenCycleProfitCentsRaw}c, allowed ${allowedProfitShareCents}c, requested `
        + `${Math.round(Number(payout.amount) * 100)}c) → profit_share_limit ${profitSharePassed ? 'PASS' : 'FAIL'}`,
      )
    }
    const frozenDeepchartsDayCountComplete = accountProvider === 'volumetrica'
      && payout.tradeDataSnapshot?.dayCountVerified === true
      && payout.tradeDataSnapshot?.dayCountSource !== 'empty'
      && Number(payout.tradeDataSnapshot?.dayCountTradeCount) > 0
      && Number.isFinite(Number(payout.tradeDataSnapshot?.cycleTradingDays))
      && Number.isFinite(Number(payout.tradeDataSnapshot?.cycleWinningDays))
    const reconstructedDeepchartsDayCountComplete = accountProvider === 'volumetrica'
      && (
        (dayCount.source !== 'empty' && dayCount.tradeCount > 0)
        || (
          deepchartsTradeHistoryFetchSucceeded
          && deepchartsTradeHistoryStartBoundaryVerified
          && !deepchartsTradeHistoryTruncated
          && deepchartsCycleTradeRecordCount > 0
          && deepchartsInvalidTradeTimestampCount === 0
          && deepchartsInexactTradeTimestampCount === 0
          && deepchartsConductQuality.invalidRowCount === 0
        )
      )
    const deepchartsDayCountDataComplete = accountProvider !== 'volumetrica'
      || frozenDeepchartsDayCountComplete
      || reconstructedDeepchartsDayCountComplete
    const providerDayEvidenceComplete = isFillProvider
      ? (!isWealthcharts || wealthchartsIngestPrefixVerified)
        && (!isTradesea || tradeseaFillLedgerVerified)
        && !!cycleStartIso
        && providerFillFetchSucceeded
        && !providerFillsTruncated
        && providerCycleFillCount > 0
        && providerFillQualityComplete
        && providerPairingComplete
        && providerCyclePnlComplete
        && (!isWealthcharts || wealthchartsFillLedgerVerified)
      : !!cycleStartIso && deepchartsDayCountDataComplete

    const holdsBanApplies = !!latestAgreement?.agreementText?.includes('No overnight or weekend holds')
    const contractedHoldEvidenceComplete = providerContractedHoldEvidenceComplete({
      provider: accountProvider,
      deepchartsTradeHistoryFetchSucceeded,
      deepchartsTradeHistoryTruncated,
      deepchartsTradeHistoryStartBoundaryVerified,
      deepchartsInvalidTradeTimestampCount,
      deepchartsInexactTradeTimestampCount,
      deepchartsInvalidTradeRecordCount: deepchartsConductQuality.invalidRowCount,
      deepchartsCycleTradeRecordCount,
      wealthchartsFillLedgerVerified,
      tradeseaFillLedgerVerified,
      fillFetchSucceeded: providerFillFetchSucceeded,
      fillsTruncated: providerFillsTruncated,
      fillQualityComplete: providerFillQualityComplete,
      pairingComplete: providerPairingComplete,
    })
    const contractedHoldViolation = holdsBanApplies
      && contractedHoldEvidenceComplete
      && (overnightViolations.length > 0 || weekendViolations.length > 0)

    const tradingDaysMet = tradingDays >= MIN_TRADING_DAYS
    const winningDaysMet = winningDays >= MIN_WINNING_DAYS
    const checks = {

      min_trading_days: {
        passed: tradingDaysMet,
        verifiable: true,
        value: tradingDays,
        required: MIN_TRADING_DAYS,
      },
      min_winning_days: {
        passed: winningDaysMet,
        verifiable: true,
        value: winningDays,
        required: MIN_WINNING_DAYS,
      },

      min_profit_per_win: {
        passed: true,
        qualifying_threshold: MIN_WIN_DAY_PNL,
        non_qualifying_positive_days: lowProfitDays,
        violations: lowProfitDays,
      },

      payout_cap: payoutCapCheck,
      profit_share_limit: {

        passed: allowedProfitShareCents != null ? profitSharePassed : true,
        verifiable: allowedProfitShareCents != null,
        submit_time_verified: submitProfitVerified,
        accumulated_profit_usd: verifiedCycleProfitCents != null
          ? verifiedCycleProfitCents / 100
          : null,
        profit_basis: isFillProvider ? 'request_bounded_cycle_fills' : 'request_balance_minus_cycle_start_balance',

        profit_basis_source: cycleProfitSource,
        allowed_gross_usd: allowedProfitShareCents != null ? allowedProfitShareCents / 100 : null,
        requested_gross_usd: Number(payout.amount),
        required_fraction: 0.5,
      },
      open_positions: {
        passed: openCount === 0,
        count: openCount,

        verifiable: !isFillProvider
          || providerOpenEvidence?.verifiable === true
          || openCount > 0,

        detected_unverified: isWealthcharts && !wealthchartsFillLedgerVerified
          ? (wealthchartsTradeIntervalScan?.openPositions.length ?? 0)
          : undefined,
        reconstructed_residual_count: isFillProvider
          ? reconstructedProviderOpenPositions.length
          : undefined,
        residual_conflicts_with_verified_flat: isFillProvider
          ? providerOpenEvidence?.residualContradictsVerifiedFlat === true
          : undefined,
        source: !isFillProvider
          ? 'request_snapshot'
          : wealthchartsFillLedgerVerified
            ? 'verified_fill_ledger_at_request'
            : providerOpenEvidence?.verifiable
              ? 'provider_snapshot_at_request'
              : 'unverifiable_fill_reconstruction',
      },
      contracted_holds: {
        passed: !contractedHoldViolation,
        applies: holdsBanApplies,
        applicability_verifiable: !agreementLookupFailed,

        verifiable: !agreementLookupFailed,
        overnight_count: overnightViolations.length,
        weekend_count: weekendViolations.length,
        overnight_samples: overnightViolations.slice(0, 10),
        weekend_samples: weekendViolations.slice(0, 10),
      },
    }

    const informational = {
      holds_ban_applies: holdsBanApplies,
      overnight_holds: { count: overnightViolations.length, samples: overnightViolations.slice(0, 10) },
      weekend_holds: { count: weekendViolations.length, samples: weekendViolations.slice(0, 10) },

      ring_screens: {
        shared_bank: null as null | { count: number; peers: string[] },
        copy_trade: null as null | { count: number; peers: string[] },

        copy_trade_coverage: null as null | {
          candidates: number
          resolved: number
          best_effort: number
          truncated: boolean
          unresolved_count: number
          unresolved: Array<{ peerPayoutId: string; reason: string }>
        },
      },

      fraud_flag: null as null | { flagged: boolean; signals: string[]; errored?: boolean },
    }

    const dailyNetByDate: Record<string, number> = {}
    if (providerDayCount) {
      Object.assign(dailyNetByDate, providerDayCount.dailyTotals)
    } else if (dailySnapshots.length > 0) {
      for (const s of dailySnapshots) {
        const date = String(s?.date ?? s?.Date ?? s?.snapshotDate ?? s?.SnapshotDate ?? '')
        if (!date) continue
        const dailyPnl = Number(
          s?.dailyPL ?? s?.DailyPL ?? s?.dailyNetPL ?? s?.DailyNetPL
          ?? s?.netPnl ?? s?.NetPnl ?? s?.pnl ?? s?.Pnl
          ?? s?.realizedPnl ?? s?.RealizedPnl ?? 0,
        )
        dailyNetByDate[date] = (dailyNetByDate[date] || 0) + dailyPnl
      }
    } else {
      for (const t of trades) {
        const epoch = epochOf(t.closedAt)
        if (epoch == null) continue
        const { date } = toChicagoParts(epoch)
        const pnl = Number(t.netPnl ?? t.pnl ?? 0)
        dailyNetByDate[date] = (dailyNetByDate[date] || 0) + pnl
      }
    }
    let totalNetPnl = Object.values(dailyNetByDate).reduce((a, b) => a + b, 0)
    let totalNetPnlSource: 'daily_snapshots' | 'trades' = !providerDayCount && dailySnapshots.length > 0
      ? 'daily_snapshots'
      : 'trades'

    if (totalNetPnlSource === 'daily_snapshots' && Array.isArray(trades) && trades.length > 0) {
      const fromTrades = trades.reduce(
        (sum, t) => sum + (Number(t.netPnl ?? t.pnl ?? 0) || 0),
        0,
      )
      if (Math.abs(fromTrades - totalNetPnl) > 5 && Math.abs(fromTrades) > Math.abs(totalNetPnl)) {
        totalNetPnl = fromTrades
        totalNetPnlSource = 'trades'
      }
    }

    const tradeSummary = trades.slice(0, 1000).map(t => {
      const exitCT = epochOf(t.closedAt) != null ? toChicagoParts(epochOf(t.closedAt)!) : null
      return {
        tradeId: t.tradeId ?? (t as any).id,
        symbol: t.symbol,
        side: t.side,
        qty: t.quantity,
        entry_price: t.entryPrice,
        exit_price: t.exitPrice,
        gross_pnl: t.grossPnl ?? t.pnl,
        net_pnl: t.netPnl,
        commission: t.commission,
        opened_at: t.openedAt,
        closed_at: t.closedAt,
        closed_at_ct: exitCT?.iso ?? null,
        hold_seconds: t.durationSeconds,
        mae: t.maxAdverseExcursion,
        mfe: t.maxFavorableExcursion,
      }
    })

    const frozenSiblingWcBoundary =
      (payout.tradeDataSnapshot as any)?.siblingAccountUniverse
        ?.wealthchartsEvidenceBoundary
    const resolvedFrozenSiblingWcBoundary =
      resolveFrozenWcSiblingBoundary(
        frozenSiblingWcBoundary,
        payout.createdAt,
      )
    const hasFrozenSiblingWcBoundary =
      resolvedFrozenSiblingWcBoundary != null
    let siblingWealthchartsEndCursor = hasFrozenSiblingWcBoundary
      ? resolvedFrozenSiblingWcBoundary.endCursor
      : wealthchartsEvidenceEndCursor
    let siblingWealthchartsPrefixVerified = hasFrozenSiblingWcBoundary
      ? true
      : wealthchartsIngestPrefixVerified
    let siblingWealthchartsRetainedFirstCursor =
      hasFrozenSiblingWcBoundary
        ? resolvedFrozenSiblingWcBoundary.retainedFirstCursor
        : wealthchartsRetainedFirstCursorAtProof
    let siblingWealthchartsCursorSource: string | null =
      hasFrozenSiblingWcBoundary
        ? 'frozen_sibling_request_cursor'
        : isWealthcharts
          ? 'frozen_request_cursor'
          : null

    if (
      !hasFrozenSiblingWcBoundary
      && (!isWealthcharts || wealthchartsIngestPrefixVerified !== true)
    ) {
      try {
        const boundary = resolveEvalTimeWcSiblingBoundary(
          await getFreshVerifiedWealthchartsStreamCursor(),
          evalWindowEndIso,
        )
        if (boundary) {
          siblingWealthchartsEndCursor = boundary.endCursor
          siblingWealthchartsPrefixVerified = true
          siblingWealthchartsRetainedFirstCursor = boundary.retainedFirstCursor
          siblingWealthchartsCursorSource = boundary.source
        }
      } catch (err: any) {
        console.warn('[PayoutEval] eval-time WC ingest-state lookup failed — WC siblings keep frozen gates:', err?.message)
      }
    }
    let siblingFetch: SiblingFetchResult | null = null
    try {
      siblingFetch = await assembleSiblingPositionIntervals({
        userId: payout.userId,
        excludeAccountId: payout.accountId,
        windowStartIso: evalWindowStartIso,
        windowEndIso: evalWindowEndIso,
        payoutId: payout.id,
        payoutCreatedAt: payout.createdAt,
        evalGeneration: Number(payout.aiEvalGeneration),
        priorScanReceipt:
          (payout.aiEvalEvidence as any)?.evidence_receipts?.sibling_scan,
        wealthchartsEvidenceEndCursor: siblingWealthchartsEndCursor,
        wealthchartsIngestPrefixVerified: siblingWealthchartsPrefixVerified,
        wealthchartsRetainedFirstCursorAtProof: siblingWealthchartsRetainedFirstCursor,
        expectedSiblingAccountIds: Array.isArray(
          (payout.tradeDataSnapshot as any)?.siblingAccountUniverse
            ?.siblingAccountIds,
        )
          ? (payout.tradeDataSnapshot as any).siblingAccountUniverse
              .siblingAccountIds
          : undefined,
        expectedSiblingAccounts: Array.isArray(
          (payout.tradeDataSnapshot as any)?.siblingAccountUniverse
            ?.siblingAccounts,
        )
          ? (payout.tradeDataSnapshot as any).siblingAccountUniverse
              .siblingAccounts
          : undefined,
      })
    } catch (err: any) {
      console.warn('[PayoutEval] sibling position assembly failed — hedging check skipped:', err?.message)
    }
    const frozenSiblingAccountsForReceipt = Array.isArray(
      (payout.tradeDataSnapshot as any)?.siblingAccountUniverse
        ?.siblingAccounts,
    )
      ? (payout.tradeDataSnapshot as any).siblingAccountUniverse
          .siblingAccounts
      : []
    const siblingScanEvidenceReceipt: SiblingScanEvidenceReceipt =
      siblingFetch?.evidenceReceipt ?? {
        v: 1,
        source: 'server_sibling_scanner',
        binding: {
          payoutId: payout.id,
          userId: payout.userId,
          evaluatedAccountId: payout.accountId,
          requestCreatedAt: new Date(payout.createdAt).toISOString(),
          windowStartIso: evalWindowStartIso,
          windowEndIso: evalWindowEndIso,
          evalGeneration: Number(payout.aiEvalGeneration),
        },
        universeSource: Array.isArray(
          (payout.tradeDataSnapshot as any)?.siblingAccountUniverse
            ?.siblingAccountIds,
        )
          ? 'frozen_submission'
          : 'legacy_unfrozen',
        expectedAccounts: frozenSiblingAccountsForReceipt.map(
          (account: any) => ({
            accountId: String(account?.accountId ?? '').trim(),
            identityKey: null,
            provider:
              String(account?.provider ?? '').trim().toLowerCase() || null,
            volumetricaAccountId:
              String(account?.volumetricaAccountId ?? '').trim() || null,
            externalAccountId:
              String(account?.externalAccountId ?? '').trim() || null,
          }),
        ).filter((account: any) => account.accountId),
        completeAccountProofs: [],
        attemptedAccountIds: [],
        scannedAccountIds: [],
        reusedAccountIds: [],
        blockingFailures: [{
          accountId: '*',
          reason: 'sibling_scan_not_run',
        }],
        excluded: [],
        rotationOffset: 0,
        complete: false,
      }

    const conduct = analyzeConduct(trades, drawdownLimit, {
      style: accountStyle,
      isFunded: isFundedAccount,
      generation,

      billingStyle,
      accountCreatedAt: immutableAccountCreatedAt,

      streetRulesEffectiveAt: consistencyEffectiveIso,

      siblingIntervals: siblingFetch ? siblingFetch.intervals : null,

      siblingAccountsScanned: siblingFetch?.accountsScanned,
      evalIntervalsOverride,
    })

    if (accountProvider === 'volumetrica') {
      const thresholdDollars = drawdownLimit * (maeDenyPct / 100)

      const { applyVolumetricaMddHonestyGate } = await import('@/lib/volumetrica-mdd-honesty')
      const mddHonesty = applyVolumetricaMddHonestyGate(deepchartsCycleMaeRows as any, {
        windowStartMs: Date.parse(evalWindowStartIso),
      })
      deepchartsMddRefused = mddHonesty.refusedCloserTradeIds.size
      deepchartsMddAmbiguous = mddHonesty.ambiguousClusters
      if (mddHonesty.refusedCloserTradeIds.size > 0) {
        console.log(`[PayoutEval ${payout.id}] mdd honesty gate refused `
          + `${mddHonesty.refusedCloserTradeIds.size} vendor value(s) `
          + `(${mddHonesty.clustersAudited} clusters audited, ${mddHonesty.ambiguousClusters} ambiguous)`)
      }
      deepchartsMaeScan = scanDeepchartsTradeHistoryMae({
        trades: mddHonesty.rows as any,
        thresholdDollars,
      })

      for (const position of conduct.positions) {
        position.mae = 0
        position.maeAvailable = false
      }

      deepchartsMaeMapping = mapDeepchartsMaeToLogicalPositions({
        scan: deepchartsMaeScan,
        logicalPositions: conduct.positions,
      })
      for (const mapped of deepchartsMaeMapping.positions) {
        const position = conduct.positions[mapped.positionIndex]
        if (!position || mapped.maeDollars == null) continue
        position.mae = -mapped.maeDollars
        position.maeAvailable = true
      }

      try {
        const { volumetricaGroupMaeByTradeId } = await import('@/lib/mae-reconstruction-adapter')

        const rawGate = applyVolumetricaMddHonestyGate(rawTrades as any)
        const groupMae = volumetricaGroupMaeByTradeId(rawGate.rows as any)
        if (groupMae.size > 0) {
          for (const p of conduct.positions as any[]) {
            if (p.maeAvailable) continue
            let best: number | null = null
            for (const sid of (p.sourceTradeIds ?? [])) {
              const v = groupMae.get(String(sid ?? '').trim())
              if (v != null) best = best == null ? v : Math.max(best, v)
            }
            if (best != null) { p.mae = -best; p.maeAvailable = true; deepchartsGroupMaeApplied++ }
          }
        }
      } catch (err: any) {
        console.error(`[PayoutEval ${payout.id}] group-MAE attribution failed (coverage unchanged):`, err?.message)
      }
      if (deepchartsGroupMaeApplied > 0) {
        console.log(`[PayoutEval ${payout.id}] group-MAE attribution resolved ${deepchartsGroupMaeApplied} position(s)`)
      }

      let mddFloorApplied = 0

      const cycleRowsDropped = (deepchartsInvalidTradeTimestampCount ?? 0) > 0
        || (deepchartsInexactTradeTimestampCount ?? 0) > 0
      for (const [closerTradeId, floorUsd] of Array.from(mddHonesty.floorByCloserTradeId.entries())) {
        if (cycleRowsDropped) break
        if (!(floorUsd >= thresholdDollars)) continue
        for (const p of conduct.positions as any[]) {
          if (p.maeAvailable) continue
          const ids = (p.sourceTradeIds ?? []).map((x: any) => String(x ?? '').trim())
          if (!ids.includes(closerTradeId)) continue
          p.mae = -floorUsd
          p.maeAvailable = true
          p.maeSource = 'reconstructed'
          mddFloorApplied++
          break
        }
      }
      deepchartsMddFloorApplied = mddFloorApplied
      if (mddFloorApplied > 0) {
        console.log(`[PayoutEval ${payout.id}] realized-loss floor admitted on ${mddFloorApplied} position(s) at/above the deny line`)
      }

      if (deepchartsMaeReconstructionMode !== 'off') {
        const residualTradeIds = new Set<string>()
        for (const p of conduct.positions as any[]) {
          if (p.maeAvailable) continue
          for (const sid of (p.sourceTradeIds ?? [])) {
            if (sid != null && String(sid).trim()) residualTradeIds.add(String(sid).trim())
          }
        }
        if (residualTradeIds.size > 0) {
          try {
            const { positionsFromVolumetricaFills, resolveExecutionLedgerSource } =
              await import('@/lib/mae-reconstruction-adapter')
            const { runMaeReconstruction, deterministicMaeBarsBudgetForRequest, maeReconstructionOperable } =
              await import('@/lib/mae-reconstruction-run')
            const operable = maeReconstructionOperable()
            if (!operable.operable) {
              deepchartsMaeInternalRecoveryFailure = true

              console.error(
                `[PayoutEval ${payout.id}] ⚠️ MAE reconstruction is '${deepchartsMaeReconstructionMode}' but INOPERABLE: ` +
                `${operable.reason}. Every position will stay unresolved and MAE will contribute nothing.`)
            }
            maeBarsBudget = maeBarsBudget ?? deterministicMaeBarsBudgetForRequest(requestStartedAtMs)

            let built: Awaited<ReturnType<typeof positionsFromVolumetricaFills>> = {
              positions: [], skipped: [], symbolByPositionId: {},
            }
            const sourceRows = (deepchartsCycleMaeRows?.length ? deepchartsCycleMaeRows : rawTrades) as any
            if (deepchartsExternalAccountId) {

              const ledger = resolveExecutionLedgerSource({
                frozenFills: (payout.tradeDataSnapshot as any)?.executions,
                frozenComplete: (payout.tradeDataSnapshot as any)?.executionsComplete === true,
                frozenReason: (payout.tradeDataSnapshot as any)?.executionsReason ?? null,
                volResetFired: deepchartsDurableResetConfirmed,
              })
              if (ledger.source === 'frozen') {
                const frozenFills = (payout.tradeDataSnapshot as any).executions
                built = positionsFromVolumetricaFills(sourceRows, frozenFills, residualTradeIds)
                console.log(`[PayoutEval ${payout.id}] DeepCharts: ${built.positions.length} position(s) reconstructable from ${frozenFills.length} FROZEN fills (request-time ledger)`)
              } else if (ledger.source === 'live') {
                try {
                  const fillRes = await volumetrica.getAccountExecutionsInWindow(
                    deepchartsExternalAccountId,
                    new Date(Date.parse(evalWindowStartIso)).toISOString(),
                    new Date(Date.parse(evalWindowEndIso)).toISOString(),
                    { deadlineAtMs: Date.now() + 20_000 },
                  )
                  if (fillRes.complete && fillRes.fills.length > 0) {
                    built = positionsFromVolumetricaFills(sourceRows, fillRes.fills, residualTradeIds)
                    console.log(`[PayoutEval ${payout.id}] DeepCharts: ${built.positions.length} position(s) reconstructable from ${fillRes.fills.length} live fills (reset not fired)`)
                  } else {
                    console.warn(`[PayoutEval ${payout.id}] DeepCharts fill list unusable (${fillRes.reason ?? 'incomplete'}) — groups stay unresolved`)
                    built = { positions: [], skipped: Array.from(residualTradeIds).map(id => ({ providerTradeId: id, reason: `fill_list_unavailable:${fillRes.reason ?? 'incomplete'}` })), symbolByPositionId: {} }
                  }
                } catch (fillErr: any) {
                  console.error(`[PayoutEval ${payout.id}] DeepCharts fill list failed:`, fillErr?.message)
                  built = { positions: [], skipped: Array.from(residualTradeIds).map(id => ({ providerTradeId: id, reason: 'fill_list_error' })), symbolByPositionId: {} }
                }
              } else {

                const { positionsFromVolumetricaSingleLotTrades } =
                  await import('@/lib/mae-reconstruction-adapter')
                const singles = positionsFromVolumetricaSingleLotTrades(sourceRows, residualTradeIds)
                if (singles.positions.length > 0) {
                  console.warn(`[PayoutEval ${payout.id}] DeepCharts executions unavailable (${ledger.reason}) — ${singles.positions.length} single-lot position(s) reconstructable from frozen trade rows`)
                  built = {
                    positions: singles.positions,
                    skipped: singles.skipped.map(sk => sk.reason === 'not_single_lot'
                      ? { ...sk, reason: `${ledger.reason ?? 'no_execution_ledger'}_and_not_single_lot` }
                      : sk),
                    symbolByPositionId: singles.symbolByPositionId,
                  }
                } else {
                  console.warn(`[PayoutEval ${payout.id}] DeepCharts executions unavailable (${ledger.reason}) — reconstruction has no fills for the paid cycle`)
                  built = { positions: [], skipped: Array.from(residualTradeIds).map(id => ({ providerTradeId: id, reason: ledger.reason ?? 'no_execution_ledger' })), symbolByPositionId: {} }
                }
              }
            } else {
              built = { positions: [], skipped: Array.from(residualTradeIds).map(id => ({ providerTradeId: id, reason: 'no_external_account_id' })), symbolByPositionId: {} }
            }
            deepchartsMaeReconstructionSkips = built.skipped
            if (built.positions.length > 0) {
              deepchartsMaeReconstruction = await runMaeReconstruction({
                budget: maeBarsBudget,
                positions: built.positions,
                denyLineUsd: drawdownLimit * (maeDenyPct / 100),
              })
              if (deepchartsMaeReconstructionMode === 'enforcing') {
                const byTradeId = new Map(
                  deepchartsMaeReconstruction.positions.map(r => [r.positionId, r] as const))

                const { volumetricaCloserByMemberTradeId } = await import('@/lib/volumetrica-mdd-honesty')
                const closerByMember = volumetricaCloserByMemberTradeId(rawTrades as any)
                for (const p of conduct.positions as any[]) {
                  if (p.maeAvailable) continue

                  let legs = (p.sourceTradeIds ?? [])
                    .map((sid: any) => byTradeId.get(String(sid ?? '').trim()))
                    .filter(Boolean) as PositionMaeReconstruction[]
                  if (legs.length === 0) {

                    const closerIds = new Set(
                      (p.sourceTradeIds ?? [])
                        .map((sid: any) => closerByMember.get(String(sid ?? '').trim()))
                        .filter(Boolean) as string[],
                    )
                    if (closerIds.size === 1) {
                      const groupResult = byTradeId.get(Array.from(closerIds)[0])
                      if (groupResult) legs = [groupResult]
                    }
                  }
                  if (legs.length === 0) continue
                  const breach = legs.find(r => r.status === 'breach_proven' && r.maeLowerBoundUsd != null)
                  if (breach) {
                    p.mae = -Math.abs(breach.maeLowerBoundUsd as number); p.maeAvailable = true

                    p.maeSource = 'reconstructed'

                    deepchartsReconstructionApplied++
                    continue
                  }
                  const anyUnresolved = legs.some(r => r.status !== 'clean_proven' || r.maeUpperBoundUsd == null)
                  if (!anyUnresolved) {
                    p.mae = -Math.max(...legs.map(r => Math.abs(r.maeUpperBoundUsd as number)))
                    p.maeAvailable = true
                    p.maeSource = 'reconstructed'
                    deepchartsReconstructionApplied++
                  }
                }
              }
            }
          } catch (err: any) {
            deepchartsMaeInternalRecoveryFailure = true
            console.error(`[PayoutEval ${payout.id}] DeepCharts MAE reconstruction failed (coverage unchanged):`, err?.message)
          }
          if (deepchartsReconstructionApplied > 0) {
            console.log(`[PayoutEval ${payout.id}] bars reconstruction resolved ${deepchartsReconstructionApplied} position(s)`)
          }
        }
      }

      try {

        const stillMissing = deepchartsMaeReconstructionMode === 'off'
          ? []
          : (conduct.positions as any[]).filter(p => !p.maeAvailable)
        if (stillMissing.length > 0) {
          const frozenExecutionLedgerComplete =
            (payout.tradeDataSnapshot as any)?.executionsComplete === true
            && Array.isArray((payout.tradeDataSnapshot as any)?.executions)
            && (payout.tradeDataSnapshot as any).executions.length > 0
          const structurallyMissingExecutionIds = new Set(
            deepchartsMaeReconstructionSkips
              .filter(skip =>
                skip.reason === 'no_frozen_ledger_post_reset'
                || skip.reason ===
                  'no_frozen_ledger_post_reset_and_not_single_lot',
              )
              .map(skip => String(skip.providerTradeId ?? '').trim())
              .filter(Boolean),
          )
          const markUnbuildable = (position: any) => {
            const sourceIds = Array.from(new Set<string>(
              (position.sourceTradeIds ?? [])
                .map((id: unknown) => String(id ?? '').trim())
                .filter(Boolean),
            ))
            const lostOnlyToResetExecutionLedger =
              deepchartsDurableResetConfirmed
              && !frozenExecutionLedgerComplete
              && sourceIds.length > 0
              && sourceIds.every(id =>
                structurallyMissingExecutionIds.has(id),
              )
            if (lostOnlyToResetExecutionLedger) {
              deepchartsMaeStructurallyExhaustedPositions.add(position)
            } else {
              deepchartsMaeRetryablePositions.add(position)
            }
          }
          const { reconstructVolumetricaGroupDeficitMae } = await import('@/lib/volumetrica-group-deficit-mae')
          const { volumetricaCloserByMemberTradeId } = await import('@/lib/volumetrica-mdd-honesty')
          const { contractSpecFor } = await import('@/lib/futures-contract-specs')
          const { toDatabentoRawSymbol, getBars } = await import('@/lib/mae-bars-adapter')
          const { MAE_VERDICT_SAFETY_FACTOR } = await import('@/lib/mae-reconstruction')
          const { deterministicMaeBarsBudgetForRequest } = await import('@/lib/mae-reconstruction-run')
          maeBarsBudget = maeBarsBudget ?? deterministicMaeBarsBudgetForRequest(requestStartedAtMs)
          const closerByMember = volumetricaCloserByMemberTradeId(rawTrades as any)
          const intrinsicOrderSkipReasonsByCloser =
            new Map<string, Set<string>>()
          for (const skip of deepchartsMaeReconstructionSkips) {
            const closerId = String(skip.providerTradeId ?? '').trim()
            if (!closerId || !isDeepchartsIntrinsicOrderGapReason(skip.reason)) {
              continue
            }
            const reasons =
              intrinsicOrderSkipReasonsByCloser.get(closerId)
              ?? new Set<string>()
            reasons.add(skip.reason)
            intrinsicOrderSkipReasonsByCloser.set(closerId, reasons)
          }
          const rowsByCloser = new Map<string, any[]>()
          for (const r of rawTrades as any[]) {
            const cid = closerByMember.get(String(r?.tradeId ?? '').trim())
            if (!cid) continue
            const list = rowsByCloser.get(cid) ?? []
            list.push(r)
            rowsByCloser.set(cid, list)
          }
          let groupDeficitApplied = 0
          let groupDeficitShadowResolved = 0
          const groupDeficitMayApply = deepchartsMaeReconstructionMode === 'enforcing'
          for (const p of stillMissing) {

            const closerIds = new Set(
              (p.sourceTradeIds ?? [])
                .map((sid: any) => closerByMember.get(String(sid ?? '').trim()))
                .filter(Boolean) as string[],
            )
            if (closerIds.size !== 1) {
              markUnbuildable(p)
              continue
            }
            const closerId = Array.from(closerIds)[0]
            const cluster = rowsByCloser.get(closerId)
            if (!cluster || cluster.length === 0) {
              markUnbuildable(p)
              continue
            }
            const symbols = Array.from(new Set(
              cluster.map(r => String(r.symbolName ?? '').trim().toUpperCase()).filter(Boolean)))
            if (symbols.length !== 1) {
              deepchartsMaeRetryablePositions.add(p)
              continue
            }

            const spec = contractSpecFor(symbols[0].split(/\s+/)[0])
            const rawSymbol = toDatabentoRawSymbol(symbols[0])
            if (!spec || !rawSymbol) {
              deepchartsMaeRetryablePositions.add(p)
              continue
            }
            const startMs = Math.min(...cluster.map(r => Number(r.entryDate)))
            const endMs = Math.max(...cluster.map(r => Number(r.exitDate)))
            if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
              deepchartsMaeRetryablePositions.add(p)
              continue
            }
            const res = await getBars({
              rawSymbol,
              schema: 'ohlcv-1m',
              startIso: new Date(startMs - 60_000).toISOString(),
              endIso: new Date(endMs + 60_000).toISOString(),
            }, maeBarsBudget)
            const barArr =
              res.source === 'unavailable' || res.bars.length === 0
                ? null
                : res.bars
            if (!barArr) {
              deepchartsMaeGroupBarsFailureCount++
              deepchartsMaeRetryablePositions.add(p)
              continue
            }
            const out = reconstructVolumetricaGroupDeficitMae({
              rows: cluster as any,
              bars: () => barArr,
              pointValue: spec.pointValueUsd,
              tickSize: spec.tickSize,
              barResolutionSeconds: res.resolutionSeconds,
            })
            if (out.maeLowerBoundUsd != null
              && out.maeLowerBoundUsd >= thresholdDollars * MAE_VERDICT_SAFETY_FACTOR) {
              if (groupDeficitMayApply) {
                p.mae = -Math.abs(out.maeLowerBoundUsd)
                p.maeAvailable = true
                p.maeSource = 'reconstructed'
                groupDeficitApplied++
              } else {

                groupDeficitShadowResolved++
              }
            } else if (out.status === 'clean_proven' && out.maeUpperBoundUsd != null
              && out.maeUpperBoundUsd * MAE_VERDICT_SAFETY_FACTOR < thresholdDollars) {
              if (groupDeficitMayApply) {
                p.mae = -Math.abs(out.maeUpperBoundUsd)
                p.maeAvailable = true
                p.maeSource = 'reconstructed'
                groupDeficitApplied++
              } else {
                groupDeficitShadowResolved++
              }
            } else {
              const primaryReasons =
                intrinsicOrderSkipReasonsByCloser.get(closerId)
              const primaryReason =
                primaryReasons?.size === 1
                  ? Array.from(primaryReasons)[0]
                  : null
              const sourceTradeIds = Array.from(new Set<string>(
                (p.sourceTradeIds ?? [])
                  .map((id: unknown) => String(id ?? '').trim())
                  .filter(Boolean),
              )).sort()
              const logicalPositionId = String(p.positionId ?? '').trim()

              if (
                deepchartsDurableResetConfirmed
                && frozenExecutionLedgerComplete
                && logicalPositionId
                && sourceTradeIds.length > 0
                && isDeepchartsIntrinsicOrderGapReason(primaryReason)
                && isDeepchartsIntrinsicOrderGapReason(out.reason)
              ) {
                deepchartsMaeStructurallyExhaustedPositions.add(p)
                deepchartsMaeIntrinsicOrderGapByPosition.set(p, {
                  logical_position_id: logicalPositionId,
                  source_trade_ids: sourceTradeIds,
                  primary_adapter_reason: primaryReason,
                  group_deficit_adapter_reason: out.reason,
                  position_upper_bound_unavailable: true,
                })
              } else {

                deepchartsMaeRetryablePositions.add(p)
              }
            }
          }
          if (groupDeficitApplied > 0) {
            console.log(`[PayoutEval ${payout.id}] group-deficit reconstruction resolved ${groupDeficitApplied} position(s)`)
          }
          if (groupDeficitShadowResolved > 0) {
            console.log(`[PayoutEval ${payout.id}] group-deficit reconstruction resolved ${groupDeficitShadowResolved} position(s) in '${deepchartsMaeReconstructionMode}' mode — NOT applied to conduct`)
          }
        }
      } catch (err: any) {
        deepchartsMaeInternalRecoveryFailure = true
        console.error(`[PayoutEval ${payout.id}] group-deficit reconstruction failed (coverage unchanged):`, err?.message)
      }

      const refreshedRisk: any = analyzeExcessiveSingleTradeRisk(
        conduct.positions,
        drawdownLimit,
        maeDenyPct,
      )
      refreshedRisk.provider_history_evidence = {
        source: 'provider_max_drawdown',
        exact: true,
        threshold_dollars: thresholdDollars,
        max_mae_dollars: deepchartsMaeScan.maxExactMaeDollars,
        breaching_trade_ids: deepchartsMaeScan.breachingTradeIds,
        coverage: deepchartsMaeScan.coverage,
        mapping_complete: deepchartsMaeMapping.complete,
        mapping_positions_missing_mae: deepchartsMaeMapping.positionsMissingMae,
        mapping_unmatched_records: deepchartsMaeMapping.unmatchedRecordCount,
        mapping_issues: deepchartsMaeMapping.issues.slice(0, 100),
      }
      conduct.flags.excessive_single_trade_risk = refreshedRisk
      conduct.flags.scheduled_event_pre_positioning = analyzeScheduledEventTrades(conduct.positions)
      computeConductRollup(conduct.flags)
    }

    if (isWealthcharts && wealthchartsMaeScan) {
      const thresholdDollars = drawdownLimit * (maeDenyPct / 100)
      const rawScan = wealthchartsMaeScan
      const cycleStartMs = Date.parse(evalWindowStartIso)
      const cycleEndMs = Date.parse(evalWindowEndIso)
      const cycleBreaches = rawScan.positions.filter(position => {
        if (!position.thresholdBreached) return false
        const openedMs = Date.parse(position.openedAt)
        const closedMs = position.closedAt ? Date.parse(position.closedAt) : cycleEndMs
        return Number.isFinite(openedMs)
          && Number.isFinite(closedMs)
          && closedMs >= cycleStartMs
          && openedMs < cycleEndMs
      })
      wealthchartsMaeScan = {
        ...rawScan,
        conclusiveThresholdBreach:
          wealthchartsFillLedgerVerified
          && rawScan.conclusiveThresholdBreach
          && cycleBreaches.length > 0,
        breachingPositionIds: wealthchartsFillLedgerVerified
          ? cycleBreaches.map(position => position.positionId)
          : [],
        conclusion: wealthchartsFillLedgerVerified
          && rawScan.conclusiveThresholdBreach
          && cycleBreaches.length > 0
          ? 'threshold_breached'
          : wealthchartsFillLedgerVerified && rawScan.canConcludeClean
            ? 'clean'
            : 'unknown',
      }

      if (wealthchartsMaeScan.conclusiveThresholdBreach) {
        const risk: any = conduct.flags.excessive_single_trade_risk
        const derived = cycleBreaches.map(position => ({
          positionId: position.positionId,

          providerTradeId: position.providerTradeId,
          symbol: position.contract,
          maePctDd: Math.round(((position.lowerBoundDollars ?? 0) / drawdownLimit) * 1000) / 10,

          mae: -(position.lowerBoundDollars ?? 0),
        }))
        const existingIds = new Set((risk.over50 ?? []).map((entry: any) => entry.positionId))
        risk.over50 = [
          ...(risk.over50 ?? []),
          ...derived.filter(entry => !existingIds.has(entry.positionId)),
        ]
        risk.maxMaePctDd = Math.max(
          Number(risk.maxMaePctDd ?? 0),
          ...derived.map(entry => entry.maePctDd),
        )
        risk.severity = risk.over50.length >= 3 ? 'terminate' : 'deny'
        risk.observed_execution_evidence = {
          source: 'observed_execution_loss_lower_bound',
          exact: false,
          can_prove_clean: false,
          threshold_dollars: thresholdDollars,
          max_lower_bound_dollars: wealthchartsMaeScan.maxLowerBoundDollars,
          breaching_positions: derived,
        }

        computeConductRollup(conduct.flags)
      }
    }

    let maeReconstruction: MaeReconstructionRunResult | null = null
    let maeReconstructionSkips: Array<{ providerTradeId: string; reason: string }> = []
    let maeReconstructionMode: 'off' | 'shadow' | 'enforcing' = 'off'

    let maeReconstructionPositions: import('@/lib/mae-reconstruction').ReconstructablePosition[] = []

    const maeReconstructionDenyLine = drawdownLimit * (maeDenyPct / 100)
    if (isFillProvider) {
      try {
        const { loadBotConfig } = await import('@/lib/claude-config')
        const cfgMode = (loadBotConfig().botPolicy as any).mae_reconstruction_mode
        maeReconstructionMode = cfgMode === 'enforcing' ? 'enforcing' : cfgMode === 'shadow' ? 'shadow' : 'off'
      } catch { maeReconstructionMode = 'off' }

      const hasMaeSourceRows = isWealthcharts
        ? wealthchartsMaeFills.length > 0
        : tradeseaMaeTrades.length > 0
      if (maeReconstructionMode !== 'off' && hasMaeSourceRows) {
        try {
          const {
            positionsFromTradesea,
            positionsFromWealthcharts,
          } = await import('@/lib/mae-reconstruction-adapter')
          const { runMaeReconstruction, deterministicMaeBarsBudgetForRequest } = await import('@/lib/mae-reconstruction-run')
          maeBarsBudget = maeBarsBudget ?? deterministicMaeBarsBudgetForRequest(requestStartedAtMs)
          const built = isWealthcharts
            ? positionsFromWealthcharts(wealthchartsMaeFills as any)
            : positionsFromTradesea(tradeseaMaeTrades)
          maeReconstructionSkips = built.skipped
          maeReconstructionPositions = built.positions
          if (built.positions.length > 0) {
            maeReconstruction = await runMaeReconstruction({
              budget: maeBarsBudget,
              positions: built.positions,
              denyLineUsd: maeReconstructionDenyLine,
            })
          }
        } catch (err: any) {
          console.error(`[PayoutEval ${payout.id}] MAE reconstruction failed (leaving coverage as-is):`, err?.message)
        }
      }

      if (maeReconstruction && maeReconstructionMode === 'enforcing') {

        const { applyMaeReconstructionToConduct } = await import('@/lib/mae-apply-to-conduct')
        applyMaeReconstructionToConduct({
          conduct: conduct as any,
          results: maeReconstruction.positions as any,
          mode: 'enforcing',
          rebuildRisk: positions => analyzeExcessiveSingleTradeRisk(positions as any, drawdownLimit, maeDenyPct),
          rebuildScheduledEvent: positions => analyzeScheduledEventTrades(positions as any),
          recomputeRollup: flags => computeConductRollup(flags as any),
        })
      }
    }

    if (isWealthcharts) {

    }

    const effectivePowerups = activePowerupsForPayout(immutablePowerups, payout.id)
    applyPowerupExemptions({ powerups: effectivePowerups }, conduct.flags)

    const active_powerups: string[] = Array.from(
      new Set(
        Object.keys(effectivePowerups)
          .map(type => getPowerup(type)?.ruleKey)
          .filter((k): k is string => !!k),
      ),
    )

    if (account?.id && !(isCronCall && persistRequested)) {
      await consumeConductWaiversForPayout(
        account.id,
        payout.id,
        new Date().toISOString(),
        Object.keys(immutablePowerups),
      ).catch(err => console.error('[PayoutEval] single-use waiver consume (non-fatal):', err?.message))
    }

    const eligibilityPassed = Object.values(checks).every(c => (c as any).passed)

    let traderUserLookupFailed = false
    const traderUser = await getUserById(payout.userId).catch((err) => {
      traderUserLookupFailed = true
      console.error('[PayoutEval] trader user lookup failed:', err?.message)
      return null
    })
    const identityLookupComplete = !traderUserLookupFailed && !!traderUser
    const traderIdenfyVerified = identityLookupComplete
      && isIdenfyVerified(traderUser)

    const integrity = await runIntegrityChecks({
      userId: payout.userId,
      userName: traderUser?.name ?? null,
      userEmail: traderUser?.email ?? null,
      userEmailVerified: traderUser?.emailVerified === true,
      userRecordVerified: !traderUserLookupFailed && !!traderUser,
      paymentMethod: payout.paymentMethod ?? null,
      paymentDetailsJson: payout.paymentDetails ?? null,
    }).catch(err => {
      console.error('[PayoutEval] integrity checks failed:', err?.message)

      return {
        signals: [] as any[],
        integrityHold: true,
        reviewReason: 'data_unverifiable' as const,
        dataUnverifiable: true,
      }
    })

    let sharedPayoutDestination = false
    let copyTradeSimilarity = false
    let fraudChecksUnverifiable = (integrity as any).dataUnverifiable === true

    const unverifiableFraudChecks: string[] = []
    if (fraudChecksUnverifiable) unverifiableFraudChecks.push('integrity_lookups')
    let integrityDataUnverifiable = immutableProviderConflict
      || immutableAccountIdentityConflict
      || agreementLookupFailed
      || !cycleStartIso
      || siblingFetch == null
      || siblingFetch.complete !== true
    try {
      const { computeIdentityOverlapForPayout } = await import('@/lib/payout-identity-overlap')
      const overlap = await computeIdentityOverlapForPayout(payout.id)
      if (overlap && overlap.sharedBank.length > 0) {
        informational.ring_screens.shared_bank = {
          count: overlap.sharedBank.length,
          peers: overlap.sharedBank.map((x: any) => x.email),
        }
        sharedPayoutDestination = true
      }
    } catch (err: any) {
      console.warn(`[PayoutEval ${payout.id}] identity-overlap check failed:`, err?.message)
      integrityDataUnverifiable = true
      fraudChecksUnverifiable = true
      unverifiableFraudChecks.push('identity_overlap')
    }
    try {
      const { screenCopyTradePeers } = await import('@/lib/copy-trade-similarity')
      const copyScreen = await screenCopyTradePeers(payout.id, trades)
      if (copyScreen.matches.length > 0) {
        informational.ring_screens.copy_trade = {
          count: copyScreen.matches.length,
          peers: copyScreen.matches.slice(0, 5).map((p: any) =>
            `${p.peerEmail} (${p.matchedTrades} matched trades, ${Math.round(p.similarity * 100)}% lock-step, their payout ${p.peerStatus})`),
        }
        copyTradeSimilarity = true
      }

      if (!copyScreen.coverage.complete || copyScreen.coverage.bestEffort > 0) {
        informational.ring_screens.copy_trade_coverage = {
          candidates: copyScreen.coverage.candidates,
          resolved: copyScreen.coverage.resolved,
          best_effort: copyScreen.coverage.bestEffort,
          truncated: copyScreen.coverage.truncated,
          unresolved_count: copyScreen.coverage.unresolved.length,
          unresolved: copyScreen.coverage.unresolved.slice(0, 5),
        }
        if (!copyScreen.coverage.complete) {
          console.warn(`[PayoutEval ${payout.id}] copy-trade screen coverage partial:`,
            `${copyScreen.coverage.unresolved.length} unresolved of ${copyScreen.coverage.candidates} candidates${copyScreen.coverage.truncated ? ' (truncated)' : ''}`)
        }
      }

      if ((copyScreen.coverage.viable > 0 && copyScreen.coverage.resolved === 0)
          || copyScreen.coverage.truncated) {
        console.warn(
          `[PayoutEval ${payout.id}] copy-trade heuristic coverage collapsed; recorded as audit context only`,
        )
      }
    } catch (err: any) {

      console.warn(`[PayoutEval ${payout.id}] copy-trade similarity check failed:`, err?.message)
    }

    let fraudFlagSignals: string[] = []
    let accountFraudLookupComplete = true
    try {
      const fraud = await userHasChargebackOrFraudFlag(payout.userId)
      informational.fraud_flag = { flagged: fraud.flagged, signals: fraud.signals }
      if (fraud.flagged) {
        console.warn(`[PayoutEval ${payout.id}] fraud flag on user ${payout.userId}: ${fraud.signals.join(',')}`)
        fraudFlagSignals = fraud.signals
      }
    } catch (err: any) {
      console.warn(`[PayoutEval ${payout.id}] fraud-flag lookup failed:`, err?.message)
      informational.fraud_flag = { flagged: false, signals: [], errored: true }
      accountFraudLookupComplete = false
      integrityDataUnverifiable = true
      fraudChecksUnverifiable = true
      unverifiableFraudChecks.push('account_fraud_flags')
    }

    const fraudDisposition = classifyPayoutFraud({
      integritySignals: integrity.signals,
      accountSignals: fraudFlagSignals,
      sharedPayoutDestination,
      copyTradeSimilarity,
      dataUnverifiable: fraudChecksUnverifiable,
      unverifiableChecks: unverifiableFraudChecks,
    })

    const wiseEmailOwnershipHold = integrity.signals.some(
      signal => (
        signal.type === 'wise_email_mismatch'
        || signal.type === 'wise_owner_email_unverified'
      ) && signal.hold === true,
    )
    const integrityReportedReason = (integrity as any).reviewReason as
      | 'fraud' | 'integrity' | 'data_unverifiable' | undefined
    const integrityReviewHint: 'integrity' | 'data_unverifiable' | undefined =
      fraudDisposition.disposition === 'data_unverifiable'
        || integrityReportedReason === 'data_unverifiable'
        || integrityDataUnverifiable
        ? 'data_unverifiable'
        : wiseEmailOwnershipHold
          ? 'integrity'
        : undefined
    const integrityDecisionBlocking =
      fraudDisposition.disposition === 'deny'
      || fraudDisposition.disposition === 'data_unverifiable'
      || integrityDataUnverifiable
      || wiseEmailOwnershipHold
    const sharedConductVerdict = verdictFromConduct(
      eligibilityPassed,
      conduct.flags,
      integrityDecisionBlocking,
      integrityReviewHint,
    )

    const observedMaeBreachEffective = wealthchartsMaeScan?.conclusiveThresholdBreach === true
      && (conduct.flags.excessive_single_trade_risk.severity === 'deny'
        || conduct.flags.excessive_single_trade_risk.severity === 'terminate')

    const deepchartsCompletelyMappedTradeIds = (deepchartsMaeMapping?.positions ?? [])
      .filter(mapped => mapped.complete)
      .flatMap(mapped => mapped.exactFinalTradeIds)
    const deepchartsMaeBreachEffective = deepchartsMaeBreachApplies({
      exactCycleBoundaryValid: exactEvalCycleBoundaryValid,
      conclusiveThresholdBreach: deepchartsMaeScan?.conclusiveThresholdBreach === true,
      breachingTradeIds: deepchartsMaeScan?.breachingTradeIds ?? [],
      completelyMappedTradeIds: deepchartsCompletelyMappedTradeIds,
      conductSeverity: conduct.flags.excessive_single_trade_risk.severity,
    })
    const conductVerdict = fraudDisposition.disposition === 'deny'
      ? {
          verdict: 'DENY' as const,
          reasonCode: 'fraud_confirmed',
          reason: fraudDisposition.adminSummary ?? 'Confirmed fraud/integrity evidence.',
          reviewReason: undefined,
          warnings: sharedConductVerdict.warnings,
        }
      : contractedHoldViolation
      ? {
          verdict: 'DENY' as const,
          reasonCode: 'contracted_hold_violation',
          reason: `Signed agreement prohibits overnight/weekend holds; observed ${overnightViolations.length} overnight and ${weekendViolations.length} weekend hold(s) in this payout cycle.`,
          reviewReason: undefined,
          warnings: sharedConductVerdict.warnings,
        }
      : observedMaeBreachEffective
        ? {
            verdict: 'DENY' as const,
            reasonCode: 'observed_mae_breach',
            reason: `WealthCharts trade-history scan proved at least one own-execution loss at or above the ${maeDenyPct}% single-trade MAE limit. This is a lower-bound breach; exact MAE remains unavailable.`,
            reviewReason: undefined,
            warnings: sharedConductVerdict.warnings,
          }
      : deepchartsMaeBreachEffective
        ? {
            verdict: 'DENY' as const,
            reasonCode: 'deepcharts_mae_breach',
            reason: `DeepCharts provider trade history reported at least one exact maxDrawdown at or above the ${maeDenyPct}% single-trade MAE limit.`,
            reviewReason: undefined,
            warnings: sharedConductVerdict.warnings,
          }
      : sharedConductVerdict

    const deepchartsMaeCov = deepchartsMaeCoverage({
      mappingMissing: Number(deepchartsMaeMapping?.positionsMissingMae ?? 0),
      mappingComplete: deepchartsMaeMapping?.complete === true,
      groupApplied: deepchartsGroupMaeApplied,
      reconstructionApplied: deepchartsReconstructionApplied,
      issuesAreMaeOnly: (deepchartsMaeMapping?.issues ?? [])
        .every(i => i.code === 'logical_position_has_no_exact_final_mae'),
      riskPositionsMissingMae: Number(conduct.flags.excessive_single_trade_risk.positionsMissingMae ?? 0),
      scheduledPositionsMissingMae: Number(conduct.flags.scheduled_event_pre_positioning.positionsMissingMae ?? 0),
      riskDataComplete: conduct.flags.excessive_single_trade_risk.dataComplete,
      scheduledDataComplete: conduct.flags.scheduled_event_pre_positioning.dataComplete,
    })
    const deepchartsMappingResidual = deepchartsMaeCov.residual
    const positionsMissingDeepchartsMae = deepchartsMaeCov.positionsMissingMae
    const deepchartsMaeDataComplete = deepchartsMaeCov.dataComplete

    const providerCoverage: ProviderEvaluationCoverage = isWealthcharts
      ? buildWealthchartsEvaluationCoverage({
          externalAccountIdPresent: !!providerExternalAccountId,
          cycleAnchorPresent: !!cycleStartIso,
          requestCursorPresent: !!wealthchartsEvidenceEndCursor,
          ingestPrefixVerified: wealthchartsIngestPrefixVerified,
          ledgerCompletenessProven: wcLedgerCompleteness?.proven === true,
          accountStreamGapCount: wealthchartsQuarantineGapCount,
          cycleStartBoundaryVerified: wealthchartsStartBoundaryVerified,
          fillFetchSucceeded: providerFillFetchSucceeded,
          fillsTruncated: providerFillsTruncated,
          rawFillCount: providerRawFillCount,
          normalizedTradeCount: providerNormalizedTradeCount,
          fillQualityComplete: providerFillQualityComplete,
          executionOrderUnambiguous: wealthchartsExecutionOrderUnambiguous,
          pairingComplete: providerPairingComplete,
          snapshotFetchSucceeded: providerSnapshotFetchSucceeded,
          snapshotsTruncated: providerSnapshotsTruncated,
          riskResetPolicySatisfied: wealthchartsRiskResetPolicySatisfied,
          riskResetVerified: wealthchartsRiskResetVerified,
          openPositionVerified: providerOpenEvidence?.verifiable === true,
          detectedOpenPositionCount: openCount,
          profitShareVerifiable,
          maeDataComplete: conduct.flags.excessive_single_trade_risk.dataComplete !== false,
          positionsMissingMae: Number(conduct.flags.excessive_single_trade_risk.positionsMissingMae ?? 0),
          crossAccountHedgingComplete: siblingFetch?.complete === true,
        })
      : accountProvider === 'volumetrica'
        ? buildDeepchartsEvaluationCoverage({
            externalAccountIdPresent: !!deepchartsExternalAccountId,
            cycleAnchorPresent: !!cycleStartIso,
            dayCountDataComplete: deepchartsDayCountDataComplete,
            openPositionDataComplete: deepchartsOpenPositionDataComplete,
            profitShareVerifiable,
            tradeHistoryStartBoundaryVerified: deepchartsTradeHistoryStartBoundaryVerified,
            tradeHistoryFetchSucceeded: deepchartsTradeHistoryFetchSucceeded,
            tradeHistoryTruncated: deepchartsTradeHistoryTruncated,
            tradeRecordCount: deepchartsCycleTradeRecordCount,
            invalidTradeTimestampCount: deepchartsInvalidTradeTimestampCount,
            inexactTradeTimestampCount: deepchartsInexactTradeTimestampCount,
            invalidTradeRecordCount: deepchartsConductQuality.invalidRowCount,
            invalidTradeSymbolCount: deepchartsConductQuality.invalidSymbolCount,
            invalidTradeSideCount: deepchartsConductQuality.invalidSideCount,
            invalidTradeQuantityCount: deepchartsConductQuality.invalidQuantityCount,
            invalidTradePriceCount: deepchartsConductQuality.invalidPriceCount,
            invalidTradePnlCount: deepchartsConductQuality.invalidPnlCount,
            maeDataComplete: deepchartsMaeDataComplete,
            positionsMissingMae: positionsMissingDeepchartsMae,
            crossAccountHedgingComplete: siblingFetch?.complete === true,
          })
        : buildTradeseaEvaluationCoverage({
            externalAccountIdPresent: !!providerExternalAccountId,
            cycleAnchorPresent: !!cycleStartIso,
            ingestBoundaryVerified: tradeseaIngestBoundaryVerified,
            fillFetchSucceeded: providerFillFetchSucceeded,
            fillsTruncated: providerFillsTruncated,
            rawFillCount: providerCycleFillCount,
            normalizedTradeCount: providerNormalizedTradeCount,
            fillQualityComplete: providerFillQualityComplete,
            pairingComplete: providerPairingComplete,
            dayCountDataComplete: providerDayEvidenceComplete,
            profitShareVerifiable,
            maeDataComplete:
              conduct.flags.excessive_single_trade_risk.dataComplete !== false,
            positionsMissingMae: Number(
              conduct.flags.excessive_single_trade_risk.positionsMissingMae ?? 0,
            ),
            openPositionVerified: providerOpenEvidence?.verifiable === true,
            detectedOpenPositionCount: openCount,
            crossAccountHedgingComplete: siblingFetch?.complete === true,
          })

    let historicalCoverageAdjudications: PayoutCoverageAdjudicationRow[] = []

    const evalAttempts = Math.max(1, Number(payout.aiEvalAttempts ?? 0) + 1)
    const evidenceRetryAt = new Date(
      Date.now() + [5, 15, 30, 60, 180][Math.min(4, evalAttempts - 1)] * 60_000,
    ).toISOString()
    const effectiveProviderCoverage: ProviderEvaluationCoverage =
      payoutCapCheck.verifiable === true
      && payoutCapCheck.basis_exact === true
        ? providerCoverage
        : {
            ...providerCoverage,
            complete: false,

            conductComplete: providerCoverage.conductComplete,
            missing: Array.from(new Set([
              ...providerCoverage.missing,
              PAYOUT_CAP_BASIS_COVERAGE_TOKEN,
            ])),
          }
    try {
      historicalCoverageAdjudications =
        await getAcceptedPayoutCoverageAdjudications(params.payoutId)
    } catch (err: any) {
      console.warn('[PayoutEval] historical coverage audit lookup failed:', err?.message)
    }
    const coverageAdjudicationsPayload = historicalCoverageAdjudications.map(a => ({
      token: a.token,
      reason: a.reason,
      adjudicated_by_email: a.adjudicatedByEmail,
      adjudicated_at: a.createdAt,
      audit_only: true,
      affects_verdict: false,
    }))
    const wcBarsFailureReasons = maeReconstruction?.barsFailureReasons ?? {}
    const wcFinePassAttempted = new Set(
      maeReconstruction?.finePassAttemptedPositionIds ?? [],
    )
    const structuralSkipReasons = new Set([
      'same_instant_entry_and_exit_order_unprovable',
      'same_instant_multi_leg_order_unprovable',
    ])
    const unresolvedMaePositions =
      maeReconstruction?.positions.filter(position =>
        position.status === 'unresolved',
      ) ?? []
    const structuralSkipsOnly =
      maeReconstructionSkips.length > 0
      && maeReconstructionSkips.every(skip =>
        structuralSkipReasons.has(skip.reason),
      )
    const structuralFineAmbiguityOnly =
      unresolvedMaePositions.length > 0
      && unresolvedMaePositions.every(position =>
        position.reason === 'indeterminate_between_bounds'
        && wcFinePassAttempted.has(position.positionId),
      )
    const noBarsOperationalFailure =
      maeReconstruction?.budgetExhausted !== true
      && Object.values(wcBarsFailureReasons).every(count => Number(count) === 0)
    const wcDistinctProviderTradeIds = new Set(
      (wealthchartsMaeFills as any[])
        .map(fill => String(fill.providerTradeId ?? '').trim())
        .filter(Boolean),
    )
    const wcReconstructionUniverseAccounted =
      wcDistinctProviderTradeIds.size > 0
      && maeReconstructionPositions.length + maeReconstructionSkips.length
        === wcDistinctProviderTradeIds.size
    const barsRecoveryDisposition:
      | 'RESOLVED'
      | 'RETRYABLE'
      | 'STRUCTURALLY_UNAVAILABLE' =
      isWealthcharts
      && maeReconstructionMode === 'enforcing'
      && wcReconstructionUniverseAccounted
      && noBarsOperationalFailure
      && (structuralSkipsOnly || structuralFineAmbiguityOnly)
      && maeReconstructionSkips.every(skip =>
        structuralSkipReasons.has(skip.reason),
      )
      && unresolvedMaePositions.every(position =>
        position.reason === 'indeterminate_between_bounds'
        && wcFinePassAttempted.has(position.positionId),
      )
        ? 'STRUCTURALLY_UNAVAILABLE'
        : (
          maeReconstruction?.complete === true
          && maeReconstructionSkips.length === 0
            ? 'RESOLVED'
            : 'RETRYABLE'
        )
    const barsRecoveryReceipt = {
      provider: accountProvider,
      disposition: barsRecoveryDisposition,
      mode: maeReconstructionMode,
      reconstruction_universe_accounted: wcReconstructionUniverseAccounted,
      budget_exhausted: maeReconstruction?.budgetExhausted === true,
      bars_failures: wcBarsFailureReasons,
      structural_skips: maeReconstructionSkips.map(skip => ({
        position_id: skip.providerTradeId,
        reason: skip.reason,
      })),
      unresolved_positions: unresolvedMaePositions.map(position => ({
        position_id: position.positionId,
        reason: position.reason,
      })),
      fine_pass_attempted_position_ids:
        Array.from(wcFinePassAttempted).sort(),
    }
    const deepchartsFinalMaeMissingPositions = (conduct.positions as object[])
      .filter(position => !(position as any).maeAvailable)
    const deepchartsMaeStructurallyExhaustedPositionCount =
      deepchartsFinalMaeMissingPositions.filter(position =>
        deepchartsMaeStructurallyExhaustedPositions.has(position)
        && !deepchartsMaeRetryablePositions.has(position),
      ).length
    const deepchartsMaePriorPassUnresolved =
      Number(deepchartsMaeReconstruction?.unresolvedCount ?? 0) > 0
    const deepchartsMaeRetryablePositionCount = deepchartsMaePriorPassUnresolved
      ? deepchartsFinalMaeMissingPositions.length
      : deepchartsFinalMaeMissingPositions.filter(position =>
          deepchartsMaeRetryablePositions.has(position)
          || !deepchartsMaeStructurallyExhaustedPositions.has(position),
        ).length
    const deepchartsMaePrimaryBarsFailureCount = Object.values(
      deepchartsMaeReconstruction?.barsFailureReasons ?? {},
    ).reduce((total, count) => total + Math.max(0, Number(count) || 0), 0)

    const ruleOutcomes: PayoutRuleOutcome[] = []

    const pushCheckRule = (
      id: PayoutRuleId,
      check: any,
      detail?: string | null,
      extraVerifiable = true,
    ) => {
      ruleOutcomes.push({
        id,
        passed: check?.passed !== false,
        verifiable: check?.verifiable !== false && extraVerifiable,
        kind: payoutRuleKind(id),
        detail: detail ?? null,
      })
    }
    pushCheckRule('min_trading_days', checks.min_trading_days,
      `${checks.min_trading_days.value} of ${checks.min_trading_days.required} required`)
    pushCheckRule('min_winning_days', checks.min_winning_days,
      `${checks.min_winning_days.value} of ${checks.min_winning_days.required} required`)

    const liveCapGrossUsd = accountMaxPayoutGross(
      accountSize as number,
      immutableSplitBasisAt,
      generation,
    )
    const frozenCapGrossUsd = (checks.payout_cap as any)?.effective_cap_usd
    const effectiveCapGrossUsd = frozenCapGrossUsd != null
      ? Number(frozenCapGrossUsd)
      : liveCapGrossUsd
    const capExceeded = Number.isFinite(effectiveCapGrossUsd)
      && Number(payout.amount) > Number(effectiveCapGrossUsd)
    ruleOutcomes.push({
      id: 'payout_cap',

      passed: (checks.payout_cap as any)?.basis_exact !== false
        ? (checks.payout_cap as any)?.passed !== false && !capExceeded
        : !capExceeded,
      verifiable: Number.isFinite(effectiveCapGrossUsd),
      kind: 'positive',
      detail: Number.isFinite(effectiveCapGrossUsd)
        ? `$${Number(payout.amount).toLocaleString('en-US')} requested, `
          + `$${Number(effectiveCapGrossUsd).toLocaleString('en-US')} cap for this account size`
        : null,
    })
    pushCheckRule('profit_share_limit', checks.profit_share_limit,
      (checks.profit_share_limit as any)?.allowed_gross_usd != null
        ? `$${Number(payout.amount).toLocaleString('en-US')} requested, $${Number((checks.profit_share_limit as any).allowed_gross_usd).toLocaleString('en-US')} allowed`
        : null)
    pushCheckRule('open_positions', checks.open_positions,
      `${(checks.open_positions as any).count} open at request`)

    pushCheckRule('contracted_holds', checks.contracted_holds,
      `${(checks.contracted_holds as any).overnight_count} overnight, ${(checks.contracted_holds as any).weekend_count} weekend`,
      (checks.contracted_holds as any)?.applicability_verifiable !== false)

    const conductRuleEvidence = new Map<PayoutRuleId, string[]>()
    for (const [flagName, ruleId] of [
      ['excessive_single_trade_risk', 'mae_limit'],
      ['consistency', 'consistency'],
      ['profit_concentration', 'profit_concentration'],
      ['doubling_down', 'doubling_down'],
      ['over_trading', 'over_trading'],
      ['bot_like_execution', 'bot_like_execution'],
      ['scheduled_event_pre_positioning', 'scheduled_event_pre_positioning'],
      ['cross_account_hedging', 'cross_account_hedge'],
    ] as Array<[string, PayoutRuleId]>) {
      const flag: any = (conduct.flags as any)?.[flagName]
      const described = describeConductRuleForTrader(ruleId, flag, {
        maeDenyPct,
        drawdownLimit,
      })
      conductRuleEvidence.set(ruleId, described.evidence)

      ruleOutcomes.push({
        id: ruleId,
        ...conductRuleOutcome(ruleId, flag),
        kind: 'negative',
        detail: described.detail,
      })
    }

    const warnFlagNames: string[] = Array.isArray((conduct.flags as any)?.warn_flag_names)
      ? ((conduct.flags as any).warn_flag_names as string[])
      : []
    const combinationDescribed = describeConductCombination(
      warnFlagNames,
      name => CONDUCT_FLAG_TRADER_LABELS[name] ?? name.replace(/_/g, ' '),
    )
    conductRuleEvidence.set('conduct_combination', combinationDescribed.evidence)
    ruleOutcomes.push({
      id: 'conduct_combination',
      passed: warnFlagNames.length < 2,
      verifiable: true,
      kind: 'negative',
      detail: combinationDescribed.detail,
    })

    if (immutableIsMarketing) {
      ruleOutcomes.push({
        id: 'marketing_account',
        passed: false,
        verifiable: true,
        kind: 'negative',
        detail: 'accounts.is_marketing',
      })
    }

    const maeRuleFlagForContradiction: any =
      (conduct.flags as any)?.excessive_single_trade_risk
    const maeWaiverActive = active_powerups.includes('excessive_single_trade_risk')

    const contradictionCycleStartMs = Date.parse(evalWindowStartIso)
    const contradictionCycleEndMs = Date.parse(evalWindowEndIso)
    const reconstructionPositionById = new Map(
      maeReconstructionPositions.map(p => [p.positionId, p] as const))
    const inCycleReconstructionBreaches =
      (maeReconstruction && maeReconstructionMode === 'enforcing'
        ? maeReconstruction.breachedPositionIds
        : []
      ).filter(id => {
        const p = reconstructionPositionById.get(id)
        if (!p) return true
        const legTimesMs = [...p.entries, ...p.exits]
          .map(leg => Date.parse(leg.timeIso))
          .filter(ms => Number.isFinite(ms))
        if (legTimesMs.length === 0) return true
        const openedMs = Math.min(...legTimesMs)
        const closedMs = Math.max(...legTimesMs)
        return closedMs >= contradictionCycleStartMs
          && openedMs < contradictionCycleEndMs
      })
    const enforcedMaeEvidenceBreaches =
      inCycleReconstructionBreaches.length
      + (deepchartsMaeReconstruction && deepchartsMaeReconstructionMode === 'enforcing'
        ? deepchartsMaeReconstruction.breachedPositionIds.length
        : 0)
    const maeBreachEvidenceContradiction =
      !maeWaiverActive
      && enforcedMaeEvidenceBreaches > 0
      && !conductSeverityFails(maeRuleFlagForContradiction?.severity)
    const maeRuleOutcomeForApproval = ruleOutcomes.find(
      outcome => outcome.id === 'mae_limit',
    )
    const approvalPrerequisites = evaluatePayoutApprovalPrerequisites({
      identityLookupComplete,
      idenfyVerified: traderIdenfyVerified,
      kycStatus: traderUser?.kycStatus ?? null,
      kycProvider: traderUser?.kycProvider ?? null,
      chargebackLookupComplete: accountFraudLookupComplete,
      fraudDisposition,
      maeVerifiable: maeRuleOutcomeForApproval?.verifiable === true,
      maeWaived: maeWaiverActive,
    })
    const approvalPrerequisiteHold = approvalPrerequisiteHoldForVerdict({
      hold: approvalPrerequisites.hold,
      fraudConfirmed: fraudDisposition.disposition === 'deny',
      outcomes: ruleOutcomes,
    })
    const rulesHold: { reason: PayoutHoldReason; detail: string } | null =
      immutableAccountIdentityConflict
        ? {
            reason: 'internal_error' as const,
            detail: `Payout evidence is bound to internal account ${snapshotDatabaseAccountId}, not payout account ${payout.accountId}.`,
          }
        : maeBreachEvidenceContradiction
          ? {
              reason: 'internal_error' as const,
              detail: `MAE reconstruction proved ${enforcedMaeEvidenceBreaches} breach(es) in enforcing mode, but the single-trade-risk rule did not fail (severity '${String(maeRuleFlagForContradiction?.severity ?? 'none')}') — evidence and rule outcome contradict; the breach result likely matched no conduct position.`,
            }
          : approvalPrerequisiteHold

    const rulesVerdict = resolvePayoutRulesVerdict({
      hold: rulesHold,
      fraudConfirmed: fraudDisposition.disposition === 'deny',
      fraudReason: fraudDisposition.adminSummary ?? null,
      outcomes: ruleOutcomes,
    })
    const deterministicVerdict = {

      verdict: (rulesVerdict.verdict === 'HOLD'
        ? 'REVIEW'
        : rulesVerdict.verdict) as 'APPROVE' | 'DENY' | 'REVIEW',
      reasonCode: rulesVerdict.verdict === 'DENY'
        ? rulesVerdict.reasonCode
        : rulesVerdict.verdict === 'HOLD'
          ? `hold_${rulesVerdict.holdReason}`
          : 'eligible',
      reason: rulesVerdict.reason,
      reviewReason: (rulesVerdict.verdict === 'HOLD'
        ? 'data_unverifiable'
        : undefined) as 'data_unverifiable' | undefined,
      warnings: conductVerdict.warnings,
    }

    const deterministicVerdictStr: ComplianceVerdict = deterministicVerdict.verdict
    const dataPayload = {
      account_id: payout.accountId,
      account_provider: accountProvider,
      provider_context: {
        snapshot_provider: providerFromSnapshot,
        persisted_payout_provider: providerFromPayout,
        resolved_provider: accountProvider,
        conflict: immutableProviderConflict,
        provider_conflict: immutableProviderConflict,
        snapshot_database_account_id: snapshotDatabaseAccountId || null,
        payout_account_id: payout.accountId,
        account_identity_conflict: immutableAccountIdentityConflict,
      },
      account_size: accountSize,

      account_style: accountStyle,
      account_generation: generation,
      account_is_funded: isFundedAccount,
      mae_deny_pct: maeDenyPct,
      consistency_rule_pct: consistencyApplies ? CONSISTENCY_PCT : null,
      drawdown_limit: drawdownLimit,
      payout_amount: Number(payout.amount),
      total_net_pnl: Math.round(totalNetPnl * 100) / 100,

      total_net_pnl_source: totalNetPnlSource,
      trading_days: tradingDays,
      winning_days: winningDays,

      day_count_tiers: {
        snapshot: providerDayCount
          ? { tradingDays: providerDayCount.tradingDays, winningDays: providerDayCount.winningDays }
          : dailySnapshots.length > 0
          ? countTradingAndWinningDays(dailySnapshots, MIN_WIN_DAY_PNL, cycleStartDt)
          : { tradingDays: 0, winningDays: 0 },
        local_db: localStats ? { tradingDays: localStats.tradingDays, winningDays: localStats.winningDays } : null,
        vol_account: { tradingDays: volTradingDays, winningDays: volWinningDays },
        trade_agg: { tradingDays: tradeAggTradingDays, winningDays: tradeAggWinningDays },

        ...((['verified', 'skipped_zero'].includes(String((payout as any).volWithdrawStatus ?? '')))
          ? { vol_account_note: 'cycle closed via withdraw (no vendor reset) — vol_account counters may not reflect the new cycle; do not treat drift against this tier alone as a finding' }
          : {}),
      },

      snapshot_source: snapshotSource,
      cycle_start_dt: cycleStartDt ?? null,
      daily_net_pnl: Object.fromEntries(Object.entries(dailyNetByDate).map(([k, v]) => [k, Math.round(v * 100) / 100])),
      trade_count: trades.length,
      trades_source: tradesSource,
      trades_sampled_in_llm_payload: tradeSummary.length,
      logical_position_count: conduct.positions.length,
      trades_sample: tradeSummary,
      open_positions: openCount,
      deterministic_checks: checks,
      conduct_flags: conduct.flags,

      mae_reconstruction: maeReconstructionLlmPayload({
        wcResult: maeReconstruction,
        wcMode: maeReconstructionMode,
        wcSkips: maeReconstructionSkips,
        dcResult: deepchartsMaeReconstruction,
        dcMode: deepchartsMaeReconstructionMode,
        dcSkips: deepchartsMaeReconstructionSkips,
      }),
      mae_history_scan: isWealthcharts
        ? wealthchartsMaeScan
        : accountProvider === 'volumetrica' && deepchartsMaeScan
          ? {
              provider: 'deepcharts',
              source: 'provider_max_drawdown',
              exact: true,
              threshold_dollars: deepchartsMaeScan.thresholdDollars,
              conclusion: deepchartsMaeScan.conclusion,
              conclusive_threshold_breach: deepchartsMaeScan.conclusiveThresholdBreach,
              can_conclude_clean: deepchartsMaeScan.canConcludeClean,
              complete: deepchartsMaeScan.complete,
              max_exact_mae_dollars: deepchartsMaeScan.maxExactMaeDollars,
              breaching_trade_ids: deepchartsMaeScan.breachingTradeIds,
              coverage: deepchartsMaeScan.coverage,
              issues: deepchartsMaeScan.issues.slice(0, 100),
              mapping: deepchartsMaeMapping ? {
                complete: deepchartsMaeMapping.complete,
                positions_missing_mae: deepchartsMaeMapping.positionsMissingMae,
                unmatched_record_count: deepchartsMaeMapping.unmatchedRecordCount,
                issues: deepchartsMaeMapping.issues.slice(0, 100),
              } : null,
            }
          : null,
      provider_data_coverage: effectiveProviderCoverage,
      provider_data_counts: isFillProvider ? {
        raw_fills: providerRawFillCount,
        cycle_fills: providerCycleFillCount,
        normalized_trades: providerNormalizedTradeCount,
        cycle_pnl_complete: providerCyclePnlComplete,
        cycle_net_pnl_usd: providerCycleNetPnlCents != null ? providerCycleNetPnlCents / 100 : null,
        normalization_coverage: providerNormalizationCoverage,
        equity_snapshots: providerEquitySnapshots.length,
        fill_window_truncated: providerFillsTruncated,
        snapshot_window_truncated: providerSnapshotsTruncated,
        tradesea_clean_ingest_boundary_verified: isTradesea
          ? tradeseaIngestBoundaryVerified
          : null,
        tradesea_clean_ingest_watermark: isTradesea
          ? tradeseaIngestWatermark
          : null,
        tradesea_fill_ledger_verified: isTradesea
          ? tradeseaFillLedgerVerified
          : null,
        request_stream_cursor: isWealthcharts ? wealthchartsEvidenceEndCursor : null,
        request_stream_prefix_verified: isWealthcharts ? wealthchartsIngestPrefixVerified : null,
        evidence_window_source: isWealthcharts ? wealthchartsEvidenceWindowSource : null,
        evidence_window_failure_reason: isWealthcharts ? wealthchartsEvidenceWindowFailureReason : null,
        retained_stream_first_cursor_at_proof: isWealthcharts
          ? wealthchartsRetainedFirstCursorAtProof
          : null,
        unresolved_account_stream_gap_count: isWealthcharts ? wealthchartsQuarantineGapCount : null,
        cycle_start_stream_cursor: isWealthcharts ? wealthchartsEvidenceStartCursor : null,
        cycle_start_stream_cursor_verified: isWealthcharts ? wealthchartsStartBoundaryVerified : null,
        execution_order_unambiguous: isWealthcharts ? wealthchartsExecutionOrderUnambiguous : null,
        provider_trade_uuid_groups: isWealthcharts ? wealthchartsTradeIntervalScan?.groupsScanned ?? 0 : null,
        provider_trade_uuid_groups_complete: isWealthcharts ? wealthchartsTradeIntervalScan?.completeGroupCount ?? 0 : null,
        provider_trade_uuid_groups_incomplete: isWealthcharts ? wealthchartsTradeIntervalScan?.incompleteGroupCount ?? 0 : null,
        provider_trade_uuid_groups_open: isWealthcharts ? wealthchartsTradeIntervalScan?.openPositions.length ?? 0 : null,
        same_timestamp_mixed_action_uuid_groups: isWealthcharts
          ? wealthchartsTradeIntervalScan?.sameTimestampMixedActionGroupCount ?? 0
          : null,
        same_timestamp_structurally_resolved_uuid_groups: isWealthcharts
          ? wealthchartsTradeIntervalScan?.structurallyResolvedSameTimestampGroupCount ?? 0
          : null,
        provider_trade_uuid_issue_sample: isWealthcharts ? wealthchartsTradeIntervalScan?.issues.slice(0, 25) ?? [] : null,
        order_quantity_conflict_count: isWealthcharts ? wealthchartsTradeIntervalScan?.orderQuantityConflicts.length ?? 0 : null,
        risk_reset_verified: isWealthcharts ? wealthchartsRiskResetVerified : null,
        risk_reset_policy_status: isWealthcharts ? wealthchartsRiskResetPolicyStatus : null,
        risk_reset_policy_satisfied: isWealthcharts ? wealthchartsRiskResetPolicySatisfied : null,
        latest_fill_stream_cursor: isWealthcharts ? providerLatestFillRedisId : null,
        snapshot_covers_latest_fill: isWealthcharts ? providerSnapshotCoversLatestFill : null,
        mae_scan_source: isWealthcharts
          ? wealthchartsMaeScan?.positions.some(position => position.source === 'observed_execution_loss_lower_bound')
            ? 'observed_execution_loss_lower_bound'
            : wealthchartsMaeScan?.positions.some(position => position.source === 'provider_reported')
              ? 'provider_reported'
              : 'unavailable'
          : null,
        mae_scan_conclusive_breach: isWealthcharts
          ? wealthchartsMaeScan?.conclusiveThresholdBreach ?? false
          : null,
        rapid_round_trips_under_or_equal_1s: isWealthcharts
          ? conduct.flags.bot_like_execution.rapidRoundTrips ?? 0
          : null,
        bot_rule_qualifying_instant_big_wins: isWealthcharts
          ? conduct.flags.bot_like_execution.instantBigWins
          : null,
      } : accountProvider === 'volumetrica' ? {
        raw_trade_records: deepchartsCycleTradeRecordCount,
        invalid_trade_timestamps: deepchartsInvalidTradeTimestampCount,
        inexact_trade_timestamps: deepchartsInexactTradeTimestampCount,
        invalid_trade_records: deepchartsConductQuality.invalidRowCount,
        invalid_trade_symbols: deepchartsConductQuality.invalidSymbolCount,
        invalid_trade_sides: deepchartsConductQuality.invalidSideCount,
        invalid_trade_quantities: deepchartsConductQuality.invalidQuantityCount,
        invalid_trade_prices: deepchartsConductQuality.invalidPriceCount,
        invalid_trade_pnl: deepchartsConductQuality.invalidPnlCount,
        trade_history_start_boundary_verified: deepchartsTradeHistoryStartBoundaryVerified,
        trade_history_fetch_succeeded: deepchartsTradeHistoryFetchSucceeded,
        trade_history_truncated: deepchartsTradeHistoryTruncated,
        drawdown_status_evidence: deepchartsDrawdownStatusEvidence,
        mae_data_complete: deepchartsMaeDataComplete,
        positions_missing_mae: positionsMissingDeepchartsMae,
      } : null,

      cross_account_context: {
        screen_ran: siblingFetch != null,
        sibling_accounts_considered: siblingFetch?.accountsConsidered ?? 0,
        sibling_accounts_attempted: siblingFetch?.accountsAttempted ?? 0,
        sibling_accounts_scanned: siblingFetch?.accountsScanned ?? 0,
        sibling_accounts_with_positions: siblingFetch?.accountsWithPositions ?? 0,
        sibling_scan_complete: siblingFetch?.complete ?? false,

        blocking_failures: siblingFetch?.blockingFailures ?? [{
          accountId: '*',
          reason: 'sibling_scan_not_run',
        }],
        excluded: siblingFetch?.excluded ?? [],
        skipped: siblingFetch?.blockingFailures ?? [{
          accountId: '*',
          reason: 'sibling_scan_not_run',
        }],

        wc_sibling_cursor_source: siblingWealthchartsCursorSource,
      },

      active_powerups,
      integrity_flags: integrity.signals,
      integrity_hold: integrityDecisionBlocking,
      integrity_data_unverifiable: integrityDataUnverifiable,
      fraud_disposition: fraudDisposition,
      approval_prerequisites: approvalPrerequisites.checks,

      deterministic_verdict: deterministicVerdictStr,
      deterministic_verdict_detail: deterministicVerdict,
      informational,
    }

    const cfg = loadBotConfig()

    const SYSTEM_PROMPT = cfg.prompts['payout-compliance-evaluator']
    const model = cfg.costLimits.models.payout_evaluator

    const redactedPayload = redactPiiDeep(dataPayload)

    let llmText = ''
    let llmUnavailableReason: string | null = null
    const { optionalLlmCanRunForRequest } = await import('@/lib/mae-reconstruction-run')
    const llmTimeAvailable = optionalLlmCanRunForRequest(requestStartedAtMs)
    const reservation = anthropic && llmTimeAvailable
      ? await reserveBudget(PAYOUT_EVAL_ESTIMATE_CENTS)
      : null
    if (!anthropic) {
      llmUnavailableReason = 'ANTHROPIC_API_KEY not configured'
    } else if (!llmTimeAvailable) {
      llmUnavailableReason = 'deterministic compliance checks consumed the optional explanation budget'
    } else if (!reservation) {
      llmUnavailableReason = 'Daily AI explanation spend cap reached'
    } else {
      try {

      const stream = anthropic.messages.stream({
        model,

        max_tokens: 24_000,

        thinking: { type: 'adaptive' },
        output_config: { effort: PAYOUT_EVAL_EFFORT },
        system: SYSTEM_PROMPT,
        messages: [
          {
            role: 'user',
            content: `Evaluate this payout request:\n\n${JSON.stringify(redactedPayload, null, 2)}`,
          },
        ],
      } as any)

      const llmResponse: Anthropic.Messages.Message = await stream.finalMessage()
      const actualCents = centsForUsage(model, llmResponse.usage.input_tokens, llmResponse.usage.output_tokens)

      await commitSpend(reservation.id, actualCents).catch(err =>
        console.error(`[PayoutEval ${payout.id}] commitSpend failed (reservation ${reservation.id} left uncommitted):`, err?.message),
      )

        const textBlock = llmResponse.content.find((c: any) => c.type === 'text')
        llmText = textBlock && 'text' in textBlock ? textBlock.text : ''
      } catch (anthropicErr: any) {
        await releaseBudget(reservation.id).catch(() => {})
        llmUnavailableReason = anthropicErr?.message ?? 'Anthropic request failed'
        console.error(
          '[PayoutEval] LLM explanation unavailable; deterministic evaluation continues:',
          llmUnavailableReason,
        )
      }
    }

    let parsed: EvalReport | null = null
    try {

      const cleaned = llmText.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '').trim()
      parsed = cleaned ? JSON.parse(cleaned) : null
    } catch (parseErr) {
      console.error('[PayoutEval] LLM JSON parse failed:', parseErr, 'raw:', llmText.slice(0, 500))
    }

    if (parsed) {
      const supportedDecision = typeof parsed.decision === 'string'
        && ['APPROVE', 'REVIEW', 'DENY'].includes(parsed.decision.toUpperCase().trim())
      const structuredFlags = Array.isArray(parsed.gambling_flags)
        && parsed.gambling_flags.every((flag: any) =>
          flag
          && (flag.severity === 'severe' || flag.severity === 'moderate')
          && typeof flag.type === 'string'
          && flag.type.trim().length > 0
          && typeof flag.detail === 'string'
          && flag.detail.trim().length > 0
          && typeof flag.rule_key === 'string'
          && flag.rule_key.trim().length > 0,
        )
      const usableShape = supportedDecision
        && structuredFlags
        && typeof parsed.violations_summary === 'string'
        && typeof parsed.recommended_message_to_trader === 'string'
      if (!usableShape) {
        console.error('[PayoutEval] LLM JSON response has an unusable report shape')
        parsed = null
      }
    }

    if (!parsed) {

      parsed = {
        decision: deterministicVerdict.verdict,
        account_id: payout.accountId,
        payout_amount: Number(payout.amount),
        checks: checks as any,
        approval_prerequisites: approvalPrerequisites.checks,
        informational,
        conduct_flags: conduct.flags,
        deterministic_verdict: deterministicVerdictStr,
        reason_code: deterministicVerdict.reasonCode,
        provider_data_coverage: effectiveProviderCoverage,
        fraud_disposition: fraudDisposition,
        review_reason: deterministicVerdict.verdict === 'REVIEW'
          ? deterministicVerdict.reviewReason ?? 'data_unverifiable'
          : undefined,
        gambling_flags: [],
        review_only_model_flags: integrity.signals.map(s => ({
          severity: 'moderate' as const,
          type: s.type,
          detail: s.detail,
          rule_key: `integrity_context_${s.type}`,
        })),
        violations_summary:
          `${deterministicVerdict.reason} The optional LLM explanation was unavailable (${llmUnavailableReason ?? 'unusable response'}); server-owned rule evidence controls the result.`,
        recommended_message_to_trader: '',
        _llm_unavailable: true,
      }
    } else {

      parsed.checks = checks as any
      parsed.approval_prerequisites = approvalPrerequisites.checks
      parsed.informational = informational
      parsed.conduct_flags = conduct.flags
      ;(parsed as any).integrity_flags = integrity.signals
      ;(parsed as any).integrity_hold = integrityDecisionBlocking
      ;(parsed as any).provider_data_coverage = effectiveProviderCoverage

      ;(parsed as any).evidence_summary = {
        mae: (maeReconstruction ?? deepchartsMaeReconstruction) ? {
          provider: maeReconstruction ? 'wealthcharts' : 'deepcharts',
          mode: maeReconstruction ? maeReconstructionMode : deepchartsMaeReconstructionMode,
          clean: (maeReconstruction ?? deepchartsMaeReconstruction)!.cleanCount,
          breached: (maeReconstruction ?? deepchartsMaeReconstruction)!.breachedPositionIds.length,
          unresolved: (maeReconstruction ?? deepchartsMaeReconstruction)!.unresolvedCount,
          budget_exhausted: (maeReconstruction ?? deepchartsMaeReconstruction)!.budgetExhausted === true,
          bars_failures: ((maeReconstruction ?? deepchartsMaeReconstruction) as any).barsFailureReasons ?? {},
        } : null,
        wc_ledger_completeness: wcLedgerCompleteness ? {
          proven: wcLedgerCompleteness.proven,
          reason: wcLedgerCompleteness.reason,
          frames: wcLedgerCompleteness.framesUsed,
          worst_divergence_usd: wcLedgerCompleteness.worstDivergenceUsd,
          vendor_declared_delta_usd: wcLedgerCompleteness.vendorDeclaredDeltaUsd,
          declared_mutations_applied: wcLedgerCompleteness.declaredMutationsApplied,
          tie_groups_resolved: wcLedgerCompleteness.tieGroupsResolved,
          rounding_drift_absorbed_usd: wcLedgerCompleteness.roundingDriftAbsorbedUsd,
          pre_anchor_movements: wcLedgerCompleteness.preAnchorMovements,
          anchor_mode: wcLedgerCompleteness.anchorMode,
        } : null,
      }
      ;(parsed as any).fraud_disposition = fraudDisposition
      parsed.deterministic_verdict = deterministicVerdictStr
      parsed.reason_code = deterministicVerdict.reasonCode
      parsed.account_id = payout.accountId
      parsed.payout_amount = Number(payout.amount)
      const rawLlmVerdict = normalizeVerdict(parsed.decision)
      const modelFlagGuard = guardPayoutModelJudgment({
        modelVerdict: rawLlmVerdict,
        deterministicVerdict: deterministicVerdictStr,
        gamblingFlags: parsed.gambling_flags,
        serverConductFlags: conduct.flags as unknown as Record<string, unknown>,
        policy: {
          botRuleKey: cfg.botPolicy.payout_model_flag_policy.bot_rule_key,
          requireServerRuleForHardFlags:
            cfg.botPolicy.payout_model_flag_policy.require_server_rule_for_hard_flags,
        },

        serverConfirmedExternalRuleKeys: [],
      })
      parsed.gambling_flags = modelFlagGuard.enforceableFlags
      parsed.review_only_model_flags = modelFlagGuard.reviewOnlyFlags

      ;(parsed as any).raw_llm_verdict = rawLlmVerdict
      ;(parsed as any).llm_verdict = modelFlagGuard.effectiveModelVerdict
      parsed.decision = deterministicVerdictStr
      const speedOnlyBotFlagSuppressed = modelFlagGuard.reviewOnlyFlags.some(
        flag => flag.rule_key === cfg.botPolicy.payout_model_flag_policy.bot_rule_key,
      )
      if (speedOnlyBotFlagSuppressed) {
        const rapid = conduct.flags.bot_like_execution.rapidRoundTrips ?? 0
        const qualifying = conduct.flags.bot_like_execution.instantBigWins
        const botGuardNote =
          `Section 2.6 found ${rapid} rapid round trip(s), but only ${qualifying} qualifying trade(s) `
          + `at hold ≤1 second and net P&L ≥$200. Speed alone was not treated as a bot violation.`
        parsed.violations_summary = `${deterministicVerdict.reason} ${botGuardNote}`
        if (parsed.decision === 'DENY') {
          parsed.recommended_message_to_trader =
            `Your payout was denied based on an independent eligibility or conduct rule: ${deterministicVerdict.reason} `
            + 'Rapid execution was reviewed separately and was not treated as a bot violation.'
        } else if (parsed.decision === 'REVIEW') {
          parsed.recommended_message_to_trader =
            'The automated evaluator is still collecting conclusive evidence. Rapid execution was recorded as context only and is not a rules-violation finding; the request will retry automatically.'
        } else {
          parsed.recommended_message_to_trader =
            'The compliance evaluation passed. Rapid execution was reviewed under section 2.6 and did not meet the published bot-like-execution signature.'
        }
      }

      if (fraudDisposition.disposition === 'deny') {
        parsed.decision = 'DENY'
        parsed.reason_code = 'fraud_confirmed'
        parsed.violations_summary = fraudDisposition.adminSummary
          ?? 'Confirmed fraud/integrity evidence.'
        parsed.recommended_message_to_trader = fraudDisposition.customerMessage ?? ''
        delete parsed.review_reason
      }

      if (parsed.decision === 'REVIEW') {
        parsed.review_reason = deterministicVerdict.reviewReason ?? 'data_unverifiable'
      } else {
        delete parsed.review_reason
      }
    }

    ;(parsed as any).proof_contract_activated_at =
      providerProofContractActivatedAt

    parsed.evidence_receipts = {}

    let repeatConductEscalated = false

    const escalationFailedRules: FailedPayoutRule[] = []
    try {
      const decisionBeforeLedger = parsed.decision
      const ledger = await applyRepeatConductLedger({
        payout: { id: payout.id, userId: payout.userId, accountId: payout.accountId },
        conductFlags: conduct.flags,
        decision: parsed.decision as any,
        reviewReason: (parsed.review_reason ?? 'integrity') as any,
        violationsSummary: parsed.violations_summary ?? null,
        recommendedMessage: parsed.recommended_message_to_trader ?? null,

        mode: (isCronCall && persistRequested) ? 'observe' : 'enforce',
      })
      parsed.decision = ledger.decision
      repeatConductEscalated =
        ledger.decision === 'DENY'
        && decisionBeforeLedger !== 'DENY'
        && ledger.warningEscalatedToDeny
      if (repeatConductEscalated) {
        parsed.reason_code = 'repeat_conduct_violation'
        escalationFailedRules.push({
          id: 'repeat_conduct',
          detail:
            `A ${ledger.primaryLabel} warning was already recorded on your account, `
            + 'and the same pattern occurred again on this cycle. Warnings apply across all of your accounts.',
        })
      }
      if (ledger.decision === 'REVIEW') parsed.review_reason = ledger.reviewReason
      if (ledger.violationsSummary != null) parsed.violations_summary = ledger.violationsSummary
      if (ledger.recommendedMessage != null) parsed.recommended_message_to_trader = ledger.recommendedMessage

      if (!isCronCall && ledger.pendingFirstOffenseWarning) {
        const warningCommit = await commitFirstOffenseConductWarning({
          payout: { id: payout.id, userId: payout.userId },
          warning: ledger.pendingFirstOffenseWarning,
        })
        if (warningCommit.outcome === 'evidence_pending') {
          parsed.decision = 'REVIEW'
          parsed.review_reason = 'data_unverifiable'
          parsed.reason_code = 'evidence_pending_data_unverifiable'
          parsed.violations_summary = warningCommit.detail
          parsed.recommended_message_to_trader =
            'The automated evaluator is still verifying the compliance-warning ledger. Your payout request remains pending and will retry automatically.'
          repeatConductEscalated = false
        } else if (warningCommit.otherWarningStats.openCount > 0) {
          const stats = warningCommit.otherWarningStats
          if (effectiveProviderCoverage.conductComplete !== true) {
            parsed.decision = 'REVIEW'
            parsed.review_reason = 'data_unverifiable'
            parsed.reason_code = 'evidence_pending_data_unverifiable'
            parsed.violations_summary =
              'A concurrent repeat-conduct pattern was observed, but the current cycle does not have a complete exact-fill conduct universe. Automatic retry scheduled.'
            parsed.recommended_message_to_trader =
              'The automated evaluator is still verifying the conduct evidence. Your payout request remains pending and will retry automatically.'
            repeatConductEscalated = false
          } else {
            parsed.decision = 'DENY'
            parsed.reason_code = 'repeat_conduct_violation'
            parsed.violations_summary =
              `${ledger.primaryLabel} pattern while ${stats.openCount} other compliance warning(s) `
              + `(${stats.openTypes.join(', ') || 'n/a'}) opened concurrently this cycle. `
              + 'Cross-type repeat-conduct auto-deny — warnings apply across all of the trader’s accounts.'

            escalationFailedRules.push({
              id: 'repeat_conduct',
              detail:
                `A ${ledger.primaryLabel} pattern occurred on this cycle while `
                + `${stats.openCount} other compliance ${stats.openCount === 1 ? 'warning' : 'warnings'} `
                + `(${stats.openTypes.join(', ') || 'recorded earlier'}) were open on your account. `
                + 'Warnings apply across all of your accounts.',
            })
            parsed.recommended_message_to_trader = ''
            delete parsed.review_reason
            repeatConductEscalated = true
          }
        }
      }
    } catch (ledgerErr: any) {
      if (parsed.decision === 'DENY') {
        console.error(
          '[PayoutEval] repeat-conduct ledger failed; preserving exact DENY:',
          ledgerErr?.message,
        )
      } else {
        console.error(
          '[PayoutEval] repeat-conduct ledger failed; routing payout to machine-pending:',
          ledgerErr?.message,
        )
        parsed.decision = 'REVIEW'
        parsed.review_reason = 'data_unverifiable'
        parsed.reason_code = 'evidence_pending_data_unverifiable'
        parsed.violations_summary =
          'The compliance-warning ledger could not be verified. Automatic retry scheduled; no payout decision was applied.'
        parsed.recommended_message_to_trader =
          'The automated evaluator is still verifying the compliance-warning ledger. Your payout request remains pending and will retry automatically.'
        repeatConductEscalated = false
      }
    }

    if (fraudDisposition.disposition === 'deny') {
      parsed.decision = 'DENY'
      parsed.reason_code = 'fraud_confirmed'
      parsed.fraud_disposition = fraudDisposition
      parsed.violations_summary = fraudDisposition.adminSummary
        ?? 'Confirmed fraud/integrity evidence.'
      parsed.recommended_message_to_trader = fraudDisposition.customerMessage ?? ''
      delete parsed.review_reason
    }

    const violationProvider =
      accountProvider === 'wealthcharts'
        ? 'wealthcharts'
        : accountProvider === 'volumetrica'
          ? 'volumetrica'
          : null
    const deepchartsTradeUniverseComplete =
      accountProvider === 'volumetrica'
      && exactEvalCycleBoundaryValid
      && deepchartsTradeHistoryFetchSucceeded
      && deepchartsTradeHistoryStartBoundaryVerified
      && !deepchartsTradeHistoryTruncated
      && deepchartsInvalidTradeTimestampCount === 0
      && deepchartsInexactTradeTimestampCount === 0
      && deepchartsConductQuality.invalidRowCount === 0
    const wealthchartsTradeUniverseComplete =
      isWealthcharts
      && exactEvalCycleBoundaryValid
      && wealthchartsFillLedgerVerified
      && providerFillQualityComplete
      && providerPairingComplete
    const relevantTradeUniverseComplete =
      deepchartsTradeUniverseComplete || wealthchartsTradeUniverseComplete
    const logicalPositionUniverseComplete =
      relevantTradeUniverseComplete
      && (
        accountProvider === 'volumetrica'
          ? deepchartsConductQuality.invalidRowCount === 0
          : wealthchartsTradeIntervalScan?.complete === true
      )
    const relevantPnlUniverseComplete =
      accountProvider === 'volumetrica'
        ? deepchartsTradeUniverseComplete
          && deepchartsConductQuality.invalidPnlCount === 0
        : fillCycleProfitVerifiable
    const thresholdSourceFillsExact =
      relevantTradeUniverseComplete && logicalPositionUniverseComplete

    const thresholdSourceFillsMonotone =
      exactEvalCycleBoundaryValid
      && providerFillFetchSucceeded
      && !providerFillsTruncated
      && (isWealthcharts
        ? providerFillQualityComplete
          && providerPairingComplete
          && wealthchartsTradeIntervalScan?.complete === true
        : accountProvider === 'volumetrica'
          ? deepchartsTradeHistoryFetchSucceeded
            && !deepchartsTradeHistoryTruncated
            && deepchartsInvalidTradeTimestampCount === 0
            && deepchartsInexactTradeTimestampCount === 0
            && deepchartsConductQuality.invalidRowCount === 0
          : false)

    const addViolationFinding = (_finding: unknown) => {}

    if (
      checks.payout_cap.passed === false
      && checks.payout_cap.verifiable === true
      && checks.payout_cap.basis_exact === true
      && checks.payout_cap.request_amount_exact === true
    ) {
      addViolationFinding({
        ruleId: 'absolute_payout_cap',
        proofKind: 'EXACT_POSITIVE_FINDING',
        facts: ['request_amount_exact', 'cap_basis_exact'],
        sourceRefs: [
          'checks.payout_cap.value',
          'checks.payout_cap.account_size_usd',
          'checks.payout_cap.account_style',
          'checks.payout_cap.split_basis_at',
          'checks.payout_cap.generation',
          'checks.payout_cap.effective_cap_usd',
        ],
      })
    }
    if (
      checks.min_trading_days.passed === false
      && checks.min_trading_days.verifiable === true
      && relevantTradeUniverseComplete
      && providerDayEvidenceComplete
    ) {
      addViolationFinding({
        ruleId: 'minimum_trading_days',
        proofKind: 'COMPLETE_RELEVANT_UNIVERSE',
        facts: [
          'cycle_boundary_complete',
          'trade_universe_complete',
          'day_bucket_universe_complete',
        ],
        sourceRefs: ['checks.min_trading_days', 'provider_day_evidence'],
      })
    }
    if (
      checks.min_winning_days.passed === false
      && checks.min_winning_days.verifiable === true
      && relevantTradeUniverseComplete
      && relevantPnlUniverseComplete
      && providerDayEvidenceComplete
    ) {
      addViolationFinding({
        ruleId: 'minimum_winning_days',
        proofKind: 'COMPLETE_RELEVANT_UNIVERSE',
        facts: [
          'cycle_boundary_complete',
          'trade_universe_complete',
          'pnl_universe_complete',
          'day_bucket_universe_complete',
        ],
        sourceRefs: ['checks.min_winning_days', 'provider_day_evidence'],
      })
    }
    if (
      checks.profit_share_limit.passed === false
      && checks.profit_share_limit.verifiable === true
      && relevantPnlUniverseComplete
      && exactEvalCycleBoundaryValid
    ) {
      addViolationFinding({
        ruleId: 'profit_share_limit',
        proofKind: 'COMPLETE_RELEVANT_UNIVERSE',
        facts: [
          'request_amount_exact',
          'cycle_boundary_complete',
          'pnl_universe_complete',
        ],
        sourceRefs: [
          'checks.profit_share_limit.requested_gross_usd',
          'checks.profit_share_limit.allowed_gross_usd',
        ],
      })
    }
    if (
      checks.open_positions.passed === false
      && checks.open_positions.verifiable === true
      && Number(checks.open_positions.count) > 0
    ) {
      addViolationFinding({
        ruleId: 'open_position',
        proofKind: 'EXACT_POSITIVE_FINDING',
        facts: ['position_state_exact'],
        sourceRefs: ['checks.open_positions'],
      })
    }
    if (contractedHoldViolation && contractedHoldEvidenceComplete) {
      addViolationFinding({
        ruleId: 'contracted_hold',
        proofKind: 'EXACT_POSITIVE_FINDING',
        facts: ['position_lifecycle_exact', 'signed_rule_applicable'],
        sourceRefs: [
          'checks.contracted_holds',
          'signed_account_agreement.no_overnight_or_weekend_holds',
        ],
      })
    }

    const riskSeverity = conduct.flags.excessive_single_trade_risk.severity
    if (
      observedMaeBreachEffective
      || deepchartsMaeBreachEffective
      || (
        (riskSeverity === 'deny' || riskSeverity === 'terminate')
        && conduct.flags.excessive_single_trade_risk.dataComplete === true
      )
    ) {
      addViolationFinding({
        ruleId: 'mae_limit',
        proofKind: 'EXACT_POSITIVE_FINDING',
        facts: observedMaeBreachEffective
          ? ['observed_loss_lower_bound']
          : ['provider_mae_exact'],
        sourceRefs: observedMaeBreachEffective
          ? ['conduct_flags.excessive_single_trade_risk.provider_history_evidence']
          : ['conduct_flags.excessive_single_trade_risk'],
      })
    }

    const concentration = conduct.flags.profit_concentration
    if (
      (concentration.severity === 'deny' || concentration.severity === 'terminate')
      && relevantTradeUniverseComplete
      && logicalPositionUniverseComplete
      && relevantPnlUniverseComplete
    ) {
      addViolationFinding({
        ruleId: 'profit_concentration',
        proofKind: 'COMPLETE_RELEVANT_UNIVERSE',
        facts: [
          'cycle_boundary_complete',
          'trade_universe_complete',
          'logical_position_universe_complete',
          'pnl_universe_complete',
        ],
        sourceRefs: ['conduct_flags.profit_concentration'],
      })
    }
    const consistency = conduct.flags.consistency
    if (
      (consistency?.severity === 'deny' || consistency?.severity === 'terminate')
      && relevantTradeUniverseComplete
      && logicalPositionUniverseComplete
      && relevantPnlUniverseComplete
      && providerDayEvidenceComplete
    ) {
      addViolationFinding({
        ruleId: 'consistency',
        proofKind: 'COMPLETE_RELEVANT_UNIVERSE',
        facts: [
          'cycle_boundary_complete',
          'trade_universe_complete',
          'logical_position_universe_complete',
          'pnl_universe_complete',
          'day_bucket_universe_complete',
        ],
        sourceRefs: ['conduct_flags.consistency'],
      })
    }

    const exactThresholdRules: Array<{
      key:
        | 'doubling_down'
        | 'scheduled_event_pre_positioning'
        | 'over_trading'
        | 'bot_like_execution'
      ruleId:
        | 'doubling_down'
        | 'scheduled_event_pre_positioning'
        | 'over_trading'
        | 'bot_like_execution'
    }> = [
      { key: 'doubling_down', ruleId: 'doubling_down' },
      { key: 'scheduled_event_pre_positioning', ruleId: 'scheduled_event_pre_positioning' },
      { key: 'over_trading', ruleId: 'over_trading' },
      { key: 'bot_like_execution', ruleId: 'bot_like_execution' },
    ]
    for (const rule of exactThresholdRules) {
      const severity = conduct.flags[rule.key]?.severity
      if (severity !== 'deny' && severity !== 'terminate') continue
      if (thresholdSourceFillsExact) {
        addViolationFinding({
          ruleId: rule.ruleId,
          proofKind: 'EXACT_POSITIVE_FINDING',
          facts: ['threshold_source_fills_exact'],
          sourceRefs: [`conduct_flags.${rule.key}`],
        })
      } else if (thresholdSourceFillsMonotone) {
        addViolationFinding({
          ruleId: rule.ruleId,
          proofKind: 'MONOTONE_LOWER_BOUND',
          facts: ['threshold_source_fills_monotone'],
          sourceRefs: [`conduct_flags.${rule.key}`],
        })
      }
    }
    if (
      thresholdSourceFillsExact
      && Number(conduct.flags.warn_flag_count ?? 0) >= 2
    ) {
      addViolationFinding({
        ruleId: 'conduct_combination',
        proofKind: 'EXACT_POSITIVE_FINDING',
        facts: ['threshold_source_fills_exact'],
        sourceRefs: ['conduct_flags.warn_flag_names'],
      })
    }

    const hedge = conduct.flags.cross_account_hedging
    if (
      hedge?.applies === true
      && Number(hedge.hedgeInstances ?? 0) > 0
      && Array.isArray(hedge.samples)
      && hedge.samples.some((sample: any) => sample?.kind === 'hedge')
      && (
        hedge.severity === 'deny'
        || hedge.severity === 'terminate'
        || Number(conduct.flags.warn_flag_count ?? 0) >= 2
      )
    ) {
      addViolationFinding({
        ruleId: 'cross_account_hedge',
        proofKind: 'EXACT_POSITIVE_FINDING',
        facts: ['own_position_interval_exact', 'sibling_position_interval_exact'],
        sourceRefs: ['conduct_flags.cross_account_hedging.samples'],
      })
    }
    if (repeatConductEscalated && thresholdSourceFillsExact) {
      addViolationFinding({
        ruleId: 'repeat_conduct',
        proofKind: 'EXACT_POSITIVE_FINDING',
        facts: ['threshold_source_fills_exact', 'warning_ledger_exact'],
        sourceRefs: [
          'conduct_flags.lone_warn_flag_type',
          'compliance_warning_ledger',
        ],
      })
    }
    if (fraudDisposition.disposition === 'deny') {
      addViolationFinding({
        ruleId: 'confirmed_fraud',
        proofKind: 'EXACT_POSITIVE_FINDING',
        facts: ['durable_fraud_record'],
        sourceRefs: ['fraud_disposition.confirmed_records'],
      })
    }
    if (immutableIsMarketing) {
      addViolationFinding({
        ruleId: 'marketing_account',
        proofKind: 'EXACT_POSITIVE_FINDING',
        facts: ['account_classification_exact'],
        sourceRefs: ['accounts.is_marketing'],
      })
    }

    const unprovenRuleList: PayoutRuleId[] =
      rulesVerdict.verdict === 'DENY' ? [...rulesVerdict.unprovenRules] : []
    const unprovenRuleIds = new Set<PayoutRuleId>(unprovenRuleList)
    const terminalFailedRules: FailedPayoutRule[] = [
      ...(rulesVerdict.verdict === 'DENY'
        ? rulesVerdict.failedRules
            .filter(id => !unprovenRuleIds.has(id))
            .map(id => ({
              id,
              detail: ruleOutcomes.find(outcome => outcome.id === id)?.detail ?? null,
              evidence: conductRuleEvidence.get(id) ?? [],
            }))
        : []),
      ...escalationFailedRules,
    ]
    const failedRuleIds: PayoutRuleId[] = parsed.decision === 'DENY'
      ? Array.from(new Set([
          ...terminalFailedRules.map(rule => rule.id),

          ...unprovenRuleList,
        ]))
      : []

    parsed.adjudication = {
      decision: parsed.decision,
      reason_code: parsed.reason_code ?? null,
      failed_rules: failedRuleIds,
      authority: 'server_deterministic',
    }
    parsed.failed_rule_ids = failedRuleIds

    if (parsed.decision === 'APPROVE') {
      const approveAmt = Number(payout.amount)
      const approveAmtText = Number.isFinite(approveAmt) && approveAmt > 0
        ? `$${approveAmt.toLocaleString('en-US', { maximumFractionDigits: 0 })}`
        : 'your payout'
      parsed.recommended_message_to_trader =
        `Your payout of ${approveAmtText} has been approved. Please allow up to 14 business days for the payment to be processed and arrive in your bank account. `
        + `If you have not received it after this time, please email support@example.com. Thank you for trading with Pilot Firm.`
    } else if (
      parsed.decision === 'DENY'
      && parsed.reason_code !== 'fraud_confirmed'

      && terminalFailedRules.length > 0
    ) {

      parsed.recommended_message_to_trader =
        buildServerOwnedPayoutDenialMessage({ failedRules: terminalFailedRules })
    }

    if (!String(parsed.recommended_message_to_trader ?? '').trim()) {
      parsed.recommended_message_to_trader = terminalFailedRules.length > 0
        ? buildServerOwnedPayoutDenialMessage({ failedRules: terminalFailedRules })
        : [
            'Your payout request has been denied under the published payout rules.',

            unprovenRuleList.length > 0
              ? 'We were unable to confirm from your account history that this cycle met the '
                + `${unprovenRuleList.map(payoutRuleTraderLabel).join(' and ')}. `
                + 'This is not a finding that you broke a rule.'
              : rulesVerdict.reason?.trim()
                || 'The evaluator could not establish that this payout cycle met the payout requirements.',
            'If you believe this is factually incorrect, contact support@example.com with your payout request ID and a member of the team will review it.',
          ].join('\n\n')
    }

    const cf: any = parsed.conduct_flags ?? {}
    const pickNumber = (v: any): number | undefined =>
      typeof v === 'number' && Number.isFinite(v) ? v : undefined

    const evalRunStamp = {
      mode: isCronCall ? (persistRequested ? 'persist_only' : 'pipeline') : 'admin_apply',
      caller: evalCaller,
      evaluator_rev: PAYOUT_EVALUATOR_REVISION,
      payout_id: payout.id,
      user_id: payout.userId,
      account_id: payout.accountId,
      provider: accountProvider,
      request_created_at: new Date(payout.createdAt).toISOString(),
      proof_contract_activated_at:
        providerProofContractActivatedAt,
      deploy_sha: (process.env.VERCEL_GIT_COMMIT_SHA ?? '').slice(0, 12) || null,
      status_at_eval: currentPayout.status,
      eval_generation: Number.isFinite(Number(payout.aiEvalGeneration))
        ? Number(payout.aiEvalGeneration)
        : null,
    }

    const approvalChecks = Object.fromEntries(
      [
        ...Object.entries(checks),
        ...Object.entries(approvalPrerequisites.checks),
      ].map(([id, check]) => [
        id,
        (check as any)?.passed === true && (check as any)?.verifiable !== false,
      ]),
    )

    const pendingEvidence = {
      v: PAYOUT_EVIDENCE_SCHEMA_VERSION,
      run: evalRunStamp,
      adjudication: {
        decision: parsed.decision,
        reason_code: parsed.reason_code ?? null,
        failed_rules: failedRuleIds,
        authority: 'server_deterministic',
      },
      approval_checks: approvalChecks,
      approval_prerequisites: approvalPrerequisites.checks,
      payment_terms:
        payout.tradeDataSnapshot?.payoutPaymentTerms ?? null,
      coverage_missing: effectiveProviderCoverage.missing,
      evidence_receipts: parsed.evidence_receipts,
      evidence_summary: (parsed as any).evidence_summary ?? null,
    }
    let persistRefusalReason: string | null = null
    const evalPersisted = (isCronCall && !persistRequested)
      ? true
      : parsed.decision === 'REVIEW'
        ? await setPayoutAiEvalPending(payout.id, {
            evalGeneration: Number(payout.aiEvalGeneration),
            reasonCode: `evidence_pending_${parsed.review_reason ?? 'integrity'}`,
            reasoning: parsed.violations_summary ?? 'Required payout evidence is not yet conclusive.',
            evidence: pendingEvidence,
            retryAt: evidenceRetryAt,
          }).catch(err => {
            console.error('[PayoutEval] pending persist failed:', err?.message)
            return false
          })
        : await setPayoutAiEvalResult(payout.id, {

      onRefusal: (reason: string) => { persistRefusalReason = reason },
      evalGeneration: Number(payout.aiEvalGeneration),
      decision: parsed.decision,
      reasonCode: parsed.reason_code ?? null,
      reasoning: parsed.violations_summary ?? '',
      recommendedMessage: parsed.recommended_message_to_trader ?? undefined,
      flags: parsed.gambling_flags ?? [],

      tradingDays,
      winningDays,
      maxMaePct: payoutConductMetricForPersistence(
        cf?.excessive_single_trade_risk,
        'maxMaePctDd',
      ),
      hardDoublings: pickNumber(cf?.doubling_down?.hardDoublings),
      scheduledEventInstances: payoutConductMetricForPersistence(
        cf?.scheduled_event_pre_positioning,
        'instances',
      ),
      overTradingMaxDayTrades: pickNumber(cf?.over_trading?.maxTradesPerDay),
      profitConcentrationTop1Pct: pickNumber(cf?.profit_concentration?.top1Pct),
      botLikeInstantWins: pickNumber(cf?.bot_like_execution?.instantBigWins),

      crossAccountHedgeInstances: cf?.cross_account_hedging?.applies === true
        ? pickNumber(cf?.cross_account_hedging?.hedgeInstances)
        : undefined,

      fraudActionAuthorization: !isCronCall ? {
        via: 'admin_eval',
        by: adminUserId ?? 'admin',
        internalReason: fraudDisposition.adminSummary ?? 'Confirmed fraud/integrity evidence.',
        customerMessage: fraudDisposition.customerMessage ?? null,
      } : null,

      evidence: (() => {
        const R = maeReconstruction ?? deepchartsMaeReconstruction
        const mode = maeReconstruction ? maeReconstructionMode : deepchartsMaeReconstructionMode
        const skips = maeReconstruction ? maeReconstructionSkips : deepchartsMaeReconstructionSkips
        return {
          v: PAYOUT_EVIDENCE_SCHEMA_VERSION,

          run: evalRunStamp,
            adjudication: {
            decision: parsed.decision,
            reason_code: parsed.reason_code ?? null,
            failed_rules: failedRuleIds,
            authority: 'server_deterministic',
          },
          approval_checks: approvalChecks,
          approval_prerequisites: approvalPrerequisites.checks,
          payment_terms:
            payout.tradeDataSnapshot?.payoutPaymentTerms ?? null,
          evidence_receipts: parsed.evidence_receipts,
          mae: R ? {
            provider: maeReconstruction ? 'wealthcharts' : 'deepcharts',
            mode,
            clean: R.cleanCount,
            breached: R.breachedPositionIds.length,
            unresolved: R.unresolvedCount,
            skipped: skips.length,
            budget_exhausted: R.budgetExhausted === true,
            bars_failures: (R as any).barsFailureReasons ?? {},
            recovery_disposition: maeReconstruction
              ? barsRecoveryDisposition
              : undefined,
            fine_pass_attempted_position_ids: (R as any)
              .finePassAttemptedPositionIds ?? [],
          } : null,
          deepcharts_group_mae_applied: accountProvider === 'volumetrica' ? deepchartsGroupMaeApplied : undefined,
          deepcharts_reconstruction_applied: accountProvider === 'volumetrica' ? deepchartsReconstructionApplied : undefined,

          deepcharts_mdd_refused: accountProvider === 'volumetrica' ? deepchartsMddRefused : undefined,
          deepcharts_mdd_ambiguous_clusters: accountProvider === 'volumetrica' ? deepchartsMddAmbiguous : undefined,
          deepcharts_mdd_floor_applied: accountProvider === 'volumetrica' ? deepchartsMddFloorApplied : undefined,
          wc_ledger_completeness: wcLedgerCompleteness ? {
          proven: wcLedgerCompleteness.proven,
          reason: wcLedgerCompleteness.reason,
          frames: wcLedgerCompleteness.framesUsed,
          worst_divergence_usd: wcLedgerCompleteness.worstDivergenceUsd,
          vendor_declared_delta_usd: wcLedgerCompleteness.vendorDeclaredDeltaUsd,
          declared_mutations_applied: wcLedgerCompleteness.declaredMutationsApplied,
          tie_groups_resolved: wcLedgerCompleteness.tieGroupsResolved,
          rounding_drift_absorbed_usd: wcLedgerCompleteness.roundingDriftAbsorbedUsd,
          pre_anchor_movements: wcLedgerCompleteness.preAnchorMovements,
          anchor_mode: wcLedgerCompleteness.anchorMode,
        } : null,

          coverage_exception_applied: null,
          coverage_missing: effectiveProviderCoverage.missing,
        }
      })(),
    }).catch(err => {
      console.error('[PayoutEval] persist failed:', err?.message)
      return false
    })
    if (!evalPersisted) {
      return NextResponse.json({
        success: false,
        report: parsed,
        error: persistRefusalReason
          ? `The evaluation could not be recorded: ${persistRefusalReason}. The verdict above was computed but not saved.`
          : 'The payout evaluation changed concurrently and this report was not persisted. Refresh before taking any action.',
        persist_refusal_reason: persistRefusalReason,
      }, { status: 409 })
    }

    let inlineFraudDenialFinalized = false
    let fraudCommandQueued = false
    if (!isCronCall && parsed.reason_code === 'fraud_confirmed' && parsed.decision === 'DENY') {
      if (!isConfirmedFraudAutoFinalizeEnabled()) {
        fraudCommandQueued = true
      } else {
        const persistedFraudPayout =
          await getPayoutRequestById(payout.id).catch(() => null)
        inlineFraudDenialFinalized = await finalizeConfirmedFraudDenial({
          payout: persistedFraudPayout ?? payout,
          internalReason: fraudDisposition.adminSummary ?? 'Confirmed fraud/integrity evidence.',
          customerMessage: fraudDisposition.customerMessage ?? CONFIRMED_FRAUD_CUSTOMER_MESSAGE,
          violationsSummary: parsed.violations_summary ?? null,
          conductRationale: (parsed.conduct_flags as any)?.rationale ?? null,
          denialEvidence: persistedFraudPayout?.aiEvalEvidence ?? null,
        }).catch(err => {
          console.error('[PayoutEval] confirmed-fraud finalization failed:', err?.message)
          return false
        })
        if (!inlineFraudDenialFinalized) {
          return NextResponse.json({
            success: false,
            report: parsed,
            error: 'Confirmed fraud was detected, but this payout could not be rejected because its status or payment rail changed concurrently. Stop the rail and resolve it immediately.',
          }, { status: 409 })
        }
      }
    }

    return NextResponse.json({
      success: true,
      report: parsed,
      meta: {
        model,
        evaluatedAt: new Date().toISOString(),
        evaluatedBy: isCronCall ? 'cron' : 'admin',
        snapshotCapturedAt: payout.tradeDataSnapshot.capturedAt ?? null,
        tradeCount: trades.length,
        inlineFraudDenialFinalized,
        fraudCommandQueued,
        evaluatorRevision: PAYOUT_EVALUATOR_REVISION,

        evalGeneration: Number.isFinite(Number(payout.aiEvalGeneration))
          ? Number(payout.aiEvalGeneration)
          : null,
      },
    })
  } catch (error: any) {
    console.error('[PayoutEval] Error:', error)

    if (params.payoutId && Number.isInteger(claimedEvalGeneration) && Number(claimedEvalGeneration) > 0) {
      await setPayoutAiEvalFailure(params.payoutId, error?.message ?? 'unknown', Number(claimedEvalGeneration))
        .catch(() => {})
    }
    return NextResponse.json({ error: error?.message || 'Evaluation failed' }, { status: 500 })
  }
}

function normalizeVerdict(raw: any): Exclude<ComplianceVerdict, 'HOLD_VERIFICATION'> {
  const v = typeof raw === 'string' ? raw.toUpperCase().trim() : ''
  switch (v) {
    case 'APPROVE':
    case 'APPROVE_WITH_WARNING':
      return 'APPROVE'
    case 'REVIEW':
    case 'HOLD_VERIFICATION':
      return 'REVIEW'
    case 'DENY':
      return 'DENY'
    case 'FLAG_FOR_REVIEW':
      return 'REVIEW'
    case 'DENY_AND_TERMINATE':
      return 'DENY'
    default:
      return 'REVIEW'
  }
}
