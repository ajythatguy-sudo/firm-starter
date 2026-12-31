import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { verifyGrantPin } from '@/lib/grant-pin'
import {
  getUserById, getUserByEmail, ensureSchema, logWebhook,
} from '@/lib/db'
import {
  grantTradeseaAccount, TradeseaGrantError,
  type GrantAccountType, type GrantBillingStyle,
} from '@/lib/rithmic/grant'
import {
  getTradeseaReleaseDecision,
  TRADESEA_INTERNAL_ACTION_DISABLED,
} from '@/lib/tradesea-release-policy'

export const dynamic = 'force-dynamic'

export const maxDuration = 60

export async function POST(request: NextRequest) {
  const t0 = Date.now()
  console.log('[api/admin/tradesea/grant] POST start')
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      console.warn('[api/admin/tradesea/grant] no auth cookie')
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      console.warn('[api/admin/tradesea/grant] invalid token')
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      console.warn("[api/admin/tradesea/grant] non-admin attempted: [grant/route.ts:38]")
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }
    console.log("[api/admin/tradesea/grant] [grant/route.ts:41]")

    const releaseDecision = getTradeseaReleaseDecision('admin_expansive_write')
    if (!releaseDecision.allowed) {
      return NextResponse.json(TRADESEA_INTERNAL_ACTION_DISABLED, { status: 503 })
    }

    await ensureSchema()

    const body = await request.json().catch(() => ({}))
    const { email, accountType, accountSize, billingStyle, accountStyle, evalAccountId } = body || {}
    console.log("[api/admin/tradesea/grant] body [grant/route.ts:52]")

    const reason: string | null =
      typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 500) : null
    const relatedOrderId: string | null =
      typeof body?.relatedOrderId === 'string' && body.relatedOrderId.trim() ? body.relatedOrderId.trim().slice(0, 100) : null

    const grantedByName = await verifyGrantPin(body?.grantPin)
    if (!grantedByName) {
      return NextResponse.json(
        { error: 'grant_pin_required', message: 'A valid personal grant PIN is required to grant an account.' },
        { status: 403 },
      )
    }

    if (!email || !accountType || !accountSize) {
      console.warn('[api/admin/tradesea/grant] missing required fields')
      return NextResponse.json({ error: 'Missing required fields: email, accountType, accountSize' }, { status: 400 })
    }

    const validSizes = [25_000, 50_000, 100_000, 150_000]
    if (!validSizes.includes(accountSize)) {
      return NextResponse.json({ error: `accountSize must be one of ${validSizes.join(', ')}` }, { status: 400 })
    }
    const validTypes = ['evaluation', 'funded']
    if (!validTypes.includes(accountType)) {
      return NextResponse.json({ error: `accountType must be one of ${validTypes.join(', ')}` }, { status: 400 })
    }
    const validBillingStyles = ['standard', 'activation', 'instant']
    const resolvedBillingStyle: GrantBillingStyle =
      validBillingStyles.includes(billingStyle) ? billingStyle : 'standard'

    if (accountType === 'evaluation' && resolvedBillingStyle === 'instant') {
      return NextResponse.json({ error: "billingStyle 'instant' is funded-only — use 'standard' or 'activation' for an evaluation." }, { status: 400 })
    }

    const validStyles = ['track', 'street']
    const resolvedStyle: 'track' | 'street' =
      validStyles.includes(accountStyle) ? accountStyle : 'track'

    const user = await getUserByEmail(String(email).trim().toLowerCase())
    if (!user) {
      console.warn("[api/admin/tradesea/grant] user not found [grant/route.ts:94]")
      return NextResponse.json({ error: 'User not found. Test grants require an existing registered user with name + surname set.' }, { status: 404 })
    }
    if (!user.name || !user.surname) {
      console.warn("[api/admin/tradesea/grant] user missing profile [grant/route.ts:98]")
      return NextResponse.json({ error: 'User missing name or surname. Tradesea grant cannot proceed (Rithmic requires both).' }, { status: 400 })
    }

    const result = await grantTradeseaAccount({
      releaseCapability: 'admin_expansive_write',
      user,
      accountSize: accountSize as 25_000 | 50_000 | 100_000 | 150_000,
      accountType: accountType as GrantAccountType,
      billingStyle: resolvedBillingStyle,
      accountStyle: resolvedStyle,
      evalAccountId: typeof evalAccountId === 'string' && evalAccountId ? evalAccountId : undefined,
    })

    await logWebhook({
      source: 'admin-account-grant',
      entityId: user.id,
      entityType: 'user',
      statusBefore: 'none',
      statusAfter: 'submitted',
      payload: {
        admin: admin.email,

        grantedBy: grantedByName,
        adminId: admin.id,
        provider: 'tradesea',
        targetEmail: user.email,
        accountType,
        accountSize,
        billingStyle: resolvedBillingStyle,
        batchId: result.batchId,
        externalUserId: result.externalUserId,
        externalAccountId: result.externalAccountId,
        reason,
        relatedOrderId,
      },
      processed: true,
    }).catch(() => {})

    console.log("[api/admin/tradesea/grant] OK [grant/route.ts:137]")

    return NextResponse.json({
      success: true,
      submitted: true,
      batchId: result.batchId,
      filename: result.filename,
      sftpPath: result.sftpPath,
      externalUserId: result.externalUserId,
      externalAccountId: result.externalAccountId,
      rowCount: result.rowCount,
      message: `Submitted to Rithmic — awaiting processing. Credentials email will go out once Rithmic confirms (usually 1-5 min during US trading hours).`,
    })
  } catch (err: any) {
    if (err instanceof TradeseaGrantError) {
      const status = err.stage === 'precondition' ? 400 : 500
      console.error(`[api/admin/tradesea/grant] TradeseaGrantError stage=${err.stage}: ${err.message} (totalMs=${Date.now() - t0})`)
      return NextResponse.json({ error: err.message, stage: err.stage }, { status })
    }
    console.error(`[api/admin/tradesea/grant] FATAL totalMs=${Date.now() - t0}:`, err?.stack || err)
    return NextResponse.json({ error: 'Grant failed: ' + (err?.message || 'unknown') }, { status: 500 })
  }
}
