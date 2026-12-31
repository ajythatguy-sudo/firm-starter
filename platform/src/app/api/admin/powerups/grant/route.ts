import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getUserByEmail,
  ensureSchema,
  addPowerupInventoryItem,
  logWebhook,
} from '@/lib/db'
import { getPowerup } from '@/lib/powerups'
import { isSessionBoostSlug } from '@/lib/session-boosts'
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
      typeof body.accountId === 'string' && body.accountId.trim() ? body.accountId.trim() : undefined
    const userEmail: string | undefined =
      typeof body.userEmail === 'string' && body.userEmail.trim() ? body.userEmail.trim().toLowerCase() : undefined
    const powerupType: string | undefined =
      typeof body.powerupType === 'string' ? body.powerupType.trim() : undefined
    const reason: string =
      typeof body.reason === 'string' && body.reason.trim().length > 0
        ? body.reason.trim()
        : '(no reason supplied)'

    if (!accountId && !userEmail) {
      return NextResponse.json({ error: 'accountId (direct grant) or userEmail (inventory grant) required' }, { status: 400 })
    }
    if (accountId && userEmail) {
      return NextResponse.json({ error: 'Provide accountId OR userEmail, not both — the modes are mutually exclusive.' }, { status: 400 })
    }
    if (!powerupType) {
      return NextResponse.json({ error: 'powerupType required' }, { status: 400 })
    }
    if (powerupType === 'funded_cap') {
      return NextResponse.json({
        error: "'funded_cap' is no longer a powerup. Use the cap-exempt tool (/api/admin/accounts/cap-exempt) instead.",
      }, { status: 400 })
    }

    const def = getPowerup(powerupType)
    if (!def) {
      return NextResponse.json({
        error: `Unknown powerupType '${powerupType}'. Must be one of the POWERUP_CATALOG slugs.`,
      }, { status: 400 })
    }

    if (userEmail) {

      if (powerupType === 'balance_boost') {
        return NextResponse.json({
          error: 'balance_boost is amount-based (credits real funds at purchase) — it cannot be comped as an inventory item. Use the paid purchase flow.',
        }, { status: 400 })
      }
      const targetUser = await getUserByEmail(userEmail)
      if (!targetUser) {
        return NextResponse.json({ error: `No user found for ${userEmail}` }, { status: 404 })
      }

      await ensureSchema()

      const item = {
        id: `admin_grant_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
        type: powerupType,
        purchasedAt: new Date().toISOString(),
        orderRef: `admin-grant:${admin.email}`,
      }
      await addPowerupInventoryItem(targetUser.id, item)

      let warning: string | undefined
      if (powerupType === 'profit_bonus') {
        const pct = Math.round((def.bonusPct ?? 0) * 100)
        warning = `⚠️ profit_bonus: once the trader ACTIVATES this, the cron credits REAL money (${pct}% of net profit per winning trade) to that account's Volumetrica balance while POWERUPS_PROFIT_BONUS_ENABLED is on.`
      }

      await logWebhook({
        source: 'admin-powerup-grant',
        entityId: targetUser.id,
        entityType: 'user',
        statusBefore: `inventory:${powerupType}`,
        statusAfter: `granted-to-inventory:${powerupType}`,
        payload: {
          admin: admin.email,
          adminId: admin.id,
          mode: 'inventory',
          powerupType,
          powerupLabel: def.label,
          ruleKey: def.ruleKey,
          itemId: item.id,
          reason,
          userEmail,
          userId: targetUser.id,
        },
        processed: true,
      }).catch(() => {})

      console.log("Application diagnostic [grant/route.ts:113]"
      )

      return NextResponse.json({
        success: true,
        mode: 'inventory',
        userEmail,
        userId: targetUser.id,
        itemId: item.id,
        powerupType,
        warning,
        message: `Granted '${def.label}' to ${userEmail}'s inventory — they activate it and choose the account on /dashboard/powerups.`,
      })
    }

    if (!accountId) {

      return NextResponse.json({ error: 'accountId required' }, { status: 400 })
    }

    if (isSessionBoostSlug(powerupType)) {
      return NextResponse.json({
        error: `'${powerupType}' is a Session Profit Boost — it is scheduled per session window via the purchase→activate flow, not a passive account flag. Granting the flag here would have no effect. Use the inventory/activate path to comp a trader.`,
      }, { status: 400 })
    }

    const noOp = powerupType === 'balance_boost'
    let warning: string | undefined
    if (powerupType === 'balance_boost') {
      warning = 'balance_boost is repeatable/amount-based — granting the flag does NOT credit any balance. This is a near no-op; use the paid purchase flow to actually add funds.'
    } else if (powerupType === 'profit_bonus') {
      const pct = Math.round((def.bonusPct ?? 0) * 100)
      warning = `⚠️ profit_bonus is NOT a passive flag: while POWERUPS_PROFIT_BONUS_ENABLED is ON, the cron credits REAL money (${pct}% of net profit) to this account's Volumetrica balance for EVERY winning trade closed after now. You are comping this trader into the real-money bonus stream.`
    }

    const mutation = await mutateAdminAccountPowerupExact({
      operation: 'grant',
      accountId,
      powerupType,
      adminId: admin.id,
      adminEmail: admin.email,
      reason,
      powerupLabel: def.label,
      ruleKey: def.ruleKey,
      noOp,
    })
    if (!mutation.ok) {
      return NextResponse.json(mutation.body, { status: mutation.status })
    }
    const { account, powerups, wasPresent: alreadyOwned } = mutation.result

    console.log("Application diagnostic [grant/route.ts:166]"
    )

    return NextResponse.json({
      success: true,
      accountId,
      powerupType,
      alreadyOwned,
      noOp,
      warning,
      powerups,
      message: `Granted '${def.label}' on ${accountId}`,
    })
  } catch (error: any) {
    console.error('[AdminPowerupGrant][FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: error?.message || 'Powerup grant failed' }, { status: 500 })
  }
}
