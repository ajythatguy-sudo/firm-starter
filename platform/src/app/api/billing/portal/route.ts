import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { createBillingPortalSession } from '@/lib/stripe'
import { getMembership } from '@/lib/whop'
import { rateLimit } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const rateLimitResult = await rateLimit(request, { maxRequests: 10, windowMs: 60 * 1000 }, payload.userId)
    if (rateLimitResult) return rateLimitResult

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    if (user.whopMembershipId) {
      try {
        const membership = await getMembership(user.whopMembershipId)
        const manageUrl = (membership as any).manage_url || 'https://whop.com/orders'
        return NextResponse.json({ url: manageUrl })
      } catch {
        return NextResponse.json({ url: 'https://whop.com/orders' })
      }
    }

    if (user.stripeCustomerId) {
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'
      const session = await createBillingPortalSession(user.stripeCustomerId, `${appUrl}/dashboard/billing`)
      return NextResponse.json({ url: session.url })
    }

    return NextResponse.json({ error: 'No billing account found' }, { status: 400 })
  } catch (error: any) {
    return NextResponse.json({ error: 'Failed to create portal session' }, { status: 500 })
  }
}
