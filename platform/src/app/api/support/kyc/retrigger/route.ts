import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import { redactSupportFreeText } from '@/lib/support-dto'
import { verifyGrantPin } from '@/lib/grant-pin'
import {
  isIdenfyClientIdForUser,
  isIdenfyVerified,
  recoverIdenfyClientIdForUser,
} from '@/lib/kyc'
import {
  bindUserIdenfyClientIdForCurrentSession,
  ensureSchemaStrict,
  getUserByEmail,
  getUserById,
  clearUserKycForReverification,
  createKycLog,
  countRailLockedPayoutsByUserIdStrict,
  withKycSessionSideEffectLease,
} from '@/lib/db'
import { sendKycReverificationEmail } from '@/lib/email'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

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

  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
  const userId = typeof body?.userId === 'string' ? body.userId.trim() : ''
  const reason: string =
    typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 500) : ''
  const traderNote: string | null =
    typeof body?.traderNote === 'string' && body.traderNote.trim()
      ? body.traderNote.trim().slice(0, 200)
      : null

  const audit = async (
    result: 'success' | 'failure' | 'denied',
    detail: string,
    targetUserId?: string | null,
  ) =>
    logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.kyc_retrigger',
      targetUserId: targetUserId ?? null,
      targetEmail: email || null,
      result,
      ...(result === 'success' ? { detail } : { failureReason: detail }),
    })

  try {

    await ensureSchemaStrict()

    if (!email && !userId) {
      return supportJson({ error: 'Pass an email or a userId.' }, { status: 400 })
    }
    if (!reason) {
      return supportJson(
        { error: 'A reason is required — it is the only record of why this verification was reset.' },
        { status: 400 },
      )
    }

    const target = userId ? await getUserById(userId) : await getUserByEmail(email)
    if (!target) {
      await audit('failure', 'target_not_found')
      return supportJson({ error: 'No Pilot account found for that trader.' }, { status: 404 })
    }

    const wasIdenfyApproved = isIdenfyVerified(target)
    const expectedKyc = {
      status: target.kycStatus ?? null,
      provider: target.kycProvider ?? null,
      providerId: target.kycProviderId ?? null,
      reverificationRequestedAt: target.kycReverificationRequestedAt ?? null,
    }

    const wasManualApproved = target.kycStatus === 'approved' && !wasIdenfyApproved

    const railLockedCount = await countRailLockedPayoutsByUserIdStrict(target.id)
    if (railLockedCount > 0) {
      await audit('denied', `payout_on_rail: n=${railLockedCount}`, target.id)
      return supportJson(
        {
          error: 'This trader has a payout that is already approved or processing. Resetting KYC now would fail that payout closed on the rail — escalate to an admin.',
          gate: 'payout_on_rail',
        },
        { status: 409 },
      )
    }

    const clearWithIdenfyIdentityFence = async (clientIdToBind: string | null) =>
      withKycSessionSideEffectLease(target.id, async () => {
        if (clientIdToBind) {
          const bound = await bindUserIdenfyClientIdForCurrentSession({
            userId: target.id,
            scanRef: String(target.kycProviderId ?? '').trim(),
            clientId: clientIdToBind,
          })
          if (!bound) return false
        }
        return clearUserKycForReverification(target.id, {
          grantEligibilityBypass: true,
          expected: expectedKyc,
        })
      })

    if (wasManualApproved) {
      await createKycLog({
        userId: target.id,
        provider: target.kycProvider ?? 'manual',
        providerId: target.kycProviderId ?? null,
        eventType: 'support_reverification_invitation',
        performedBy: actor.email,
        details: {
          resetFrom: 'manual_approved',
          previousProvider: target.kycProvider ?? null,
          previousRejectedReason: target.kycRejectedReason ?? null,
          preservedUntilInitiation: true,
          reason,
          actorId: actor.id,
          actorEmail: actor.email,
          via: 'support-portal',
        },
      }).catch(() => {})
      const emailResult = await sendKycReverificationEmail(
        target.email,
        target.name || 'there',
        traderNote,
        { verdictPreservedUntilInitiation: true },
      ).catch(() => ({ success: false }))
      const emailed = emailResult.success === true
      await audit(
        emailed ? 'success' : 'failure',
        `invited_manual_approved preserved=true emailed=${emailed}`,
        target.id,
      )
      return supportJson({
        success: true,
        previousStatus: 'approved',
        emailSent: emailed,
        verdictPreservedUntilInitiation: true,
        message: emailed
          ? `A new KYC invitation was emailed to ${target.email}. Their legacy manual approval stays in place until they begin the fresh check.`
          : `The KYC invitation email FAILED for ${target.email}. Their legacy manual approval was left unchanged — tell them to open their KYC page directly.`,
      })
    }

    const prepareIdenfyReset = async (): Promise<{
      response: Response | null
      clientIdToBind: string | null
    }> => {
      const isCurrentIdenfy = String(target.kycProvider ?? '').toLowerCase() === 'idenfy'
      const scanRef = isCurrentIdenfy ? String(target.kycProviderId ?? '').trim() : ''
      if (!isCurrentIdenfy) return { response: null, clientIdToBind: null }
      if (!scanRef) {
        await audit('denied', 'idenfy_scan_ref_missing', target.id)
        return {
          response: supportJson({
            error: 'This iDenfy verification has no current scan reference, so its vendor identity cannot be preserved safely. Nothing was reset; escalate the case.',
            gate: 'idenfy_identity_recovery_required',
          }, { status: 409 }),
          clientIdToBind: null,
        }
      }

      let recovered: Awaited<ReturnType<typeof recoverIdenfyClientIdForUser>> = null
      try {
        recovered = await recoverIdenfyClientIdForUser(target.id, scanRef)
      } catch (error: any) {
        console.error('[SupportKycRetrigger] iDenfy identity preflight failed:', error?.message ?? error)
      }
      if (!recovered) {
        await audit('denied', 'idenfy_status_unavailable', target.id)
        return {
          response: supportJson({
            error: 'iDenfy did not return the current verification. Nothing was reset; retry later or escalate the vendor case.',
            gate: 'idenfy_status_unavailable',
          }, { status: 503 }),
          clientIdToBind: null,
        }
      }

      const overall = String(recovered.status.overall ?? '').toUpperCase()
      const fraudTags = Array.isArray(recovered.status.fraudTags)
        ? recovered.status.fraudTags.map(tag => String(tag).trim().toUpperCase())
        : []
      const duplicateIdentityVerdict = overall === 'SUSPECTED'
        || (
          overall === 'DENIED'
          && fraudTags.includes('DUPLICATE_PERSONAL_DATA')
        )
      if (duplicateIdentityVerdict) {
        await audit('denied', 'idenfy_suspected_escalation_required', target.id)
        return {
          response: supportJson({
            error: 'iDenfy flagged duplicate personal data on this exact scan. Resetting it would repeat the same identity loop; escalate the vendor case instead.',
            gate: 'idenfy_suspected_escalation_required',
            scanRef,
          }, { status: 409 }),
          clientIdToBind: null,
        }
      }
      if (['ACTIVE', 'REVIEWING'].includes(overall)) {
        await audit('denied', `idenfy_session_not_final:${overall}`, target.id)
        return {
          response: supportJson({
            error: `The current iDenfy scan is ${overall.toLowerCase()} and cannot be replaced yet. Complete it or escalate the existing scan.`,
            gate: 'idenfy_session_not_final',
            scanRef,
          }, { status: 409 }),
          clientIdToBind: null,
        }
      }
      if (overall === 'APPROVED' && !wasIdenfyApproved) {

        await audit('denied', 'idenfy_status_sync_required', target.id)
        return {
          response: supportJson({
            error: 'iDenfy now reports this exact scan as approved. Nothing was reset; ask an admin to sync the live provider result.',
            gate: 'idenfy_status_sync_required',
            scanRef,
          }, { status: 409 }),
          clientIdToBind: null,
        }
      }
      const resettableTerminalStatuses = [
        'APPROVED',
        'DENIED',
        'EXPIRED',
        'EXPIRED-DELETED',
        'DELETED',
        'ARCHIVED',
      ]
      if (!resettableTerminalStatuses.includes(overall)) {
        await audit('denied', `idenfy_status_not_resettable:${overall || 'missing'}`, target.id)
        return {
          response: supportJson({
            error: `iDenfy returned ${overall || 'no terminal status'} for this scan. Nothing was reset; escalate the existing scan.`,
            gate: 'idenfy_status_not_resettable',
            scanRef,
          }, { status: 409 }),
          clientIdToBind: null,
        }
      }

      const storedClientId = String(target.kycIdenfyClientId ?? '').trim()
      const vendorClientId = String(recovered.status.clientId ?? '').trim()
      if (
        !recovered.clientId
        || (storedClientId && !isIdenfyClientIdForUser(storedClientId, target.id))
        || (storedClientId && storedClientId !== recovered.clientId)
        || vendorClientId !== recovered.clientId
      ) {
        await audit('denied', 'idenfy_identity_mismatch', target.id)
        return {
          response: supportJson({
            error: 'The current scan cannot be matched safely to this trader\'s stored iDenfy identity. Nothing was reset; escalate the case.',
            gate: 'idenfy_identity_mismatch',
            scanRef,
          }, { status: 409 }),
          clientIdToBind: null,
        }
      }
      return {
        response: null,
        clientIdToBind: storedClientId ? null : recovered.clientId,
      }
    }

    if (wasIdenfyApproved) {
      const pinHolder = await verifyGrantPin(body?.grantPin)
      if (!pinHolder) {
        await audit('denied', 'approved_reset_without_pin', target.id)
        return supportJson(
          {
            error: 'This trader is already iDenfy-verified. Clearing an approved verification removes the check that gates their payouts, so it needs your personal grant PIN.',
            gate: 'grant_pin_required',
            currentStatus: target.kycStatus ?? null,
          },
          { status: 403 },
        )
      }
      const resetPreflight = await prepareIdenfyReset()
      if (resetPreflight.response) return resetPreflight.response
      const cleared = await clearWithIdenfyIdentityFence(resetPreflight.clientIdToBind)
      if (!cleared) {
        await audit('denied', 'kyc_attempt_changed', target.id)
        return supportJson(
          {
            error: 'The trader\'s KYC attempt changed or a new session began while this reset was open. Nothing was cleared; refresh the lookup before trying again.',
            gate: 'kyc_attempt_changed',
          },
          { status: 409 },
        )
      }
      await createKycLog({
        userId: target.id,
        provider: target.kycProvider ?? 'manual',
        providerId: target.kycProviderId ?? null,
        eventType: 'support_reverification_reset',
        performedBy: actor.email,
        details: {
          resetFrom: 'approved',
          previousProvider: target.kycProvider ?? null,
          previousRejectedReason: target.kycRejectedReason ?? null,
          reason,
          pinHolder,
          actorId: actor.id,
          actorEmail: actor.email,
          via: 'support-portal',
        },
      }).catch(() => {})
      const emailResult = await sendKycReverificationEmail(
        target.email,
        target.name || 'there',
        traderNote,
      ).catch(() => ({ success: false }))
      const emailed = emailResult.success === true
      await audit(
        emailed ? 'success' : 'failure',
        `reset_from=approved pinHolder=${pinHolder} emailed=${emailed}`,
        target.id,
      )
      return supportJson({
        success: true,
        previousStatus: 'approved',
        emailSent: emailed,
        message: `Verification cleared for ${target.email}. Their payouts are gated until they re-verify.`
          + (emailed ? ' They have been emailed a dashboard invitation.' : ' The email FAILED to send — tell them directly.'),
      })
    }

    const previousStatus = target.kycStatus ?? 'none'
    const resetPreflight = await prepareIdenfyReset()
    if (resetPreflight.response) return resetPreflight.response
    const cleared = await clearWithIdenfyIdentityFence(resetPreflight.clientIdToBind)
    if (!cleared) {
      await audit('denied', 'kyc_attempt_changed', target.id)
      return supportJson(
        {
          error: 'The trader\'s KYC attempt changed or a new session began while this reset was open. Nothing was cleared; refresh the lookup before trying again.',
          gate: 'kyc_attempt_changed',
        },
        { status: 409 },
      )
    }
    await createKycLog({
      userId: target.id,
      provider: target.kycProvider ?? 'manual',
      providerId: target.kycProviderId ?? null,
      eventType: 'support_reverification_reset',
      performedBy: actor.email,
      details: {
        resetFrom: previousStatus,
        previousProvider: target.kycProvider ?? null,
        previousRejectedReason: target.kycRejectedReason ?? null,
        reason,
        actorId: actor.id,
        actorEmail: actor.email,
        via: 'support-portal',
      },
    }).catch(() => {})
    const emailResult = await sendKycReverificationEmail(
      target.email,
      target.name || 'there',
      traderNote,
    ).catch(() => ({ success: false }))
    const emailed = emailResult.success === true
    await audit(
      emailed ? 'success' : 'failure',
      `reset_from=${previousStatus} emailed=${emailed}`,
      target.id,
    )

    return supportJson({
      success: true,
      previousStatus,
      emailSent: emailed,
      message: `Verification reset for ${target.email} (was: ${previousStatus}). They can start a fresh check from their KYC page.`
        + (emailed ? ' They have been emailed a dashboard invitation.' : ' The email FAILED to send — tell them directly.'),
      note: 'A one-attempt support re-verification permit was issued and is consumed when the trader starts the new session.',
    })
  } catch (error: any) {
    if (error?.constraint === 'ck_kyc_reset_payout_rail_guard') {
      await audit('denied', 'payout_entered_rail_during_reset', userId || null)
      return supportJson(
        {
          error: 'A payout entered the approved/processing rail while this reset was being checked. KYC was not cleared; escalate to an admin.',
          gate: 'payout_on_rail',
        },
        { status: 409 },
      )
    }
    console.error('[SupportKycRetrigger] failed:', error?.message || error)
    await audit('failure', error?.message || 'unknown_error')
    return supportJson(
      { error: redactSupportFreeText(error?.message) || 'Failed to reset verification' },
      { status: 500 },
    )
  }
}
