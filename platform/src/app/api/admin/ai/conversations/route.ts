import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'invalid token' }, { status: 401 })
  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) return NextResponse.json({ error: 'not authorized' }, { status: 403 })

  const { searchParams } = new URL(request.url)
  const limit = Math.min(200, Math.max(1, parseInt(searchParams.get('limit') || '50')))
  const surface = searchParams.get('surface')

  const conds: string[] = [`event_type IN ('classifier_run', 'faq_reply_sent', 'canned_reply_sent', 'email_autoreply_sent', 'safety_filter_run')`]
  const params: unknown[] = []
  if (surface) {
    conds.push(`surface = $${params.length + 1}`)
    params.push(surface)
  }
  params.push(limit)

  try {
    const { rows } = await sql.query(
      `SELECT id, event_type, surface, user_id, discord_user_id, model, cost_cents, data, created_at
       FROM claude_events
       WHERE ${conds.join(' AND ')}
       ORDER BY created_at DESC
       LIMIT $${params.length}`,
      params,
    )
    return NextResponse.json({
      conversations: rows.map((r: any) => ({
        id: Number(r.id),
        type: r.event_type,
        surface: r.surface,
        userId: r.user_id,
        discordUserId: r.discord_user_id,
        model: r.model,
        costCents: r.cost_cents,
        data: r.data,
        createdAt: r.created_at?.toISOString?.() ?? String(r.created_at),
      })),
    })
  } catch (err: any) {
    console.error('[ai/conversations] failed:', err?.message)
    return NextResponse.json({ conversations: [], error: err?.message })
  }
}
