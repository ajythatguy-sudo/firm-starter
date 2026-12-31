import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getPurchaseBlockedUsers,
  getUserByEmail,
  ensureSchema,
} from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const me = await getUserById(payload.userId)
    if (!me?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    await ensureSchema()
    const { searchParams } = new URL(request.url)
    const lookupRaw = searchParams.get('lookup')

    const blocked = await getPurchaseBlockedUsers()
    const sanitized = blocked.map(u => ({
      id: u.id,
      email: u.email,
      name: `${u.name} ${u.surname}`.trim(),
      purchaseBlocked: true,
      purchaseBlockReason: u.purchaseBlockReason,
      purchaseBlockedAt: u.purchaseBlockedAt,
      purchaseBlockedBy: u.purchaseBlockedBy,
      createdAt: u.createdAt,
    }))

    let lookup: any = null
    if (lookupRaw && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lookupRaw.trim().toLowerCase())) {
      const target = await getUserByEmail(lookupRaw.trim().toLowerCase())
      if (target) {
        lookup = {
          id: target.id,
          email: target.email,
          name: `${target.name} ${target.surname}`.trim(),
          purchaseBlocked: target.purchaseBlocked === true,
          purchaseBlockReason: target.purchaseBlockReason,
          purchaseBlockedAt: target.purchaseBlockedAt,
          createdAt: target.createdAt,
        }
      }
    }

    return NextResponse.json({ blocked: sanitized, lookup })
  } catch (error: any) {
    console.error('[Admin/purchase-blocks GET] error:', error?.message)
    return NextResponse.json({ error: 'Failed to list blocked users' }, { status: 500 })
  }
}
