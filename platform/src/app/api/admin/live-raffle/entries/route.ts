import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById, listLiveRaffleEntries } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  const admin = await getUserById(payload.userId)
  if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin only' }, { status: 403 })

  await ensureSchema()
  const raffleId = new URL(request.url).searchParams.get('raffleId')
  if (!raffleId) return NextResponse.json({ error: 'raffleId required' }, { status: 400 })
  const entries = await listLiveRaffleEntries(raffleId)
  return NextResponse.json({ entries })
}
