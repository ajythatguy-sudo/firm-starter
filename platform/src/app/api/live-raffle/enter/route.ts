import { NextRequest, NextResponse } from 'next/server'
import { ensureSchema, getActiveLiveRaffle, addLiveRaffleEntry } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export async function POST(request: NextRequest) {
  try {

    const rateLimitResult = await rateLimit(request, RateLimitPresets.PUBLIC_TELEMETRY)
    if (rateLimitResult) return rateLimitResult

    await ensureSchema()
    const body = await request.json().catch(() => ({}))
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
    if (!email || !EMAIL_RE.test(email) || email.length > 255) {
      return NextResponse.json({ error: 'Enter a valid email address' }, { status: 400 })
    }

    const raffle = await getActiveLiveRaffle()
    if (!raffle) {
      return NextResponse.json({ error: 'No live raffle is open right now' }, { status: 404 })
    }

    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      || request.headers.get('x-real-ip')
      || null
    const userAgent = request.headers.get('user-agent') || null

    const result = await addLiveRaffleEntry({
      raffleId: raffle.id,
      email,
      ip,
      userAgent,
    })

    return NextResponse.json({
      success: true,
      alreadyEntered: result.alreadyEntered,
      raffle: { id: raffle.id, title: raffle.title, prizeLabel: raffle.prizeLabel },
    })
  } catch (error: any) {
    console.error('[LiveRaffle] enter error:', error)
    return NextResponse.json({ error: 'Could not enter the raffle. Try again.' }, { status: 500 })
  }
}
