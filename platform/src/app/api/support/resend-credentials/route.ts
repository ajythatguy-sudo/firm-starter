import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import { ensureSchema, getUserById, getUserByEmail } from '@/lib/db'
import { sendCredentialsEmail } from '@/lib/email'
import { ensureLiveTradingPassword } from '@/lib/deepcharts-login'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user: actor, role } = gate.actor

  let targetEmail: string | null = null
  try {
    await ensureSchema()

    const body = await request.json().catch(() => ({}))
    const userId = typeof body?.userId === 'string' ? body.userId.trim() : ''
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
    if (!userId && !email) {
      return supportJson({ error: 'userId or email required' }, { status: 400 })
    }

    const target = userId ? await getUserById(userId) : await getUserByEmail(email)
    if (!target) {
      await logSupportAudit({
        actorUserId: actor.id, actorEmail: actor.email, actorRole: role,
        action: 'support.resend_credentials',
        targetEmail: email || null, targetUserId: userId || null,
        result: 'failure', failureReason: 'user_not_found',
      })
      return supportJson({ error: 'User not found' }, { status: 404 })
    }
    targetEmail = target.email

    if (!target.volumetricaUserId) {
      await logSupportAudit({
        actorUserId: actor.id, actorEmail: actor.email, actorRole: role,
        action: 'support.resend_credentials',
        targetUserId: target.id, targetEmail: target.email,
        result: 'failure', failureReason: 'no_trading_account',
      })
      return supportJson(
        { error: 'This trader does not have a trading account yet — nothing to resend.' },
        { status: 400 },
      )
    }

    const { password: livePw, healed } = await ensureLiveTradingPassword(target)
    if (!livePw) {
      await logSupportAudit({
        actorUserId: actor.id, actorEmail: actor.email, actorRole: role,
        action: 'support.resend_credentials',
        targetUserId: target.id, targetEmail: target.email,
        result: 'failure', failureReason: 'no_working_password',
      })
      return supportJson(
        { error: 'Could not produce a working platform password. Escalate to an admin.' },
        { status: 502 },
      )
    }

    await sendCredentialsEmail(target.email, target.name, target.email, livePw)

    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.resend_credentials',
      targetUserId: target.id,
      targetEmail: target.email,
      result: 'success',
      detail: healed ? 'rotated_dead_password' : 'resent_existing',
    })

    return supportJson({
      ok: true,
      passwordReset: healed,
      message: healed
        ? `Stored credentials were dead — a working login was reset and sent to ${target.email}`
        : `Credentials re-sent to ${target.email}`,
    })
  } catch (error: any) {
    console.error("[SupportResendCredentials] failed [resend-credentials/route.ts:86]")
    await logSupportAudit({
      actorUserId: actor.id, actorEmail: actor.email, actorRole: role,
      action: 'support.resend_credentials',
      targetEmail, result: 'failure',
      failureReason: error?.message || 'unknown_error',
    })
    return supportJson({ error: 'Failed to resend credentials' }, { status: 500 })
  }
}
