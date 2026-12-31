import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import {
  getUserById,
  getPayoutRequestById,
  getAccountsByUserId,
  getAccountById,
  assertPayoutMoneyAuthoritySchemaReady,
  userHasChargebackOrFraudFlag,
  validatePendingPayoutDispatchCommand,
} from '@/lib/db'
import { logClaudeEvent } from '@/lib/claude-events'
import { evaluateFundedCap, fundedCapRejectionReason } from '@/lib/funded-cap'
import { isTestPayoutEmail } from '@/lib/test-payout'
import { isIdenfyVerified } from '@/lib/kyc'
import { enforcePayoutDispatchGate } from '@/lib/payout-ai-pipeline'
import { resolveStrictPayoutProviderAttribution } from '@/lib/payout-provider-context'
import {
  getTradeseaReleaseDecision,
  PAYOUT_PROVIDER_UNVERIFIED,
  TRADESEA_PAYOUT_DISABLED,
} from '@/lib/tradesea-release-policy'
import { classifyPayoutFraud } from '@/lib/payout-fraud-disposition'
import {
  checkWisePayoutEmailOwnership,
  WISE_EMAIL_MISMATCH_GATE,
  WISE_OWNER_EMAIL_UNVERIFIED_GATE,
  WISE_EMAIL_OWNERSHIP_UNVERIFIABLE_GATE,
} from '@/lib/payout-wise-email-ownership'

export const dynamic = 'force-dynamic'

