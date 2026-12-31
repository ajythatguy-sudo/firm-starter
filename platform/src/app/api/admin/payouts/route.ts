import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getAccountById, getAccountsByUserIdStrict, getUserById, getPayoutRequestsWithUsers, updatePayoutRequest, approvePayoutRequestExternallyManually, recordExternalPayoutPayment, getPayoutRequestById, deletePayoutRequest, logWebhook, ensureSchema, assertPayoutMoneyAuthoritySchemaReady, userHasChargebackOrFraudFlag, type PayoutPaymentReceiptRecord } from '@/lib/db'
import { syncDiscordRoleForUser, isDiscordConfigured } from '@/lib/discord'
import { sendPayoutPaidEmail, sendPayoutUnderReviewEmail } from '@/lib/email'
import { recordPayoutTransition, claimStageEmail } from '@/lib/payoutEvents'
import { issuePayoutCertForPaidPayout } from '@/lib/issue-payout-cert'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { computeIdentityOverlaps } from '@/lib/payout-identity-overlap'
import { isIdenfyVerified } from '@/lib/kyc'
import { finalizeConfirmedFraudDenial } from '@/lib/payout-ai-pipeline'
import {
  classifyPayoutFraud,
  CONFIRMED_FRAUD_CUSTOMER_MESSAGE,
} from '@/lib/payout-fraud-disposition'
import { isManualRejectionRailSafe } from '@/lib/payout-rail-safety'
import { accountTraderSharePct } from '@/lib/accountRules'
import { evaluateFundedCap, fundedCapRejectionReason } from '@/lib/funded-cap'
import { verifyGrantPin } from '@/lib/grant-pin'
import { verifyPayoutApprovalPin } from '@/lib/payout-approval-pin'
import { ensureTradeseaPaidCycleAnchorReset } from '@/lib/tradesea-payout-cycle-reset'
import { ensureWealthchartsPaidRiskReset, initializeWealthchartsRequestRiskReset } from '@/lib/wealthcharts-payout-risk-reset'
import { waitUntil } from '@vercel/functions'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'
import { resolveStrictPayoutProviderAttribution } from '@/lib/payout-provider-context'
import {
  getTradeseaReleaseDecision,
  PAYOUT_PROVIDER_UNVERIFIED,
  TRADESEA_PAYOUT_DISABLED,
} from '@/lib/tradesea-release-policy'
import {
  checkWisePayoutEmailOwnership,
  normalizePayoutEmail,
  parsePayoutPaymentDetailsRecord,
  WISE_EMAIL_MISMATCH_GATE,
  WISE_OWNER_EMAIL_UNVERIFIED_GATE,
  WISE_EMAIL_OWNERSHIP_UNVERIFIABLE_GATE,
} from '@/lib/payout-wise-email-ownership'

export const dynamic = 'force-dynamic'

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: 'Not authenticated', status: 401 }

  const payload = verifyToken(token)
  if (!payload) return { error: 'Invalid token', status: 401 }

  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) return { error: 'Unauthorized', status: 403 }

  return { user }
}

const VALID_TRANSITIONS: Record<string, string[]> = {

  pending: ['approved', 'rejected', 'pending_review'],
  pending_review: ['approved', 'rejected'],
  awaiting_kyc: ['pending_review', 'rejected'],
  approved: ['paid', 'rejected'],
  rejected: ['approved', 'pending_review'],
  paid: [],
}

