import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { getPowerup } from '@/lib/powerups'
import { parseSessionBoostSlug } from '@/lib/session-boosts'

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

    const inventory = (user.powerupInventory ?? [])
      .map((item) => {
        const def = getPowerup(item.type)
        if (!def) return null
        return {
          id: item.id,
          type: item.type,

          variant: parseSessionBoostSlug(item.type),
          label: def.label,
          description: def.description,
          purchasedAt: item.purchasedAt,
          orderRef: item.orderRef ?? null,

          amountUsd: typeof item.amountUsd === 'number' ? item.amountUsd : null,
        }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)

    return NextResponse.json({ inventory })
  } catch (error: any) {
    console.error('[Powerups] inventory GET error:', error?.message || error)
    return NextResponse.json({ error: 'Unexpected error. Please try again.' }, { status: 500 })
  }
}
