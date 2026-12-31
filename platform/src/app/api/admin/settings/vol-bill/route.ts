import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getAdminSettings, setAdminSetting, ensureSchema } from '@/lib/db'

export const dynamic = 'force-dynamic'

const KEY_DUE_DAY = 'vol_bill_due_day'
const KEY_AMOUNT = 'vol_bill_amount_usd'

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  const payload = verifyToken(token)
  if (!payload) return { error: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }
  const admin = await getUserById(payload.userId)
  if (!admin?.isAdmin) return { error: NextResponse.json({ error: 'Admin only' }, { status: 403 }) }
  return { admin }
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request)
  if (auth.error) return auth.error
  try {
    await ensureSchema()
    const settings = await getAdminSettings([KEY_DUE_DAY, KEY_AMOUNT])
    return NextResponse.json({
      dueDay: settings[KEY_DUE_DAY]?.valueNum ?? null,
      amountUsd: settings[KEY_AMOUNT]?.valueNum ?? null,
      updatedAt: settings[KEY_AMOUNT]?.updatedAt ?? settings[KEY_DUE_DAY]?.updatedAt ?? null,
      updatedBy: settings[KEY_AMOUNT]?.updatedBy ?? settings[KEY_DUE_DAY]?.updatedBy ?? null,
    })
  } catch (err: any) {
    console.error('[vol-bill GET] error:', err?.message)
    return NextResponse.json({ error: err?.message || 'failed' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if (auth.error) return auth.error
  try {
    await ensureSchema()
    const body = await request.json().catch(() => ({} as any))
    const dueDay = body?.dueDay
    const amountUsd = body?.amountUsd

    if (dueDay !== undefined && dueDay !== null) {
      const d = Number(dueDay)
      if (!Number.isInteger(d) || d < 1 || d > 28) {
        return NextResponse.json(
          { error: 'dueDay must be an integer between 1 and 28' },
          { status: 400 },
        )
      }
      await setAdminSetting(KEY_DUE_DAY, { valueNum: d }, auth.admin.id)
    }

    if (amountUsd !== undefined) {
      if (amountUsd === null) {
        await setAdminSetting(KEY_AMOUNT, { valueNum: null }, auth.admin.id)
      } else {
        const a = Number(amountUsd)
        if (!Number.isFinite(a) || a < 0 || a > 1_000_000) {
          return NextResponse.json(
            { error: 'amountUsd must be a non-negative number under 1,000,000' },
            { status: 400 },
          )
        }
        await setAdminSetting(KEY_AMOUNT, { valueNum: a }, auth.admin.id)
      }
    }

    const settings = await getAdminSettings([KEY_DUE_DAY, KEY_AMOUNT])
    return NextResponse.json({
      ok: true,
      dueDay: settings[KEY_DUE_DAY]?.valueNum ?? null,
      amountUsd: settings[KEY_AMOUNT]?.valueNum ?? null,
      updatedAt: settings[KEY_AMOUNT]?.updatedAt ?? settings[KEY_DUE_DAY]?.updatedAt ?? null,
    })
  } catch (err: any) {
    console.error('[vol-bill POST] error:', err?.message)
    return NextResponse.json({ error: err?.message || 'failed' }, { status: 500 })
  }
}
