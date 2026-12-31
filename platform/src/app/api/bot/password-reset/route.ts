import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { issuePasswordResetForContact } from '@/lib/password-reset-from-pipeline'

export const dynamic = 'force-dynamic'

const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET

export async function POST(request: NextRequest) {
  if (!DISCORD_BOT_INTERNAL_SECRET) {
    return NextResponse.json({ ok: false, error: 'unconfigured' }, { status: 503 })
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

  let body: { discordUserId?: unknown; email?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid json' }, { status: 400 })
  }

  const discordUserId = typeof body.discordUserId === 'string' && body.discordUserId
    ? body.discordUserId
    : null
  const email = typeof body.email === 'string' && body.email.trim()
    ? body.email.trim().toLowerCase()
    : null

  if (!discordUserId && !email) {
    return NextResponse.json({ ok: false, error: 'discordUserId or email required' }, { status: 400 })
  }

  const result = await issuePasswordResetForContact({
    surface: 'discord',
    discordUserId,
    email,
  })

  return NextResponse.json({
    ok: result.ok,
    reply: result.reply,
    issued: result.issued,
    reason: result.reason ?? null,
  })
}
