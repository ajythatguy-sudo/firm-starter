import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById, updateUser, isPromoCodeTaken } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

const CODE_CHANGE_COOLDOWN_DAYS = 30

async function ensureChangedAtColumn(): Promise<void> {
  await sql.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS affiliate_code_changed_at TIMESTAMPTZ`)
}

export async function POST(request: NextRequest) {
  try {
    await ensureSchema()
    await ensureChangedAtColumn()
    const rl = await rateLimit(request, RateLimitPresets.API_GENERAL)
    if (rl) return rl

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })
    if (!user.isAffiliate || !user.affiliateCode) {
      return NextResponse.json({ error: 'Not an affiliate' }, { status: 403 })
    }

    const body = await request.json().catch(() => ({} as any))
    const raw = typeof body.newCode === 'string' ? body.newCode : ''
    const cleanCode = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
    if (cleanCode.length < 3 || cleanCode.length > 20) {
      return NextResponse.json({ error: 'Code must be 3-20 letters/numbers.' }, { status: 400 })
    }
    const oldCode = String(user.affiliateCode).toUpperCase()
    if (cleanCode === oldCode) {
      return NextResponse.json({ error: 'That is already your code.' }, { status: 400 })
    }

    const { rows: cd } = await sql.query(
      `SELECT affiliate_code_changed_at FROM users WHERE id = $1`,
      [user.id],
    )
    const lastChanged = cd[0]?.affiliate_code_changed_at
      ? new Date(cd[0].affiliate_code_changed_at).getTime()
      : null
    if (lastChanged != null && Number.isFinite(lastChanged)) {
      const nextAt = lastChanged + CODE_CHANGE_COOLDOWN_DAYS * 24 * 3600 * 1000
      if (nextAt > Date.now()) {
        return NextResponse.json(
          {
            error: `You can change your code once every ${CODE_CHANGE_COOLDOWN_DAYS} days. Next change available ${new Date(nextAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}.`,
            nextEligibleAt: new Date(nextAt).toISOString(),
          },
          { status: 429 },
        )
      }
    }

    if (body.requestReview === true) {
      const open = await sql.query(
        `SELECT id FROM affiliate_account_requests
         WHERE user_id = $1 AND request_type = 'code_change' AND status IN ('pending','processing') LIMIT 1`,
        [user.id],
      ).catch(() => ({ rows: [] as any[] }))
      if (open.rows.length > 0) {
        return NextResponse.json({ error: 'You already have a code request under review.' }, { status: 429 })
      }
      await sql.query(
        `INSERT INTO affiliate_account_requests (user_id, request_type, account_size, account_style, quantity, note)
         VALUES ($1, 'code_change', 0, 'track', 1, $2)`,
        [user.id, `code_request:${cleanCode}`],
      )
      console.log("[affiliate/change-code] [change-code/route.ts:77]")
      return NextResponse.json({ ok: true, requested: true, code: cleanCode })
    }

    const existing = await isPromoCodeTaken(cleanCode)
    if (existing.taken) {
      const candidates = [
        `${cleanCode}1`, `${cleanCode}FX`, `${cleanCode}HQ`, `THE${cleanCode}`,
        `${cleanCode}X`, `${cleanCode}2`, `REAL${cleanCode}`, `${cleanCode}TRADES`,
      ].filter((c) => c.length <= 20)
      const suggestions: string[] = []
      for (const c of candidates) {
        if (suggestions.length >= 3) break
        const t = await isPromoCodeTaken(c).catch(() => ({ taken: true }))
        if (!t.taken) suggestions.push(c)
      }
      return NextResponse.json(
        {
          error: `"${cleanCode}" is already in use.`,
          taken: true,
          suggestions,
          canRequestReview: true,
        },
        { status: 409 },
      )
    }

    await updateUser(user.id, { affiliateCode: cleanCode })
    await sql.query(`UPDATE users SET affiliate_code_changed_at = NOW() WHERE id = $1`, [user.id])
    const remap = await sql.query(
      `UPDATE users SET referred_by = $1 WHERE UPPER(referred_by) = $2`,
      [cleanCode, oldCode],
    )
    console.log("[affiliate/change-code] [change-code/route.ts:110]"
    )
    return NextResponse.json({ ok: true, affiliateCode: cleanCode, remappedReferrals: remap.rowCount ?? 0 })
  } catch (err: any) {
    console.error('[affiliate/change-code] failed:', err?.message)
    return NextResponse.json({ error: 'Failed to change code' }, { status: 500 })
  }
}
