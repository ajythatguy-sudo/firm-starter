import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
} from '@/lib/db'
import { getPowerup } from '@/lib/powerups'
import {
  mutateAdminAccountPowerupExact,
} from '@/lib/admin-powerup-account-mutation'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    const body = await request.json().catch(() => ({}))
    const accountId: string | undefined =
      typeof body.accountId === 'string' ? body.accountId.trim() : undefined
    const powerupType: string | undefined =
      typeof body.powerupType === 'string' ? body.powerupType.trim() : undefined
    const reason: string =
      typeof body.reason === 'string' && body.reason.trim().length > 0
        ? body.reason.trim()
        : '(no reason supplied)'

    if (!accountId) {
      return NextResponse.json({ error: 'accountId required' }, { status: 400 })
    }
    if (!powerupType) {
      return NextResponse.json({ error: 'powerupType required' }, { status: 400 })
    }

    const def = getPowerup(powerupType)
    const mutation = await mutateAdminAccountPowerupExact({
      operation: 'revoke',
      accountId,
      powerupType,
      adminId: admin.id,
      adminEmail: admin.email,
      reason,
      powerupLabel: def?.label ?? null,
      ruleKey: def?.ruleKey ?? null,
    })
    if (!mutation.ok) {
      return NextResponse.json(mutation.body, { status: mutation.status })
    }
    const { account, powerups, wasPresent } = mutation.result

    console.log("Application diagnostic [revoke/route.ts:57]"
    )

    return NextResponse.json({
      success: true,
      accountId,
      powerupType,
      wasPresent,
      powerups,
      message: wasPresent
        ? `Revoked '${powerupType}' on ${accountId}`
        : `'${powerupType}' was not present on ${accountId} (no-op)`,
    })
  } catch (error: any) {
    console.error('[AdminPowerupRevoke][FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: error?.message || 'Powerup revoke failed' }, { status: 500 })
  }
}
