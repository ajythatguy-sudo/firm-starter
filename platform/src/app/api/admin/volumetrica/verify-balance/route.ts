import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, logWebhook } from '@/lib/db'
import { getAccount, updateAccountBalanceOnce } from '@/lib/volumetrica'

export const dynamic = 'force-dynamic'

const ACTION_NAMES: Record<number, string> = {
  0: 'Add', 1: 'Subtract', 2: 'Set', 3: 'Withdraw', 4: 'Deposit', 5: 'InternalUpdate',
}
const MAX_TEST_VALUE = 100
const EPSILON = 1

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    const body = await request.json().catch(() => ({}))
    const volAccountId = typeof body.volAccountId === 'string' ? body.volAccountId.trim() : ''
    const value = Number(body.value)
    const action = Number.isFinite(Number(body.action)) ? Number(body.action) : 0

    if (!volAccountId) {
      return NextResponse.json({ error: 'volAccountId required (the Volumetrica account id, not our internal accounts.id)' }, { status: 400 })
    }
    if (!Number.isFinite(value) || value <= 0 || value > MAX_TEST_VALUE) {
      return NextResponse.json({ error: `value must be a number 0 < v <= ${MAX_TEST_VALUE}` }, { status: 400 })
    }
    if (!(action in ACTION_NAMES)) {
      return NextResponse.json({ error: 'action must be 0=Add..5=InternalUpdate' }, { status: 400 })
    }

    const beforeRes = await getAccount(volAccountId)
    const before = beforeRes.success ? (beforeRes.data as any)?.balance : undefined
    if (!beforeRes.success || typeof before !== 'number') {
      const sc = beforeRes.statusCode
      const interpretation =
        sc === 401 || sc === 403
          ? `❌ API key is NOT authorized to read this account (HTTP ${sc}). UpdateBalance would also fail — fix auth before enabling the powerups.`
          : sc === 404
            ? `❌ Account not found for that Volumetrica id (HTTP 404). Double-check it's the volumetrica_account_id of a LIVE account on this environment.`
            : `❌ Could not read the account balance (HTTP ${sc ?? '?'}: ${beforeRes.message}). No write attempted.`
      return NextResponse.json({
        ok: false, phase: 'read_before', volAccountId,
        readStatusCode: sc ?? null, readMessage: beforeRes.message ?? null, interpretation,
      })
    }

    const updateRes = await updateAccountBalanceOnce(volAccountId, value, action)

    const afterRes = await getAccount(volAccountId)
    const after = afterRes.success && typeof (afterRes.data as any)?.balance === 'number'
      ? (afterRes.data as any).balance as number
      : null
    const delta = after != null ? Math.round((after - before) * 100) / 100 : null

    await logWebhook({
      source: 'admin-vol-balance-verify',
      entityId: volAccountId,
      entityType: 'volumetrica_account',
      statusBefore: String(before),
      statusAfter: after != null ? String(after) : 'unknown',
      payload: {
        admin: admin.email, adminId: admin.id, volAccountId, value, action,
        actionName: ACTION_NAMES[action], before, after, delta,
        updateSuccess: updateRes.success, updateStatusCode: updateRes.statusCode, updateMessage: updateRes.message,
      },
      processed: true,
    }).catch(() => {})

    let interpretation: string
    if (updateRes.success && delta != null && Math.abs(delta - value) <= EPSILON) {
      interpretation = `✅ ${ACTION_NAMES[action]} (action ${action}) WORKS — key authorized AND the balance moved by ~$${delta}. Safe to use this action for the powerups.`
    } else if (!updateRes.success && (updateRes.statusCode === 401 || updateRes.statusCode === 403)) {
      interpretation = `❌ Key is NOT authorized for /TradingAccount/UpdateBalance (HTTP ${updateRes.statusCode}). DO NOT enable the powerups — escalate to Volumetrica.`
    } else if (updateRes.success && delta != null && Math.abs(delta) <= EPSILON) {
      interpretation = `⚠️ Vendor returned success but the balance did NOT move with ${ACTION_NAMES[action]}. Try action 4 (Deposit) — that may be the one that moves tradeable balance.`
    } else if (updateRes.success && after == null) {
      interpretation = `⚠️ UpdateBalance returned success but we couldn't re-read the balance to confirm. Verify manually before enabling.`
    } else {
      interpretation = `⚠️ UpdateBalance failed (HTTP ${updateRes.statusCode ?? '?'}): ${updateRes.message}. Investigate before enabling.`
    }

    return NextResponse.json({
      ok: true, volAccountId, value, action, actionName: ACTION_NAMES[action],
      before, after, delta,
      updateSuccess: updateRes.success, updateStatusCode: updateRes.statusCode ?? null, updateMessage: updateRes.message ?? null,
      interpretation,
    })
  } catch (error: any) {
    console.error('[AdminVolBalanceVerify][FAIL]', error?.message)
    return NextResponse.json({ error: error?.message || 'verify-balance failed' }, { status: 500 })
  }
}
