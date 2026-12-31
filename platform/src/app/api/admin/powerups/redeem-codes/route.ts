import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, ensureSchema } from '@/lib/db'
import { generateRedeemCodes } from '@/lib/powerup-redeem-codes'
import { sql } from '@vercel/postgres'

export const dynamic = 'force-dynamic'

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: 'Not authenticated', status: 401 as const }
  const payload = verifyToken(token)
  if (!payload) return { error: 'Invalid token', status: 401 as const }
  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) return { error: 'Admin access required', status: 403 as const }
  return { user }
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  await ensureSchema()
  const { rows } = await sql.query(
    `SELECT c.code, c.powerup_type, c.variant_amount_usd, c.note, c.created_at, c.expires_at,
            c.redeemed_by, c.redeemed_at, c.cancelled_at,
            u.email AS redeemed_email
       FROM powerup_redeem_codes c
       LEFT JOIN users u ON u.id = c.redeemed_by
      ORDER BY c.created_at DESC
      LIMIT 1000`,
  )
  const codes = rows.map((r: any) => {
    const status = r.cancelled_at ? 'cancelled' : r.redeemed_by ? 'redeemed' : 'open'
    return {
      code: r.code,
      powerupType: r.powerup_type,
      amountUsd: r.variant_amount_usd,
      note: r.note,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      status,
      redeemedByEmail: r.redeemed_email || null,
      redeemedAt: r.redeemed_at,
      cancelledAt: r.cancelled_at,
    }
  })
  const counts = {
    total: codes.length,
    open: codes.filter(c => c.status === 'open').length,
    redeemed: codes.filter(c => c.status === 'redeemed').length,
    cancelled: codes.filter(c => c.status === 'cancelled').length,
  }
  return NextResponse.json({ codes, counts })
}

export async function DELETE(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  await ensureSchema()
  const code = (request.nextUrl.searchParams.get('code') || '').trim()
  if (!code) return NextResponse.json({ error: 'code required' }, { status: 400 })
  const { rows } = await sql.query(
    `SELECT redeemed_by, cancelled_at FROM powerup_redeem_codes WHERE upper(code) = $1`,
    [code.toUpperCase()],
  )
  if (rows.length === 0) return NextResponse.json({ error: 'Code not found' }, { status: 404 })
  if (rows[0].redeemed_by) return NextResponse.json({ error: 'Already redeemed — cannot cancel.' }, { status: 409 })
  if (rows[0].cancelled_at) return NextResponse.json({ success: true, alreadyCancelled: true })
  await sql.query(
    `UPDATE powerup_redeem_codes SET cancelled_at = NOW(), cancelled_by = $1 WHERE upper(code) = $2`,
    [auth.user!.email || 'admin', code.toUpperCase()],
  )
  return NextResponse.json({ success: true })
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  await ensureSchema()
  const body = await request.json().catch(() => ({}))
  const powerupType = typeof body.powerupType === 'string' ? body.powerupType.trim() : ''
  const count = Number(body.count)
  if (!powerupType) return NextResponse.json({ error: 'powerupType required' }, { status: 400 })
  if (!Number.isFinite(count) || count < 1) return NextResponse.json({ error: 'count must be >= 1' }, { status: 400 })

  try {
    const { codes } = await generateRedeemCodes({
      powerupType,
      count,
      amountUsd: body.amountUsd != null ? Number(body.amountUsd) : null,
      note: typeof body.note === 'string' ? body.note : undefined,
      expiresAt: typeof body.expiresAt === 'string' && body.expiresAt ? body.expiresAt : null,
      createdBy: auth.user!.email || 'admin',
    })
    return NextResponse.json({ success: true, count: codes.length, codes })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Code generation failed' }, { status: 400 })
  }
}
