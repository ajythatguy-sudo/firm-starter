import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getGiveawayById,
  backfillGiveawayEntriesForCode,
  voidNonMatchingGiveawayEntries,
  ensureSchema,
} from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin only' }, { status: 403 })

    await ensureSchema()
    const giveaway = await getGiveawayById(params.id)
    if (!giveaway) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const body = await request.json().catch(() => ({}))
    const code = (body.code || giveaway.requiredPromoCode || '').toString().trim().toUpperCase()
    if (!code) {
      return NextResponse.json({ error: 'No promo code — set required_promo_code on the giveaway or pass {code} in body' }, { status: 400 })
    }

    const result = await backfillGiveawayEntriesForCode(params.id, code)
    const voided = body.voidNonMatching === false ? 0 : await voidNonMatchingGiveawayEntries(params.id, code)
    return NextResponse.json({ ok: true, code, ...result, voided })
  } catch (error: any) {
    console.error('[Admin Giveaway Backfill]:', error)
    return NextResponse.json({ error: error?.message || 'Failed' }, { status: 500 })
  }
}
