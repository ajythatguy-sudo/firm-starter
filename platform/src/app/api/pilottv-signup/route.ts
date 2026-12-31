import { NextRequest, NextResponse } from 'next/server'
import { ensureSchema, addPilotTVSignup } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const ALLOWED_LANGS = new Set(['english', 'spanish', 'both'])

export async function POST(request: NextRequest) {
  try {
    const rateLimitResult = await rateLimit(request, RateLimitPresets.PUBLIC_TELEMETRY)
    if (rateLimitResult) return rateLimitResult

    await ensureSchema()
    const body = await request.json().catch(() => ({}))

    const discordUsername = typeof body.discordUsername === 'string' ? body.discordUsername.trim() : ''
    if (!discordUsername || discordUsername.length > 64) {
      return NextResponse.json({ error: 'Discord username is required (max 64 chars)' }, { status: 400 })
    }

    const languages = typeof body.languages === 'string' ? body.languages.trim().toLowerCase() : ''
    if (!ALLOWED_LANGS.has(languages)) {
      return NextResponse.json({ error: 'Select English, Spanish, or Both' }, { status: 400 })
    }

    const displayName = typeof body.displayName === 'string' ? body.displayName.trim().slice(0, 120) : null
    let email: string | null = null
    if (typeof body.email === 'string' && body.email.trim()) {
      const e = body.email.trim().toLowerCase()
      if (!EMAIL_RE.test(e) || e.length > 255) {
        return NextResponse.json({ error: 'Enter a valid email address' }, { status: 400 })
      }
      email = e
    }

    let payoutAmount: number | null = null
    if (body.payoutAmount !== null && body.payoutAmount !== undefined && body.payoutAmount !== '') {
      const n = Number(body.payoutAmount)
      if (!Number.isFinite(n) || n < 0 || n > 1_000_000) {
        return NextResponse.json({ error: 'Payout amount looks off' }, { status: 400 })
      }
      payoutAmount = n
    }

    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 2000) : null

    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      || request.headers.get('x-real-ip')
      || null
    const userAgent = request.headers.get('user-agent')?.slice(0, 500) || null

    const { id } = await addPilotTVSignup({
      discordUsername,
      displayName: displayName || null,
      email,
      payoutAmount,
      languages,
      notes: notes || null,
      ip,
      userAgent,
    })

    return NextResponse.json({ success: true, id })
  } catch (error: any) {
    console.error('[PilotTV signup] POST error:', error?.message)
    return NextResponse.json({ error: 'Could not submit. Try again.' }, { status: 500 })
  }
}
