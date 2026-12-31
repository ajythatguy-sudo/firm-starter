import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import * as volumetrica from '@/lib/volumetrica'
import { L2_PRICE_USD } from '@/lib/l2-billing'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    await ensureSchema()

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const rl = await rateLimit(request, RateLimitPresets.API_GENERAL, payload.userId)
    if (rl) return rl

    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    let dxAgreementSigned: boolean | null = null
    let agreementUrl: string | null = null

    if (user.l2DataActive && user.volumetricaUserId) {
      try {
        const subResult = await volumetrica.getSubscription(user.volumetricaUserId)
        if (subResult.success && subResult.data) {
          const sub: any = subResult.data
          dxAgreementSigned = sub.dxAgreementSigned ?? null
          agreementUrl = sub.dxAgreementLink ?? null
        }
      } catch (volErr: any) {

        console.error('[L2 Status] Vol fetch failed for user', user.id, ':', volErr?.message)
      }
    }

    return NextResponse.json({
      active: !!user.l2DataActive,
      expiresAt: user.l2DataExpiresAt || null,
      canceledAt: user.l2DataCanceledAt || null,
      dxAgreementSigned,
      agreementUrl,
      priceUsd: L2_PRICE_USD,
      periodDays: 30,
    })
  } catch (error: any) {
    console.error('[L2 Status] error:', error?.message || error)
    return NextResponse.json({ error: 'Failed to load status' }, { status: 500 })
  }
}
