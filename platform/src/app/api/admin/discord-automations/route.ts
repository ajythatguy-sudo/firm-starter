import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserById, ensureSchema } from '@/lib/db'
import { repinDailyNextDueAt, repinWeeklyNextDueAt, repinSchedule } from '@/lib/discord-automations'

export const dynamic = 'force-dynamic'

const MESSAGE_TYPES = ['deal_card', 'static_text', 'promo_announcement', 'trading_schedule'] as const
type MessageType = typeof MESSAGE_TYPES[number]

interface AutomationRow {
  id: number
  name: string
  message_type: MessageType
  channel_id: string
  body: string | null
  params: any
  interval_minutes: number
  enabled: boolean
  next_due_at: string | null
  last_posted_at: string | null
  last_error: string | null

  daily_local_time: string | null

  daily_local_tz: string | null

  weekly_dow: number | null
  created_by: string | null
  created_at: string
}

function parseDailyLocalTime(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(String(v).trim())
  if (!m) return null
  const hh = Number(m[1]), mm = Number(m[2])
  if (hh > 23 || mm > 59) return null
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}

function parseWeeklyDow(v: unknown): number | null | undefined {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  if (!Number.isInteger(n) || n < 0 || n > 6) return undefined
  return n
}

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: 'Not authenticated', status: 401 } as const
  const payload = verifyToken(token)
  if (!payload) return { error: 'Invalid token', status: 401 } as const
  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) return { error: 'Admin only', status: 403 } as const
  return { user } as const
}

