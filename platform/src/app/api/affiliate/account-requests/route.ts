import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

const REQUEST_COOLDOWN_DAYS = 15
const CANCELS_PER_CYCLE = 2
const VALID_TYPES = new Set(['giveaway', 'personal'])
const VALID_SIZES = new Set([25000, 50000, 100000, 150000])

async function ensureRequestsTable(): Promise<void> {
  await sql.query(`
    CREATE TABLE IF NOT EXISTS affiliate_account_requests (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(50) NOT NULL,
      request_type VARCHAR(20) NOT NULL,
      account_size INTEGER NOT NULL,
      account_style VARCHAR(20) NOT NULL DEFAULT 'track',
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      note TEXT,
      granted_account_id VARCHAR(50),
      decided_by VARCHAR(50),
      decided_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`)

  await sql.query(`ALTER TABLE affiliate_account_requests ADD COLUMN IF NOT EXISTS quantity INTEGER NOT NULL DEFAULT 1`)
  await sql.query(`ALTER TABLE affiliate_account_requests ADD COLUMN IF NOT EXISTS granted_count INTEGER NOT NULL DEFAULT 0`)
  await sql.query(`ALTER TABLE affiliate_account_requests ADD COLUMN IF NOT EXISTS granted_account_ids TEXT`)
  await sql.query(`
    CREATE INDEX IF NOT EXISTS idx_aff_acct_requests_user
      ON affiliate_account_requests(user_id, request_type, created_at DESC)`)
}

async function nextEligibleAt(userId: string, type: string): Promise<string | null> {
  const { rows } = await sql.query(
    `SELECT MAX(created_at) last FROM affiliate_account_requests
     WHERE user_id = $1 AND request_type = $2 AND status NOT IN ('denied', 'cancelled')`,
    [userId, type],
  )
  const last = rows[0]?.last ? new Date(rows[0].last).getTime() : null
  if (last == null || !Number.isFinite(last)) return null
  const next = last + REQUEST_COOLDOWN_DAYS * 24 * 3600 * 1000
  return next > Date.now() ? new Date(next).toISOString() : null
}

async function cancelsUsedInWindow(userId: string): Promise<number> {
  const { rows } = await sql.query(
    `SELECT COUNT(*) c FROM affiliate_account_requests
     WHERE user_id = $1 AND status = 'cancelled'
       AND decided_at > NOW() - ($2 || ' days')::interval`,
    [userId, String(REQUEST_COOLDOWN_DAYS)],
  )
  return Number(rows[0]?.c) || 0
}

async function requireAffiliate(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  const payload = verifyToken(token)
  if (!payload) return { error: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }
  const user = await getUserById(payload.userId)
  if (!user) return { error: NextResponse.json({ error: 'User not found' }, { status: 404 }) }
  if (!user.isAffiliate) return { error: NextResponse.json({ error: 'Not an affiliate' }, { status: 403 }) }
  if (user.purchaseBlocked) {
    return { error: NextResponse.json({ error: 'This account is not eligible.' }, { status: 403 }) }
  }
  return { user }
}

export async function GET(request: NextRequest) {
  try {
    await ensureSchema()
    await ensureRequestsTable()
    const gate = await requireAffiliate(request)
    if ('error' in gate) return gate.error
    const { user } = gate

    const { rows } = await sql.query(
      `SELECT id, request_type, account_size, account_style, status, note, quantity,
              granted_count, granted_account_ids, granted_account_id, created_at, decided_at
       FROM affiliate_account_requests
       WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [user.id],
    )
    const [giveawayNext, personalNext, cancelsUsed] = await Promise.all([
      nextEligibleAt(user.id, 'giveaway'),
      nextEligibleAt(user.id, 'personal'),
      cancelsUsedInWindow(user.id),
    ])
    return NextResponse.json({
      requests: rows,
      cooldownDays: REQUEST_COOLDOWN_DAYS,
      nextEligible: { giveaway: giveawayNext, personal: personalNext },
      cancelsUsed,
      cancelLimit: CANCELS_PER_CYCLE,
    })
  } catch (err: any) {
    console.error('[affiliate/account-requests] GET failed:', err?.message)
    return NextResponse.json({ error: 'Failed to load requests' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    await ensureSchema()
    await ensureRequestsTable()
    const rl = await rateLimit(request, RateLimitPresets.API_GENERAL)
    if (rl) return rl
    const gate = await requireAffiliate(request)
    if ('error' in gate) return gate.error
    const { user } = gate

    const body = await request.json().catch(() => ({} as any))

    if (body.action === 'cancel') {
      const requestId = Number(body.requestId)
      if (!Number.isFinite(requestId)) {
        return NextResponse.json({ error: 'requestId is required' }, { status: 400 })
      }
      const used = await cancelsUsedInWindow(user.id)
      if (used >= CANCELS_PER_CYCLE) {
        return NextResponse.json(
          { error: `Cancel limit reached: ${CANCELS_PER_CYCLE} cancels per ${REQUEST_COOLDOWN_DAYS} days. Your pending request stays in the queue.` },
          { status: 429 },
        )
      }
      const { rows: cancelled } = await sql.query(
        `UPDATE affiliate_account_requests
         SET status = 'cancelled', decided_at = NOW(), decided_by = $2
         WHERE id = $1 AND user_id = $2 AND status = 'pending'
         RETURNING id, request_type`,
        [requestId, user.id],
      )
      if (cancelled.length === 0) {
        return NextResponse.json({ error: 'Request is not pending (or not yours).' }, { status: 409 })
      }
      console.log("[affiliate/account-requests] [account-requests/route.ts:141]")
      return NextResponse.json({ ok: true, cancelled: true, cancelsUsed: used + 1, cancelLimit: CANCELS_PER_CYCLE })
    }

    const type = typeof body.type === 'string' ? body.type.trim().toLowerCase() : ''
    const accountSize = Number(body.accountSize)
    const accountStyle = body.accountStyle === 'street' ? 'street' : 'track'

    const quantity = Math.trunc(Number(body.quantity ?? 1))
    if (!Number.isFinite(quantity) || quantity < 1 || quantity > 5) {
      return NextResponse.json({ error: 'Quantity must be between 1 and 5 accounts.' }, { status: 400 })
    }
    if (!VALID_TYPES.has(type)) {
      return NextResponse.json({ error: 'Invalid request type' }, { status: 400 })
    }
    if (!VALID_SIZES.has(accountSize)) {
      return NextResponse.json({ error: 'Invalid account size' }, { status: 400 })
    }

    const nextAt = await nextEligibleAt(user.id, type)
    if (nextAt) {
      return NextResponse.json(
        {
          error: `You can request a ${type} account every ${REQUEST_COOLDOWN_DAYS} days. Next request available ${new Date(nextAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}.`,
          nextEligibleAt: nextAt,
        },
        { status: 429 },
      )
    }

    const { rows } = await sql.query(
      `INSERT INTO affiliate_account_requests (user_id, request_type, account_size, account_style, quantity)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, request_type, account_size, account_style, quantity, status, created_at`,
      [user.id, type, accountSize, accountStyle, quantity],
    )
    console.log("[affiliate/account-requests] [account-requests/route.ts:177]")
    return NextResponse.json({ ok: true, request: rows[0] })
  } catch (err: any) {
    console.error('[affiliate/account-requests] POST failed:', err?.message)
    return NextResponse.json({ error: 'Failed to submit request' }, { status: 500 })
  }
}
