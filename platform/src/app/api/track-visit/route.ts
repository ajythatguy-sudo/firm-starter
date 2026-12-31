import { NextRequest, NextResponse } from 'next/server'
import { recordPageVisit } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

const MAX_BODY_BYTES = 8 * 1024

export async function POST(request: NextRequest) {
  try {

    const rateLimitResult = await rateLimit(request, RateLimitPresets.PUBLIC_TELEMETRY)
    if (rateLimitResult) return rateLimitResult

    const contentLength = Number(request.headers.get('content-length') || 0)
    if (contentLength > MAX_BODY_BYTES) {
      return NextResponse.json({ ok: true })
    }
    const text = await request.text()
    if (text.length > MAX_BODY_BYTES) return NextResponse.json({ ok: true })
    let body: any = {}
    try { body = text ? JSON.parse(text) : {} } catch { body = {} }
    const path = body.path || '/'

    await recordPageVisit(String(path), {
      utmSource: body.utm_source || null,
      utmMedium: body.utm_medium || null,
      utmCampaign: body.utm_campaign || null,
      utmContent: body.utm_content || null,
      utmTerm: body.utm_term || null,
      referrer: body.referrer || null,
      sessionId: typeof body.session_id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(body.session_id)
        ? body.session_id
        : null,
    })

    return NextResponse.json({ ok: true })
  } catch {
    return NextResponse.json({ ok: true })
  }
}
