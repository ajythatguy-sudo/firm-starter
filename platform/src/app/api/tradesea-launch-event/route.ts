import { NextRequest, NextResponse } from 'next/server'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { parseTradeseaLaunchEvent } from '@/lib/tradesea-launch-funnel'
import { recordTradeseaLaunchEvent } from '@/lib/tradesea-launch-funnel-store'
import {
  readBoundedUtf8RequestBody,
  rejectUnsafePublicJsonRequest,
} from '@/lib/public-json-request'

export const dynamic = 'force-dynamic'

const MAX_BODY_BYTES = 1024

export async function POST(request: NextRequest) {
  try {
    const unsafeRequest = rejectUnsafePublicJsonRequest(request)
    if (unsafeRequest) {
      return NextResponse.json(
        { ok: false },
        { status: unsafeRequest.status },
      )
    }

    const limited = await rateLimit(request, RateLimitPresets.PUBLIC_TELEMETRY)
    if (limited) return limited

    const boundedBody = await readBoundedUtf8RequestBody(request, MAX_BODY_BYTES)
    if (!boundedBody.ok) {
      return NextResponse.json({ ok: false }, { status: boundedBody.status })
    }

    let body: unknown
    try {
      body = boundedBody.text ? JSON.parse(boundedBody.text) : null
    } catch {
      return NextResponse.json({ ok: false }, { status: 400 })
    }

    const event = parseTradeseaLaunchEvent(body)
    if (!event) return NextResponse.json({ ok: false }, { status: 400 })

    await recordTradeseaLaunchEvent(event)
    return NextResponse.json({ ok: true }, { status: 202 })
  } catch (error: any) {

    console.error('[TradeSea launch analytics] ingest error:', error?.message || error)
    return NextResponse.json({ ok: false }, { status: 503 })
  }
}
