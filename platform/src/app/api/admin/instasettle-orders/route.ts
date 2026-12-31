import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getPendingInstasettleOrders, getAllCryptoOrders } from '@/lib/db'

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

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized - Admin only' }, { status: 403 })
    }

    const status = request.nextUrl.searchParams.get('status') || 'pending'

    if (status === 'pending') {
      const orders = await getPendingInstasettleOrders()
      return NextResponse.json({ orders })
    }

    const orders = await getAllCryptoOrders(status)
    return NextResponse.json({ orders })
  } catch (error: any) {
    console.error('[Admin Crypto Orders] Error:', error)
    return NextResponse.json({ error: 'Failed to fetch orders' }, { status: 500 })
  }
}
