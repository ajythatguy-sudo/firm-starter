import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { findUsersBySearch, getAccountsByUserId } from '@/lib/db'

export const dynamic = 'force-dynamic'
export const maxDuration = 15

const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET

function verifyBearer(authHeader: string): boolean {
  if (!DISCORD_BOT_INTERNAL_SECRET) return false
  const expected = `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`
  const a = Buffer.from(authHeader)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

export async function POST(request: NextRequest) {
  if (!DISCORD_BOT_INTERNAL_SECRET) {
    return NextResponse.json({ error: 'Internal secret not configured' }, { status: 503 })
  }
  if (!verifyBearer(request.headers.get('authorization') ?? '')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: { query?: string; limit?: number }
  try { body = await request.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const q = (body.query || '').trim()
  if (!q || q.length < 2) {
    return NextResponse.json({ error: 'query must be at least 2 characters' }, { status: 400 })
  }
  const limit = Math.max(1, Math.min(20, body.limit ?? 10))

  try {
    const matches = await findUsersBySearch(q, limit)

    const enriched = await Promise.all(matches.map(async u => {
      const accounts = await getAccountsByUserId(u.id).catch(() => [])
      return {
        ...u,
        accounts: accounts.map(a => ({
          id: a.id,
          accountType: a.accountType,
          accountSize: a.accountSize,
          status: a.status,
          volHeader: a.volHeader ?? null,
          tradingDaysOverride: a.tradingDaysOverride ?? null,
          winningDaysOverride: a.winningDaysOverride ?? null,
        })),
      }
    }))
    return NextResponse.json({ ok: true, query: q, matches: enriched })
  } catch (err: any) {
    console.error('[admin/internal/lookup-user]', err)
    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 500 })
  }
}
