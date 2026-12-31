import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { verifyToken } from '@/lib/auth'
import {
  assignUserIdenfyClientIdForInitiation,
  bindUserIdenfyClientIdForCurrentSession,
  claimUserKycInitiation,
  completeUserKycInitiation,
  createKycLog,
  ensureSchema,
  getLatestIdenfyScanRefForUser,
  getPayoutRequestsByUserId,
  getUserById,
  releaseIdenfyKycSessionOnRetirement,
  releaseUserKycInitiation,
  withKycSessionSideEffectLease,
} from '@/lib/db'
import { rateLimit } from '@/lib/rate-limit'
import {
  canonicalCallbackOrigin,
  fetchIdenfySessionStatus,
  isIdenfyClientIdForUser,
  recoverIdenfyClientIdForUser,
  stableIdenfyClientIdForUser,
  startKycSession,
  isIdenfyConfigured,
  isIdenfyVerified,
  KYC_MANUAL_EMAIL_INSTRUCTIONS,
} from '@/lib/kyc'
import { getUserPayoutEligibility } from '@/lib/payout-eligibility'

export const dynamic = 'force-dynamic'

const IDENFY_SESSION_TTL_MINUTES = 60
const IDENFY_ATTEMPT_STALE_SLACK_MINUTES = 30
const IDENFY_ATTEMPT_STALE_MINUTES = IDENFY_SESSION_TTL_MINUTES + IDENFY_ATTEMPT_STALE_SLACK_MINUTES

