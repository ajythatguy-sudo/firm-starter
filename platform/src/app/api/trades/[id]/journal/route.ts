import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  ensureSchema,
  getTradeJournalEntry,
  upsertTradeJournalEntry,
} from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

const MAX_NOTES_LEN = 8000
const MAX_STRATEGY_LEN = 60

const MAX_SCREENSHOT_LEN = 700_000

export async function GET(request: NextRequest, ctx: { params: { id: string } }) {
  try {
    await ensureSchema()
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const rl = await rateLimit(request, RateLimitPresets.API_GENERAL, payload.userId)
    if (rl) return rl

    const entry = await getTradeJournalEntry(ctx.params.id, payload.userId)
    if (!entry) return NextResponse.json({ entry: null })
    return NextResponse.json({ entry })
  } catch (err: any) {
    console.error('[Journal GET] error:', err?.message)
    return NextResponse.json({ error: 'Failed to load' }, { status: 500 })
  }
}

export async function POST(request: NextRequest, ctx: { params: { id: string } }) {
  try {
    await ensureSchema()
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const rl = await rateLimit(request, RateLimitPresets.API_GENERAL, payload.userId)
    if (rl) return rl

    const body = await request.json().catch(() => ({} as any))
    const strategyRaw = typeof body?.strategy === 'string' ? body.strategy.trim() : ''
    const notesRaw = typeof body?.notes === 'string' ? body.notes : ''
    const screenshotRaw = typeof body?.screenshotUrl === 'string' ? body.screenshotUrl : ''

    const strategy = strategyRaw ? strategyRaw.slice(0, MAX_STRATEGY_LEN) : null
    const notes = notesRaw ? notesRaw.slice(0, MAX_NOTES_LEN) : null
    let screenshotUrl: string | null = null
    if (screenshotRaw) {
      if (screenshotRaw.length > MAX_SCREENSHOT_LEN) {
        return NextResponse.json({ error: 'Screenshot too large (max ~500KB after base64 encoding)' }, { status: 413 })
      }

      if (!/^data:image\/(png|jpe?g|gif|webp);base64,/.test(screenshotRaw)) {
        return NextResponse.json({ error: 'Screenshot must be a base64 image data URL' }, { status: 400 })
      }
      screenshotUrl = screenshotRaw
    }

    if (!strategy && !notes && !screenshotUrl) {
      return NextResponse.json({ error: 'At least one of strategy / notes / screenshot is required' }, { status: 400 })
    }

    const entry = await upsertTradeJournalEntry({
      tradeId: ctx.params.id,
      userId: payload.userId,
      strategy,
      notes,
      screenshotUrl,
    })
    if (!entry) {

      return NextResponse.json({ error: 'Trade not found' }, { status: 404 })
    }
    return NextResponse.json({ entry })
  } catch (err: any) {
    console.error('[Journal POST] error:', err?.message)
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 })
  }
}
