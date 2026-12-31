import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  ensureSchema,
  getUserById,
  getLiveRaffleById,
  drawLiveRaffleWinners,
  getLiveRaffleEntryCount,
} from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  const admin = await getUserById(payload.userId)
  if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin only' }, { status: 403 })

  await ensureSchema()
  const body = await request.json().catch(() => ({}))
  const raffleId = typeof body.raffleId === 'string' ? body.raffleId : ''
  const count = Number.isFinite(body.count) ? Math.floor(body.count) : 1
  const prizeLabel = typeof body.prizeLabel === 'string' ? body.prizeLabel.trim() : null

  if (!raffleId) return NextResponse.json({ error: 'raffleId required' }, { status: 400 })
  if (count < 1 || count > 50) return NextResponse.json({ error: 'count must be between 1 and 50' }, { status: 400 })

  const raffle = await getLiveRaffleById(raffleId)
  if (!raffle) return NextResponse.json({ error: 'Raffle not found' }, { status: 404 })

  const total = await getLiveRaffleEntryCount(raffleId)
  if (total === 0) return NextResponse.json({ error: 'No entries to draw from yet' }, { status: 400 })

  const winners = await drawLiveRaffleWinners({ raffleId, count, prizeLabel })
  if (winners.length === 0) {
    return NextResponse.json({ error: 'No more unique entries available' }, { status: 400 })
  }

  return NextResponse.json({ winners })
}
