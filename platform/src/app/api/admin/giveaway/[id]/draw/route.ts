import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getGiveawayById,
  getActiveEntriesForGiveaway,
  setGiveawayWinner,
  logWebhook,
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
    if (giveaway.status === 'ended' && giveaway.winnerUserId) {
      return NextResponse.json({ error: 'Giveaway already drawn', winnerUserId: giveaway.winnerUserId }, { status: 409 })
    }

    const entries = await getActiveEntriesForGiveaway(params.id)
    if (entries.length === 0) {
      return NextResponse.json({ error: 'No active entries to draw from' }, { status: 400 })
    }

    const snapshot = entries.map(e => ({ id: e.id, userId: e.userId, ticketCount: e.ticketCount }))
    const seedHash = crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')

    const totalTickets = entries.reduce((s, e) => s + e.ticketCount, 0)
    if (totalTickets <= 0) {
      return NextResponse.json({ error: 'Total tickets is zero — cannot draw' }, { status: 400 })
    }
    const pick = crypto.randomInt(0, totalTickets)
    let cursor = 0
    let winningEntry = entries[entries.length - 1]
    for (const entry of entries) {
      cursor += entry.ticketCount
      if (pick < cursor) {
        winningEntry = entry
        break
      }
    }

    const ok = await setGiveawayWinner(params.id, {
      entryId: winningEntry.id,
      userId: winningEntry.userId,
      seedHash,
    })
    if (!ok) {
      return NextResponse.json({ error: 'Draw conflict — another draw may have completed first' }, { status: 409 })
    }

    const winnerUser = await getUserById(winningEntry.userId)

    await logWebhook({
      source: 'admin-giveaway-draw',
      entityId: params.id,
      entityType: 'giveaway',
      payload: {
        admin: admin.email,
        giveawayId: params.id,
        winnerUserId: winningEntry.userId,
        winnerEntryId: winningEntry.id,
        winnerEmail: winnerUser?.email,
        totalEntries: entries.length,
        totalTickets,
        pickValue: pick,
        seedHash,
      },
      processed: true,
    }).catch(() => {})

    return NextResponse.json({
      success: true,
      winner: {
        userId: winningEntry.userId,
        entryId: winningEntry.id,
        ticketCount: winningEntry.ticketCount,
        name: winnerUser ? `${winnerUser.name ?? ''} ${winnerUser.surname ?? ''}`.trim() : null,
        email: winnerUser?.email ?? null,
      },
      seedHash,
      totalTickets,
      totalEntries: entries.length,
      pickValue: pick,
    })
  } catch (error: any) {
    console.error('[Admin Giveaway Draw]:', error)
    return NextResponse.json({ error: error?.message || 'Draw failed' }, { status: 500 })
  }
}
