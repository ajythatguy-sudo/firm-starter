import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById } from '@/lib/db'
import { dispatchAutomation } from '@/lib/discord-automations'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: 'Not authenticated', status: 401 } as const
  const payload = verifyToken(token)
  if (!payload) return { error: 'Invalid token', status: 401 } as const
  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) return { error: 'Admin only', status: 403 } as const
  return { user } as const
}

export async function POST(request: NextRequest) {
  try {
    await ensureSchema()
    const auth = await requireAdmin(request)
    if ('error' in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status })
    }

    const id = Number(request.nextUrl.searchParams.get('id'))
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })

    const { rows } = await sql.query(
      `SELECT id, name, message_type, channel_id, body, params, interval_minutes
         FROM discord_automations
        WHERE id = $1
        LIMIT 1`,
      [id],
    )
    if (rows.length === 0) {
      return NextResponse.json({ error: 'automation not found' }, { status: 404 })
    }

    const result = await dispatchAutomation(rows[0])
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error, status: result.status ?? null },
        { status: 200 },
      )
    }
    return NextResponse.json({ ok: true })
  } catch (err: any) {
    console.error('[discord-automations send-now]', err)
    return NextResponse.json({ ok: false, error: err?.message ?? 'failed' }, { status: 500 })
  }
}
