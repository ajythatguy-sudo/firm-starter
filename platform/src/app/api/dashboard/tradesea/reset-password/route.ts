import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { rateLimit } from '@/lib/rate-limit'
import { getUserById, getAccountsByUserId, ensureSchema } from '@/lib/db'
import { shipAdminOp } from '@/lib/rithmic/admin-ops'
import { resetPassword } from '@/lib/rithmic/composer'
import { newPassword } from '@/lib/rithmic/grant'
import { getTradeseaReleaseDecision } from '@/lib/tradesea-release-policy'
import { findCustomerAccessibleTradeseaAccount } from '@/lib/account-provider-attribution'
import { encryptRithmicPasswordRequired } from '@/lib/rithmic-password-crypto'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

const CUSTOMER_SELF_SERVICE_DISABLED = Object.freeze({
  error: 'TradeSea customer self-service is unavailable while the integration is in internal testing.',
  code: 'tradesea_customer_self_service_disabled',
})

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const accounts = await getAccountsByUserId(user.id)
    const tradeseaAccount = findCustomerAccessibleTradeseaAccount(accounts)
    if (!tradeseaAccount) {
      return NextResponse.json({ error: 'Tradesea account not found' }, { status: 404 })
    }

    const decision = getTradeseaReleaseDecision('customer_self_service_write')
    if (!decision.allowed) {
      console.log(`[dashboard/tradesea/reset-password] blocked reason=${decision.reason} ceiling=${decision.ceiling}`)
      return NextResponse.json(CUSTOMER_SELF_SERVICE_DISABLED, { status: 503 })
    }

    const rateLimited = await rateLimit(request, { maxRequests: 3, windowMs: 60 * 60 * 1000 }, payload.userId)
    if (rateLimited) return rateLimited

    await ensureSchema()
    if (!user.rithmicUserId) {
      return NextResponse.json({ error: 'No Rithmic login on file. Tradesea accounts are not provisioned for this user yet.' }, { status: 400 })
    }

    const ibId = process.env.RITHMIC_IB_ID || ''
    if (!ibId) return NextResponse.json({ error: 'Server misconfigured (RITHMIC_IB_ID)' }, { status: 500 })

    const pw = newPassword(12)
    let encryptedPassword: string
    try {
      encryptedPassword = encryptRithmicPasswordRequired(pw)
    } catch {
      return NextResponse.json(
        { error: 'Credential reset is temporarily unavailable' },
        { status: 503, headers: { 'Cache-Control': 'private, no-store' } },
      )
    }
    const op = resetPassword({ ibId, userId: user.rithmicUserId, password: pw })
    const result = await shipAdminOp({
      releaseCapability: 'customer_self_service_write',
      account: tradeseaAccount,
      opType: 'reset_password',
      ops: [op],
      payload: {
        requestedBy: 'trader_self_serve',
        encryptedPassword,
        credentialUserId: user.id,
      },
    })

    return NextResponse.json({
      ok: result.ok,
      error: result.error,
      batchId: result.batchId,
      credentialStatus: result.ok ? 'pending_vendor_ack' : result.outcome,
    }, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch (error: any) {
    console.error('[dashboard/tradesea/reset-password] error:', error?.message || error)
    return NextResponse.json({ error: 'Failed to reset Tradesea password' }, { status: 500 })
  }
}
