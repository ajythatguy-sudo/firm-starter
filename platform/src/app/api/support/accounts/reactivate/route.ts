import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import {
  claimSupportAccountActionAttestationStrict,
  completeSupportAccountActionAttestationStrict,
  logSupportAudit,
} from '@/lib/support-audit'
import { redactSupportFreeText } from '@/lib/support-dto'
import { verifyGrantPin } from '@/lib/grant-pin'
import {
  ensureSchemaStrict,
  getAccountByIdStrict,
  getFreshVerifiedWealthchartsStreamCursor,
  getUserById,
  getWealthchartsAccountEvidenceCheckpoint,
  getWealthchartsAccountIngestLowerBound,
  reactivateWealthchartsSeatIfActive,
  refreshUserBillingState,
  userHasChargebackOrFraudFlag,
  wealthchartsBlowupLatched,
} from '@/lib/db'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'
import {
  getSupportWealthchartsReactivationRiskFrame,
  getSupportWealthchartsReactivationRiskHistory,
  getSupportWealthchartsReactivationEvidenceIntegrity,
  getSupportWealthchartsReactivationEvidenceDelta,
  getSupportWealthchartsReactivationLedgerFills,
  getSupportWealthchartsReactivationGuards,
  getSupportWealthchartsPendingReactivationIntentForAccount,
  markSupportWealthchartsReactivationVendorIntentExact,
  readSupportWealthchartsReactivationAttestationStateExact,
  readSupportWealthchartsReactivationStateExact,
  reactivateSupportWealthchartsAccountExact,
  SUPPORT_WC_FILL_LEDGER_LIMIT,
  supportWcExposureAttestation,
  supportWealthchartsReactivationIntentToken,
  withSupportWealthchartsReactivationLease,
} from '@/lib/support-wc-reactivation'
import { reconcileSupportWealthchartsReactivationIntentUnderLease } from '@/lib/support-wc-reactivation-reconcile'
import {
  getWcAccount,
  modifyWcAccountWithLeaseHeld,
  wcUserIdForLocalUser,
} from '@/lib/wealthcharts'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { resolveCreatedAccountStatus } from '@/lib/accountRules'
import {
  compareWealthchartsEvidenceCursors,
  wealthchartsContinuityProvesWindow,
} from '@/lib/wealthcharts-evidence-window'
import { scanWealthchartsProviderTradeIntervals } from '@/lib/wealthcharts-trade-history-scanner'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const MIN_BUFFER_USD = 50
const RISK_FRAME_MAX_FUTURE_SKEW_MS = 5 * 60 * 1000
const VERIFIED_PREFIX_MAX_AGE_MS = 15 * 60 * 1000

function finite(value: unknown): number | null {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function normalizedStatus(value: unknown): string {
  return String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '')
}

function exactWealthchartsAccountStatus(
  result: Awaited<ReturnType<typeof getWcAccount>> | null,
  externalAccountId: string,
): string | null {
  if (
    !result?.success
    || String(result.data?.account_id ?? '').trim() !== externalAccountId
  ) return null
  const status = normalizedStatus(result.data?.status)
  return status || null
}

