import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  assertPayoutMoneyAuthoritySchemaReady,
  claimPayoutsForAiEval,
  findStuckCompleteEvals,
  findStuckConfirmedFraudEvals,
  setPayoutAiEvalFailure,
  claimPendingConfirmedFraudActionCommands,
  claimAndRequeueStrictDataGapDecisionCorrection,
  claimPendingPayoutDispatchCommands,
  getPayoutRequestById,
  markPayoutActionCommandApplied,
  markPayoutActionCommandSuperseded,
  schedulePayoutDispatchCommandRetry,
  releaseStalePayoutAiEvalLeases,
} from '@/lib/db'
import {
  runPayoutEvalAndPropose,
  applyStoredVerdict,
  applyConfirmedFraudActionCommand,
  repairRejectedConfirmedFraudOutbox,
  isPayoutAutoEvalEnabled,
  isConfirmedFraudAutoFinalizeEnabled,
  recoverConfirmedFraudRailConflictEscalations,
  retryPendingConfirmedFraudDenialEmails,
  isPayoutRailAutoSendEnabled,
} from '@/lib/payout-ai-pipeline'
import { releaseStaleReservations } from '@/lib/cost-tracker'
import { sql } from '@vercel/postgres'
import { PAYOUT_EVALUATOR_REVISION } from '@/lib/payout-evaluator-revision'
import {
  deliverPendingPayoutCustomerNotices,
} from '@/lib/payout-customer-notice-outbox'
import {
  deliverPendingKycTerminalSideEffects,
} from '@/lib/kyc-terminal-side-effects'
import {
  claimInvalidSnapshotStrictDataGapCorrection,
  markIrretrievablePayoutSnapshotsForSystemRemediation,
} from '@/lib/payout-restitution'

export const dynamic = 'force-dynamic'

export const maxDuration = 300

const PAYOUT_EVAL_BATCH_SIZE = 5

