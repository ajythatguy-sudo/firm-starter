import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getAccountById, setAccountMarketing, ensureSchema } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const rl = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
    if (rl) return rl

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    await ensureSchema()
    const body = await request.json().catch(() => ({}))
    const accountId = String(body?.accountId ?? '').trim()
    const isMarketing = body?.isMarketing === true
    if (!accountId) return NextResponse.json({ error: 'accountId is required' }, { status: 400 })

    const account = await getAccountById(accountId)
    if (!account) return NextResponse.json({ error: 'Account not found' }, { status: 404 })

    const ok = await setAccountMarketing(accountId, isMarketing)
    if (!ok) return NextResponse.json({ error: 'Failed to update tag' }, { status: 500 })
    console.log("[Admin Accounts][marketing] [marketing/route.ts:31]")
    return NextResponse.json({ success: true, accountId, isMarketing })
  } catch (error: any) {
    console.error('[Admin Accounts][marketing] error:', error?.message)
    return NextResponse.json({ error: 'Failed to update marketing tag' }, { status: 500 })
  }
}
