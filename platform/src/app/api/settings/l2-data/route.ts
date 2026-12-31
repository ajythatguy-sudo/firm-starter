import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, updateUser } from '@/lib/db'
import { stripe } from '@/lib/stripe'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import * as volumetrica from '@/lib/volumetrica'

export const dynamic = 'force-dynamic'

const L2_DATA_FEED_IDS = (process.env.L2_DATA_FEED_IDS || '4,5,6,7')
  .split(',')
  .map(id => parseInt(id.trim(), 10))
  .filter(id => !isNaN(id))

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

    return NextResponse.json({ active: user.l2DataActive || false })
  } catch (error: any) {
    console.error('[L2 Data] GET error:', error)
    return NextResponse.json({ error: 'Failed to check status' }, { status: 500 })
  }
}

export async function POST() {
  return NextResponse.json({
    error: 'This endpoint has moved.',
    location: '/dashboard/upgrades',
  }, { status: 410 })
}

export async function DELETE(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const rateLimitResult = await rateLimit(request, RateLimitPresets.API_GENERAL, payload.userId)
    if (rateLimitResult) return rateLimitResult

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    if (!user.l2DataActive || !user.l2StripeSubscriptionId) {
      return NextResponse.json({ error: 'No active L2 data subscription' }, { status: 400 })
    }

    try {
      await stripe.subscriptions.cancel(user.l2StripeSubscriptionId)
    } catch (err: any) {
      console.error('[L2 Data] Stripe cancel error:', err.message)

    }

    if (user.volumetricaUserId) {
      try {
        const subResult = await volumetrica.getSubscription(user.volumetricaUserId)
        if (subResult.success && subResult.data) {
          const sub = subResult.data
          const subscriptionId = sub.subscriptionId || sub.SubscriptionId
          const currentFeeds: number[] = sub.dataFeedProducts || sub.DataFeedProducts || []
          const updatedFeeds = currentFeeds.filter((f: number) => !L2_DATA_FEED_IDS.includes(f))

          if (subscriptionId && updatedFeeds.length !== currentFeeds.length) {
            await volumetrica.updateSubscription({
              subscriptionId,
              dataFeedProducts: updatedFeeds,
            })
            console.log(`[L2 Data] Removed L2 feeds from Volumetrica subscription ${subscriptionId}`)
          }
        }
      } catch (err: any) {
        console.error('[L2 Data] Volumetrica update error:', err.message)
      }
    }

    await updateUser(user.id, {
      l2DataActive: false,
      l2StripeSubscriptionId: null,
    })

    return NextResponse.json({ success: true })
  } catch (error: any) {
    console.error('[L2 Data] DELETE error:', error)
    return NextResponse.json({ error: 'Failed to cancel subscription' }, { status: 500 })
  }
}