const VALID_STATUSES = ['pending', 'pending_review', 'approved', 'rejected', 'paid']

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

    await assertPayoutMoneyAuthoritySchemaReady()
    const payouts = await getPayoutRequestsWithUsers()

    const wiseOwnershipByPayout: Record<string, {
      matchesAccount: boolean
      mismatch: boolean
      ownedByOtherUser: boolean
    }> = {}
    try {
      const { rows } = await sql.query(
        `SELECT payout.id,
                payout.user_id,
                payout.payment_details,
                owner.email AS owner_email,
                owner.email_verified AS owner_email_verified
           FROM payout_requests AS payout
           LEFT JOIN users AS owner ON owner.id = payout.user_id
          WHERE LOWER(BTRIM(COALESCE(payout.payment_method, ''))) = 'wise'`,
      )
      const destinationEmails = Array.from(new Set(
        rows
          .map(row => normalizePayoutEmail(
            parsePayoutPaymentDetailsRecord(row.payment_details)?.email,
          ))
          .filter((email): email is string => email != null),
      ))
      const registeredUsers = destinationEmails.length > 0
        ? await sql.query(
            `SELECT id, email
               FROM users
              WHERE EXISTS (
                SELECT 1
                  FROM UNNEST($1::text[]) AS destination(email)
                 WHERE pg_catalog.strpos(
                         LOWER(COALESCE(users.email, '')),
                         destination.email
                       ) > 0
              )`,
            [destinationEmails],
          )
        : { rows: [] as any[] }
      const usersByEmail = new Map<string, Set<string>>()
      for (const user of registeredUsers.rows) {
        const normalized = normalizePayoutEmail(user.email)
        if (!normalized) continue
        const ids = usersByEmail.get(normalized) ?? new Set<string>()
        ids.add(String(user.id))
        usersByEmail.set(normalized, ids)
      }
      for (const row of rows) {
        const ownership = checkWisePayoutEmailOwnership({
          paymentMethod: 'wise',
          paymentDetails: row.payment_details,
          ownerEmail: row.owner_email,
          ownerEmailVerified: row.owner_email_verified,
        })
        const destinationEmail = ownership.applicable
          ? ownership.destinationEmail
          : null
        const registeredIds = destinationEmail
          ? usersByEmail.get(destinationEmail)
          : null
        wiseOwnershipByPayout[String(row.id)] = {
          matchesAccount: ownership.ok === true,
          mismatch: ownership.ok !== true,
          ownedByOtherUser: registeredIds != null
            && Array.from(registeredIds).some(id => id !== String(row.user_id)),
        }
      }
    } catch (err: any) {

      console.warn("[Admin Payouts] Wise email ownership batch failed [payouts/route.ts:144]")
    }

    let overlaps: Record<string, any> = {}
    try {
      overlaps = await computeIdentityOverlaps()
    } catch (err: any) {
      console.warn('[Admin Payouts] identity-overlap pass failed (list still served):', err?.message)
    }
    const withOverlap = payouts.map((p: any) => {
      const isWise = String(p.paymentMethod ?? '').trim().toLowerCase() === 'wise'
      const ownership = wiseOwnershipByPayout[p.id]
      return {
        ...p,
        identityOverlap: overlaps[p.id] ?? null,
        wiseEmailMatchesAccount: isWise
          ? ownership?.matchesAccount === true
          : false,
        wiseEmailMismatch: isWise
          ? ownership?.mismatch !== false
          : false,
        wiseEmailOwnedByOtherUser: isWise
          ? ownership?.ownedByOtherUser === true
          : false,
      }
    })
    console.log(`[Admin Payouts] GET: ${payouts.length} payouts (${Object.keys(overlaps).length} with identity overlap)`)
    return NextResponse.json({ payouts: withOverlap })
  } catch (error: any) {
    console.error('[Admin Payouts] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch payouts' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  try {
    const rateLimitResult = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
    if (rateLimitResult) return rateLimitResult

    const auth = await requireAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

    await assertPayoutMoneyAuthoritySchemaReady()

    const { payoutId, status, adminNotes, approvalReason, evalOverride, overridePin, overrideReason, paymentReceipt } = await request.json()

    if (!payoutId || !status) {
      return NextResponse.json({ error: 'Missing payoutId or status' }, { status: 400 })
    }
    if (!VALID_STATUSES.includes(status)) {
      return NextResponse.json({ error: `Invalid status: ${status}` }, { status: 400 })
    }

    if (status === 'approved' || status === 'paid') {
      const pinFailure = verifyPayoutApprovalPin(request)
      if (pinFailure) {
        console.log(`[Admin Payouts] PUT ${payoutId}: blocked by approval PIN gate (${pinFailure.gate})`)
        return NextResponse.json(
          { error: pinFailure.error, gate: pinFailure.gate },
          { status: pinFailure.status },
        )
      }
    }
    const normalizedApprovalReason = typeof approvalReason === 'string'
      ? approvalReason.trim()
      : ''

    const operatorNote = String(adminNotes ?? '').trim()

    const operatorNoteOrAbsent: string | undefined = operatorNote || undefined
    if (status === 'approved' && normalizedApprovalReason.length < 8) {
      return NextResponse.json({
        error: 'A specific approval reason of at least 8 characters is required for external-manual approval.',
        gate: 'manual_approval_reason_required',
      }, { status: 400 })
    }

    const evalOverrideDecision: 'APPROVE' | 'REVIEW' | null = status === 'rejected'
      && (evalOverride?.evaluatorDecision === 'APPROVE' || evalOverride?.evaluatorDecision === 'REVIEW')
      ? evalOverride.evaluatorDecision
      : null

    const current = await getPayoutRequestById(payoutId)
    if (!current) {
      console.log(`[Admin Payouts] PUT ${payoutId}: not found`)
      return NextResponse.json({ error: 'Payout not found' }, { status: 404 })
    }

    const finalizeTypedFraudRejection = async (typedPayout: typeof current) =>
      finalizeConfirmedFraudDenial({
        payout: typedPayout,
        internalReason: typedPayout.aiEvalReasoning
          || operatorNote
          || 'Persisted confirmed-fraud compliance verdict.',
        customerMessage: CONFIRMED_FRAUD_CUSTOMER_MESSAGE,
        violationsSummary: typedPayout.aiEvalReasoning ?? null,

        denialEvidence: typedPayout.aiEvalEvidence,
      })

    console.log(`[Admin Payouts] PUT ${payoutId}: ${current.status} → ${status}`)

    if (status === 'approved' || status === 'paid') {
      const payoutOwner = await getUserById(current.userId).catch(() => null)
      const wiseEmailOwnership = checkWisePayoutEmailOwnership({
        paymentMethod: current.paymentMethod,
        paymentDetails: current.paymentDetails,
        ownerEmail: payoutOwner?.email,
        ownerEmailVerified: payoutOwner?.emailVerified,
      })
      if (!wiseEmailOwnership.ok) {
        if (wiseEmailOwnership.reason === 'wise_email_mismatch') {
          return NextResponse.json({
            error: `Blocked: Wise payout email does not match the payout owner's Pilot account email. The payout was not marked ${status}.`,
            gate: WISE_EMAIL_MISMATCH_GATE,
          }, { status: 403 })
        } else if (
          wiseEmailOwnership.reason === 'wise_owner_email_unverified'
        ) {
          return NextResponse.json({
            error: `Blocked: the payout owner's matching Pilot account email has not been verified. The payout was not marked ${status}.`,
            gate: WISE_OWNER_EMAIL_UNVERIFIED_GATE,
          }, { status: 403 })
        } else {
          return NextResponse.json({
            error: `Unable to verify Wise payout email ownership. Refusing to mark the payout ${status}.`,
            gate: WISE_EMAIL_OWNERSHIP_UNVERIFIABLE_GATE,
          }, { status: 503 })
        }
      }

    }

    if (status === 'rejected'
        && String(current.aiEvalReasonCode ?? '').toLowerCase() !== 'fraud_confirmed'
        && operatorNote.length < 8
        && !String(current.aiEvalMessage ?? '').trim()) {
      return NextResponse.json({
        error: 'A denial reason of at least 8 characters is required — it is the only explanation the trader receives.',
        gate: 'manual_denial_reason_required',
      }, { status: 400 })
    }

    if (status === 'rejected'
        && String(current.aiEvalReasonCode ?? '').toLowerCase() === 'fraud_confirmed') {
      const finalized = await finalizeTypedFraudRejection(current)
      if (!finalized) {
        return NextResponse.json({
          error: 'Confirmed fraud is recorded, but a payment rail is claimed or in flight. The payment was not silently reclassified; operations has been escalated.',
          gate: 'confirmed_fraud_payment_rail_conflict',
        }, { status: 409 })
      }
      const refreshed = await getPayoutRequestById(payoutId)
      return NextResponse.json({
        success: true,
        payout: refreshed ?? current,
        message: 'Confirmed-fraud rejection finalized through the durable notification outbox.',
      })
    }

    if (current.status === status) {
      return NextResponse.json({ success: true, payout: current, message: `Already ${status}` })
    }

    if (status === 'approved' || status === 'paid') {
      const payoutAccount = await getAccountById(current.accountId).catch(() => null)
      const accountProvider = payoutAccount
        ? resolveStoredAccountProvider(payoutAccount)
        : null
      const carriesTradeseaSignal = [
        current.provider,
        current.tradeDataSnapshot?.provider,
        payoutAccount?.provider,
      ].some(
        (provider) => String(provider ?? '').trim().toLowerCase() === 'tradesea',
      ) || String(payoutAccount?.volumetricaAccountId ?? '')
        .trim()
        .toLowerCase()
        .startsWith('tradesea:')
        || (
          accountProvider?.kind === 'resolved'
          && accountProvider.provider === 'tradesea'
        )

      const strictProvider = resolveStrictPayoutProviderAttribution(
        current,
        payoutAccount,
      )
      if (carriesTradeseaSignal && strictProvider.kind !== 'resolved') {
        return NextResponse.json({
          ...PAYOUT_PROVIDER_UNVERIFIED,
          gate: strictProvider.reason,
        }, { status: 409 })
      }

      if (
        strictProvider.kind === 'resolved'
        && strictProvider.provider === 'tradesea'
      ) {
        const capability = status === 'approved'
          ? 'internal_payout_workflow'
          : 'internal_payout_dispatch'
        const decision = getTradeseaReleaseDecision(capability)
        if (!decision.allowed) {
          return NextResponse.json({
            ...TRADESEA_PAYOUT_DISABLED,
            gate: decision.reason,
            capability,
          }, { status: 503 })
        }
      }
    }

    const allowed = VALID_TRANSITIONS[current.status] || []
    if (!allowed.includes(status)) {
      console.log(`[Admin Payouts] PUT ${payoutId}: blocked transition ${current.status} → ${status}`)
      return NextResponse.json({ error: `Cannot transition from '${current.status}' to '${status}'` }, { status: 400 })
    }

    const evalDecision = String(current.aiEvalDecision ?? '').trim().toUpperCase()
    const settledEvalAllowsManualAction = current.tradeDataSnapshot == null || (
      current.aiEvalStatus === 'complete'
      && ['APPROVE', 'APPROVE_WITH_WARNING', 'REVIEW', 'HOLD_VERIFICATION'].includes(evalDecision)
    )

    const evalGateWouldBlock = status === 'approved'
      && !settledEvalAllowsManualAction
    let evalPinOverrideHolder: string | null = null
    if (evalGateWouldBlock && typeof overridePin === 'string' && overridePin.trim()) {
      evalPinOverrideHolder = await verifyGrantPin(overridePin)
      if (!evalPinOverrideHolder) {
        return NextResponse.json({
          error: 'Invalid override PIN. Enter a valid personal grant PIN to override the compliance evaluator.',
          gate: 'override_pin_invalid',
        }, { status: 403 })
      }
    }

    if (current.aiEvalStatus === 'running'
        && (status === 'approved' || status === 'paid' || status === 'rejected')) {
      return NextResponse.json({
        error: 'Blocked: Compliance Eval is still running. Wait for its final verdict, refresh, and then take the manual action.',
        gate: 'compliance_eval_running',
      }, { status: 409 })
    }

    if (!settledEvalAllowsManualAction && status === 'approved') {
      console.log(
        `[Admin Payouts] PUT ${payoutId}: proceeding against advisory evaluator verdict `
        + `${evalDecision || '(none)'} (status=${current.aiEvalStatus ?? 'none'})`,
      )
    }

    if (status === 'approved' || status === 'paid') {

      if (String(current.aiEvalReasonCode ?? '').toLowerCase() === 'fraud_confirmed') {
        console.warn(`[Admin Payouts] PUT ${payoutId}: blocked ${status} — persisted confirmed-fraud verdict`)
        return NextResponse.json({
          error: 'Blocked: this payout has a confirmed-fraud compliance verdict. Resolve the appeal and explicitly requeue compliance evaluation before approving or marking it paid.',
          gate: 'confirmed_fraud_verdict',
        }, { status: 403 })
      }

      const trader = await getUserById(current.userId).catch(() => null)
      if (!isIdenfyVerified(trader)) {
        return NextResponse.json({
          error: `Blocked: trader is not iDenfy-verified (kyc_status='${trader?.kycStatus ?? 'none'}', kyc_provider='${trader?.kycProvider ?? 'none'}'). A manual/legacy KYC approval no longer qualifies to be approved or paid — the trader must complete iDenfy verification first.`,
          gate: 'idenfy_required',
        }, { status: 403 })
      }

      if (trader?.caseFrozenAt) {
        return NextResponse.json({
          error: `Blocked: trader is under an active case freeze (since ${trader.caseFrozenAt}). Resolve and release the case before approving or recording payment.`,
          gate: 'case_frozen',
        }, { status: 403 })
      }

      let capAccounts: Awaited<ReturnType<typeof getAccountsByUserIdStrict>>
      try {
        capAccounts = await getAccountsByUserIdStrict(current.userId)
      } catch (capError: any) {
        console.warn(
          `[Admin Payouts] PUT ${payoutId}: funded-cap inventory failed userId=${current.userId}: `
          + `${capError?.message ?? 'unknown'}`,
        )
        return NextResponse.json({
          error: 'Unable to verify the trader\'s funded-account payout cap. Refusing the money-state transition; retry after the account inventory is available.',
          gate: 'funded_account_cap_unverifiable',
        }, { status: 503 })
      }
      if (!capAccounts.some(account => account.id === current.accountId)) {
        return NextResponse.json({
          error: 'Unable to bind the payout account to the trader account inventory. Refusing the money-state transition.',
          gate: 'funded_account_cap_unverifiable',
        }, { status: 503 })
      }
      const capVerdict = evaluateFundedCap(capAccounts, current.accountId)
      if (capVerdict.overCap) {
        return NextResponse.json({
          error: `Blocked by the funded-account payout cap — ${fundedCapRejectionReason(capVerdict)}`,
          gate: 'funded_account_cap_exceeded',
          overCap: true,
          cap: capVerdict.cap,
          rank: capVerdict.rank,
        }, { status: 422 })
      }

      try {
        const fraud = await userHasChargebackOrFraudFlag(current.userId)
        const fraudDisposition = classifyPayoutFraud({
          accountSignals: fraud.signals,
        })
        if (fraudDisposition.disposition === 'deny') {
          console.warn(`[Admin Payouts] PUT ${payoutId}: blocked ${status} — fraud ${fraud.reason} userId=${current.userId}`)
          return NextResponse.json({
            error: `Blocked: user has confirmed chargeback/fraud evidence — ${fraud.reason} Resolve the conclusive signal before approving or recording payment.`,
            gate: 'fraud_flag',
          }, { status: 403 })
        }
      } catch (fraudErr: any) {
        console.warn(`[Admin Payouts] PUT ${payoutId}: fraud lookup failed userId=${current.userId}: ${fraudErr?.message ?? 'unknown'}`)
        return NextResponse.json({
          error: 'Unable to verify the trader\'s fraud-flag standing right now. Refusing to approve/mark paid — try again in a few minutes.',
          gate: 'fraud_flag',
        }, { status: 503 })
      }
    }

    if (status === 'rejected' && !isManualRejectionRailSafe(current)) {
      return NextResponse.json({
        error: 'Blocked: a payout rail is claimed, in flight, or not conclusively reconciled. Reconcile the provider attempt before rejecting this payout.',
        gate: 'payout_payment_rail_conflict',
      }, { status: 409 })
    }
    const confirmedWisePaidProjection = status === 'paid'
      && String(current.paymentMethod ?? '').trim().toLowerCase() === 'wise'
      && Boolean(String(current.wiseTransferId ?? '').trim())
      && String(current.wiseSendStatus ?? '').trim().toLowerCase()
        === 'outgoing_payment_sent'
      && !current.mercuryRecipientId
      && !current.mercuryTransactionId
      && !current.mercuryStatus
      && !current.mercuryRequestId
      && !current.mercuryExecutionAttemptId
      && !current.mercurySendStatus
      && !current.mercurySendProposedAt
      && !current.mercuryLastPolledAt
      && !current.mercurySendTerminalAt
      && !current.mercurySendFailureReason
    if (
      (status === 'approved' || status === 'paid')
      && !confirmedWisePaidProjection
      && !isManualRejectionRailSafe(current)
    ) {
      return NextResponse.json({
        error: `Blocked: a payout rail is claimed, in flight, or not conclusively reconciled. Reconcile it before marking this payout ${status}.`,
        gate: 'payout_payment_rail_conflict',
      }, { status: 409 })
    }

    const isRevive = current.status === 'rejected'

    let paymentReceiptRecord: PayoutPaymentReceiptRecord | null = null
    let payout: typeof current | null
    if (status === 'approved') {
      const approved = await approvePayoutRequestExternallyManually({
        payoutRequestId: payoutId,
        expectedFromStatus: current.status as 'pending' | 'pending_review' | 'rejected',
        approvedBy: auth.user.id,
        approvedByEmail: auth.user.email,
        approvalReason: normalizedApprovalReason,
        adminNotes,
      })
      if (!approved.applied) {
        const standingReasons = new Set([
          'idenfy_required',
          'case_frozen',
          'fraud_flag',
          'funded_account_cap_exceeded',
          'target_account_unavailable',
        ])
        return NextResponse.json({
          error: approved.detail,
          code: approved.reason,
          gate: approved.reason,
        }, {
          status: approved.reason === 'persistence_failed'
            ? 500
            : approved.reason === 'transition_race'
              ? 409
              : approved.reason === 'funded_account_cap_exceeded'
                ? 422
                : standingReasons.has(approved.reason)
                  ? 403
                  : 400,
        })
      }
      payout = approved.payout
    } else if (status === 'paid') {
      const recorded = await recordExternalPayoutPayment({
        payoutRequestId: payoutId,
        recordedBy: auth.user.email ?? auth.user.id,
        receipt: paymentReceipt,
        adminNotes,
      })
      if (!recorded.applied) {
        const conflictReasons = new Set([
          'transition_race',
          'payment_rail_conflict',
          'confirmed_fraud',
          'evaluation_running',
          'receipt_exists',
          'provider_reference_reused',
        ])
        const standingReasons = new Set([
          'idenfy_required',
          'case_frozen',
          'fraud_flag',
          'funded_account_cap_exceeded',
          'target_account_unavailable',
        ])
        return NextResponse.json({
          error: recorded.detail,
          code: recorded.reason,
          gate: 'payout_paid_receipt_required',
        }, {
          status: recorded.reason === 'persistence_failed'
            ? 500
            : recorded.reason === 'funded_account_cap_exceeded'
              ? 422
              : standingReasons.has(recorded.reason)
                ? 403
            : conflictReasons.has(recorded.reason)
              ? 409
              : 400,
        })
      }
      paymentReceiptRecord = recorded.receipt
      payout = recorded.payout
    } else {

      payout = await updatePayoutRequest(
        payoutId,
        { status, adminNotes: operatorNoteOrAbsent },
        current.status,
      )
    }
    if (!payout) {

      const refreshed = await getPayoutRequestById(payoutId)
      if (status === 'rejected'
          && refreshed
          && String(refreshed.aiEvalReasonCode ?? '').toLowerCase() === 'fraud_confirmed') {
        const finalized = await finalizeTypedFraudRejection(refreshed)
        if (!finalized) {
          return NextResponse.json({
            error: 'A confirmed-fraud verdict landed concurrently, but its payment rail is claimed or in flight. Operations has been escalated.',
            gate: 'confirmed_fraud_payment_rail_conflict',
          }, { status: 409 })
        }
        return NextResponse.json({
          success: true,
          payout: await getPayoutRequestById(payoutId) ?? refreshed,
          message: 'Concurrent confirmed-fraud rejection finalized through the durable notification outbox.',
        })
      }
      if ((status === 'approved' || status === 'paid')
          && String(refreshed?.aiEvalReasonCode ?? '').toLowerCase() === 'fraud_confirmed') {
        return NextResponse.json({
          error: 'A confirmed-fraud compliance verdict landed concurrently. Approval/payment was blocked; refresh the payout.',
          gate: 'confirmed_fraud_verdict',
        }, { status: 409 })
      }
      if (status === 'rejected'
          && refreshed
          && !isManualRejectionRailSafe(refreshed)) {
        return NextResponse.json({
          error: 'A payout rail was claimed concurrently. The rejection was refused; reconcile the provider attempt and refresh.',
          gate: 'payout_payment_rail_conflict',
        }, { status: 409 })
      }
      if ((status === 'approved' || status === 'paid')
          && refreshed
          && !isManualRejectionRailSafe(refreshed)) {
        return NextResponse.json({
          error: 'A payout rail was claimed concurrently. The manual status change was refused; reconcile the provider attempt and refresh.',
          gate: 'payout_payment_rail_conflict',
        }, { status: 409 })
      }
      if (refreshed && refreshed.status !== current.status) {
        return NextResponse.json(
          { error: `Payout was concurrently moved to '${refreshed.status}' by another admin. Refresh and retry.` },
          { status: 409 },
        )
      }
      console.error(`[Admin Payouts] PUT ${payoutId}: DB write returned null`)
      return NextResponse.json({ error: 'Database write failed' }, { status: 500 })
    }

    console.log(`[Admin Payouts] PUT ${payoutId}: updated to ${payout.status}`)

    if (status !== 'approved') {

      const evaluatorDenied = ['DENY', 'DENY_AND_TERMINATE']
        .includes(String(payout.aiEvalDecision ?? '').trim().toUpperCase())
      const evaluatorTraderCopy = evaluatorDenied
        ? String(payout.aiEvalMessage ?? '').trim()
        : ''

      const traderDenialLine = status === 'rejected'
        ? (operatorNote
            ? `Your payout was not approved: ${operatorNote}`
            : (evaluatorTraderCopy || null))
        : null
      waitUntil(recordPayoutTransition(payoutId, current.status, status, {
        actor: auth.user.email ?? auth.user.id,
        actorKind: 'admin',
        message: traderDenialLine,
      }))
      if (status === 'rejected' && operatorNote && evaluatorTraderCopy) {
        waitUntil(recordPayoutTransition(payoutId, current.status, status, {
          actor: auth.user.email ?? auth.user.id,
          actorKind: 'admin',
          visibility: 'internal',
          message: `Operator denial note (internal) used for the trader notice: ${operatorNote}`
            + ` — evaluator denial copy suppressed: ${evaluatorTraderCopy}`,
        }))
      }
    }
    if (status === 'rejected' && isDiscordConfigured()) {
      const roleResult = await syncDiscordRoleForUser(payout.userId)
      if (!roleResult.success) {
        console.error('[Admin Payouts] Discord role reconciliation failed:', roleResult.error)
      }
    }

    if (isRevive) {
      await logWebhook({
        source: 'admin-payout-revive',
        entityId: payoutId,
        entityType: 'payout_request',
        statusBefore: current.status,
        statusAfter: payout.status,
        payload: { admin: auth.user.email, payoutId, accountId: current.accountId, amount: current.amount, adminNotes: adminNotes ?? null },
        processed: true,
      }).catch(() => {})
    }

    if (evalOverrideDecision) {
      await logWebhook({
        source: 'admin-payout-eval-override',
        entityId: payoutId,
        entityType: 'payout_request',
        statusBefore: current.status,
        statusAfter: payout.status,
        payload: {
          admin: auth.user.email,
          payoutId,
          accountId: current.accountId,
          amount: current.amount,
          overriddenEvaluatorDecision: evalOverrideDecision,
          adminNotes: adminNotes ?? null,
        },
        processed: true,
      }).catch(() => {})
    }

    if (evalPinOverrideHolder) {
      await logWebhook({
        source: 'admin-payout-eval-pin-override',
        entityId: payoutId,
        entityType: 'payout_request',
        statusBefore: current.status,
        statusAfter: payout.status,
        payload: {
          admin: auth.user.email,
          pinHolder: evalPinOverrideHolder,
          reason: typeof overrideReason === 'string' && overrideReason.trim() ? overrideReason.trim().slice(0, 500) : null,
          overriddenEvalDecision: evalDecision || null,
          overriddenEvalStatus: current.aiEvalStatus ?? null,
          payoutId,
          accountId: current.accountId,
          amount: current.amount,
        },
        processed: true,
      }).catch(() => {})
    }

    if (status === 'approved') {
      ;(async () => {
        try {
          const botUrl = process.env.DISCORD_BOT_INTERNAL_URL
          const botSecret = process.env.DISCORD_BOT_INTERNAL_SECRET
          if (!botUrl || !botSecret) return
          const traderUser = await getUserById(payout.userId).catch(() => null)
          const traderName = traderUser?.name ?? traderUser?.email ?? `user ${payout.userId.slice(0, 8)}`
          const adminName = auth.user.email ?? `admin ${auth.user.id.slice(0, 8)}`
          const adminPortalUrl = `${process.env.NEXT_PUBLIC_APP_URL || 'https://www.example.com'}/admin?tab=payouts`
          await fetch(`${botUrl}/telegram/notify-payout-approved`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'authorization': `Bearer ${botSecret}`,
            },
            body: JSON.stringify({
              payoutRequestId: payout.id,
              traderName,
              amountUsd: Number(payout.amount),
              approvedBy: adminName,
              adminPortalUrl,
            }),
            signal: AbortSignal.timeout(8_000),
          }).catch(err => console.warn('[Admin Payouts] telegram notify failed:', err?.message))
        } catch (err: any) {
          console.warn('[Admin Payouts] telegram IIFE failed:', err?.message)
        }
      })()
    }

    const user = await getUserById(payout.userId)
    if (user) {
      const protectedNotice = status === 'paid'
          ? 'paid'
          : status === 'rejected'
            ? 'rejected_generic'
            : null
      const customerNoticeClaimed = protectedNotice
        ? await claimStageEmail(payout.id, protectedNotice)
        : false

      let payoutAccountCreatedAt: string | null = null
      try {
        const { getAccountById } = await import('@/lib/db')
        const acctForSplit = await getAccountById(payout.accountId)
        payoutAccountCreatedAt = acctForSplit?.splitBasisAt ?? acctForSplit?.createdAt ?? null
      } catch (acctErr: any) {
        console.error('[Admin Payouts] split account lookup failed:', acctErr?.message)
      }

      const paymentAmounts = await (async () => {
        if (paymentReceiptRecord) {
          const grossAmountCents = Math.round(Number(payout.amount) * 100)
          return {
            grossAmountCents,
            traderShareBps: Math.round(
              accountTraderSharePct(payoutAccountCreatedAt) * 10_000,
            ),
            netAmountCents: paymentReceiptRecord.amountCents,
          }
        }
        try {
          const { getPayoutDispatchPaymentAmounts } = await import('@/lib/db')
          const frozen = await getPayoutDispatchPaymentAmounts(payout.id)
          if (frozen) return frozen
        } catch (termsErr: any) {
          console.error('[Admin Payouts] frozen terms lookup failed:', termsErr?.message)
        }
        const sharePct = accountTraderSharePct(payoutAccountCreatedAt)
        const grossAmountCents = Math.round(Number(payout.amount) * 100)
        return {
          grossAmountCents,
          traderShareBps: Math.round(sharePct * 10_000),
          netAmountCents: Math.round(grossAmountCents * sharePct),
        }
      })()
      ;(async () => {
        try {
          if (status === 'approved') {
            return
          }
          else if (status === 'paid') {
            if (!customerNoticeClaimed) return
            await sendPayoutPaidEmail(user.email, user.name, paymentAmounts)
          }
          else if (status === 'rejected') {

            const latest = await getPayoutRequestById(payout.id)
            if (latest && String(latest.aiEvalReasonCode ?? '').toLowerCase() === 'fraud_confirmed') {
              await finalizeTypedFraudRejection(latest)
            }
          }

          else if (status === 'pending_review') {
            if (await claimStageEmail(payout.id, 'under_review')) {
              await sendPayoutUnderReviewEmail(user.email, user.name, payout.amount, payout.id)
            }
          }
        } catch (err) {
          console.error("[Admin Payouts] Email failed [payouts/route.ts:833]")
        }
      })()

      if (status === 'paid') {
        try {
          await issuePayoutCertForPaidPayout({ payout, user })
        } catch (err: any) {
          console.error('[Admin Payouts] Cert issuance failed:', err?.message)
        }
        if (isDiscordConfigured()) {
          const roleResult = await syncDiscordRoleForUser(payout.userId)
          if (!roleResult.success) {
            console.error('[Admin Payouts] Discord role sync failed:', roleResult.error)
          }
        }
      }
    }

    if (status === 'paid') {
      waitUntil(ensureTradeseaPaidCycleAnchorReset(payout.id).catch((err: any) => {
        console.error('[Admin Payouts] cycle-anchor reset path error:', err?.message)
      }))

      waitUntil(initializeWealthchartsRequestRiskReset(payout.id)
        .then(() => ensureWealthchartsPaidRiskReset(payout.id)).catch((err: any) => {
        console.error('[Admin Payouts] WC risk-reset path error:', err?.message)
      }))
    }

    return NextResponse.json({
      success: true,
      payout,
      ...(paymentReceiptRecord ? { paymentReceipt: paymentReceiptRecord } : {}),
    })
  } catch (error: any) {
    console.error('[Admin Payouts] PUT error:', error)
    return NextResponse.json({ error: 'Failed to update payout' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const rateLimitResult = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
    if (rateLimitResult) return rateLimitResult

    const auth = await requireAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

    const { payoutId } = await request.json()
    if (!payoutId) {
      return NextResponse.json({ error: 'Missing payoutId' }, { status: 400 })
    }

    console.log(`[Admin Payouts] DELETE ${payoutId}`)
    const current = await getPayoutRequestById(payoutId)
    if (!current) {
      return NextResponse.json({ error: 'Payout not found or already deleted' }, { status: 404 })
    }
    if (String(current.aiEvalReasonCode ?? '').toLowerCase() === 'fraud_confirmed') {
      return NextResponse.json({
        error: 'Blocked: confirmed-fraud payout records are retained for denial-email and compliance audit history. Use the explicit appeal/requeue workflow instead.',
        gate: 'payout_delete_confirmed_fraud',
      }, { status: 409 })
    }
    if (current.aiEvalStatus === 'running' || !isManualRejectionRailSafe(current)) {
      return NextResponse.json({
        error: 'Blocked: this payout has an active evaluator or a claimed/live/ambiguous payment rail. Reconcile it before deleting the record.',
        gate: 'payout_delete_unsafe',
      }, { status: 409 })
    }
    const deleted = await deletePayoutRequest(payoutId)
    if (!deleted) {
      return NextResponse.json({
        error: 'Payout changed concurrently or is no longer safe to delete. Refresh and retry.',
        gate: 'payout_delete_unsafe',
      }, { status: 409 })
    }

    console.log(`[Admin Payouts] DELETE ${payoutId}: success`)
    return NextResponse.json({ success: true })
  } catch (error: any) {
    console.error('[Admin Payouts] DELETE error:', error)
    return NextResponse.json({ error: 'Failed to delete payout' }, { status: 500 })
  }
}
