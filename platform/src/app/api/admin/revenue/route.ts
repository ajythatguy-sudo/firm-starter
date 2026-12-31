import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getInstasettleRevenue } from '@/lib/db'
import { getStripeRevenue } from '@/lib/stripe'
import { getWhopRevenue } from '@/lib/whop'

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

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const [stripeRevenue, whopRevenue, instasettleRevenue] = await Promise.all([
      getStripeRevenue().catch(err => {
        console.error('[Admin Revenue] getStripeRevenue failed:', err?.message)
        return { total: 0, count: 0 }
      }),
      getWhopRevenue().catch(err => {
        console.error('[Admin Revenue] getWhopRevenue failed:', err?.message)
        return { total: 0, count: 0 }
      }),
      getInstasettleRevenue().catch(err => {
        console.error('[Admin Revenue] getInstasettleRevenue failed:', err?.message)
        return { total: 0, count: 0, cryptoTotal: 0, cryptoCount: 0, authnetTotal: 0, authnetCount: 0 }
      }),
    ])

    return NextResponse.json({
      total: stripeRevenue.total + whopRevenue.total + instasettleRevenue.total,
      stripeTotal: stripeRevenue.total,
      whopTotal: whopRevenue.total,
      instasettleTotal: instasettleRevenue.cryptoTotal,
      authnetTotal: instasettleRevenue.authnetTotal,
      paymentCount: stripeRevenue.count + whopRevenue.count + instasettleRevenue.count,
      stripeCount: stripeRevenue.count,
      whopCount: whopRevenue.count,
      instasettleCount: instasettleRevenue.cryptoCount,
      authnetCount: instasettleRevenue.authnetCount,
    })
  } catch (error) {
    console.error('[Admin Revenue] Error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