const IDENFY_RETIREMENT_STATUSES = ['EXPIRED', 'EXPIRED-DELETED', 'DELETED', 'ARCHIVED']

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const rateLimitResult = await rateLimit(request, { maxRequests: 10, windowMs: 60 * 1000 }, payload.userId)
    if (rateLimitResult) return rateLimitResult

    await ensureSchema()

    let user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    if (!user.emailVerified) {
      return NextResponse.json({
        error: 'Verify your email first.',
        gate: 'email_not_verified',
      }, { status: 403 })
    }

    if (isIdenfyVerified(user)) {
      return NextResponse.json({
        error: 'KYC already approved',
        status: 'approved',
      }, { status: 400 })
    }

    const attemptStatus = String(user.kycStatus ?? '').toLowerCase()
    if (user.kycProvider === 'idenfy' && ['pending', 'in_review'].includes(attemptStatus)) {

      const attemptUserId = user.id
      const attemptScanRef = String(user.kycProviderId ?? '').trim()
      let releasedRetiredAttempt = false
      let retryAfterSeconds = 0
      let retirementIdentityBlocked = false

      if (attemptStatus === 'pending' && attemptScanRef) {
        const submittedAtMs = user.kycSubmittedAt ? Date.parse(String(user.kycSubmittedAt)) : NaN

        const attemptAgeMinutes = Number.isFinite(submittedAtMs)
          ? (Date.now() - submittedAtMs) / 60_000
          : Infinity
        if (attemptAgeMinutes >= IDENFY_ATTEMPT_STALE_MINUTES) {
          try {
            const vendor = await fetchIdenfySessionStatus(attemptScanRef)
            const overall = String(vendor?.overall ?? '').toUpperCase()
            if (overall && IDENFY_RETIREMENT_STATUSES.includes(overall)) {
              const storedClientId = String(user.kycIdenfyClientId ?? '').trim()
              const vendorClientId = String(vendor?.clientId ?? '').trim()
              const recoverableClientId = isIdenfyClientIdForUser(vendorClientId, attemptUserId)
                ? vendorClientId
                : null
              if (
                (storedClientId && !isIdenfyClientIdForUser(storedClientId, attemptUserId))
                || (!storedClientId && !recoverableClientId)
                || (storedClientId && vendorClientId && storedClientId !== vendorClientId)
              ) {

                retirementIdentityBlocked = true
              } else {
                releasedRetiredAttempt = await withKycSessionSideEffectLease(attemptUserId, async () => {
                  if (!storedClientId && recoverableClientId) {
                    const bound = await bindUserIdenfyClientIdForCurrentSession({
                      userId: attemptUserId,
                      scanRef: attemptScanRef,
                      clientId: recoverableClientId,
                    })
                    if (!bound) return false
                  }
                  return releaseIdenfyKycSessionOnRetirement(attemptUserId, attemptScanRef)
                })
              }
              await createKycLog({
                userId: attemptUserId,
                provider: 'idenfy',
                providerId: attemptScanRef,
                eventType: `${overall}.reconciled`,
                status: releasedRetiredAttempt ? 'released' : 'stale',
                performedBy: 'system',
                details: { overall, source: 'kyc_initiate', sessionReleased: releasedRetiredAttempt },
              }).catch(() => {})
            }
          } catch (err: any) {

            if (err?.constraint === 'ck_kyc_reset_payout_rail_guard') {
              console.warn(`[KYC Initiate] retired-attempt release blocked by payout rail guard: user=${attemptUserId}`)
            } else {
              console.error('[KYC Initiate] retired-attempt check failed:', err?.message ?? err)
            }
          }
        } else {
          retryAfterSeconds = Math.max(60, Math.ceil((IDENFY_ATTEMPT_STALE_MINUTES - attemptAgeMinutes) * 60))
        }
      }

      if (releasedRetiredAttempt) {
        console.log(`[KYC] released retired iDenfy attempt on initiate: user=${attemptUserId} scanRef=${attemptScanRef}`)
        const refreshed = await getUserById(payload.userId)
        if (!refreshed) return NextResponse.json({ error: 'User not found' }, { status: 404 })

        user = refreshed
      } else if (retirementIdentityBlocked) {
        return NextResponse.json({
          error: 'We could not safely recover the identity attached to the expired verification. Contact support before retrying.',
          gate: 'idenfy_identity_recovery_required',
        }, { status: 503 })
      } else {
        return NextResponse.json({
          error: 'A KYC session is already active. If you closed the verification window before finishing, you can restart once that session expires, or ask support to reset it.',
          gate: 'kyc_attempt_active',
          ...(retryAfterSeconds > 0 ? { retryAfter: retryAfterSeconds } : {}),
        }, { status: 409 })
      }
    }

    const PRO_HISTORY_VALUES = ['never', 'former', 'current']
    const body = await request.json().catch(() => ({} as any))
    const disclosed = typeof body?.professionalTraderHistory === 'string' ? body.professionalTraderHistory : ''
    if (!user.professionalTraderHistory) {
      if (!PRO_HISTORY_VALUES.includes(disclosed)) {
        return NextResponse.json({
          error: 'Before starting verification, tell us whether you have ever traded as a registered professional.',
          gate: 'professional_disclosure_required',
        }, { status: 403 })
      }
      const { sql } = await import('@vercel/postgres')
      await sql.query(
        `UPDATE users SET professional_trader_history = $1, professional_trader_disclosed_at = NOW() WHERE id = $2`,
        [disclosed, user.id],
      )
      console.log(`[KYC] professional-trader disclosure recorded: user=${user.id} value=${disclosed}`)
    }

    const eligibility = await getUserPayoutEligibility(user.id)
    let hasPayoutHistory = false
    try {
      hasPayoutHistory = (await getPayoutRequestsByUserId(user.id)).length > 0
    } catch {   }

    const manualApproved = user.kycStatus === 'approved' && !isIdenfyVerified(user)
    const supportReverification = user.kycReverificationRequestedAt != null
    if (!eligibility.eligible && !hasPayoutHistory && !manualApproved && !supportReverification) {
      return NextResponse.json({
        error: eligibility.reason === 'no_funded_account'
          ? 'KYC unlocks once you have a funded account.'
          : `KYC unlocks at ${eligibility.minTradingDays} trading days + ${eligibility.minWinningDays} winning days. You're at ${eligibility.bestTradingDays} / ${eligibility.bestWinningDays}.`,
        gate: eligibility.reason,
        eligibility,
      }, { status: 403 })
    }

    const origin = request.nextUrl.origin
      || process.env.NEXT_PUBLIC_APP_URL
      || 'https://example.com'
    const admittedKyc = {
      status: user.kycStatus ?? null,
      provider: user.kycProvider ?? null,
      providerId: user.kycProviderId ?? null,
      reverificationRequestedAt: user.kycReverificationRequestedAt ?? null,
    }
    const claimToken = crypto.randomUUID()
    const claimed = await claimUserKycInitiation(user.id, claimToken, admittedKyc)
    if (!claimed) {
      return NextResponse.json({
        error: 'KYC changed or another session is already being created. Refresh before trying again.',
        gate: 'kyc_attempt_changed',
      }, { status: 409 })
    }

    const currentIdenfyScanRef = String(user.kycProvider ?? '').toLowerCase() === 'idenfy'
      ? String(user.kycProviderId ?? '').trim()
      : ''
    let canonicalClientId = String(user.kycIdenfyClientId ?? '').trim() || null
    let recoveredClientId: string | null = null
    let priorIdenfyScanRef = currentIdenfyScanRef
    if (!canonicalClientId && !priorIdenfyScanRef) {
      try {
        priorIdenfyScanRef = await getLatestIdenfyScanRefForUser(user.id) ?? ''
      } catch (error) {

        await releaseUserKycInitiation(user.id, claimToken).catch(() => {})
        throw error
      }
    }
    if (priorIdenfyScanRef) {
      let recovered: Awaited<ReturnType<typeof recoverIdenfyClientIdForUser>> = null
      try {
        recovered = await recoverIdenfyClientIdForUser(user.id, priorIdenfyScanRef)
      } catch (error: any) {
        console.error('[KYC Initiate] iDenfy identity recovery failed:', error?.message ?? error)
      }
      const vendorOverall = String(recovered?.status.overall ?? '').toUpperCase()
      const vendorFraudTags = Array.isArray(recovered?.status.fraudTags)
        ? recovered.status.fraudTags.map(tag => String(tag).trim().toUpperCase())
        : []
      const duplicateIdentityVerdict = vendorOverall === 'SUSPECTED'
        || (
          vendorOverall === 'DENIED'
          && vendorFraudTags.includes('DUPLICATE_PERSONAL_DATA')
        )
      if (duplicateIdentityVerdict) {
        await releaseUserKycInitiation(user.id, claimToken).catch(() => {})
        return NextResponse.json({
          error: 'This verification needs identity review. Retrying it would submit the same person again; contact support for adjudication.',
          gate: 'idenfy_suspected_escalation_required',
        }, { status: 409 })
      }
      if (['ACTIVE', 'REVIEWING'].includes(vendorOverall)) {
        await releaseUserKycInitiation(user.id, claimToken).catch(() => {})
        return NextResponse.json({
          error: 'Your previous verification is still active or under review. Complete that session or wait for its verdict instead of starting another.',
          gate: 'kyc_attempt_active',
        }, { status: 409 })
      }
      const historicalApprovedReverification = vendorOverall === 'APPROVED'
        && !currentIdenfyScanRef
        && supportReverification
      if (vendorOverall === 'APPROVED' && !historicalApprovedReverification) {
        await releaseUserKycInitiation(user.id, claimToken).catch(() => {})
        return NextResponse.json({
          error: 'iDenfy has already approved the previous verification. Contact support to synchronize that result; do not start another check.',
          gate: 'idenfy_status_sync_required',
        }, { status: 409 })
      }
      const retryablePriorStatuses = [
        'DENIED',
        'EXPIRED',
        'EXPIRED-DELETED',
        'DELETED',
        'ARCHIVED',
        ...(historicalApprovedReverification ? ['APPROVED'] : []),
      ]
      if (recovered && !retryablePriorStatuses.includes(vendorOverall)) {
        await releaseUserKycInitiation(user.id, claimToken).catch(() => {})
        return NextResponse.json({
          error: `The previous iDenfy scan returned ${vendorOverall || 'no terminal status'} and cannot be replaced safely. Contact support to synchronize or adjudicate it.`,
          gate: 'idenfy_status_not_retryable',
        }, { status: 409 })
      }
      recoveredClientId = recovered?.clientId ?? null
      const vendorClientId = String(recovered?.status.clientId ?? '').trim()
      if (!canonicalClientId && !recoveredClientId) {
        await releaseUserKycInitiation(user.id, claimToken).catch(() => {})
        return NextResponse.json({
          error: 'We could not safely recover the identity attached to your previous verification. Contact support before retrying.',
          gate: 'idenfy_identity_recovery_required',
        }, { status: 503 })
      }
      if (canonicalClientId && vendorClientId && vendorClientId !== canonicalClientId) {
        await releaseUserKycInitiation(user.id, claimToken).catch(() => {})
        return NextResponse.json({
          error: 'Your previous verification is attached to a different vendor identity. Contact support before retrying.',
          gate: 'idenfy_identity_mismatch',
        }, { status: 409 })
      }
    }

    canonicalClientId = canonicalClientId
      || recoveredClientId
      || stableIdenfyClientIdForUser(user.id)
    if (!isIdenfyClientIdForUser(canonicalClientId, user.id)) {
      await releaseUserKycInitiation(user.id, claimToken).catch(() => {})
      return NextResponse.json({
        error: 'The stored verification identity is invalid. Contact support before retrying.',
        gate: 'idenfy_identity_mismatch',
      }, { status: 409 })
    }
    let assignedClientId: string | null = null
    try {
      assignedClientId = await assignUserIdenfyClientIdForInitiation({
        userId: user.id,
        claimToken,
        candidateClientId: canonicalClientId,
      })
    } catch (error) {
      await releaseUserKycInitiation(user.id, claimToken).catch(() => {})
      throw error
    }
    if (!assignedClientId || assignedClientId !== canonicalClientId) {
      await releaseUserKycInitiation(user.id, claimToken).catch(() => {})
      return NextResponse.json({
        error: 'KYC identity changed while the session was being prepared. Refresh before trying again.',
        gate: 'kyc_attempt_changed',
      }, { status: 409 })
    }

    let session
    try {
      session = await startKycSession({
        externalUserId: user.id,
        idenfyClientId: assignedClientId,
        email: user.email,
        firstName: user.name,
        lastName: user.surname,
        country: user.country,

        successUrl: `${origin}/dashboard/kyc?kyc=success`,
        errorUrl: `${origin}/dashboard/kyc?kyc=error`,
        unverifiedUrl: `${origin}/dashboard/kyc?kyc=unverified`,

        callbackUrl: `${canonicalCallbackOrigin(origin)}/api/webhooks/idenfy`,
      })

      if (session.mode === 'manual') {

        await releaseUserKycInitiation(user.id, claimToken).catch(() => {})
      } else {

        const persisted = await completeUserKycInitiation({
          userId: user.id,
          claimToken,
          expected: admittedKyc,
          provider: session.mode,
          providerId: session.scanRef || `manual_${user.id}_${claimToken.slice(0, 12)}`,
          submittedAt: new Date().toISOString(),
        })
        if (!persisted) {
          await releaseUserKycInitiation(user.id, claimToken).catch(() => {})
          return NextResponse.json({
            error: 'KYC changed before the new session could be attached. No session link was issued; refresh and try again.',
            gate: 'kyc_attempt_changed',
          }, { status: 409 })
        }
      }
    } catch (error) {
      await releaseUserKycInitiation(user.id, claimToken).catch(() => {})
      throw error
    }

    if (session.mode === 'idenfy' && session.redirectUrl) {
      return NextResponse.json({
        mode: 'idenfy' as const,
        status: 'pending',
        redirectUrl: session.redirectUrl,
        scanRef: session.scanRef,
      })
    }

    return NextResponse.json({
      mode: 'manual' as const,
      status: 'action_required',
      message: session.reason === 'vendor_unavailable'
        ? 'Our verification vendor is temporarily unavailable. Try again in a few minutes, or email your documents per the instructions below.'
        : 'Automated verification is unavailable right now. Email your documents per the instructions below and our team will review them.',
      instructions: KYC_MANUAL_EMAIL_INSTRUCTIONS,
      supportEmail: 'support@example.com',
    })
  } catch (error: any) {
    console.error('[KYC Initiate] Error:', error)
    return NextResponse.json({ error: 'Failed to initiate KYC process' }, { status: 500 })
  }
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })
    return NextResponse.json({
      mode: isIdenfyConfigured() ? 'idenfy' as const : 'manual' as const,
      kycStatus: user.kycStatus || 'none',
    })
  } catch (error: any) {
    console.error('[KYC Initiate GET] Error:', error)
    return NextResponse.json({ error: 'Failed to fetch KYC mode' }, { status: 500 })
  }
}
