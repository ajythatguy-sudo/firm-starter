import { NextRequest, NextResponse } from 'next/server'
import { verifyBearerSecret } from '@/lib/cron-auth'
import { rateStaffPerformance } from '@/lib/staff-rating'

export const dynamic = 'force-dynamic'

export const maxDuration = 120

export async function POST(request: NextRequest) {
  if (!process.env.DISCORD_BOT_INTERNAL_SECRET) {
    return NextResponse.json({ error: 'internal secret not configured' }, { status: 503 })
  }
  if (!verifyBearerSecret(request, process.env.DISCORD_BOT_INTERNAL_SECRET)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  let body: {
    staffLabel?: string
    jobQuery?: string
    transcript?: string
    messagesAnalyzed?: number
    metrics?: string | null
    discordUserId?: string | null
  }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 })
  }

  const staffLabel = typeof body.staffLabel === 'string' ? body.staffLabel.trim() : ''
  const jobQuery = typeof body.jobQuery === 'string' && body.jobQuery.trim() ? body.jobQuery.trim() : 'support'
  const transcript = typeof body.transcript === 'string' ? body.transcript : ''
  const metrics = typeof body.metrics === 'string' ? body.metrics : null
  const messagesAnalyzed = Number.isFinite(body.messagesAnalyzed) ? Math.max(0, Math.floor(body.messagesAnalyzed as number)) : 0

  if (!staffLabel) {
    return NextResponse.json({ error: 'staffLabel required' }, { status: 400 })
  }

  try {
    const rating = await rateStaffPerformance({
      staffLabel,
      jobQuery,
      transcript,
      messagesAnalyzed,
      metrics,
      discordUserId: body.discordUserId ?? null,
    })
    return NextResponse.json({ ok: true, rating })
  } catch (err: any) {
    console.error('[rate-staff] failed:', err?.message)

    return NextResponse.json({ ok: false, error: err?.message ?? 'rating failed' }, { status: 502 })
  }
}