export async function GET(request: NextRequest) {
  try {
    await ensureSchema()
    const auth = await requireAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

    const { rows } = await sql.query(
      `SELECT id, name, message_type, channel_id, body, params,
              interval_minutes, enabled, next_due_at, last_posted_at,
              last_error, daily_local_time, daily_local_tz, weekly_dow, created_by, created_at
       FROM discord_automations
       ORDER BY enabled DESC, next_due_at ASC NULLS LAST, id DESC`,
    )
    return NextResponse.json({ automations: rows as AutomationRow[] })
  } catch (err: any) {
    console.error('[discord-automations GET]', err)
    return NextResponse.json({ error: err?.message ?? 'Failed' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    await ensureSchema()
    const auth = await requireAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

    const body = await request.json() as Partial<AutomationRow>
    if (!body.name || !body.channel_id || !body.message_type) {
      return NextResponse.json({ error: 'name, channel_id, message_type required' }, { status: 400 })
    }
    if (!MESSAGE_TYPES.includes(body.message_type as MessageType)) {
      return NextResponse.json({ error: `message_type must be one of ${MESSAGE_TYPES.join(', ')}` }, { status: 400 })
    }

    if (body.message_type === 'static_text' && !body.body?.trim()) {
      return NextResponse.json({ error: 'body required for static_text' }, { status: 400 })
    }
    const interval = Number(body.interval_minutes) || 1440
    if (interval < 15) {
      return NextResponse.json({ error: 'interval_minutes must be >= 15' }, { status: 400 })
    }
    if (body.daily_local_time !== undefined && body.daily_local_time !== null && body.daily_local_time !== ''
        && parseDailyLocalTime(body.daily_local_time) === null) {
      return NextResponse.json({ error: 'daily_local_time must be HH:MM (24h)' }, { status: 400 })
    }
    const dailyLocalTime = parseDailyLocalTime(body.daily_local_time)
    const dailyLocalTz = dailyLocalTime ? (body.daily_local_tz?.trim() || 'America/Los_Angeles') : null
    const weeklyDow = parseWeeklyDow(body.weekly_dow)
    if (weeklyDow === undefined) {
      return NextResponse.json({ error: 'weekly_dow must be 0-6 (Sun-Sat)' }, { status: 400 })
    }
    if (weeklyDow !== null && !dailyLocalTime) {
      return NextResponse.json({ error: 'weekly_dow requires a daily_local_time (the time of day)' }, { status: 400 })
    }

    const { rows } = await sql.query(
      `INSERT INTO discord_automations
         (name, message_type, channel_id, body, params, interval_minutes,
          enabled, next_due_at, daily_local_time, daily_local_tz, weekly_dow, created_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, NOW(), $8, $9, $10, $11)
       RETURNING id`,
      [
        String(body.name).slice(0, 120),
        body.message_type,
        String(body.channel_id).slice(0, 30),
        body.body ? String(body.body).slice(0, 4000) : null,
        body.params ? JSON.stringify(body.params) : null,
        interval,
        body.enabled !== false,
        dailyLocalTime,
        dailyLocalTz,
        weeklyDow,
        (auth.user.email ?? '').slice(0, 120) || null,
      ],
    )
    const newId = Number(rows[0].id)

    if (weeklyDow !== null) await repinWeeklyNextDueAt(newId)
    else if (dailyLocalTime) await repinDailyNextDueAt(newId)
    return NextResponse.json({ ok: true, id: newId })
  } catch (err: any) {
    console.error('[discord-automations POST]', err)
    return NextResponse.json({ error: err?.message ?? 'Failed' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
  try {
    await ensureSchema()
    const auth = await requireAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

    const id = Number(request.nextUrl.searchParams.get('id'))
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })

    const body = await request.json() as Partial<AutomationRow> & { resetSchedule?: boolean }

    if (body.message_type !== undefined && !MESSAGE_TYPES.includes(body.message_type as MessageType)) {
      return NextResponse.json({ error: `message_type must be one of ${MESSAGE_TYPES.join(', ')}` }, { status: 400 })
    }

    const sets: string[] = []
    const params: unknown[] = []

    const allowed: Array<keyof AutomationRow> = ['name', 'message_type', 'channel_id', 'body', 'params', 'interval_minutes', 'enabled']
    for (const key of allowed) {
      if (body[key] === undefined) continue
      sets.push(`${key} = $${params.length + 1}${key === 'params' ? '::jsonb' : ''}`)
      params.push(key === 'params' ? JSON.stringify(body[key] ?? null) : body[key] as any)
    }

    let repinAfter = false
    if (body.daily_local_time !== undefined) {
      const norm = parseDailyLocalTime(body.daily_local_time)
      if (body.daily_local_time !== null && body.daily_local_time !== '' && norm === null) {
        return NextResponse.json({ error: 'daily_local_time must be HH:MM (24h)' }, { status: 400 })
      }
      params.push(norm); sets.push(`daily_local_time = $${params.length}`)
      const tz = norm ? (body.daily_local_tz?.trim() || 'America/Los_Angeles') : null
      params.push(tz); sets.push(`daily_local_tz = $${params.length}`)
      repinAfter = true
    } else if (body.daily_local_tz !== undefined) {
      params.push(body.daily_local_tz?.trim() || null); sets.push(`daily_local_tz = $${params.length}`)
    }

    if (body.weekly_dow !== undefined) {
      const wd = parseWeeklyDow(body.weekly_dow)
      if (wd === undefined) {
        return NextResponse.json({ error: 'weekly_dow must be 0-6 (Sun-Sat)' }, { status: 400 })
      }
      params.push(wd); sets.push(`weekly_dow = $${params.length}`)
      repinAfter = true
    }

    if (body.resetSchedule) {
      sets.push(`next_due_at = NOW()`)
    }
    sets.push(`updated_at = NOW()`)
    if (sets.length === 1) {
      return NextResponse.json({ error: 'no fields to update' }, { status: 400 })
    }
    params.push(id)
    await sql.query(
      `UPDATE discord_automations SET ${sets.join(', ')} WHERE id = $${params.length}`,
      params,
    )

    if (repinAfter) await repinSchedule(id)
    return NextResponse.json({ ok: true })
  } catch (err: any) {
    console.error('[discord-automations PATCH]', err)
    return NextResponse.json({ error: err?.message ?? 'Failed' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    await ensureSchema()
    const auth = await requireAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

    const id = Number(request.nextUrl.searchParams.get('id'))
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })

    await sql.query(`DELETE FROM discord_automations WHERE id = $1`, [id])
    return NextResponse.json({ ok: true })
  } catch (err: any) {
    console.error('[discord-automations DELETE]', err)
    return NextResponse.json({ error: err?.message ?? 'Failed' }, { status: 500 })
  }
}