const PAYOUT_EVAL_CLAIM_BUDGET_MS = 240_000
const STUCK_VERDICT_BATCH_SIZE = 20

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  const cronStartedAt = Date.now()

  await assertPayoutMoneyAuthoritySchemaReady()

  const releasedEvalLeases = await releaseStalePayoutAiEvalLeases(20)
    .catch(err => {
      console.error('[cron/run-payout-evals] stale evaluator lease release failed:', err?.message)
      return []
    })

  const snapshotRemediations =
    await markIrretrievablePayoutSnapshotsForSystemRemediation(20).catch(err => {
      console.error(
        '[cron/run-payout-evals] snapshot remediation sweep failed:',
        err?.message,
      )
      return []
    })

  const invalidSnapshotDecisionCorrection =
    await claimInvalidSnapshotStrictDataGapCorrection(
      PAYOUT_EVALUATOR_REVISION,
    ).catch(err => {
      console.error(
        '[cron/run-payout-evals] invalid-snapshot strict data-gap correction failed:',
        err?.message,
      )
      return null
    })

  const customerNotices = await deliverPendingPayoutCustomerNotices(20)
    .catch(err => {
      console.error(
        '[cron/run-payout-evals] customer-notice outbox delivery failed:',
        err?.message,
      )
      return { claimed: 0, sent: 0, failed: 1, superseded: 0 }
    })

  const kycTerminalSideEffects = await deliverPendingKycTerminalSideEffects(20)
    .catch(err => {
      console.error(
        '[cron/run-payout-evals] KYC terminal side-effect delivery failed:',
        err?.message,
      )
      return { claimed: 0, completed: 0, failed: 1, superseded: 0 }
    })

  const fraudDenialEmails = await retryPendingConfirmedFraudDenialEmails(20).catch(err => {
    console.error("[cron/run-payout-evals] confirmed-fraud email retry failed [run-payout-evals/route.ts:106]")
    return { attempted: 0, sent: 0, failed: 1, skipped: 0 }
  })

  const fraudRailConflicts = await recoverConfirmedFraudRailConflictEscalations(20).catch(err => {
    console.error('[cron/run-payout-evals] confirmed-fraud rail-conflict recovery failed:', err?.message)
    return {
      active: -1,
      attempted: 0,
      escalated: 0,
      adminNotificationFailures: 1,
      discordNotificationFailures: 1,
    }
  })

  const origin = process.env.NEXT_PUBLIC_APP_URL || 'https://www.example.com'
  const fraudOutboxRepair = { found: 0, repaired: 0, failed: 0 }
  const stuckFraud = await findStuckConfirmedFraudEvals(20).catch(err => {
    console.error('[cron/run-payout-evals] fraud outbox-repair lookup failed:', err?.message)
    return []
  })
  fraudOutboxRepair.found = stuckFraud.length
  for (const payout of stuckFraud) {
    const ok = await repairRejectedConfirmedFraudOutbox(payout).catch(() => false)
    if (ok) fraudOutboxRepair.repaired++
    else fraudOutboxRepair.failed++
  }

  const fraudCommands = { claimed: 0, applied: 0, superseded: 0, retry: 0, skipped_flag_off: false }
  if (!isConfirmedFraudAutoFinalizeEnabled()) {
    fraudCommands.skipped_flag_off = true
  } else {
    const commandItems = await claimPendingConfirmedFraudActionCommands(20).catch(err => {
      console.error('[cron/run-payout-evals] fraud command claim failed:', err?.message)
      return []
    })
    fraudCommands.claimed = commandItems.length
    for (const item of commandItems) {
      const outcome = await applyConfirmedFraudActionCommand(item).catch(err => {
        console.error(`[cron/run-payout-evals] fraud command ${item.command.id} failed:`, err?.message)
        return 'retry' as const
      })
      if (outcome === 'applied') fraudCommands.applied++
      else if (outcome === 'superseded') fraudCommands.superseded++
      else fraudCommands.retry++
    }
  }

  const dispatchCommands = {
    claimed: 0,
    applied: 0,
    superseded: 0,
    retry: 0,
    enabled_rails: [] as string[],
  }
  const enabledDispatchRails: Array<'mercury' | 'wise'> = []
  if (isPayoutRailAutoSendEnabled('ach')) enabledDispatchRails.push('mercury')
  if (isPayoutRailAutoSendEnabled('wise')) enabledDispatchRails.push('wise')
  dispatchCommands.enabled_rails = enabledDispatchRails
  const paymentCommands = await claimPendingPayoutDispatchCommands({
    rails: enabledDispatchRails,
    limit: 5,
  }).catch(err => {
    console.error('[cron/run-payout-evals] payment dispatch command claim failed:', err?.message)
    return []
  })
  dispatchCommands.claimed = paymentCommands.length
  for (const command of paymentCommands) {
    const retry = async (reason: string, seconds = 120) => {
      await schedulePayoutDispatchCommandRetry(command.id, reason, seconds)
      dispatchCommands.retry++
    }
    const supersede = async (reason: string) => {
      await markPayoutActionCommandSuperseded(command.id, reason)
      dispatchCommands.superseded++
    }
    try {
      const payout = await getPayoutRequestById(command.payoutRequestId)
      if (!payout) {
        await supersede('payout row missing')
        continue
      }
      if (Number(payout.aiEvalGeneration ?? 0) !== command.evalGeneration) {
        await supersede(
          `eval generation changed (${payout.aiEvalGeneration ?? 0}; command ${command.evalGeneration})`,
        )
        continue
      }
      if (payout.status === 'paid') {
        await markPayoutActionCommandApplied(command.id)
        dispatchCommands.applied++
        continue
      }
      const rail = command.paymentRail
      const attempt = command.executionAttemptId
      if (!attempt || (rail !== 'mercury' && rail !== 'wise')) {
        await supersede('dispatch command lacks a supported rail or stable execution attempt')
        continue
      }

      const existingAttempt = rail === 'mercury'
        ? payout.mercuryExecutionAttemptId
        : payout.wiseExecutionAttemptId
      const providerAdvanced = rail === 'mercury'
        ? Boolean(payout.mercuryRequestId || payout.mercuryTransactionId)
        : Boolean(payout.wiseTransferId)
      if (providerAdvanced && existingAttempt === attempt) {
        await markPayoutActionCommandApplied(command.id)
        dispatchCommands.applied++
        continue
      }
      if (existingAttempt && existingAttempt !== attempt) {
        await supersede(
          `rail is owned by conflicting execution attempt ${existingAttempt}`,
        )
        continue
      }

      if (
        payout.status !== 'approved'
        || payout.approvalMode !== 'automatic_release'
        || String(payout.aiEvalDecision ?? '').toUpperCase() !== 'APPROVE'
      ) {
        await supersede(
          `terminal approval no longer current (status=${payout.status}, mode=${payout.approvalMode ?? 'legacy'}, decision=${payout.aiEvalDecision ?? 'null'})`,
        )
        continue
      }

      const endpoint = rail === 'mercury' ? 'mercury-propose' : 'wise-propose'
      const authorization = request.headers.get('authorization')
        ?? (process.env.CRON_SECRET ? `Bearer ${process.env.CRON_SECRET}` : '')
      if (!authorization) {
        await retry('cron authorization unavailable; command retained', 300)
        continue
      }
      const response = await fetch(
        `${origin.replace(/\/$/, '')}/api/admin/payouts/${encodeURIComponent(payout.id)}/${endpoint}`,
        {
          method: 'POST',
          headers: {
            Authorization: authorization,
            'x-payout-dispatch-command-id': String(command.id),
            'x-payout-dispatch-attempt-id': attempt,
          },
          signal: AbortSignal.timeout(20_000),
          cache: 'no-store',
        },
      )
      const responseBody = await response.text().catch(() => '')

      await retry(
        response.ok
          ? 'bot handoff accepted; awaiting provider/request receipt'
          : `propose route HTTP ${response.status}: ${responseBody.slice(0, 300)}`,
        response.ok ? 90 : 180,
      )
    } catch (err: any) {
      await retry(`dispatch consumer error: ${err?.message ?? 'unknown'}`, 180)
    }
  }

  let wcEodRecoveryDates = 0
  let wcEodRecoveryProbed = 0
  let wcEodRecoveryRequeued = 0
  let wcEodRecoveryFailed = 0
  try {
    const {
      findWcEodRecoveryCandidates,
      requeuePayoutAiEval,
    } = await import('@/lib/db')
    const recoveryCandidates = await findWcEodRecoveryCandidates(1)
    for (const candidate of recoveryCandidates) {
      if (Date.now() - cronStartedAt > PAYOUT_EVAL_CLAIM_BUDGET_MS) break
      wcEodRecoveryDates++
      let ledgerReadyForReplay = !candidate.probeRequired
      if (candidate.probeRequired) {
        const inboundAuthorization = request.headers.get('authorization')
        const authorization = inboundAuthorization
          ?? (process.env.CRON_SECRET ? `Bearer ${process.env.CRON_SECRET}` : '')
        if (!authorization) {
          wcEodRecoveryFailed++
          console.error('[cron/run-payout-evals] cannot probe WC EOD recovery without cron authorization')
          continue
        }
        try {
          const response = await fetch(
            `${origin.replace(/\/$/, '')}/api/cron/wc-eod-reconcile?date=${encodeURIComponent(candidate.reportDate)}`,
            {
              method: 'GET',
              headers: { Authorization: authorization },
              signal: AbortSignal.timeout(75_000),
              cache: 'no-store',
            },
          )
          wcEodRecoveryProbed++
          const responseBody = await response.json().catch(() => null) as {
            ok?: boolean
            recoveryOutcome?: string | null
          } | null

          ledgerReadyForReplay = response.ok
            && (
              responseBody?.ok === true
              || responseBody?.recoveryOutcome === 'retention_expired'
            )
          if (!ledgerReadyForReplay) {
            wcEodRecoveryFailed++
            console.error(
              `[cron/run-payout-evals] WC EOD recovery ${candidate.reportDate} did not produce a terminal evidence result (HTTP ${response.status}, outcome=${responseBody?.recoveryOutcome ?? 'unknown'})`,
            )
          }
        } catch (err: any) {
          wcEodRecoveryFailed++
          console.error(
            `[cron/run-payout-evals] WC EOD recovery ${candidate.reportDate} failed:`,
            err?.message,
          )
        }
      }
      if (!ledgerReadyForReplay) continue
      for (const payoutId of candidate.payoutIds) {
        try {
          const requeued = await requeuePayoutAiEval(payoutId)
          if (requeued.requeued) wcEodRecoveryRequeued++
          else {
            wcEodRecoveryFailed++
            console.error(
              `[cron/run-payout-evals] WC EOD recovery requeue refused for ${payoutId}: ${requeued.reason}`,
            )
          }
        } catch (err: any) {
          wcEodRecoveryFailed++
          console.error(
            `[cron/run-payout-evals] WC EOD recovery requeue failed for ${payoutId}:`,
            err?.message,
          )
        }
      }
    }
  } catch (err: any) {
    wcEodRecoveryFailed++
    console.error('[cron/run-payout-evals] WC EOD recovery sweep failed:', err?.message)
  }

  let t1Reevaled = 0
  let t1Failed = 0
  try {
    const { loadBotConfig } = await import('@/lib/claude-config')
    const t1Enabled = (loadBotConfig().botPolicy as any).wc_t1_reeval_enabled === true
    if (t1Enabled) {
      const {
        findWealthchartsT1ReevalCandidates,
        requeuePayoutAiEval,
      } = await import('@/lib/db')
      const candidates = await findWealthchartsT1ReevalCandidates(2)
      for (const payout of candidates) {

        if (Date.now() - cronStartedAt > PAYOUT_EVAL_CLAIM_BUDGET_MS) break
        try {
          const requeued = await requeuePayoutAiEval(payout.id)
          if (requeued.requeued) {
            t1Reevaled++
            console.log(`[cron/run-payout-evals] T+1 payout ${payout.id} requeued for the standard evaluator`)
          } else {
            t1Failed++
            console.error(`[cron/run-payout-evals] T+1 requeue refused for ${payout.id}: ${requeued.reason}`)
          }
        } catch (err: any) {
          t1Failed++
          console.error(`[cron/run-payout-evals] T+1 re-eval failed for ${payout.id}:`, err?.message)
        }
      }
    }
  } catch (err: any) {
    console.error('[cron/run-payout-evals] T+1 sweep failed:', err?.message)
  }

  let vendorReevaled = 0
  let vendorFailed = 0
  let vendorHealthy: boolean | null = null
  try {
    const { loadBotConfig } = await import('@/lib/claude-config')
    const t1Enabled = (loadBotConfig().botPolicy as any).wc_t1_reeval_enabled === true
    if (t1Enabled) {
      const {
        findBarsVendorFailureReevalCandidates,
        requeuePayoutAiEval,
      } = await import('@/lib/db')
      const stale = await findBarsVendorFailureReevalCandidates(2)
      if (stale.length > 0) {
        const { barsVendorHealthy } = await import('@/lib/mae-reconstruction-run')
        vendorHealthy = await barsVendorHealthy()
        if (!vendorHealthy) {
          console.warn(`[cron/run-payout-evals] ${stale.length} payout(s) await a bars-vendor recovery — vendor still unhealthy, deferring`)
        } else {
          for (const payout of stale) {
            if (Date.now() - cronStartedAt > PAYOUT_EVAL_CLAIM_BUDGET_MS) break
            try {
              const requeued = await requeuePayoutAiEval(payout.id)
              if (requeued.requeued) {
                vendorReevaled++
                console.log(`[cron/run-payout-evals] bars-vendor recovery requeued ${payout.id}`)
              } else {
                vendorFailed++
                console.error(`[cron/run-payout-evals] bars-vendor requeue refused for ${payout.id}: ${requeued.reason}`)
              }
            } catch (err: any) {
              vendorFailed++
              console.error(`[cron/run-payout-evals] bars-vendor re-eval failed for ${payout.id}:`, err?.message)
            }
          }
        }
      }
    }
  } catch (err: any) {
    console.error('[cron/run-payout-evals] bars-vendor sweep failed:', err?.message)
  }

  let revisionReevaled = 0
  let revisionFailed = 0
  try {
    const { loadBotConfig } = await import('@/lib/claude-config')
    if ((loadBotConfig().botPolicy as any).wc_t1_reeval_enabled === true) {
      const {
        findStaleRevisionReevalCandidates,
        requeuePayoutAiEval,
      } = await import('@/lib/db')
      const { PAYOUT_EVALUATOR_REVISION } = await import('@/lib/payout-evaluator-revision')
      const staleRevision = await findStaleRevisionReevalCandidates(PAYOUT_EVALUATOR_REVISION, 2)
      for (const payout of staleRevision) {
        if (Date.now() - cronStartedAt > PAYOUT_EVAL_CLAIM_BUDGET_MS) break
        try {
          const requeued = await requeuePayoutAiEval(payout.id)
          if (requeued.requeued) revisionReevaled++
          else {
            revisionFailed++
            console.error(`[cron/run-payout-evals] revision requeue refused for ${payout.id}: ${requeued.reason}`)
          }
        } catch (err: any) {
          revisionFailed++
          console.error(`[cron/run-payout-evals] revision re-eval failed for ${payout.id}:`, err?.message)
        }
      }
    }
  } catch (err: any) {
    console.error('[cron/run-payout-evals] revision sweep failed:', err?.message)
  }

  if (!isPayoutAutoEvalEnabled()) {
    return NextResponse.json({
      ok: true,
      skipped: 'payout_auto_eval_enabled=false (automatic evaluator paused; payouts remain queued)',
      processed: 0,
      wc_t1_reevaled: t1Reevaled,
      wc_t1_failed: t1Failed,
      bars_vendor_healthy: vendorHealthy,
      bars_vendor_reevaled: vendorReevaled,
      bars_vendor_failed: vendorFailed,
      revision_reevaled: revisionReevaled,
      revision_failed: revisionFailed,
      wc_eod_recovery_dates: wcEodRecoveryDates,
      wc_eod_recovery_probed: wcEodRecoveryProbed,
      wc_eod_recovery_requeued: wcEodRecoveryRequeued,
      wc_eod_recovery_failed: wcEodRecoveryFailed,
      fraud_denial_emails: fraudDenialEmails,
      fraud_rail_conflicts: fraudRailConflicts,
      fraud_outbox_repair: fraudOutboxRepair,
      fraud_action_commands: fraudCommands,
      payment_dispatch_commands: dispatchCommands,
      kyc_terminal_side_effects: kycTerminalSideEffects,
      invalid_snapshot_decision_correction:
        invalidSnapshotDecisionCorrection,
      snapshot_remediations: snapshotRemediations,
      stale_eval_leases_released: releasedEvalLeases.length,
    })
  }

  const decisionCorrection = await claimAndRequeueStrictDataGapDecisionCorrection(
    PAYOUT_EVALUATOR_REVISION,
  ).catch(err => {
    console.error('[cron/run-payout-evals] strict data-gap correction failed:', err?.message)
    return null
  })

  await releaseStaleReservations().catch(err =>
    console.error('[cron/run-payout-evals] stale-reservation sweep failed:', err?.message),
  )

  let processed = 0
  let approved = 0
  let approvedWithWarning = 0
  let denied = 0
  let evidencePending = 0
  let systemRemediation = 0
  let failed = 0

  for (let slot = 0; slot < PAYOUT_EVAL_BATCH_SIZE; slot++) {

    if (Date.now() - cronStartedAt >= PAYOUT_EVAL_CLAIM_BUDGET_MS) break

    const nextClaim = await claimPayoutsForAiEval(1).catch(err => {
      console.error('[cron/run-payout-evals] claim failed:', err?.message)
      return []
    })
    const payout = nextClaim[0]
    if (!payout) break
    processed++

    try {
      const result = await runPayoutEvalAndPropose(payout, origin)
      switch (result.outcome) {
        case 'approved':                       approved++; break
        case 'approved_with_warning':          approvedWithWarning++; break
        case 'evidence_pending':               evidencePending++; break
        case 'system_remediation':              systemRemediation++; break
        case 'denied':
        case 'cap_exceeded':                   denied++; break
        case 'eval_failed':
        case 'skipped':
        default:                               failed++
      }
    } catch (err: any) {
      console.error(`[cron/run-payout-evals] error on ${payout.id}:`, err?.message)

      await setPayoutAiEvalFailure(payout.id, `cron uncaught: ${err?.message ?? 'unknown'}`, Number(payout.aiEvalGeneration))
        .catch(e => console.error(`[cron/run-payout-evals] failure persist on ${payout.id}:`, e?.message))
      failed++
    }
  }

  let stuckApplied = 0
  let stuckSkipped = 0
  try {
    const stuck = await findStuckCompleteEvals(STUCK_VERDICT_BATCH_SIZE)
    for (const payout of stuck) {
      try {
        const result = await applyStoredVerdict(payout, origin)
        if (result.outcome === 'skipped') stuckSkipped++
        else stuckApplied++
      } catch (err: any) {
        console.error(`[cron/run-payout-evals] applyStoredVerdict ${payout.id} threw:`, err?.message)
      }
    }
  } catch (err: any) {
    console.error('[cron/run-payout-evals] stuck-verdict sweep failed:', err?.message)
  }

  let debugPending: any[] | undefined
  if (request.nextUrl.searchParams.get('debug') === '1') {
    try {
      const { rows } = await sql.query(
        `SELECT id, status, ai_eval_status, ai_eval_decision, ai_eval_attempts,
                LEFT(COALESCE(ai_eval_error, ''), 200) AS ai_eval_error_short,
                LEFT(COALESCE(ai_eval_message, ''), 240) AS ai_eval_message_short,
                trading_days, winning_days,
                ai_eval_evaluated_at,
                trade_data_snapshot IS NOT NULL AS snapshot_present,
                created_at, updated_at, reviewed_at,
                ROUND(EXTRACT(EPOCH FROM (NOW() - created_at)) / 60)  AS age_min,
                ROUND(EXTRACT(EPOCH FROM (NOW() - updated_at)) / 60)  AS since_update_min,
                ROUND(EXTRACT(EPOCH FROM (NOW() - ai_eval_evaluated_at)) / 60) AS since_eval_min
           FROM payout_requests
          WHERE updated_at > NOW() - INTERVAL '6 hours'
          ORDER BY updated_at DESC
          LIMIT 30`,
      )
      debugPending = rows
    } catch (err: any) {
      debugPending = [{ error: err?.message ?? 'diagnostic query failed' }]
    }
  }

  return NextResponse.json({
    ok: true,
    processed,
    approved,
    approved_with_warning: approvedWithWarning,
    denied,
    evidence_pending: evidencePending,
    system_remediation: systemRemediation,
    failed,
    stuck_verdicts_applied: stuckApplied,
    stuck_verdicts_skipped: stuckSkipped,
    wc_t1_reevaled: t1Reevaled,
    wc_t1_failed: t1Failed,
    bars_vendor_healthy: vendorHealthy,
    bars_vendor_reevaled: vendorReevaled,
    bars_vendor_failed: vendorFailed,
    revision_reevaled: revisionReevaled,
    revision_failed: revisionFailed,
    wc_eod_recovery_dates: wcEodRecoveryDates,
    wc_eod_recovery_probed: wcEodRecoveryProbed,
    wc_eod_recovery_requeued: wcEodRecoveryRequeued,
    wc_eod_recovery_failed: wcEodRecoveryFailed,
    fraud_denial_emails: fraudDenialEmails,
    fraud_rail_conflicts: fraudRailConflicts,
    fraud_outbox_repair: fraudOutboxRepair,
    fraud_action_commands: fraudCommands,
    payment_dispatch_commands: dispatchCommands,
    customer_notices: customerNotices,
    kyc_terminal_side_effects: kycTerminalSideEffects,
    decision_correction: decisionCorrection,
    invalid_snapshot_decision_correction:
      invalidSnapshotDecisionCorrection,
    snapshot_remediations: snapshotRemediations,
    stale_eval_leases_released: releasedEvalLeases.length,
    ...(debugPending ? { debug_pending: debugPending } : {}),
  })
}
