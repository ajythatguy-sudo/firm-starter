import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { sql } from '@vercel/postgres'
import { logClaudeEvent } from '@/lib/claude-events'

export const dynamic = 'force-dynamic'

const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET

let _ensured = false
async function ensureCanaryTable() {
  if (_ensured) return
  await sql.query(`
    CREATE TABLE IF NOT EXISTS bot_canary (
      id INT PRIMARY KEY DEFAULT 1,
      last_ping_at TIMESTAMPTZ NOT NULL,
      discord_ok BOOLEAN NOT NULL,
      db_ok BOOLEAN NOT NULL,
      uptime_seconds INTEGER,
      consecutive_failures INTEGER DEFAULT 0
    )
  `)
  _ensured = true
}

export async function POST(request: NextRequest) {
  if (!DISCORD_BOT_INTERNAL_SECRET) {
    return NextResponse.json({ ok: false, error: 'unconfigured' })
  }
  const authHeader = request.headers.get('authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }
  const provided = authHeader.slice('Bearer '.length)
  const a = Buffer.from(provided)
  const b = Buffer.from(DISCORD_BOT_INTERNAL_SECRET)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  let body: { discord?: boolean; db?: boolean; uptimeSeconds?: number }
  try {
    body = await request.json()
  } catch {
    body = {}
  }

  await ensureCanaryTable()
  const discordOk = !!body.discord
  const dbOk = !!body.db
  const allOk = discordOk && dbOk

  await sql.query(
    `INSERT INTO bot_canary (id, last_ping_at, discord_ok, db_ok, uptime_seconds, consecutive_failures)
     VALUES (1, NOW(), $1, $2, $3, $4)
     ON CONFLICT (id) DO UPDATE SET
       last_ping_at = NOW(),
       discord_ok = $1,
       db_ok = $2,
       uptime_seconds = $3,
       consecutive_failures = CASE WHEN $5 THEN 0 ELSE bot_canary.consecutive_failures + 1 END`,
    [discordOk, dbOk, body.uptimeSeconds ?? null, allOk ? 0 : 1, allOk],
  )

  await logClaudeEvent({
    type: 'bot_canary',
    surface: 'discord',
    data: { discordOk, dbOk, uptimeSeconds: body.uptimeSeconds ?? null },
  })

  return NextResponse.json({ ok: true, recordedAt: new Date().toISOString() })
}

export async function GET() {
  await ensureCanaryTable()
  const { rows } = await sql.query(
    `SELECT last_ping_at, discord_ok, db_ok, uptime_seconds, consecutive_failures FROM bot_canary WHERE id = 1`,
  )
  if (rows.length === 0) {
    return NextResponse.json({ ok: false, neverPinged: true })
  }
  const r = rows[0]
  const ageSeconds = Math.floor((Date.now() - new Date(r.last_ping_at).getTime()) / 1000)
  return NextResponse.json({
    ok: true,
    lastPingAt: r.last_ping_at,
    ageSeconds,
    discordOk: r.discord_ok,
    dbOk: r.db_ok,
    uptimeSeconds: r.uptime_seconds,
    consecutiveFailures: r.consecutive_failures,
  })
}
