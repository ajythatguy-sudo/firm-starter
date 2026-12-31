import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getAccountById, setAccountDayOverrides } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const rateLimitResult = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
    if (rateLimitResult) return rateLimitResult

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized - Admin only' }, { status: 403 })
    }

    const body = await request.json()
    const accountId: string | undefined = body?.accountId
    const td = body?.tradingDays
    const wd = body?.winningDays

    if (!accountId || typeof accountId !== 'string') {
      return NextResponse.json({ error: 'accountId required' }, { status: 400 })
    }

    const validate = (v: any, name: string) => {
      if (v === null || v === undefined) return null
      const n = Number(v)
      if (!Number.isFinite(n) || n < 0 || n > 999 || !Number.isInteger(n)) {
        throw new Error(`${name} must be a non-negative integer ≤ 999, or null to clear`)
      }
      return n
    }

    let tradingDaysOverride: number | null
    let winningDaysOverride: number | null
    try {
      tradingDaysOverride = validate(td, 'tradingDays')
      winningDaysOverride = validate(wd, 'winningDays')
    } catch (e: any) {
      return NextResponse.json({ error: e.message }, { status: 400 })
    }

    const existing = await getAccountById(accountId)
    if (!existing) return NextResponse.json({ error: 'Account not found' }, { status: 404 })

    const updated = await setAccountDayOverrides(accountId, tradingDaysOverride, winningDaysOverride)
    if (!updated) return NextResponse.json({ error: 'Failed to update overrides' }, { status: 500 })

    console.log("Application diagnostic [days-override/route.ts:57]"
    )

    return NextResponse.json({
      success: true,
      account: {
        id: updated.id,
        volumetricaAccountId: updated.volumetricaAccountId,
        tradingDaysOverride: updated.tradingDaysOverride,
        winningDaysOverride: updated.winningDaysOverride,
      },
    })
  } catch (error: any) {
    console.error('[Admin DayOverride] error:', error)
    return NextResponse.json({ error: error?.message || 'Failed' }, { status: 500 })
  }
}
