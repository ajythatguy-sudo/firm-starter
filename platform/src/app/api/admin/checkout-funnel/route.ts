import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getCheckoutFunnel } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const user = await getUserById(payload.userId)
    if (!user?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const { searchParams } = new URL(request.url)
    const daysRaw = parseInt(searchParams.get('days') || '30', 10)
    const days = Math.min(365, Math.max(1, Number.isFinite(daysRaw) ? daysRaw : 30))

    const funnel = await getCheckoutFunnel(days)

    const promoApplied = funnel.steps.find(step => step.eventType === 'promo_applied')?.uniqueSessions ?? 0
    const visibleSteps = funnel.steps.filter(step => step.eventType !== 'promo_applied')
    const startCount = visibleSteps[0]?.uniqueSessions ?? 0
    let previousCount = startCount
    let monotonicViolations = 0
    const steps = visibleSteps.map(step => {
      const count = step.uniqueSessions
      const priorCount = previousCount
      if (count > priorCount) monotonicViolations += count - priorCount
      const dropOffFromPrevious = Math.max(0, priorCount - count)
      const dropOffFromStart = Math.max(0, startCount - count)
      previousCount = count
      return {
        ...step,
        dropOffFromPrevious,
        dropOffPctFromPrevious: priorCount > 0
          ? Math.round((dropOffFromPrevious / priorCount) * 1000) / 10
          : 0,
        dropOffFromStart,
        dropOffPctFromStart: startCount > 0
          ? Math.round((dropOffFromStart / startCount) * 1000) / 10
          : 0,
      }
    })

    return NextResponse.json({ ...funnel, steps, promoApplied, monotonicViolations })
  } catch (err: any) {
    console.error('[checkout-funnel GET] error:', err)
    return NextResponse.json({ error: err?.message || 'Failed to load funnel' }, { status: 500 })
  }
}
