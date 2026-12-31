import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { handleVerifyOutcome } from '@/lib/verify-outcome'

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

  let body: { bugReportId?: unknown; outcome?: unknown; surface?: unknown; discordUserId?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid json' }, { status: 400 })
  }

  const bugReportId = typeof body.bugReportId === 'number' ? body.bugReportId : NaN
  const outcome = body.outcome === 'fixed' || body.outcome === 'still_broken'
    ? body.outcome
    : null
  const surface = body.surface === 'discord' || body.surface === 'email' || body.surface === 'chat'
    ? body.surface
    : 'discord'
  if (!Number.isFinite(bugReportId) || !outcome) {
    return NextResponse.json({ ok: false, error: 'bugReportId + outcome required' }, { status: 400 })
  }

  const result = await handleVerifyOutcome({
    bugReportId,
    outcome,
    rawReply: `[button:${outcome}]`,
    surface,
  })

  return NextResponse.json({ ok: true, ...result })
}
