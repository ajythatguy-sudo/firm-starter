import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { POWERUP_CATALOG } from '@/lib/powerups'
import { isSessionBoostSlug } from '@/lib/session-boosts'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  }
  const payload = verifyToken(token)
  if (!payload) {
    return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  }

  const balanceBoostEnabled = process.env.POWERUPS_BALANCE_BOOST_ENABLED === 'true'
  const profitBonusEnabled = process.env.POWERUPS_PROFIT_BONUS_ENABLED === 'true'

  const conductWaiversEnabled = process.env.POWERUPS_CONDUCT_WAIVERS_ENABLED === 'true'
  const powerups = Object.fromEntries(
    Object.entries(POWERUP_CATALOG).map(([key, def]) => {
      if (key === 'balance_boost') return [key, { ...def, enabled: balanceBoostEnabled }]

      if (isSessionBoostSlug(key)) {
        return [key, { ...def, enabled: profitBonusEnabled, sessionBoost: true }]
      }
      return [key, { ...def, enabled: conductWaiversEnabled }]
    }),
  )

  return NextResponse.json({ powerups })
}
