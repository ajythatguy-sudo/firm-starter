import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import {
  readBoundedUtf8RequestBody,
  rejectUnsafePublicJsonRequest,
} from '@/lib/public-json-request'

export const dynamic = 'force-dynamic'

const EMAIL_REGEX = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i

const ALLOWED_CATEGORIES = new Set(['checkout', 'tradesea'])
const MAX_BODY_BYTES = 1024

export async function POST(request: NextRequest) {
  try {
    const unsafeRequest = rejectUnsafePublicJsonRequest(request)
    if (unsafeRequest) {
      return NextResponse.json(
        { ok: false, error: 'Request rejected' },
        { status: unsafeRequest.status },
      )
    }

    const rateLimitResult = await rateLimit(request, RateLimitPresets.PUBLIC_TELEMETRY)
    if (rateLimitResult) return rateLimitResult

    const boundedBody = await readBoundedUtf8RequestBody(request, MAX_BODY_BYTES)
    if (!boundedBody.ok) {
      return NextResponse.json(
        { ok: false, error: 'Request body rejected' },
        { status: boundedBody.status },
      )
    }

    let parsedBody: unknown
    try {
      parsedBody = boundedBody.text ? JSON.parse(boundedBody.text) : {}
    } catch {
      parsedBody = {}
    }
    const body =
      parsedBody && typeof parsedBody === 'object' && !Array.isArray(parsedBody)
        ? parsedBody as Record<string, unknown>
        : {}
    const email = body.email
    const rawCategory = body.category
    const trimmedEmail = typeof email === 'string' ? email.trim() : ''

    if (
      !trimmedEmail
      || trimmedEmail.length > 255
      || !EMAIL_REGEX.test(trimmedEmail)
    ) {
      return NextResponse.json({ error: 'Valid email required' }, { status: 400 })
    }

    const cleanEmail = trimmedEmail.toLowerCase()
    const hasCategory = Object.prototype.hasOwnProperty.call(body, 'category')
    if (
      hasCategory
      && (typeof rawCategory !== 'string' || !ALLOWED_CATEGORIES.has(rawCategory))
    ) {
      return NextResponse.json(
        { error: 'Valid category required' },
        { status: 400 },
      )
    }
    const category = hasCategory ? rawCategory as string : 'checkout'

    await sql.query(
      `INSERT INTO notify_me (email, category) VALUES ($1, $2)
       ON CONFLICT (email, category) DO NOTHING`,
      [cleanEmail, category],
    )

    return NextResponse.json({ ok: true })
  } catch (error: any) {
    console.error('[Notify-Me] Error:', error)

    return NextResponse.json(
      {
        ok: false,
        error: 'Waitlist temporarily unavailable. Please try again.',
      },
      { status: 503 },
    )
  }
}
