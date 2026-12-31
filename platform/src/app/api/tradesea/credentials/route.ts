import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getAccountsByUserId, getUserById } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { getTradeseaReleaseDecision } from '@/lib/tradesea-release-policy'
import { findCustomerAccessibleTradeseaAccount } from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    const accounts = await getAccountsByUserId(user.id)
    const tradeseaAccount = findCustomerAccessibleTradeseaAccount(accounts)
    if (!tradeseaAccount) {
      return NextResponse.json({ error: 'Tradesea account not found' }, { status: 404 })
    }

    const decision = getTradeseaReleaseDecision('customer_vendor_read')
    if (!decision.allowed) {
      console.log("[api/tradesea/credentials] blocked [credentials/route.ts:35]")
      return NextResponse.json({
        error: 'TradeSea credentials are unavailable while the integration is in internal testing.',
        code: 'tradesea_customer_vendor_read_disabled',
      }, { status: 503 })
    }

    const rateLimitResult = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
    if (rateLimitResult) return rateLimitResult

    const reveal = request.nextUrl.searchParams.get('reveal') === '1'
    return NextResponse.json({
      rithmicUserId: user.rithmicUserId || null,
      hasPassword: !!user.rithmicPassword,

      ...(reveal ? { rithmicPassword: user.rithmicPassword || null } : {}),
    }, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch (error: any) {
    return NextResponse.json({ error: 'Failed to fetch credentials' }, { status: 500 })
  }
}