export async function POST(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user: actor, role } = gate.actor

  const rl = await rateLimit(request, RateLimitPresets.AUTH_STRICT, actor.id)
  if (rl) return rl

  let body: any
  try {
    body = await request.json()
  } catch {
    return supportJson({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const accountId = typeof body?.accountId === 'string' ? body.accountId.trim() : ''
  const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 500) : ''
  const exposureAttestation = typeof body?.exposureAttestation === 'string'
    ? body.exposureAttestation.trim()
    : ''
  let targetUserId: string | null = null
  let targetEmail: string | null = null

  const audit = async (
    result: 'success' | 'failure' | 'denied',
    detail: string,
  ) => logSupportAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    actorRole: role,
    action: 'support.wc_account_reactivate',
    targetUserId,
    targetEmail,
    targetAccountId: accountId || null,
    result,
    ...(result === 'success' ? { detail } : { failureReason: detail }),
  })

  try {
    await ensureSchemaStrict()

    const pinHolder = await verifyGrantPin(body?.grantPin)
    if (!pinHolder) {
      await audit('denied', 'invalid_or_missing_grant_pin')
      return supportJson(
        { error: 'A valid personal grant PIN is required to reactivate an account.', gate: 'grant_pin_required' },
        { status: 403 },
      )
    }
    if (!reason) {
      return supportJson({ error: 'A reason is required for every account reactivation.' }, { status: 400 })
    }
    if (!accountId) {
      return supportJson({ error: 'accountId is required.' }, { status: 400 })
    }

    const account = await getAccountByIdStrict(accountId)
    if (!account) {
      await audit('failure', 'account_not_found')
      return supportJson({ error: 'Account not found.' }, { status: 404 })
    }
    targetUserId = account.userId
    const owner = await getUserById(account.userId)
    targetEmail = owner?.email ?? null

    if (account.status !== 'disabled') {
      await audit('denied', `account_not_disabled:${account.status}`)
      return supportJson(
        { error: 'Only a locally disabled account can be reactivated here.', gate: 'account_not_disabled' },
        { status: 409 },
      )
    }

    const provider = resolveStoredAccountProvider(account)
    if (provider.kind === 'invalid' || provider.provider !== 'wealthcharts') {
      await audit('denied', `provider_not_supported:${provider.kind === 'invalid' ? provider.reason : provider.provider}`)
      return supportJson(
        { error: 'Safe support reactivation is currently available only for an unambiguous WealthCharts account.', gate: 'provider_not_supported' },
        { status: 409 },
      )
    }
    const externalAccountId = String(account.externalAccountId ?? '').trim()
    const externalUserId = String(account.externalUserId ?? '').trim()
    const expectedExternalUserId = wcUserIdForLocalUser(account.userId)
    const identityValid = externalAccountId
      && String(account.volumetricaAccountId ?? '').trim() === `wealthcharts:${externalAccountId}`
      && externalUserId === expectedExternalUserId
    if (!identityValid) {
      await audit('denied', 'ambiguous_vendor_identity')
      return supportJson(
        { error: 'The stored WealthCharts identity is missing or inconsistent. Escalate to an admin.', gate: 'provider_not_supported' },
        { status: 409 },
      )
    }
    if (!owner) {
      await audit('failure', 'owner_not_found')
      return supportJson({ error: 'The account owner could not be resolved. Escalate to an admin.' }, { status: 409 })
    }

    const standing = await userHasChargebackOrFraudFlag(owner.id)
    if (owner.caseFrozenAt != null || standing.flagged) {
      await audit('denied', `account_standing_blocked:${[...(standing.signals ?? []), ...(owner.caseFrozenAt ? ['case_frozen'] : [])].join(',')}`)
      return supportJson(
        { error: 'This trader has an active case, refund, chargeback, purchase, or standing hold. Escalate to an admin.', gate: 'account_standing_blocked' },
        { status: 409 },
      )
    }

    const localGuards = await getSupportWealthchartsReactivationGuards({
      accountId: account.id,
      userId: account.userId,
    })
    if (localGuards.refunded) {
      await audit('denied', 'account_refunded')
      return supportJson({ error: 'A refunded account cannot be reactivated by support.', gate: 'account_refunded' }, { status: 409 })
    }
    if (localGuards.evaluationExpired) {
      await audit('denied', 'evaluation_expired')
      return supportJson({ error: 'This evaluation was disabled by the 25-day expiry policy and cannot be reactivated here.', gate: 'evaluation_expired' }, { status: 409 })
    }
    if (localGuards.terminalFailure) {
      await audit('denied', 'terminal_failure_evidence')
      return supportJson(
        { error: 'This account has durable failure or breach evidence. Support cannot override it.', gate: 'terminal_account' },
        { status: 409 },
      )
    }
    if (localGuards.payoutInFlight) {
      await audit('denied', 'payout_in_flight')
      return supportJson({ error: 'This account has a payout in flight. Escalate before changing its trading status.', gate: 'payout_in_flight' }, { status: 409 })
    }
    if (localGuards.nonTradingLifecycle) {
      await audit('denied', 'non_trading_lifecycle_evidence')
      return supportJson(
        { error: 'This account has pass, activation, provisioning, or other non-trading lifecycle evidence. Use the matching lifecycle repair instead.', gate: 'lifecycle_state_conflict' },
        { status: 409 },
      )
    }
    if (localGuards.inactivityClosed) {
      await audit('denied', 'inactivity_closed')
      return supportJson(
        { error: 'This account has a durable inactivity closure and cannot be reactivated through the false-disable correction.', gate: 'inactivity_closed' },
        { status: 409 },
      )
    }
    const exactAccountType = account.accountType === 'evaluation'
      ? 'evaluation'
      : account.accountType === 'funded'
        ? 'funded'
        : null
    if (!exactAccountType) {
      await audit('denied', `unsupported_account_type:${account.accountType}`)
      return supportJson(
        { error: 'Only ordinary WealthCharts evaluation or funded accounts can be reactivated here.', gate: 'lifecycle_state_conflict' },
        { status: 409 },
      )
    }
    const expectedExposureAttestation = supportWcExposureAttestation(externalAccountId)
    if (exposureAttestation !== expectedExposureAttestation) {
      await audit('denied', 'exposure_attestation_required')
      return supportJson(
        {
          error: `After checking ${externalAccountId} in WealthCharts Broker Portfolio and cancelling every pending order, enter this exact confirmation: ${expectedExposureAttestation}`,
          gate: 'exposure_attestation_required',
          expectedAttestation: expectedExposureAttestation,
        },
        { status: 400 },
      )
    }

    let postLeaseSeatReactivationRequired = false
    const leased = await withSupportWealthchartsReactivationLease(externalAccountId, async () => {
    let live = await getWcAccount(externalAccountId).catch(() => null)
    if (!live) {
      await audit('failure', 'vendor_read_failed:transport_error')
      return supportJson(
        { error: 'WealthCharts did not return the current account state. Nothing was changed.', gate: 'provider_evidence_unusable' },
        { status: 502 },
      )
    }
    if (!live.success) {
      await audit('failure', `vendor_read_failed:${live.status}:${live.message}`)
      return supportJson(
        { error: 'WealthCharts did not return the current account state. Nothing was changed.', gate: 'provider_evidence_unusable' },
        { status: 502 },
      )
    }
    let initialVendorStatus = exactWealthchartsAccountStatus(live, externalAccountId)
    const pendingIntent = await getSupportWealthchartsPendingReactivationIntentForAccount(
      account.id,
    ).catch(() => undefined)
    if (pendingIntent === undefined) {
      await audit('failure', 'pending_reactivation_intent_unreadable')
      return supportJson(
        { error: 'A prior WealthCharts reactivation intent could not be checked. Nothing was changed.', gate: 'manual_reconciliation_required' },
        { status: 503 },
      )
    }
    if (pendingIntent) {
      const recovered = await reconcileSupportWealthchartsReactivationIntentUnderLease(
        pendingIntent,
      )
      if (recovered.kind === 'recovered') {
        postLeaseSeatReactivationRequired = true
        await audit('success', `recovered_prior_vendor_intent:${pendingIntent.id}:${recovered.status}`)
        return supportJson({
          success: true,
          accountId: account.id,
          provider: 'wealthcharts',
          status: recovered.status,
          bufferUsd: recovered.bufferUsd,
          message: 'A prior interrupted WealthCharts reactivation was safely recovered from its durable operation record.',
        })
      }
      if (recovered.kind === 'retry' || recovered.kind === 'manual' || recovered.kind === 'none') {
        await audit('failure', `prior_vendor_intent_${recovered.kind}:${'reason' in recovered ? recovered.reason : 'changed'}`)
        return supportJson(
          { error: 'A prior WealthCharts reactivation is still being reconciled. Escalate if the automatic recovery rail does not clear it.', gate: 'manual_reconciliation_required' },
          { status: 503 },
        )
      }

      live = await getWcAccount(externalAccountId).catch(() => null)
      initialVendorStatus = exactWealthchartsAccountStatus(live, externalAccountId)
    }
    if (initialVendorStatus !== 'disabled') {
      await audit('denied', `vendor_not_disabled_or_identity_mismatch:${initialVendorStatus || 'unknown'}`)
      return supportJson(
        { error: 'WealthCharts does not report this account as disabled. Escalate the state mismatch.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }

    const verifiedPrefix = await getFreshVerifiedWealthchartsStreamCursor()
      .catch(() => null)
    const endCursor = String(verifiedPrefix?.cursor ?? '').trim()
    const prefixVerifiedAt = Date.parse(String(verifiedPrefix?.verifiedAt ?? ''))
    const endCursorMs = Number(endCursor.split('-', 1)[0])
    if (
      !verifiedPrefix
      || !endCursor
      || !Number.isFinite(prefixVerifiedAt)
      || Date.now() - prefixVerifiedAt > VERIFIED_PREFIX_MAX_AGE_MS
      || prefixVerifiedAt > Date.now() + RISK_FRAME_MAX_FUTURE_SKEW_MS
      || !Number.isFinite(endCursorMs)
      || endCursorMs > Date.now() + RISK_FRAME_MAX_FUTURE_SKEW_MS
      || compareWealthchartsEvidenceCursors(endCursor, endCursor) == null
    ) {
      await audit('denied', 'provider_evidence_unusable:stream_prefix_unverified')
      return supportJson(
        { error: 'The complete WealthCharts stream boundary could not be verified. Wait for the provider feed to sync.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }

    let accountAdded: Awaited<ReturnType<typeof getWealthchartsAccountIngestLowerBound>>
    let accountCheckpoint: Awaited<ReturnType<typeof getWealthchartsAccountEvidenceCheckpoint>>
    try {
      [accountAdded, accountCheckpoint] = await Promise.all([
        getWealthchartsAccountIngestLowerBound(externalAccountId),

        getWealthchartsAccountEvidenceCheckpoint(externalAccountId).catch(() => null),
      ])
    } catch {
      await audit('denied', 'provider_evidence_unusable:account_boundary_unreadable')
      return supportJson(
        { error: 'The WealthCharts account history boundary could not be verified. Nothing was changed.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }
    const startCursor = String(accountAdded?.cursor ?? '').trim()
    const cursorOrder = startCursor && endCursor
      ? compareWealthchartsEvidenceCursors(startCursor, endCursor)
      : null
    if (
      accountAdded?.source !== 'provider_account_added_event'
      || cursorOrder == null
      || cursorOrder >= 0
    ) {
      await audit('denied', 'provider_evidence_unusable:account_added_boundary_unverified')
      return supportJson(
        { error: 'A complete beginning-of-history WealthCharts boundary is unavailable. Nothing was changed.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }
    const continuity = wealthchartsContinuityProvesWindow(
      accountCheckpoint,
      startCursor,
      endCursor,
      {
        watermark: verifiedPrefix.continuousSinceCursor
          ?? verifiedPrefix.retainedFirstCursor,
        prefix: endCursor,
      },
    )
    if (!continuity.proven) {
      await audit('denied', 'provider_evidence_unusable:stream_continuity_gap')
      return supportJson(
        { error: 'The WealthCharts fill stream is not proven continuous for this account. Nothing was changed.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }

    let riskFrame: Awaited<ReturnType<typeof getSupportWealthchartsReactivationRiskFrame>>
    let evidenceIntegrity: Awaited<ReturnType<
      typeof getSupportWealthchartsReactivationEvidenceIntegrity
    >>
    let ledgerFills: Awaited<ReturnType<
      typeof getSupportWealthchartsReactivationLedgerFills
    >>
    try {
      [
        riskFrame,
        evidenceIntegrity,
        ledgerFills,
      ] = await Promise.all([
        getSupportWealthchartsReactivationRiskFrame(externalAccountId, endCursor),
        getSupportWealthchartsReactivationEvidenceIntegrity({
          externalAccountId,
          startCursor,
          endCursor,
          accountAddedObservedAt: accountAdded.observedAt,
        }),
        getSupportWealthchartsReactivationLedgerFills({
          externalAccountId,
          startExclusiveCursor: startCursor,
          endInclusiveCursor: endCursor,
        }),
      ])
    } catch {
      await audit('denied', 'provider_evidence_unusable:ledger_read_failed')
      return supportJson(
        { error: 'The complete WealthCharts position ledger could not be read. Nothing was changed.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }
    const integrityIssueCount = Object.values(evidenceIntegrity)
      .reduce((total, value) => total + value, 0)
    if (integrityIssueCount !== 0) {
      await audit(
        'denied',
        `provider_evidence_unusable:history_integrity:${JSON.stringify(evidenceIntegrity)}`,
      )
      return supportJson(
        { error: 'WealthCharts has a pre-account, cursorless, post-prefix, or quarantine evidence gap. Nothing was changed.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }
    if (ledgerFills.length >= SUPPORT_WC_FILL_LEDGER_LIMIT) {
      await audit('denied', `provider_evidence_unusable:fill_ledger_truncated:${ledgerFills.length}`)
      return supportJson(
        { error: 'The WealthCharts position ledger hit its safety limit and cannot prove flatness. Nothing was changed.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }
    const now = Date.now()
    const ledgerRowsBounded = ledgerFills.every((fill) => {
      const fillCursor = String(fill.redisMessageId ?? '').trim()
      const afterStart = compareWealthchartsEvidenceCursors(startCursor, fillCursor)
      const atOrBeforeEnd = compareWealthchartsEvidenceCursors(fillCursor, endCursor)
      const fillTime = Date.parse(String(fill.fillTime ?? ''))
      return fill.executionTimeVerified === true
        && afterStart != null
        && afterStart < 0
        && atOrBeforeEnd != null
        && atOrBeforeEnd <= 0
        && Number.isFinite(fillTime)
        && fillTime <= now + RISK_FRAME_MAX_FUTURE_SKEW_MS
    })
    const positionScan = scanWealthchartsProviderTradeIntervals(account.id, ledgerFills)
    if (!ledgerRowsBounded || !positionScan.complete) {
      await audit(
        'denied',
        `provider_evidence_unusable:position_ledger_incomplete:issues=${positionScan.issues.length}`,
      )
      return supportJson(
        { error: 'The WealthCharts UUID fill ledger is incomplete, so flatness cannot be proven. Nothing was changed.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }
    if (positionScan.openPositions.length !== 0) {
      await audit('denied', `open_positions:${positionScan.openPositions.length}`)
      return supportJson(
        { error: 'The verified WealthCharts fill ledger still has an open position. It cannot be reactivated here.', gate: 'open_positions' },
        { status: 409 },
      )
    }

    const observedAt = Date.parse(String(riskFrame?.observedAt ?? ''))
    if (
      !riskFrame
      || !riskFrame.redisMessageId
      || !riskFrame.providerPayloadPresent
      || !Number.isFinite(observedAt)
    ) {
      await audit('denied', 'provider_evidence_unusable:no_single_provider_frame')
      return supportJson(
        { error: 'No usable single-event WealthCharts risk frame is available. Escalate to an admin.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }
    const frameAfterStart = compareWealthchartsEvidenceCursors(
      startCursor,
      riskFrame.redisMessageId,
    )
    const frameAtOrBeforeEnd = compareWealthchartsEvidenceCursors(
      riskFrame.redisMessageId,
      endCursor,
    )
    if (
      frameAfterStart == null
      || frameAfterStart >= 0
      || frameAtOrBeforeEnd == null
      || frameAtOrBeforeEnd > 0
    ) {
      await audit('denied', 'provider_evidence_unusable:risk_frame_outside_verified_window')
      return supportJson(
        { error: 'The coherent WealthCharts risk frame is outside the verified stream window. Nothing was changed.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }
    const frameCursorMs = Number(riskFrame.redisMessageId.split('-', 1)[0])
    const disabledAtMs = Date.parse(String(account.updatedAt ?? ''))
    if (
      !Number.isFinite(frameCursorMs)
      || frameCursorMs > now + RISK_FRAME_MAX_FUTURE_SKEW_MS
    ) {
      await audit('denied', `snapshot_future:cursor=${riskFrame.redisMessageId}`)
      return supportJson(
        { error: 'The latest WealthCharts risk frame is too far in the future to trust. Escalate to an admin.', gate: 'snapshot_future' },
        { status: 409 },
      )
    }

    if (
      !Number.isFinite(disabledAtMs)
      || endCursorMs < disabledAtMs
    ) {
      await audit(
        'denied',
        `provider_evidence_unusable:disable_boundary_uncovered:frame=${frameCursorMs}:disabled=${disabledAtMs}:prefix=${endCursorMs}`,
      )
      return supportJson(
        { error: 'The verified WealthCharts stream does not cover this account’s local disable boundary. Nothing was changed.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }
    const postFrameFillCount = ledgerFills.filter((fill) =>
      compareWealthchartsEvidenceCursors(
        riskFrame.redisMessageId,
        String(fill.redisMessageId ?? ''),
      ) === -1,
    ).length
    if (postFrameFillCount !== 0) {
      await audit('denied', `provider_evidence_unusable:post_frame_fills:${postFrameFillCount}`)
      return supportJson(
        { error: 'A WealthCharts fill arrived after the last coherent risk frame, so its liquidation floor is not current enough to use. Nothing was changed.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }
    const riskHistory = await getSupportWealthchartsReactivationRiskHistory({
      externalAccountId,
      startExclusiveCursor: startCursor,
      frameCursor: riskFrame.redisMessageId,
      endInclusiveCursor: endCursor,
    }).catch(() => null)
    if (!riskHistory) {
      await audit('denied', 'provider_evidence_unusable:risk_history_unreadable')
      return supportJson(
        { error: 'The WealthCharts risk lifecycle history could not be verified. Nothing was changed.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }

    const attestedAmbiguousTerminalCount = riskHistory.ambiguousTerminalArtifactCount
    if (riskHistory.hardTerminalEventCount !== 0) {
      await audit('denied', `terminal_provider_lifecycle_history:${riskHistory.hardTerminalEventCount}`)
      return supportJson(
        { error: 'WealthCharts has non-artifact terminal lifecycle evidence. Support cannot override it.', gate: 'terminal_account' },
        { status: 409 },
      )
    }
    if (riskHistory.breachedFrameCount !== 0) {
      await audit('denied', `terminal_provider_threshold_history:${riskHistory.breachedFrameCount}`)
      return supportJson(
        { error: 'A verified WealthCharts balance or equity frame reached its same-event liquidation floor. Support cannot override it.', gate: 'terminal_account' },
        { status: 409 },
      )
    }
    if (riskHistory.unassessableBalanceFrameCount !== 0) {
      await audit(
        'denied',
        `provider_evidence_unusable:unassessable_balance_history:${riskHistory.unassessableBalanceFrameCount}`,
      )
      return supportJson(
        { error: 'At least one WealthCharts balance event lacked same-event balance, equity, or liquidation-floor evidence. Nothing was changed.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }
    if (riskHistory.postFrameSnapshotCount !== 0) {
      await audit('denied', `provider_evidence_unusable:post_frame_snapshots:${riskHistory.postFrameSnapshotCount}`)
      return supportJson(
        { error: 'A provider lifecycle or balance event arrived after the last coherent risk frame. Wait for a newer complete frame or escalate.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }
    const blowupLatched = await wealthchartsBlowupLatched(externalAccountId).catch(() => null)
    if (blowupLatched == null) {
      await audit('denied', 'provider_evidence_unusable:blowup_latch_read_failed')
      return supportJson(
        { error: 'The durable WealthCharts drawdown state could not be verified. Nothing was changed.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }
    if (blowupLatched) {
      await audit('denied', 'drawdown_latched')
      return supportJson(
        { error: 'A durable WealthCharts drawdown latch exists. Support cannot override it.', gate: 'drawdown_latched' },
        { status: 409 },
      )
    }

    const floor = finite(riskFrame.liquidationThreshold)
    const liveBalance = finite(live?.data?.current_balance)
    const sampledBalance = finite(riskFrame.balance)
    const sampledEquity = finite(riskFrame.equity)
    if (
      floor == null
      || floor <= 0
      || liveBalance == null
      || sampledBalance == null
      || sampledEquity == null
    ) {
      await audit('denied', 'provider_evidence_unusable:incomplete_single_frame')
      return supportJson(
        { error: 'The latest complete WealthCharts risk frame did not carry usable balance, equity, and liquidation floor values. Nothing was changed.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }

    if (Math.abs(liveBalance - sampledBalance) > 0.005) {
      await audit(
        'denied',
        `provider_evidence_unusable:live_frame_balance_mismatch:live=${liveBalance}:frame=${sampledBalance}`,
      )
      return supportJson(
        { error: 'The live WealthCharts balance does not match the latest coherent risk frame, so its liquidation floor cannot be trusted. Nothing was changed.', gate: 'provider_evidence_unusable' },
        { status: 409 },
      )
    }

    const riskValue = Math.min(liveBalance, sampledBalance, sampledEquity)
    const bufferUsd = riskValue - floor
    if (bufferUsd < MIN_BUFFER_USD) {
      await audit('denied', `drawdown_buffer:${bufferUsd.toFixed(2)}`)
      return supportJson(
        { error: `The verified balance is only $${bufferUsd.toFixed(2)} above the liquidation floor; at least $${MIN_BUFFER_USD} is required.`, gate: 'drawdown_buffer' },
        { status: 409 },
      )
    }

    const agreementMissing =
      account.accountType === 'funded' && !localGuards.agreementCovered
    const lineageBasis = account.splitBasisAt ?? account.createdAt ?? null
    const lineageBasisMs = lineageBasis == null ? NaN : Date.parse(lineageBasis)

    const resolvedStatus = agreementMissing && !Number.isFinite(lineageBasisMs)
      ? 'awaiting_agreement'
      : resolveCreatedAccountStatus('active', {
          requiresAgreement: agreementMissing,
          splitBasisAt: account.splitBasisAt ?? null,
          createdAt: account.createdAt ?? null,
        })
    const reactivationStatus: 'active' | 'awaiting_agreement' =
      resolvedStatus === 'awaiting_agreement' ? 'awaiting_agreement' : 'active'
    const intentToken = supportWealthchartsReactivationIntentToken({
      accountType: exactAccountType,
      reactivationStatus,
      balance: sampledBalance,
      equity: sampledEquity,
      liquidationFloor: floor,
    })

    let attestationId: string
    try {
      attestationId = await claimSupportAccountActionAttestationStrict({
        action: 'support.wc_account_reactivate',
        actorUserId: actor.id,
        actorEmail: actor.email ?? null,
        targetUserId: account.userId,
        targetAccountId: account.id,
        externalAccountId,
        externalUserId,
        evidenceCursor: endCursor,
        attestationText: exposureAttestation,
        reason,
      })
    } catch {
      await audit('failure', 'strict_exposure_attestation_persist_failed')
      return supportJson(
        { error: 'The required WealthCharts exposure attestation could not be durably recorded. Nothing was changed.', gate: 'attestation_unavailable' },
        { status: 503 },
      )
    }
    const finishAttestation = async (
      state: 'denied' | 'failed',
      outcome: string,
    ): Promise<boolean> => completeSupportAccountActionAttestationStrict({
      id: attestationId,
      state,
      outcome,
    }).then(() => true).catch(() => false)
    const finishAttestationResponse = async (
      state: 'denied' | 'failed',
      outcome: string,
      response: Response,
    ): Promise<Response> => {
      if (await finishAttestation(state, outcome)) return response
      await audit('failure', `strict_exposure_attestation_finalize_failed:${outcome}`)
      return supportJson(
        { error: 'The WealthCharts action was contained, but its strict attestation state could not be finalized. Escalate for manual reconciliation.', gate: 'manual_reconciliation_required' },
        { status: 503 },
      )
    }
    const readAttestationState = () =>
      readSupportWealthchartsReactivationAttestationStateExact({
        id: attestationId,
        actorUserId: actor.id,
        actorEmail: actor.email ?? null,
        userId: account.userId,
        accountId: account.id,
        externalAccountId,
        externalUserId,
        evidenceCursor: endCursor,
        attestationText: exposureAttestation,
      }).catch(() => null)
    const containExactNonLiveAfterEnable = async (
      reasonCode: string,
    ): Promise<Response> => {

      const beforeDisable = await readSupportWealthchartsReactivationStateExact({
        accountId: account.id,
        userId: account.userId,
        externalAccountId,
        externalUserId,
      }).catch(() => null)
      if (
        beforeDisable?.kind !== 'matching'
        || beforeDisable.status === 'active'
        || beforeDisable.status === 'awaiting_agreement'
      ) {
        await audit(
          'failure',
          `${reasonCode}:compensation_authority_${
            beforeDisable?.kind === 'matching'
              ? `live_${beforeDisable.status}`
              : beforeDisable?.kind ?? 'unreadable'
          }`,
        )
        return supportJson(
          { error: 'The WealthCharts enable needs manual reconciliation because exact non-live local ownership could not be reconfirmed. The durable intent remains open.', gate: 'manual_reconciliation_required' },
          { status: 503 },
        )
      }

      const disabled = await modifyWcAccountWithLeaseHeld(
        externalAccountId,
        { accountStatus: 'disabled' },
      ).catch(() => null)
      const confirmation = await getWcAccount(externalAccountId).catch(() => null)
      const confirmedDisabled = exactWealthchartsAccountStatus(
        confirmation,
        externalAccountId,
      ) === 'disabled'
      if (!confirmedDisabled) {
        await audit(
          'failure',
          `${reasonCode}:compensation_unconfirmed:put=${disabled?.success === true}`,
        )
        return supportJson(
          { error: 'The local WealthCharts authority became non-live, but vendor disable could not be confirmed. Escalate immediately; the durable intent remains open.', gate: 'manual_reconciliation_required' },
          { status: 503 },
        )
      }

      const outcome = `${reasonCode}:contained_disabled:local_${beforeDisable.status}`
      await audit('failure', outcome)
      return finishAttestationResponse(
        'failed',
        outcome,
        supportJson(
          { error: 'The local account changed before reactivation could commit. WealthCharts was confirmed disabled again; nothing remains tradeable from this attempt.', gate: 'reactivation_conflict_contained' },
          { status: 409 },
        ),
      )
    }

    const intentRecorded = await markSupportWealthchartsReactivationVendorIntentExact({
      id: attestationId,
      actorUserId: actor.id,
      actorEmail: actor.email ?? null,
      userId: account.userId,
      accountId: account.id,
      externalAccountId,
      externalUserId,
      evidenceCursor: endCursor,
      attestationText: exposureAttestation,
      intentToken,
    }).catch(() => false)
    if (!intentRecorded) {
      await audit('failure', 'durable_vendor_enable_intent_persist_failed')
      return finishAttestationResponse(
        'failed',
        'durable_vendor_enable_intent_persist_failed',
        supportJson(
          { error: 'The durable WealthCharts enable intent could not be recorded. Nothing was changed.', gate: 'attestation_unavailable' },
          { status: 503 },
        ),
      )
    }

    const [finalBlowupLatched, finalVendor] = await Promise.all([
      wealthchartsBlowupLatched(externalAccountId).catch(() => null),
      getWcAccount(externalAccountId).catch(() => null),
    ])
    const finalVendorStatus = exactWealthchartsAccountStatus(finalVendor, externalAccountId)
    const finalVendorBalance = finite(finalVendor?.data?.current_balance)
    if (
      finalBlowupLatched == null
      || finalBlowupLatched
      || finalVendorStatus !== 'disabled'
      || finalVendorBalance == null
      || Math.abs(finalVendorBalance - sampledBalance) > 0.005
    ) {
      await audit(
        'denied',
        `provider_evidence_changed_before_enable:status=${finalVendorStatus || 'unverified'}:balance=${finalVendorBalance ?? 'unverified'}:latch=${finalBlowupLatched}`,
      )
      return finishAttestationResponse(
        'denied',
        'provider_evidence_changed_before_enable',
        supportJson(
          { error: 'The WealthCharts disabled status, balance, or drawdown state changed during verification. Retry so the newest state is assessed.', gate: 'provider_evidence_changed' },
          { status: 409 },
        ),
      )
    }
    const finalVerifiedPrefix = await getFreshVerifiedWealthchartsStreamCursor()
      .catch(() => null)
    const finalCursor = String(finalVerifiedPrefix?.cursor ?? '').trim()
    const finalCursorOrder = compareWealthchartsEvidenceCursors(finalCursor, endCursor)
    let finalDeltaClean = false
    let finalAdvancedRevalidationClean = true
    let verifiedPrefixForEnable = finalVerifiedPrefix
    if (finalCursorOrder === 0) {
      finalDeltaClean = true
    } else if (finalCursorOrder === 1 && finalVerifiedPrefix) {
      const finalContinuity = wealthchartsContinuityProvesWindow(
        null,
        endCursor,
        finalCursor,
        {
          watermark: finalVerifiedPrefix.continuousSinceCursor
            ?? finalVerifiedPrefix.retainedFirstCursor,
          prefix: finalCursor,
        },
      )
      if (finalContinuity.proven) {
        const delta = await getSupportWealthchartsReactivationEvidenceDelta({
          externalAccountId,
          startExclusiveCursor: endCursor,
          endInclusiveCursor: finalCursor,
        }).catch(() => null)
        finalDeltaClean = delta != null
          && delta.snapshotCount === 0
          && delta.fillCount === 0
          && delta.quarantineGapCount === 0
        if (finalDeltaClean) {

          const [stabilizedPrefix, stabilizedLatch, stabilizedVendor] = await Promise.all([
            getFreshVerifiedWealthchartsStreamCursor().catch(() => null),
            wealthchartsBlowupLatched(externalAccountId).catch(() => null),
            getWcAccount(externalAccountId).catch(() => null),
          ])
          const stabilizedVendorStatus = exactWealthchartsAccountStatus(
            stabilizedVendor,
            externalAccountId,
          )
          const stabilizedVendorBalance = finite(stabilizedVendor?.data?.current_balance)
          finalAdvancedRevalidationClean =
            String(stabilizedPrefix?.cursor ?? '').trim() === finalCursor
            && stabilizedLatch === false
            && stabilizedVendorStatus === 'disabled'
            && stabilizedVendorBalance != null
            && Math.abs(stabilizedVendorBalance - sampledBalance) <= 0.005
          if (finalAdvancedRevalidationClean) verifiedPrefixForEnable = stabilizedPrefix
        }
      }
    }
    const finalPrefixVerifiedAt = Date.parse(String(verifiedPrefixForEnable?.verifiedAt ?? ''))
    const finalCursorMs = Number(finalCursor.split('-', 1)[0])
    if (
      !verifiedPrefixForEnable
      || !Number.isFinite(finalPrefixVerifiedAt)
      || Date.now() - finalPrefixVerifiedAt > VERIFIED_PREFIX_MAX_AGE_MS
      || finalPrefixVerifiedAt > Date.now() + RISK_FRAME_MAX_FUTURE_SKEW_MS
      || !Number.isFinite(finalCursorMs)
      || finalCursorMs > Date.now() + RISK_FRAME_MAX_FUTURE_SKEW_MS
      || !finalDeltaClean
      || !finalAdvancedRevalidationClean
    ) {
      await audit(
        'denied',
        `provider_evidence_changed_before_enable:cursor=${finalCursor || 'unverified'}:status=${finalVendorStatus || 'unverified'}:balance=${finalVendorBalance ?? 'unverified'}:latch=${finalBlowupLatched}`,
      )
      return finishAttestationResponse(
        'denied',
        'provider_evidence_changed_before_enable',
        supportJson(
          { error: 'The WealthCharts cursor, disabled status, balance, or drawdown state changed during verification. Retry so the newest state is assessed before enable.', gate: 'provider_evidence_changed' },
          { status: 409 },
        ),
      )
    }

    const enabled = await modifyWcAccountWithLeaseHeld(
      externalAccountId,
      { accountStatus: 'enabled' },
    )
      .catch(() => null)
    let finalStatus = reactivationStatus
    let convergedConcurrentWinner = false
    let skipLocalCas = false
    if (!enabled?.success) {

      const [current, vendorAfter] = await Promise.all([
        readSupportWealthchartsReactivationStateExact({
          accountId: account.id,
          userId: account.userId,
          externalAccountId,
          externalUserId,
        }).catch(() => null),
        getWcAccount(externalAccountId).catch(() => null),
      ])
      const vendorAfterStatus = exactWealthchartsAccountStatus(
        vendorAfter,
        externalAccountId,
      )
      const vendorAfterBalance = finite(vendorAfter?.data?.current_balance)
      const enableFailure = enabled
        ? `failed:${enabled.status}:${enabled.message}`
        : 'transport_error'
      if (!current || !vendorAfterStatus) {
        await audit('failure', `vendor_enable_${enableFailure}:reconciliation_unreadable`)
        return finishAttestationResponse(
          'failed',
          `vendor_enable_${enableFailure}:reconciliation_unreadable`,
          supportJson(
            { error: 'The WealthCharts enable result is ambiguous and its exact local/provider state could not be reconciled. Escalate immediately.', gate: 'manual_reconciliation_required' },
            { status: 503 },
          ),
        )
      }
      if (current.kind !== 'matching') {
        await audit('failure', `vendor_enable_${enableFailure}:local_${current.kind}:vendor_${vendorAfterStatus}`)
        return supportJson(
          { error: 'The local WealthCharts identity changed during an ambiguous enable. Escalate immediately; the durable intent remains open and no compensating mutation was attempted.', gate: 'manual_reconciliation_required' },
          { status: 503 },
        )
      }
      if (current.status === 'active' || current.status === 'awaiting_agreement') {

        const winnerVendor = await getWcAccount(externalAccountId).catch(() => null)
        const winnerVendorStatus = exactWealthchartsAccountStatus(
          winnerVendor,
          externalAccountId,
        )
        const winnerVendorBalance = finite(winnerVendor?.data?.current_balance)
        if (
          vendorAfterStatus !== 'enabled'
          || vendorAfterBalance == null
          || Math.abs(vendorAfterBalance - sampledBalance) > 0.005
          || winnerVendorStatus !== 'enabled'
          || winnerVendorBalance == null
          || Math.abs(winnerVendorBalance - sampledBalance) > 0.005
        ) {
          await audit('failure', `vendor_enable_${enableFailure}:local_${current.status}:vendor_${vendorAfterStatus}`)
          return finishAttestationResponse(
            'failed',
            `vendor_enable_${enableFailure}:live_state_mismatch`,
            supportJson(
              { error: 'The local account is live but WealthCharts did not confirm the exact enabled balance. Escalate immediately.', gate: 'manual_reconciliation_required' },
              { status: 503 },
            ),
          )
        }
        finalStatus = current.status
        convergedConcurrentWinner = true
        skipLocalCas = true
      } else if (current.status === 'disabled' && vendorAfterStatus === 'disabled') {
        await audit('failure', `vendor_enable_${enableFailure}:verified_disabled`)
        return finishAttestationResponse(
          'failed',
          `vendor_enable_${enableFailure}:verified_disabled`,
          supportJson(
            { error: 'WealthCharts did not enable the account and an exact read verified it remains disabled. Nothing local was changed.', gate: 'provider_enable_failed' },
            { status: 502 },
          ),
        )
      } else if (current.status === 'disabled' && vendorAfterStatus === 'enabled') {

        if (
          vendorAfterBalance == null
          || Math.abs(vendorAfterBalance - sampledBalance) > 0.005
        ) {
          return containExactNonLiveAfterEnable(
            `vendor_enable_${enableFailure}:enabled_balance_mismatch`,
          )
        }
      } else if (vendorAfterStatus === 'enabled') {
        return containExactNonLiveAfterEnable(
          `vendor_enable_${enableFailure}:local_${current.status}`,
        )
      } else {
        await audit('failure', `vendor_enable_${enableFailure}:local_${current.status}:vendor_${vendorAfterStatus}`)
        return finishAttestationResponse(
          'failed',
          `vendor_enable_${enableFailure}:local_${current.status}:vendor_${vendorAfterStatus}`,
          supportJson(
            { error: 'The ambiguous WealthCharts enable resolved to an unsupported provider/local state combination. Escalate immediately.', gate: 'manual_reconciliation_required' },
            { status: 503 },
          ),
        )
      }
    }

    let casError: unknown = null
    if (skipLocalCas) {
      const finalizedConcurrentClaim = await finishAttestation(
        'denied',
        `converged_concurrent_winner:${finalStatus}`,
      )
      if (!finalizedConcurrentClaim) {
        await audit('failure', 'strict_exposure_attestation_finalize_failed:concurrent_winner')
        return supportJson(
          { error: 'A concurrent reactivation won, but this request’s strict attestation could not be finalized. Escalate for manual reconciliation.', gate: 'manual_reconciliation_required' },
          { status: 503 },
        )
      }
    }
    const localWon = skipLocalCas
      ? true
      : await reactivateSupportWealthchartsAccountExact({
          accountId: account.id,
          userId: account.userId,
          externalAccountId,
          externalUserId,
          accountType: exactAccountType,
          reactivationStatus,
          actorUserId: actor.id,
          actorEmail: actor.email ?? null,
          attestationId,
          evidenceCursor: endCursor,
          attestationText: exposureAttestation,
          intentToken,
        }).catch((error) => {
          casError = error
          return false
        })
    if (!localWon) {
      const [current, attestationState] = await Promise.all([
        readSupportWealthchartsReactivationStateExact({
          accountId: account.id,
          userId: account.userId,
          externalAccountId,
          externalUserId,
        }).catch(() => null),
        readAttestationState(),
      ])
      if (!current) {

        await audit('failure', `account_changed:reread_failed:cas_error=${casError != null}`)
        return supportJson(
          { error: 'The local reactivation result could not be verified after the WealthCharts enable. Escalate immediately; the durable intent remains open.', gate: 'manual_reconciliation_required' },
          { status: 503 },
        )
      }
      if (
        current.kind === 'matching'
        && (current.status === 'active' || current.status === 'awaiting_agreement')
      ) {
        const winnerVendor = await getWcAccount(externalAccountId).catch(() => null)
        const winnerVendorStatus = exactWealthchartsAccountStatus(
          winnerVendor,
          externalAccountId,
        )
        const winnerVendorBalance = finite(winnerVendor?.data?.current_balance)
        if (
          winnerVendorStatus !== 'enabled'
          || winnerVendorBalance == null
          || Math.abs(winnerVendorBalance - sampledBalance) > 0.005
        ) {
          await audit('failure', `concurrent_winner_vendor_unconfirmed:${winnerVendorStatus || 'unknown'}`)
          return supportJson(
            { error: 'The concurrent local winner could not be matched to an exact enabled WealthCharts balance. Escalate immediately.', gate: 'manual_reconciliation_required' },
            { status: 503 },
          )
        }

        if (attestationState === 'claimed') {
          const finalized = await finishAttestation(
            'denied',
            `converged_concurrent_winner:${current.status}`,
          )
          if (!finalized) {
            return supportJson(
              { error: 'A concurrent reactivation won, but this request’s attestation could not be finalized. Escalate.', gate: 'manual_reconciliation_required' },
              { status: 503 },
            )
          }
        } else if (attestationState !== 'applied') {
          return supportJson(
            { error: 'The reactivation converged locally, but its exact attestation authority is unreadable. Escalate.', gate: 'manual_reconciliation_required' },
            { status: 503 },
          )
        }
        finalStatus = current.status
        convergedConcurrentWinner = true
      } else if (current.kind === 'matching') {
        return containExactNonLiveAfterEnable(
          `account_changed_after_enable:local_${current.status}:cas_error=${casError != null}`,
        )
      } else {

        await audit(
          'failure',
          `account_changed:${current.kind}${current.kind === 'identity_changed' ? `:${current.status}` : ''}`,
        )
        return supportJson(
          { error: 'The local WealthCharts identity changed during reactivation. Escalate immediately; the durable intent remains open and no compensating vendor mutation was attempted.', gate: 'manual_reconciliation_required' },
          { status: 503 },
        )
      }
    }

    postLeaseSeatReactivationRequired = true
    const warnings: string[] = []

    await audit(
      'success',
      `attestation="${exposureAttestation}" evidenceCursor=${endCursor} ambiguousTerminalEvents=${attestedAmbiguousTerminalCount} pinHolder=${pinHolder} status=${finalStatus} converged=${convergedConcurrentWinner} bufferUsd=${bufferUsd.toFixed(2)} warnings=${warnings.length} reason=${reason}`,
    )
    return supportJson({
      success: true,
      accountId: account.id,
      provider: 'wealthcharts',
      status: finalStatus,
      bufferUsd,
      message: finalStatus === 'awaiting_agreement'
        ? `WealthCharts account restored with $${bufferUsd.toFixed(2)} above its current liquidation floor. It remains gated until the trader signs the Account Agreement. No balance or risk settings were changed.`
        : `WealthCharts account reactivated with $${bufferUsd.toFixed(2)} above its current liquidation floor. No balance or risk settings were changed.`,
      ...(warnings.length ? { warnings } : {}),
    })
    })
    if (!leased.acquired) {
      await audit('denied', 'reactivation_already_in_progress')
      return supportJson(
        { error: 'Another reactivation is already in progress for this account. Wait for it to finish, then search again.', gate: 'reactivation_in_progress' },
        { status: 409 },
      )
    }
    if (postLeaseSeatReactivationRequired) {
      const warnings: string[] = []
      const seatEnabled = await reactivateWealthchartsSeatIfActive(account.userId)
        .catch(() => false)
      if (!seatEnabled) {
        warnings.push(
          'The account is restored, but the shared WealthCharts seat could not be confirmed enabled and remains queued for reconciliation.',
        )
        await audit('failure', 'post_commit_shared_seat_enable_unconfirmed')
      }
      const billingRefreshed = await refreshUserBillingState(account.userId)
        .then(() => true)
        .catch(() => false)
      if (!billingRefreshed) {
        warnings.push('Billing-state refresh needs an admin retry.')
      }
      if (warnings.length && leased.value.ok) {
        const payload = await leased.value.clone().json().catch(() => null)
        if (payload && typeof payload === 'object') {
          return supportJson({ ...payload, warnings }, { status: leased.value.status })
        }
      }
    }
    return leased.value
  } catch (error: any) {
    console.error('[SupportWcReactivate] failed:', error?.message || error)
    await audit('failure', error?.message || 'unknown_error')
    return supportJson(
      { error: redactSupportFreeText(error?.message) || 'Failed to reactivate account' },
      { status: 500 },
    )
  }
}
