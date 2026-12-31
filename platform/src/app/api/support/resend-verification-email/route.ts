import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import {
  ensureSchema,
  getUserById,
  getUserByEmail,
  createEmailVerificationCode,
  checkRateLimit,
  recordRateLimit,
} from '@/lib/db'
import { sendVerificationCodeEmail } from '@/lib/email'

export const dynamic = 'force-dynamic'

const MAX_SEND_ATTEMPTS = 5
const SEND_WINDOW = 15 * 60 * 1000

export async function POST(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user: actor, role } = gate.actor

  let targetLabel = ''
  try {
    await ensureSchema()
    const body = await request.json().catch(() => ({}))
    const userId = typeof body?.userId === 'string' ? body.userId.trim() : ''
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
    targetLabel = userId || email

    if (!userId && !email) {
      return supportJson({ error: 'Pass userId or email' }, { status: 400 })
    }

    const target = userId ? await getUserById(userId) : await getUserByEmail(email)
    if (!target) {
      await logSupportAudit({
        actorUserId: actor.id,
        actorEmail: actor.email,
        actorRole: role,
        action: 'support.resend_verification_email',
        targetUserId: userId || null,
        targetEmail: email || null,
        result: 'failure',
        failureReason: 'not_found',
      })
      return supportJson({ error: 'No Pilot account found for that email or user id' }, { status: 404 })
    }

    if (target.emailVerified) {
      await logSupportAudit({
        actorUserId: actor.id,
        actorEmail: actor.email,
        actorRole: role,
        action: 'support.resend_verification_email',
        targetUserId: target.id,
        targetEmail: target.email,
        result: 'denied',
        failureReason: 'already_verified',
      })
      return supportJson(
        { error: 'That email is already verified — there is nothing to re-issue.' },
        { status: 409 },
      )
    }

    const rateKey = `support-verify-send:${target.id}`
    const allowed = await checkRateLimit(rateKey, SEND_WINDOW, MAX_SEND_ATTEMPTS)
    if (!allowed) {
      await logSupportAudit({
        actorUserId: actor.id,
        actorEmail: actor.email,
        actorRole: role,
        action: 'support.resend_verification_email',
        targetUserId: target.id,
        targetEmail: target.email,
        result: 'denied',
        failureReason: 'rate_limited',
      })
      return supportJson(
        { error: 'This account has already been sent 5 verification codes in the last 15 minutes. Wait before sending another.' },
        { status: 429 },
      )
    }
    await recordRateLimit(rateKey, SEND_WINDOW)

    const code = await createEmailVerificationCode(target.email)
    const sent = await sendVerificationCodeEmail(target.email, target.name, code)

    if (!sent.success) {

      await logSupportAudit({
        actorUserId: actor.id,
        actorEmail: actor.email,
        actorRole: role,
        action: 'support.resend_verification_email',
        targetUserId: target.id,
        targetEmail: target.email,
        result: 'failure',
        failureReason: `send_failed: ${sent.error ?? 'unknown'}`,
      })
      return supportJson(
        {
          error: 'A fresh code was generated but the email failed to send. The trader\'s previous code is '
            + 'no longer valid — retry, or escalate if it keeps failing.',
        },
        { status: 502 },
      )
    }

    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.resend_verification_email',
      targetUserId: target.id,
      targetEmail: target.email,
      result: 'success',
      detail: 'new 15-minute code issued; prior code invalidated',
    })

    return supportJson({
      ok: true,
      message: `A new verification code was sent to ${target.email}. It expires in 15 minutes, and any `
        + 'earlier code they were sent no longer works.',
    })
  } catch (error: any) {
    console.error('[SupportResendVerification] failed:', error?.message || error)
    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.resend_verification_email',
      targetEmail: targetLabel || null,
      result: 'failure',
      failureReason: error?.message || 'unknown_error',
    })
    return supportJson({ error: 'Failed to re-issue the verification code' }, { status: 500 })
  }
}
