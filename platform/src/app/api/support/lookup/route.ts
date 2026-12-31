import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import { ensureSchema, getUserByEmail, getUserById, getAccountsByUserId } from '@/lib/db'
import { toSupportUserDto, toSupportAccountDto } from '@/lib/support-dto'
import { getAccountActivity } from '@/lib/support-activity'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user: actor, role } = gate.actor

  const { searchParams } = new URL(request.url)
  const email = searchParams.get('email')?.trim().toLowerCase() || ''
  const userId = searchParams.get('userId')?.trim() || ''

  if (!email && !userId) {
    return supportJson({ error: 'Pass ?email= or ?userId=' }, { status: 400 })
  }

  try {
    await ensureSchema()

    const target = email ? await getUserByEmail(email) : await getUserById(userId)
    if (!target) {
      await logSupportAudit({
        actorUserId: actor.id,
        actorEmail: actor.email,
        actorRole: role,
        action: 'support.user_search',
        targetEmail: email || null,
        targetUserId: userId || null,
        result: 'failure',
        failureReason: 'not_found',
      })
      return supportJson({ error: 'No Pilot account found for that email or user id' }, { status: 404 })
    }

    const accounts = await getAccountsByUserId(target.id).catch((e: any) => {
      console.error('[SupportLookup] accounts failed:', e?.message || e)
      return []
    })

    const accountDtos = accounts.map(toSupportAccountDto)

    const activity = await getAccountActivity(accounts, {
      email: target.email,
      caseFrozenAt: target.caseFrozenAt ?? null,
    }).catch((e: any) => {
      console.error('[SupportLookup] activity failed:', e?.message || e)
      return []
    })

    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.user_search',
      targetUserId: target.id,
      targetEmail: target.email,
      result: 'success',
      detail: `accounts=${accountDtos.length}`,
    })

    return supportJson({
      ok: true,
      user: toSupportUserDto(target),
      accounts: accountDtos,
      activity,
      provisioning: {

        pending: accountDtos.filter(a => a.provisioningStatus === 'pending').length,
        failed: accountDtos.filter(a => a.provisioningStatus === 'failed').length,
        completed: accountDtos.filter(a => a.provisioningStatus === 'completed').length,
      },
    })
  } catch (error: any) {
    console.error('[SupportLookup] failed:', error?.message || error)
    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.user_search',
      targetEmail: email || null,
      targetUserId: userId || null,
      result: 'failure',
      failureReason: error?.message || 'unknown_error',
    })
    return supportJson({ error: 'Lookup failed' }, { status: 500 })
  }
}
