import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getUserChargebackHold } from '@/lib/db'
import { isOwnerAdmin } from '@/lib/support-auth'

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

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    const chargebackHold = await getUserChargebackHold(user.id, user.email).catch(() => ({ frozen: false, count: 0 }))

    return NextResponse.json({
      user: {
        chargebackHold,
        id: user.id,
        email: user.email,
        name: user.name,
        surname: user.surname,
        phone: user.phone,
        country: user.country,
        address: user.address,
        city: user.city,
        state: user.state,
        postalCode: user.postalCode,
        dateOfBirth: user.dateOfBirth,
        ...(user.isAdmin ? { isAdmin: true } : {}),

        ...(isOwnerAdmin(user) ? { isOwner: true } : {}),

        ...(user.isAffiliateAdmin ? { isAffiliateAdmin: true, affiliateAdminPerms: user.affiliateAdminPerms ?? null } : {}),
        referredBy: user.referredBy || null,
        emailVerified: user.emailVerified || false,
        subscriptionStatus: user.subscriptionStatus,
        kycStatus: user.kycStatus,
        createdAt: user.createdAt,
        platform: user.platform ?? 0,

        rithmicUserId: user.rithmicUserId ?? null,
      },
    })
  } catch (error: any) {
    return NextResponse.json({ error: 'Authentication failed' }, { status: 401 })
  }
}
