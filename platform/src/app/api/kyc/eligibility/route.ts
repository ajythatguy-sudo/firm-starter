import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, ensureSchema, getPayoutRequestsByUserId } from '@/lib/db'
import { getUserPayoutEligibility } from '@/lib/payout-eligibility'
import { getKycMode, isIdenfyVerified } from '@/lib/kyc'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    await ensureSchema()
    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const eligibility = await getUserPayoutEligibility(user.id)

    let hasPayoutHistory = false
    try {
      hasPayoutHistory = (await getPayoutRequestsByUserId(user.id)).length > 0
    } catch {   }

    const manualApproved = user.kycStatus === 'approved' && !isIdenfyVerified(user)
    const supportReverification = user.kycReverificationRequestedAt != null

    return NextResponse.json({
      ...eligibility,
      eligible: eligibility.eligible || hasPayoutHistory || manualApproved || supportReverification,
      kycUnlockReason: eligibility.eligible
        ? undefined
        : hasPayoutHistory
          ? 'payout_history'
          : manualApproved || supportReverification ? 'reverification' : undefined,
      kycMode: getKycMode(),
      emailVerified: !!user.emailVerified,
      kycStatus: user.kycStatus || 'none',

      idenfyVerified: isIdenfyVerified(user),
      kycProvider: user.kycProvider || null,
    })
  } catch (error: any) {
    console.error('[KYC Eligibility] Error:', error)
    return NextResponse.json({ error: 'Failed to check eligibility' }, { status: 500 })
  }
}