export async function POST(
  request: NextRequest,
  { params }: { params: { payoutId: string } },
) {
  try {
    const authHeader = request.headers.get('authorization') ?? ''
    const isCronCall = !!process.env.CRON_SECRET && authHeader === `Bearer ${process.env.CRON_SECRET}`
    if (!isCronCall) {
      return NextResponse.json({
        error:
          'Manual Wise payout proposals are permanently retired. Payment dispatch is owned exclusively by the automatic durable command.',
        code: 'manual_payout_dispatch_retired',
      }, { status: 410 })
    }

    await assertPayoutMoneyAuthoritySchemaReady()

    let wiseAutoSendEnabled = false
    try {
      const { loadBotConfig } = await import('@/lib/claude-config')
      const policy = loadBotConfig().botPolicy
      wiseAutoSendEnabled = policy.wise_send_enabled === true
    } catch {   }
    if (!wiseAutoSendEnabled) {
      return NextResponse.json({
        error: 'Wise automatic dispatch is disabled by policy. The durable command remains queued.',
      }, { status: 403 })
    }

    const payoutId = params.payoutId
    const payout = await getPayoutRequestById(payoutId)
    if (!payout) return NextResponse.json({ error: 'Payout not found' }, { status: 404 })
    const cronCommandId = Number(request.headers.get('x-payout-dispatch-command-id'))
    const cronExecutionAttemptId =
      request.headers.get('x-payout-dispatch-attempt-id')?.trim() ?? ''
    const dispatchCommand = await validatePendingPayoutDispatchCommand({
      commandId: cronCommandId,
      payoutRequestId: payoutId,
      evalGeneration: Number(payout.aiEvalGeneration),
      paymentRail: 'wise',
      executionAttemptId: cronExecutionAttemptId,
    })
    if (!dispatchCommand) {
      return NextResponse.json({
        error: 'Cron dispatch requires a pending same-generation Wise command and its stable execution attempt.',
      }, { status: 409 })
    }
    const immutableGrossAmount = dispatchCommand.grossAmountCents! / 100
    const immutableNetAmount = dispatchCommand.netAmountCents! / 100
    const propAccount = await getAccountById(payout.accountId)
    if (!propAccount) {
      return NextResponse.json(PAYOUT_PROVIDER_UNVERIFIED, { status: 503 })
    }
    const providerAttribution =
      resolveStrictPayoutProviderAttribution(payout, propAccount)
    if (providerAttribution.kind === 'invalid') {
      return NextResponse.json(PAYOUT_PROVIDER_UNVERIFIED, { status: 503 })
    }
    const payoutProvider = providerAttribution.provider
    if (payoutProvider === 'tradesea') {
      const decision = getTradeseaReleaseDecision('payout_dispatch')
      if (!decision.allowed) {
        console.log(`[wise-propose] TradeSea dispatch blocked payout=${payoutId} reason=${decision.reason} ceiling=${decision.ceiling}`)
        return NextResponse.json(TRADESEA_PAYOUT_DISABLED, { status: 503 })
      }
    }

    if (payout.paymentMethod !== 'wise') {
      return NextResponse.json({
        error: `wise-propose only handles payment_method='wise' (got '${payout.paymentMethod}'). Use mercury-propose for ach/wire.`,
      }, { status: 422 })
    }

    if (payout.status !== 'approved' || payout.approvalMode !== 'automatic_release') {
      return NextResponse.json({
        error: `Payout must have current automatic-release approval to file a Wise send; current status/mode: ${payout.status}/${payout.approvalMode ?? 'legacy'}`,
      }, { status: 409 })
    }

    const wiseTrader = await getUserById(payout.userId).catch(() => null)
    const wiseEmailOwnership = checkWisePayoutEmailOwnership({
      paymentMethod: payout.paymentMethod,
      paymentDetails: payout.paymentDetails,
      ownerEmail: wiseTrader?.email,
      ownerEmailVerified: wiseTrader?.emailVerified,
    })
    if (!wiseEmailOwnership.ok) {
      if (wiseEmailOwnership.reason === 'wise_email_mismatch') {
        return NextResponse.json({
          error: 'Refusing to file Wise send: payout email does not match the payout owner\'s Pilot account email.',
          gate: WISE_EMAIL_MISMATCH_GATE,
        }, { status: 403 })
      }
      if (wiseEmailOwnership.reason === 'wise_owner_email_unverified') {
        return NextResponse.json({
          error: 'Refusing to file Wise send: the payout owner has not verified control of the matching Pilot account email.',
          gate: WISE_OWNER_EMAIL_UNVERIFIED_GATE,
        }, { status: 403 })
      }
      return NextResponse.json({
        error: 'Refusing to file Wise send: payout email ownership could not be verified.',
        gate: WISE_EMAIL_OWNERSHIP_UNVERIFIABLE_GATE,
      }, { status: 503 })
    }
    if (isTestPayoutEmail(wiseTrader?.email)) {
      const testTransferId = `test-suppressed-${cronCommandId}`
      const suppressed = await sql.query(
        `UPDATE payout_requests AS payout
            SET wise_transfer_id = $2,
                wise_execution_attempt_id = $3,
                wise_send_status = 'test_suppressed',
                wise_send_terminal_at = NOW(),
                wise_send_failure_reason = NULL
          WHERE payout.id = $1
            AND payout.status = 'approved'
            AND payout.approval_mode = 'automatic_release'
            AND payout.ai_eval_generation = $4
            AND payout.payment_method = 'wise'
            AND payout.wise_transfer_id IS NULL
            AND payout.mercury_recipient_id IS NULL
            AND payout.mercury_transaction_id IS NULL
            AND payout.mercury_status IS NULL
            AND payout.mercury_request_id IS NULL
            AND payout.mercury_execution_attempt_id IS NULL
            AND payout.mercury_send_status IS NULL
            AND payout.mercury_send_proposed_at IS NULL
            AND payout.mercury_last_polled_at IS NULL
            AND payout.mercury_send_terminal_at IS NULL
            AND payout.mercury_send_failure_reason IS NULL
            AND EXISTS (
              SELECT 1
                FROM users AS payout_owner
               WHERE payout_owner.id = payout.user_id
                 AND payout_owner.email_verified IS TRUE
                 AND LOWER(BTRIM(COALESCE(payout_owner.email, ''))) =
                     LOWER(BTRIM(COALESCE(
                       payout.payment_details::jsonb ->> 'email',
                       ''
                     )))
                 AND BTRIM(COALESCE(payout_owner.email, '')) <> ''
            )
            AND EXISTS (
              SELECT 1
                FROM payout_action_commands AS command
               WHERE command.id = $5
                 AND command.payout_request_id = payout.id
                 AND command.eval_generation = $4
                 AND command.action = 'dispatch_payment'
                 AND command.status = 'pending'
                 AND command.payment_rail = 'wise'
                 AND command.execution_attempt_id = $3
                 AND command.payment_terms_sha256 = $6
                 AND command.approval_evidence_sha256 = $7
                 AND command.gross_amount_cents = $8
                 AND command.net_amount_cents = $9
                 AND command.trader_share_bps = $10
                 AND command.payment_method = $11
                 AND command.destination_fingerprint_sha256 = $12
            )
        RETURNING payout.id`,
        [
          payoutId,
          testTransferId,
          cronExecutionAttemptId,
          Number(payout.aiEvalGeneration) || 0,
          cronCommandId,
          dispatchCommand.paymentTermsSha256,
          dispatchCommand.approvalEvidenceSha256,
          dispatchCommand.grossAmountCents,
          dispatchCommand.netAmountCents,
          dispatchCommand.traderShareBps,
          dispatchCommand.paymentMethod,
          dispatchCommand.destinationFingerprintSha256,
        ],
      )
      if (suppressed.rows.length !== 1) {
        return NextResponse.json({
          error: 'Test payout suppression lost its command/generation fence.',
        }, { status: 409 })
      }
      console.warn("[wise-propose] TEST PAYOUT — suppressing real Wise send for [wise-propose/route.ts:213]")
      await logClaudeEvent({
        type: 'admin_dm_posted',
        surface: 'wise_payout_proposal',
        userId: payout.userId,
        data: {
          triggeredBy: 'cron_dispatch_command',
          payoutRequestId: payoutId,
          amount: immutableGrossAmount,
          rail: 'wise',
          testSuppressed: true,
        },
      }).catch(() => {})
      return NextResponse.json({
        success: true,
        test: true,
        suppressed: 'wise-send',
        message: 'Test payout — real Wise send suppressed and the durable dispatch command acknowledged. No paid state was manufactured.',
      })
    }

    if (!isIdenfyVerified(wiseTrader)) {
      return NextResponse.json({
        error: `Refusing to file Wise send: trader is not iDenfy-verified (kyc_status='${wiseTrader?.kycStatus ?? 'none'}', kyc_provider='${wiseTrader?.kycProvider ?? 'none'}'). A manual/legacy KYC approval no longer qualifies — the trader must complete iDenfy verification before any payout.`,
      }, { status: 403 })
    }

    try {
      const fraud = await userHasChargebackOrFraudFlag(payout.userId)
      if (fraud.flagged) {
        const disposition = classifyPayoutFraud({
          accountSignals: fraud.signals,
        })
        if (disposition.disposition === 'deny') {
          return NextResponse.json({
            error: `Refusing to file Wise send: confirmed chargeback/fraud evidence is active — ${fraud.reason}`,
          }, { status: 403 })
        }
      }
    } catch (fraudErr: any) {
      return NextResponse.json({
        error: `Refusing to file Wise send: chargeback/fraud lookup failed (${fraudErr?.message ?? 'unknown'}). Cannot confirm the account is clean.`,
      }, { status: 503 })
    }

    if (wiseTrader?.caseFrozenAt) {
      return NextResponse.json({
        error: `Refusing to file Wise send: user is under an active case freeze (since ${wiseTrader.caseFrozenAt}). Unfreeze via the case-freeze admin endpoint if this payout should genuinely be paid.`,
      }, { status: 403 })
    }

    if (
      !Number.isFinite(immutableGrossAmount)
      || immutableGrossAmount <= 0
      || !Number.isFinite(immutableNetAmount)
      || immutableNetAmount <= 0
      || immutableNetAmount > immutableGrossAmount
    ) {
      return NextResponse.json({
        error: 'The immutable Wise payment terms are malformed.',
      }, { status: 409 })
    }

    const capAccounts = await getAccountsByUserId(payout.userId)
    if (!capAccounts.some(a => a.id === payout.accountId)) {
      return NextResponse.json({
        error: 'Cannot verify the funded-account payout cap (trader account list unavailable). Automatic dispatch will retry.',
      }, { status: 503 })
    }
    const capVerdict = evaluateFundedCap(capAccounts, payout.accountId)
    if (capVerdict.overCap) {
      console.log(
        `[wise-propose] BLOCKED over-cap payout=${payoutId} account=${payout.accountId} ` +
        `rank=${capVerdict.rank}/${capVerdict.cap} (mark cap_exempt to override)`,
      )
      return NextResponse.json({
        error: `Blocked by the funded-account payout cap — ${fundedCapRejectionReason(capVerdict)} To pay this account anyway, mark it cap-exempt via /api/admin/accounts/cap-exempt first.`,
        overCap: true,
        cap: capVerdict.cap,
        rank: capVerdict.rank,
      }, { status: 422 })
    }

    const retryingOwnedPreProviderFailure =
      payout.wiseSendStatus === 'failed'
      && payout.wiseExecutionAttemptId === cronExecutionAttemptId
      && !payout.wiseTransferId
    if (payout.wiseSendStatus === 'failed' && !retryingOwnedPreProviderFailure) {
      return NextResponse.json({
        error: 'Previous Wise send failed outside this command attempt. Automatic replay is allowed only before a provider transfer exists and only with the original durable attempt.',
      }, { status: 409 })
    }

    const dispatchGate = await enforcePayoutDispatchGate(payout)
    if (!dispatchGate.ok) {
      console.log(`[wise-propose] BLOCKED payout=${payoutId} gate=${dispatchGate.gate}: ${dispatchGate.error}`)
      return NextResponse.json({ error: dispatchGate.error, gate: dispatchGate.gate }, { status: dispatchGate.status })
    }

    const executionAttemptId = cronExecutionAttemptId
    const claim = await sql.query(
      `WITH authorized_command AS (
         SELECT id
           FROM payout_action_commands
          WHERE id = $3
            AND payout_request_id = $1
            AND action = 'dispatch_payment'
            AND status = 'pending'
            AND payment_rail = 'wise'
            AND execution_attempt_id = $2
            AND eval_generation = $4
            AND payment_terms_sha256 = $5
            AND approval_evidence_sha256 = $6
            AND gross_amount_cents = $7
            AND net_amount_cents = $8
            AND trader_share_bps = $9
            AND payment_method = $10
            AND destination_fingerprint_sha256 = $11
          FOR SHARE
       ),
       current AS (
         SELECT id, wise_send_status
           FROM payout_requests
          WHERE id = $1
          FOR UPDATE
       )
       UPDATE payout_requests AS payout
          SET wise_send_status = 'proposing_v2',
              wise_execution_attempt_id = $2,
              wise_send_failure_reason = NULL,
              wise_send_terminal_at = NULL,
              wise_send_proposed_at = COALESCE(payout.wise_send_proposed_at, NOW())
         FROM current
        WHERE payout.id = current.id
          AND payout.status = 'approved'
          AND payout.approval_mode = 'automatic_release'
          AND payout.ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'
          AND payout.ai_eval_generation = $4
          AND payout.payment_method = 'wise'
          AND payout.wise_transfer_id IS NULL
          AND payout.mercury_recipient_id IS NULL
          AND payout.mercury_transaction_id IS NULL
          AND payout.mercury_status IS NULL
          AND payout.mercury_request_id IS NULL
          AND payout.mercury_execution_attempt_id IS NULL
          AND payout.mercury_send_status IS NULL
          AND payout.mercury_send_proposed_at IS NULL
          AND payout.mercury_last_polled_at IS NULL
          AND payout.mercury_send_terminal_at IS NULL
          AND payout.mercury_send_failure_reason IS NULL
          AND EXISTS (
            SELECT 1
              FROM users AS payout_owner
             WHERE payout_owner.id = payout.user_id
               AND payout_owner.email_verified IS TRUE
               AND LOWER(BTRIM(COALESCE(payout_owner.email, ''))) =
                   LOWER(BTRIM(COALESCE(
                     payout.payment_details::jsonb ->> 'email',
                     ''
                   )))
               AND BTRIM(COALESCE(payout_owner.email, '')) <> ''
          )
          AND EXISTS (SELECT 1 FROM authorized_command)
          AND (
            (
              payout.wise_send_status IS NULL
              AND payout.wise_execution_attempt_id IS NULL
            )
            OR (
              payout.wise_send_status = 'proposing_v2'
              AND payout.wise_execution_attempt_id = $2
            )
            OR (
              payout.wise_send_status = 'failed'
              AND payout.wise_execution_attempt_id = $2
            )
          )
        RETURNING payout.id, current.wise_send_status AS prior_send_status`,
      [
        payoutId,
        executionAttemptId,
        cronCommandId,
        Number(payout.aiEvalGeneration) || 0,
        dispatchCommand.paymentTermsSha256,
        dispatchCommand.approvalEvidenceSha256,
        dispatchCommand.grossAmountCents,
        dispatchCommand.netAmountCents,
        dispatchCommand.traderShareBps,
        dispatchCommand.paymentMethod,
        dispatchCommand.destinationFingerprintSha256,
      ],
    )
    if (claim.rows.length === 0) {
      return NextResponse.json({
        error: 'Payout already has a Wise transfer in flight or completed. Refresh to see current state.',
      }, { status: 409 })
    }

    const botUrl = process.env.DISCORD_BOT_INTERNAL_URL
    const botSecret = process.env.DISCORD_BOT_INTERNAL_SECRET
    if (!botUrl || !botSecret) {
      const replayedAmbiguousAttempt =
        claim.rows[0]?.prior_send_status === 'proposing_v2'
      await sql.query(
        `UPDATE payout_requests
            SET wise_send_status = NULL,
                wise_execution_attempt_id = NULL,
                wise_send_proposed_at = NULL
          WHERE id = $1
            AND wise_send_status = 'proposing_v2'
            AND wise_execution_attempt_id = $2
            AND wise_transfer_id IS NULL
            AND $3::boolean = FALSE`,
        [payoutId, executionAttemptId, replayedAmbiguousAttempt],
      )
      return NextResponse.json({
        error: 'Discord bot not configured (DISCORD_BOT_INTERNAL_URL/SECRET missing)',
      }, { status: 503 })
    }

    let botResp: Response
    try {
      botResp = await fetch(`${botUrl}/wise-payout-proposal-v2`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${botSecret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          payoutRequestId: payoutId,
          executionClaimProtocol: 3,
          executionAttemptId,
          paymentTermsSha256: dispatchCommand.paymentTermsSha256,
          approvalEvidenceSha256:
            dispatchCommand.approvalEvidenceSha256,
        }),
        signal: AbortSignal.timeout(15_000),
      })
    } catch (err: any) {

      await sql.query(
        `UPDATE payout_requests
            SET wise_send_failure_reason = $2
          WHERE id = $1
            AND wise_send_status = 'proposing_v2'
            AND wise_execution_attempt_id = $3`,
        [payoutId, `Ambiguous bot handoff: ${err?.message ?? 'unknown network failure'}`, executionAttemptId],
      ).catch(dbErr => console.error('[wise-propose] failed to record ambiguous handoff:', dbErr?.message))
      return NextResponse.json({
        error: `Bot handoff outcome is unknown: ${err?.message ?? 'unknown'}. The payout remains claimed and must not be re-filed or rejected until the bot callback or an admin reconciliation resolves it.`,
      }, { status: 502 })
    }

    if (!botResp.ok) {
      const botBody = await botResp.text().catch(() => '')

      await sql.query(
        `UPDATE payout_requests
            SET wise_send_failure_reason = $2
          WHERE id = $1
            AND wise_send_status = 'proposing_v2'
            AND wise_execution_attempt_id = $3`,
        [payoutId, `Ambiguous bot handoff: HTTP ${botResp.status}: ${botBody.slice(0, 500)}`, executionAttemptId],
      ).catch(dbErr => console.error('[wise-propose] failed to record ambiguous handoff:', dbErr?.message))
      return NextResponse.json({
        error: `Bot handoff returned ${botResp.status}, but execution may already have started. The payout remains claimed pending callback/reconciliation: ${botBody.slice(0, 200)}`,
      }, { status: 502 })
    }

    await logClaudeEvent({
      type: 'admin_dm_posted',
      surface: 'wise_payout_proposal',
      userId: payout.userId,
      data: {
        triggeredBy: 'cron_dispatch_command',
        payoutRequestId: payoutId,
        amount: immutableGrossAmount,
        rail: 'wise',
      },
    })

    return NextResponse.json({
      success: true,
      message: 'Wise transfer requested. Bot will fund via SCA-signed API call; cron poll updates status.',
    })
  } catch (error: any) {
    console.error('[wise-propose] Error:', error)
    return NextResponse.json({ error: error?.message ?? 'Failed' }, { status: 500 })
  }
}
