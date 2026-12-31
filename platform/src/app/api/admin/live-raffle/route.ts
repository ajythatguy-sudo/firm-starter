import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  ensureSchema,
  getUserById,
  listLiveRaffles,
  getActiveLiveRaffle,
  getLiveRaffleEntryCount,
  listLiveRaffleWinners,
  createLiveRaffle,
  closeLiveRaffle,
  clearLiveRaffleWinners,
  clearLiveRaffleEntries,
  getLiveRaffleById,
} from '@/lib/db'

export const dynamic = 'force-dynamic'

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: 'Not authenticated', status: 401 as const }
  const payload = verifyToken(token)
  if (!payload) return { error: 'Invalid token', status: 401 as const }
  const admin = await getUserById(payload.userId)
  if (!admin?.isAdmin) return { error: 'Admin only', status: 403 as const }
  return { admin }
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  await ensureSchema()
  const [active, recent] = await Promise.all([getActiveLiveRaffle(), listLiveRaffles(10)])

  const current = active || recent[0] || null
  const entryCount = current ? await getLiveRaffleEntryCount(current.id) : 0
  const winners = current ? await listLiveRaffleWinners(current.id) : []
  return NextResponse.json({ active: current, entryCount, winners, recent })
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  await ensureSchema()
  const body = await request.json().catch(() => ({}))
  const action = body.action

  if (action === 'create') {
    const title = typeof body.title === 'string' ? body.title.trim() : ''
    const prizeLabel = typeof body.prizeLabel === 'string' ? body.prizeLabel.trim() : null
    if (!title) return NextResponse.json({ error: 'Title is required' }, { status: 400 })
    const raffle = await createLiveRaffle({ title, prizeLabel, createdBy: auth.admin.id })
    return NextResponse.json({ raffle })
  }

  if (action === 'close') {
    const raffleId = typeof body.raffleId === 'string' ? body.raffleId : ''
    if (!raffleId) return NextResponse.json({ error: 'raffleId required' }, { status: 400 })
    await closeLiveRaffle(raffleId)
    return NextResponse.json({ success: true })
  }

  if (action === 'resetWinners') {
    const raffleId = typeof body.raffleId === 'string' ? body.raffleId : ''
    if (!raffleId) return NextResponse.json({ error: 'raffleId required' }, { status: 400 })
    const raffle = await getLiveRaffleById(raffleId)
    if (!raffle) return NextResponse.json({ error: 'Raffle not found' }, { status: 404 })
    await clearLiveRaffleWinners(raffleId)
    return NextResponse.json({ success: true })
  }

  if (action === 'clearEntries') {
    const raffleId = typeof body.raffleId === 'string' ? body.raffleId : ''
    if (!raffleId) return NextResponse.json({ error: 'raffleId required' }, { status: 400 })
    const raffle = await getLiveRaffleById(raffleId)
    if (!raffle) return NextResponse.json({ error: 'Raffle not found' }, { status: 404 })
    await clearLiveRaffleEntries(raffleId)
    return NextResponse.json({ success: true })
  }

  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
