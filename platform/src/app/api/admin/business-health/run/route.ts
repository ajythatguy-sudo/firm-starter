import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { rateLimit } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const MANUAL_RATE_LIMIT = {
  maxRequests: 3,
  windowMs: 30 * 60 * 1000,
  message: 'Already triggered recently — wait a bit before re-running.',
}

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const user = await getUserById(payload.userId)
    if (!user?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const limited = await rateLimit(request, MANUAL_RATE_LIMIT, user.id)
    if (limited) return limited

    if (!process.env.CRON_SECRET) {
      return NextResponse.json({ error: 'CRON_SECRET not configured' }, { status: 500 })
    }

    const origin = process.env.NEXT_PUBLIC_APP_URL || new URL(request.url).origin
    const res = await fetch(`${origin}/api/cron/daily-business-health`, {
      method: 'GET',
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      return NextResponse.json({ error: data?.error || `cron call failed (HTTP ${res.status})` }, { status: 502 })
    }
    return NextResponse.json({ ok: true, ...data })
  } catch (err: any) {
    console.error('[business-health/run] error:', err)
    return NextResponse.json({ error: err?.message || 'Failed to trigger' }, { status: 500 })
  }
}
