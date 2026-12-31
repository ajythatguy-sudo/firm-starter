import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { ensureSchema } from '@/lib/db'

export const dynamic = 'force-dynamic'
export const revalidate = 0

export async function GET(_request: NextRequest) {
  try {
    await ensureSchema()
    const { rows } = await sql`
      SELECT id, title, prize_label, status, created_by, created_at, closed_at
      FROM live_raffles
      WHERE status = 'open'
      ORDER BY created_at DESC
      LIMIT 1
    `
    if (rows.length === 0) {
      return NextResponse.json({ raffle: null, entryCount: 0 })
    }
    const r = rows[0]
    const raffle = {
      id: r.id,
      title: r.title,
      prizeLabel: r.prize_label ?? null,
      status: r.status,
      createdBy: r.created_by ?? null,
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      closedAt: r.closed_at ? (r.closed_at instanceof Date ? r.closed_at.toISOString() : String(r.closed_at)) : null,
    }
    const countRes = await sql`SELECT COUNT(*)::int AS c FROM live_raffle_entries WHERE raffle_id = ${raffle.id}`
    const entryCount = Number(countRes.rows[0]?.c || 0)
    return NextResponse.json({ raffle, entryCount })
  } catch (error: any) {

    console.error('[LiveRaffle] active error:', error?.message || error)
    return NextResponse.json({ raffle: null, entryCount: 0 }, { status: 500 })
  }
}
