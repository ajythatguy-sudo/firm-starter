import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getAffiliatePayoutsWithUsers } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)

    if (!admin?.isAdmin) {
      const scopedOk = admin?.isAffiliateAdmin && (admin?.affiliateAdminPerms?.view_payouts === true || admin?.affiliateAdminPerms?.role === 'admin')
      if (!scopedOk) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const payouts = await getAffiliatePayoutsWithUsers()
    return NextResponse.json({ payouts })
  } catch (error: any) {
    console.error('[AffPayoutAdmin][GET FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: 'Failed to load affiliate payouts' }, { status: 500 })
  }
}
