import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, updateUser } from '@/lib/db'
import { stripe } from '@/lib/stripe'
import { cancelMembership, uncancelMembership, getMembership } from '@/lib/whop'
import { sendCancellationScheduledEmail } from '@/lib/email'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const rateLimitResult = await rateLimit(request, RateLimitPresets.API_GENERAL)
    if (rateLimitResult) return rateLimitResult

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

    const useWhop = !!user.whopMembershipId
    const useStripe = !useWhop && !!user.stripeSubscriptionId

    if (!useWhop && !useStripe) {
      return NextResponse.json({ error: 'No active subscription' }, { status: 400 })
    }

    const { action } = await request.json()

    if (action === 'cancel') {
      let endDate: string

      if (useWhop) {
        await cancelMembership(user.whopMembershipId!)
        const membership = await getMembership(user.whopMembershipId!)
        const periodEnd = (membership as any).renewal_period_end || (membership as any).current_period_end
        const endDateObj = periodEnd ? new Date(periodEnd) : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
        endDate = endDateObj.toLocaleDateString('en-US', {
          weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
        })
      } else {
        const subscription = await stripe.subscriptions.update(user.stripeSubscriptionId!, {
          cancel_at_period_end: true,
        })
        endDate = new Date(subscription.current_period_end * 1000).toLocaleDateString('en-US', {
          weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
        })
      }

      await updateUser(user.id, { subscriptionStatus: 'cancelling' })
      await sendCancellationScheduledEmail(user.email, user.name, endDate)

      return NextResponse.json({
        success: true,
        message: 'Subscription will be cancelled at end of billing period',
        endDate,
      })
    } else if (action === 'reactivate') {
      if (useWhop) {
        await uncancelMembership(user.whopMembershipId!)
      } else {
        await stripe.subscriptions.update(user.stripeSubscriptionId!, {
          cancel_at_period_end: false,
        })
      }

      await updateUser(user.id, { subscriptionStatus: 'active' })

      return NextResponse.json({
        success: true,
        message: 'Subscription reactivated',
      })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error: any) {
    console.error('Subscription cancel error:', error)
    return NextResponse.json({ error: 'Failed to update subscription' }, { status: 500 })
  }
}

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

    if (user.whopMembershipId) {
      try {
        const membership = await getMembership(user.whopMembershipId)
        const periodEnd = (membership as any).renewal_period_end || (membership as any).current_period_end
        const currentPeriodEnd = periodEnd ? new Date(periodEnd) : null

        return NextResponse.json({
          hasSubscription: true,
          provider: 'whop',
          status: (membership as any).status || user.subscriptionStatus || 'active',
          cancelAtPeriodEnd: (membership as any).cancel_at_period_end || false,
          currentPeriodEnd: currentPeriodEnd?.toISOString(),
          currentPeriodEndFormatted: currentPeriodEnd?.toLocaleDateString('en-US', {
            weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
          }),
        })
      } catch {

        return NextResponse.json({
          hasSubscription: true,
          provider: 'whop',
          status: user.subscriptionStatus || 'active',
          cancelAtPeriodEnd: user.subscriptionStatus === 'cancelling',
        })
      }
    }

    if (user.stripeSubscriptionId) {
      const subscription = await stripe.subscriptions.retrieve(user.stripeSubscriptionId)
      const currentPeriodEnd = new Date(subscription.current_period_end * 1000)

      return NextResponse.json({
        hasSubscription: true,
        provider: 'stripe',
        status: subscription.status,
        cancelAtPeriodEnd: subscription.cancel_at_period_end,
        currentPeriodEnd: currentPeriodEnd.toISOString(),
        currentPeriodEndFormatted: currentPeriodEnd.toLocaleDateString('en-US', {
          weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
        }),
      })
    }

    return NextResponse.json({ hasSubscription: false })
  } catch (error: any) {
    console.error('Get subscription error:', error)
    return NextResponse.json({ error: 'Failed to get subscription' }, { status: 500 })
  }
}
